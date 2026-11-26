# Gate: server setup

The gate runs on the Foundry server next to Foundry. When a request to `/claude-login` carries the right
`Authorization: Bearer <token>`, it logs into Foundry as the Claude GM user of the running world and hands back
that session. Without the token it returns 403.

- **The password** is stored only on the server, in `secrets.json` (mode 600).
- **The token** is stored on the server only as a SHA-256 hash. The real token is a network secret on the
  Claude Code cloud environment; the proxy adds it to requests, and sessions can't read it.
- **To revoke access,** change `tokenSha256` (the file is re-read on every request) or `pm2 stop claude-login`.
- **What the token can do:** log in as the configured user in the running world. It can't reach the
  setup/admin screen or other users.
- **After 5 bad tokens in 15 minutes,** the gate refuses everyone for 15 minutes.

These steps assume the layout from the Foundry wiki's *Always Free Oracle* hosting guide: Ubuntu, Foundry on port
30000 run by pm2, Caddy in front with `/etc/caddy/Caddyfile`. Check with `pm2 ls` and
`cat /etc/caddy/Caddyfile`, and adapt if yours differs. Needs Node 20+ (Foundry 13 already requires it).

## 1. Create the Foundry user (per world)

In the world: **User Management** → add `Claude GM`, role **Gamemaster** (or Assistant GM if that's enough), with
a long random password. To generate one on the server, run `openssl rand -base64 24`. Then get the user's id by
running this in the browser console (F12) while logged in as yourself:

```js
game.users.getName("Claude GM").id
```

The world id is the world's folder name (shown on the setup screen; `game.world.id` in the console).

## 2. Install the gate

```bash
mkdir -p ~/claude-login && cd ~/claude-login
curl -fsSLO https://raw.githubusercontent.com/evanwapowell/foundry-cloud-bridge/main/gate/gate.mjs
```

```bash
curl -fsSLO https://raw.githubusercontent.com/evanwapowell/foundry-cloud-bridge/main/gate/configure.sh
```

Then run the configure script **yourself, in your own terminal**, not through Claude. It asks for the world id
(the running world is offered), the Claude GM user id, and its password (input is hidden). It writes
`secrets.json` (mode 600, token stored only as a hash) and shows a new token once, on your screen. You'll paste the
token into the Claude Code secure form in step 5, and nowhere else.

```bash
bash ~/claude-login/configure.sh
```

- **Another world:** launch it and run the script again. Entries for other worlds are kept.
- **New token:** run `bash ~/claude-login/configure.sh --new-token`. The old token stops working at once.

Start the gate with pm2 so it survives reboots:

```bash
pm2 start ~/claude-login/gate.mjs --name claude-login
pm2 save
```

## 3. Give the gate its own host name and route it in Caddy

**Why a separate host:** a Claude Code cloud environment's proxy intercepts every host that has a network secret,
and intercepted connections can't upgrade to WebSocket, which Foundry's game connection needs. So the token goes
to a login host (e.g. `gm-login.your.domain`) that only serves the gate. Your Foundry host carries no secret and
works normally. The gate sets the session cookie for your Foundry domain and redirects there.

1. **DNS:** add an `A` record for `gm-login.your.domain` pointing to the same IP as `your.domain`, at your domain's
   DNS provider. Check that it resolves with `dig +short gm-login.your.domain`.
2. **Gate:** tell the gate where Foundry is, and restart it with that setting:
   ```bash
   GATE_GAME_URL=https://your.domain pm2 restart claude-login --update-env && pm2 save
   ```
   The log line should now say `login host mode`.
3. **Caddy:** add a site block for the login host. Caddy gets its certificate automatically. Your Foundry block
   stays as it is.
   ```caddy
   gm-login.your.domain {
       handle /claude-login {
           reverse_proxy 127.0.0.1:30001
       }
       respond 404
   }
   ```
   If you added a `/claude-login` route inside your Foundry block earlier, you can leave it; it does no harm.
   Keep `header_up -Authorization` on the Foundry proxy as a precaution.
4. Validate, then reload:
   ```bash
   sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
   ```

## 4. Test it from the server

With a world launched, this should print `302`, a `Location` on your Foundry host, and a `session=` cookie with `Domain=your.domain`:

```bash
curl -si -H "Authorization: Bearer <the token>" https://gm-login.your.domain/claude-login | grep -iE '^HTTP|^location|^set-cookie'
```

Without the header it should print `403`. Watch attempts with `pm2 logs claude-login`.

## 5. Give Claude the token

In a Claude Code cloud session on the right environment, Claude asks for a network secret for the **login host** (not the Foundry host).
Paste the token there, never into chat.

## Updating

```bash
cd ~/claude-login && for f in gate.mjs configure.sh; do curl -fsSLO https://raw.githubusercontent.com/evanwapowell/foundry-cloud-bridge/main/gate/$f; done && pm2 restart claude-login
```

## Errors

| Status | Meaning |
| --- | --- |
| 403 | Token missing or wrong |
| 429 | Locked after bad tokens; wait 15 min or `pm2 restart claude-login` |
| 503 | No world launched, or no entry for the running world in `secrets.json` |
| 502 | Foundry refused the login: wrong `userId` or `password` for that world |
| 500 | `secrets.json` missing or malformed (see `pm2 logs claude-login`) |
