# foundry-cloud-bridge

Lets Claude Code **cloud sessions** log into a Foundry VTT world as a dedicated GM user and drive it. Claude never
sees or types a password, and no unpassworded account sits on the server.

Locally, Claude drives Foundry through Claude in Chrome: a tab that's already open and logged in, where it runs
JavaScript. A cloud session has no such tab. This repo provides the same thing in the cloud: a headless browser
that logs in once, keeps the Foundry tab open, and runs commands in it.

```
cloud session                                            Foundry server
─────────────                                            ──────────────
foundry eval 'GM.board()'                                Caddy ─┬─ gm-login host /claude-login ─▶ gate ─▶ logs in as Claude GM
  └▶ bridge (headless Chromium, one Foundry tab) ──────▶        └─ Foundry host ─▶ Foundry
       the environment's proxy adds the token to requests for the login host only; the session can't read it
```

| Part | Where it runs | What it does |
| --- | --- | --- |
| [`gate/`](gate/) | Foundry server, behind Caddy | Swaps a bearer token for a Foundry session for one user per world. Stores only the token's hash. |
| [`bin/foundry`](bin/foundry) + [`lib/`](lib/) | cloud session | The `foundry` command and the background browser it drives. |

## Setup

1. **Server:** install the gate. See [gate/README.md](gate/README.md).
2. **Cloud environment** (the one your Foundry sessions use):
   - **Environment variables:** `FOUNDRY_URL=https://<your Foundry host>` and
     `FOUNDRY_LOGIN_URL=https://<login host>/claude-login`
   - **Network secret for the login host only,** holding the gate token (Bearer). Claude asks for it with a secure
     form; never paste it into chat. **Don't** put a secret on the Foundry host. The proxy intercepts hosts that have
     one, and intercepted connections can't open WebSockets, so Foundry would never finish loading.
   - **Setup script**, so every session gets the `foundry` command:
     ```bash
     rm -rf /opt/foundry-cloud-bridge
     git clone --depth 1 https://github.com/evanwapowell/foundry-cloud-bridge /opt/foundry-cloud-bridge \
       && ln -sf /opt/foundry-cloud-bridge/bin/foundry /usr/local/bin/foundry \
       || echo "foundry-cloud-bridge: install failed; continuing without it"
     ```
   Cloud sessions already have Node and Playwright with Chromium. Nothing else needs installing.

## Using it (for Claude in a cloud session)

```bash
foundry start                       # log in (other commands do this when needed); prints user and world
foundry eval 'GM.info()'            # run JS in the Foundry page; result as JSON
foundry eval 'const b = GM.board(); return b.pieces.map(p => p.cell)'
foundry eval -f script.js           # longer code from a file (or `-` for stdin)
foundry screenshot shot.png         # see the canvas (then Read the PNG)
foundry upload art/*.webp --to worlds/<world>/art   # into Foundry's user data; prints the paths
foundry console 30 --kind error     # recent browser console errors
foundry status | reload | stop
```

- **One page, kept open.** State on the page (e.g. an in-memory event feed) survives between commands.
- **`eval` handles both forms.** It takes an expression or a function body (use `return`). `await` works.
  Results are JSON-safe: Foundry documents become their data, Maps and Sets become objects and arrays, and
  circular references are marked. Keys containing "token" are **not** redacted, unlike the Chrome extension.
- **Sessions that expire are renewed automatically.** If the page lands on the join screen, the next command logs
  in again.
- **The map renders in software** (no GPU), at a few frames per second. GM actions are unaffected: they change
  the world's data, and players' own browsers draw it at full speed. The bridge sets Foundry's performance mode
  (a per-browser setting) to low and uses a 1280×800 view to keep this browser responsive. Wait a moment after a
  move before taking a screenshot.
- **Audio is muted.** It would play inside the cloud machine anyway. Foundry playlists still play for everyone
  else, because playback is per client.
- **What doesn't carry over from local sessions:** anything that needs the owner's own browser or computer,
  such as Spotify signed in as the owner, or files on their disk. Uploads take files that are in the session
  (a repo or a download).
- **Outside a cloud session,** set `FOUNDRY_GATE_TOKEN`. It's sent only to `/claude-login`. Treat it like a
  password.

### When login fails

`foundry start` prints the cause:

| Gate answer | Meaning |
| --- | --- |
| 403 | Token missing or wrong: the network secret isn't saved for this host, or it was rotated |
| 404 | No gate at the login URL: Caddy block or `FOUNDRY_LOGIN_URL` wrong |
| 429 | Gate locked after 5 bad tokens (15 min, or `pm2 restart claude-login`) |
| 503 | No world launched, or no Claude GM entry for the running world in `secrets.json` |
| 502 | Foundry refused the Claude GM password in `secrets.json` |

If the world never finishes loading and `foundry console` shows WebSocket errors, the Foundry host has a network
secret; move it to the login host. If the browser's request doesn't get the token, the bridge falls back to `curl` (same proxy) and hands the session
cookie to the browser.

## Development

```bash
bash test/run.sh     # gate + bridge + CLI against a stand-in Foundry (test/mock-foundry.mjs); no network
```

No dependencies besides Node 20+ and Playwright (preinstalled in cloud sessions).
