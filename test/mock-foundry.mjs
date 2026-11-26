// A stand-in for Foundry + Caddy, just enough for the tests: /api/status, the /join session dance, a /game page
// with a fake `game` and `GM`, a FilePicker that records uploads, and /claude-login forwarded to the gate.
import { createServer } from 'node:http';

const PORT = Number(process.env.MOCK_PORT || 30000);
const GATE = process.env.GATE_URL || 'http://127.0.0.1:30001';
const WORLD = process.env.MOCK_WORLD || 'testworld';
const USER = { id: 'U1', password: 'pw' };
const sessions = new Map();   // session id -> user name or null
const uploads = [];

const gamePage = (user) => `<!doctype html><title>mock</title><body><div id="sidebar">sidebar</div><script>
  const uploads = [];
  globalThis.game = { ready: false, user: { name: ${JSON.stringify(user)}, isGM: true }, world: { id: ${JSON.stringify(WORLD)} } };
  globalThis.GM = {
    info: () => ({ api: 'mock', user: game.user.name }),
    board: () => ({ pieces: [{ name: 'Elori', tokenId: 't1', cell: 'C7' }], scene: new Map([['grid', 50]]) }),
    boom: () => { throw new Error('kaboom'); },
    slow: async () => { await new Promise(r => setTimeout(r, 200)); return 'done'; },
    circ: () => { const a = { n: 1 }; a.self = a; return a; },
    uploads: () => uploads,
  };
  globalThis.foundry = { applications: { apps: { FilePicker: { implementation: {
    createDirectory: async (src, dir) => { if (uploads.some(u => u.dir === dir)) throw new Error('EEXIST'); },
    upload: async (src, dir, file) => { const text = await file.text(); uploads.push({ src, dir, name: file.name, size: file.size, type: file.type });
      await fetch('/__upload', { method: 'POST', body: JSON.stringify({ dir, name: file.name, size: file.size, text }) });
      return { status: 'success', path: dir + '/' + file.name }; },
  } } } } };
  console.log('mock game booting');
  setTimeout(() => { game.ready = true; console.log('mock game ready'); }, 300);
</script>`;

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const sid = /(?:^|;\s*)session=(\w+)/.exec(req.headers.cookie || '')?.[1];

  if (url.pathname === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ active: true, world: WORLD, version: '13.351' }));
  }
  if (url.pathname === '/join' && req.method === 'GET') {
    const id = Math.random().toString(16).slice(2);
    sessions.set(id, null);
    res.writeHead(200, { 'Set-Cookie': `session=${id}; Max-Age=86400; Path=/; SameSite=Strict` });
    return res.end('<title>join</title>join');
  }
  if (url.pathname === '/join' && req.method === 'POST') {
    let b = ''; for await (const c of req) b += c;
    const j = JSON.parse(b);
    const ok = j.action === 'join' && j.userid === USER.id && j.password === USER.password && sessions.has(sid);
    if (ok) sessions.set(sid, 'Claude GM');
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(ok ? { request: 'join', status: 'success', message: 'ok', redirect: '/game' } : { error: 'bad login' }));
  }
  if (url.pathname === '/game') {
    if (!sessions.get(sid)) { res.writeHead(302, { Location: '/join' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(gamePage(sessions.get(sid)));
  }
  if (url.pathname === '/__upload') {
    let b = ''; for await (const c of req) b += c;
    uploads.push(JSON.parse(b)); res.writeHead(200); return res.end('{}');
  }
  if (url.pathname === '/__uploads') { res.writeHead(200); return res.end(JSON.stringify(uploads)); }
  if (url.pathname === '/__expire') { sessions.clear(); res.writeHead(200); return res.end('expired'); }
  if (url.pathname === '/claude-login') {
    // Caddy's job: forward to the gate.
    const r = await fetch(GATE + url.pathname, { headers: { authorization: req.headers.authorization || '' }, redirect: 'manual' });
    const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
    res.writeHead(r.status, h); return res.end(await r.text());
  }
  res.writeHead(404); res.end();
}).listen(PORT, '127.0.0.1', () => console.log(`mock foundry on ${PORT} (world ${WORLD})`));
