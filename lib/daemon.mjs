// The bridge: one headless Chromium with one Foundry tab, logged in as the Claude GM through the gate and kept
// open, so every command runs in the same live page (like a Claude in Chrome tab). Started by `foundry start`
// (or the first command that needs it); talks to the `foundry` CLI over a Unix socket.

import { createServer } from 'node:http';
import { readFileSync, unlinkSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { basename, extname } from 'node:path';
import { config } from './config.mjs';

const { chromium } = loadPlaywright();
const BASE = config.url;
const LOGIN = config.loginUrl;
const READY_TIMEOUT = 180_000;

let browser, context, page;
let state = { state: 'starting', since: Date.now() };
let loggingIn = null;
let wsWarned = false;
const logs = [];   // recent console messages, page errors and dialogs

function loadPlaywright() {
  try { return createRequire(import.meta.url)('playwright'); }
  catch { console.error('Playwright not found (cloud sessions have it preinstalled; elsewhere: npm i -g playwright)'); process.exit(1); }
}

function note(kind, text) {
  logs.push({ t: new Date().toISOString(), kind, text: String(text).slice(0, 2000) });
  if (logs.length > 300) logs.splice(0, logs.length - 300);
}

async function launch() {
  browser = await chromium.launch({
    headless: true,
    // Software WebGL for the canvas; audio muted (it would only play inside this machine anyway).
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  });
  context = await browser.newContext({ viewport: { width: config.width, height: config.height } });
  if (config.token) {
    // Outside a cloud session: the token comes from FOUNDRY_GATE_TOKEN and is sent to the gate only.
    await context.route(LOGIN, (route) =>
      route.continue({ headers: { ...route.request().headers(), authorization: `Bearer ${config.token}` } }));
  }
  page = await context.newPage();
  page.on('console', (m) => {
    note(`console.${m.type()}`, m.text());
    if (m.type() === 'error' && /WebSocket connection to .* failed/.test(m.text()) && !wsWarned) {
      wsWarned = true;
      note('bridge', 'Foundry WebSocket refused. If the Foundry host has a network secret, the proxy intercepts it and ' +
        'WebSockets fail: put the gate on its own host and set FOUNDRY_LOGIN_URL (see README).');
    }
  });
  page.on('pageerror', (e) => note('pageerror', e.stack || e.message));
  page.on('dialog', (d) => { note('dialog', `${d.type()}: ${d.message()} (dismissed)`); d.dismiss().catch(() => {}); });
  page.on('close', () => { state = { state: 'error', error: 'page closed', since: Date.now() }; });
}

const onGame = () => {
  if (!page || page.isClosed()) return false;
  const u = new URL(page.url());
  return u.origin === new URL(BASE).origin && u.pathname.replace(/\/$/, '').endsWith('/game');
};
const gameReady = () => page.evaluate(() => globalThis.game?.ready === true).catch(() => false);

// Fallback when the browser's request to the gate isn't given the token (e.g. the network secret isn't injected
// into browser traffic): curl goes through the same proxy, gets the session cookie, and the browser takes it.
async function loginViaCurl() {
  const args = ['-sS', '-o', '/dev/null', '-D', '-', '--max-time', '60'];
  if (config.token) args.push('-H', `Authorization: Bearer ${config.token}`);
  args.push(LOGIN);
  const { stdout } = await promisify(execFile)('curl', args);
  const status = Number(/^HTTP\/[\d.]+ (\d+)/m.exec(stdout.split(/\r?\n\r?\n/).filter(Boolean).pop() || '')?.[1]);
  const cookie = /^set-cookie:\s*session=([^;\r\n]+)/im.exec(stdout)?.[1];
  if (status !== 302 || !cookie) return status || 'no response';
  await context.addCookies([{ name: 'session', value: cookie, url: BASE }]);
  await page.goto(`${BASE}/game`, { waitUntil: 'domcontentloaded' });
  return 'ok';
}

const GATE_ERRORS = {
  403: 'token missing or wrong (is the network secret for this host saved on the environment?)',
  429: 'gate locked after bad tokens (15 min, or `pm2 restart claude-login` on the server)',
  503: 'no world launched, or no Claude GM configured for the running world',
  502: 'Foundry refused the Claude GM password (check secrets.json on the server)',
  500: 'gate misconfigured (secrets.json)',
  404: 'no gate at the login URL (Caddy route or FOUNDRY_LOGIN_URL wrong?)',
};

async function login() {
  if (loggingIn) return loggingIn;
  loggingIn = (async () => {
    state = { state: 'logging-in', since: Date.now() };
    if (!page || page.isClosed()) { await browser?.close().catch(() => {}); await launch(); }
    const res = await page.goto(LOGIN, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    if (!onGame()) {
      const browserStatus = res ? res.status() : 'no response';
      const viaCurl = await loginViaCurl().catch((e) => e.message);
      if (viaCurl !== 'ok' || !onGame()) {
        const code = typeof viaCurl === 'number' ? viaCurl : browserStatus;
        throw new Error(`login failed: browser got ${browserStatus}, curl got ${viaCurl}. ${GATE_ERRORS[code] || ''}`.trim());
      }
      note('bridge', 'logged in via curl fallback');
    }
    await page.waitForFunction(() => globalThis.game?.ready === true, null, { timeout: READY_TIMEOUT }).catch((e) => {
      throw new Error(wsWarned ? `${logs.findLast((l) => l.kind === 'bridge').text}` : `world did not finish loading: ${e.message}`);
    });
    // The canvas renders in software here (no GPU). Foundry's low performance mode is a per-browser (client)
    // setting, so lowering it affects only this browser; it roughly doubles the frame rate.
    await page.evaluate(async () => {
      try {
        if (game.settings.get('core', 'performanceMode') !== 0) { await game.settings.set('core', 'performanceMode', 0); await canvas?.draw?.(); }
      } catch { /* setting missing (older Foundry or the test stand-in) */ }
    });
    const who = await page.evaluate(() => ({ user: game.user?.name, isGM: game.user?.isGM, world: game.world?.id }));
    state = { state: 'ready', since: Date.now(), ...who };
    note('bridge', `ready as ${who.user} in ${who.world}`);
  })().catch((e) => { state = { state: 'error', error: e.message, since: Date.now() }; throw e; })
    .finally(() => { loggingIn = null; });
  return loggingIn;
}

async function ensureReady() {
  if (loggingIn) return loggingIn;
  if (onGame() && await gameReady()) return;
  note('bridge', `not in a ready game (${page && !page.isClosed() ? page.url() : 'no page'}); logging in again`);
  return login();
}

// Runs in the page: evaluate code as an expression if it parses as one, otherwise as a function body
// (so `GM.board()` and `const b = GM.board(); return b.pieces` both work), then make the result JSON-safe.
function pageEval({ code, depth, maxArray }) {
  const AsyncFunction = (async () => {}).constructor;
  let fn;
  try { fn = new AsyncFunction(`return (\n${code}\n);`); } catch { fn = new AsyncFunction(code); }
  const seen = new WeakSet();
  const safe = (v, d) => {
    if (v === undefined) return null;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
    if (typeof v === 'bigint') return String(v);
    if (typeof v === 'function') return `[Function ${v.name || 'anonymous'}]`;
    if (typeof v === 'symbol') return v.toString();
    if (v instanceof Error) return { error: v.message, stack: v.stack };
    if (typeof Element !== 'undefined' && v instanceof Element) return `[${v.tagName.toLowerCase()} element]`;
    if (seen.has(v)) return '[Circular]';
    if (d > depth) return `[${v.constructor?.name || 'Object'}]`;
    seen.add(v);
    try {
      // Foundry documents and data models: their plain data.
      if (typeof v.toObject === 'function' && (v.documentName || v.schema)) return safe(v.toObject(), d);
      if (v instanceof Map) v = Object.fromEntries(v);
      else if (v instanceof Set) v = [...v];
      if (Array.isArray(v)) {
        const out = v.slice(0, maxArray).map((x) => safe(x, d + 1));
        if (v.length > maxArray) out.push(`[… ${v.length - maxArray} more]`);
        return out;
      }
      const out = {};
      for (const k of Object.keys(v)) out[k] = safe(v[k], d + 1);
      return out;
    } finally { seen.delete(v); }
  };
  return fn().then((r) => ({ ok: true, result: safe(r, 0) }),
    (e) => ({ ok: false, error: e?.message ?? String(e), stack: e?.stack }));
}

// Runs in the page: upload one file through Foundry's FilePicker, creating the folders as needed.
async function pageUpload({ name, type, b64, dir, source }) {
  const FP = globalThis.foundry?.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker?.implementation ?? globalThis.FilePicker;
  if (!FP) throw new Error('FilePicker not available');
  const parts = dir.split('/').filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    try { await FP.createDirectory(source, parts.slice(0, i).join('/'), {}); } catch { /* exists */ }
  }
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const res = await FP.upload(source, parts.join('/'), new File([bytes], name, { type }), {}, { notify: false });
  if (!res || res.status === 'error') throw new Error(res?.message || 'upload failed');
  return res.path;
}

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webm': 'video/webm', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.pdf': 'application/pdf', '.json': 'application/json', '.txt': 'text/plain' };

const commands = {
  status: async () => ({ ...state, url: page && !page.isClosed() ? page.url() : null, foundry: BASE, login: LOGIN }),

  eval: async ({ code, depth = 12, maxArray = 500 }) => {
    if (!code) throw new Error('no code');
    await ensureReady();
    return page.evaluate(pageEval, { code, depth, maxArray });
  },

  screenshot: async ({ path, fullPage = false, selector }) => {
    await ensureReady();
    const target = selector ? page.locator(selector).first() : page;
    await target.screenshot({ path, fullPage: !selector && fullPage });
    return { path };
  },

  upload: async ({ files, dir, source = 'data' }) => {
    if (!dir) throw new Error('no target folder (--to)');
    await ensureReady();
    const uploaded = [];
    for (const f of files) {
      const b64 = readFileSync(f).toString('base64');
      const path = await page.evaluate(pageUpload, {
        name: basename(f), type: MIME[extname(f).toLowerCase()] || 'application/octet-stream', b64, dir, source,
      });
      uploaded.push(path);
    }
    return { uploaded };
  },

  console: async ({ n = 50, kind }) => logs.filter((l) => !kind || l.kind.includes(kind)).slice(-n),

  reload: async () => { await login(); return commands.status(); },

  stop: async () => { setTimeout(shutdown, 50); return { stopping: true }; },
};

async function shutdown() {
  server.close();
  await browser?.close().catch(() => {});
  try { unlinkSync(config.socket); } catch { /* gone */ }
  process.exit(0);
}

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    let out;
    try {
      const { cmd, ...args } = JSON.parse(body || '{}');
      if (!commands[cmd]) throw new Error(`unknown command: ${cmd}`);
      out = { ok: true, data: await commands[cmd](args) };
      if (cmd === 'eval') out = out.data;   // eval carries its own ok/result/error
    } catch (e) {
      out = { ok: false, error: e.message };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
});

if (existsSync(config.socket)) { try { unlinkSync(config.socket); } catch { /* ignore */ } }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.listen(config.socket, () => {
  console.log(`${new Date().toISOString()} bridge listening on ${config.socket} for ${BASE}`);
  login().catch((e) => console.error(`${new Date().toISOString()} ${e.message}`));
});
