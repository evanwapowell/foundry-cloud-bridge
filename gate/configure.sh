#!/usr/bin/env bash
# Writes the gate's secrets.json. Run it YOURSELF, in your own terminal on the Foundry server, not through Claude:
# it asks for the Claude GM password (hidden) and shows the new token once, on your screen only.
#
#   bash ~/claude-login/configure.sh              add/update the running world's entry (makes a token if none)
#   bash ~/claude-login/configure.sh --new-token  also replace the token (the old one stops working at once)
#
# Keeps entries for other worlds. Stores the token only as a SHA-256 hash.
set -euo pipefail
DIR=$(cd "$(dirname "$0")" && pwd)
SECRETS=${GATE_SECRETS:-$DIR/secrets.json}
FOUNDRY=${FOUNDRY_INTERNAL_URL:-http://127.0.0.1:30000}
NEW_TOKEN=0; [ "${1:-}" = "--new-token" ] && NEW_TOKEN=1
umask 077

world=$(curl -fsS "$FOUNDRY/api/status" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(j.active&&j.world||"")}catch{}})' || true)
read -r -p "World id [${world:-none running}]: " input; world=${input:-$world}
[ -n "$world" ] || { echo "No world id."; exit 1; }
echo "Claude GM user id: in the world, as yourself, run in the browser console (F12):  game.users.getName(\"Claude GM\").id"
read -r -p "User id: " userid
[ -n "$userid" ] || { echo "No user id."; exit 1; }
read -r -s -p "Claude GM password (hidden): " password; echo
[ -n "$password" ] || { echo "No password."; exit 1; }

token=""
if [ $NEW_TOKEN = 1 ] || ! grep -q '"tokenSha256"' "$SECRETS" 2>/dev/null; then token=$(openssl rand -hex 32); fi

SECRETS="$SECRETS" WORLD="$world" USERID="$userid" PASSWORD="$password" TOKEN="$token" node -e '
  const fs = require("fs"), crypto = require("crypto");
  const { SECRETS, WORLD, USERID, PASSWORD, TOKEN } = process.env;
  let s = {}; try { s = JSON.parse(fs.readFileSync(SECRETS, "utf8")); } catch {}
  if (TOKEN) s.tokenSha256 = crypto.createHash("sha256").update(TOKEN).digest("hex");
  s.worlds = { ...(s.worlds || {}), [WORLD]: { userId: USERID, password: PASSWORD } };
  fs.writeFileSync(SECRETS, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  console.log(`Saved ${SECRETS}: worlds ${Object.keys(s.worlds).join(", ")}`);
'
unset password

if [ -n "$token" ]; then
  echo
  echo "New gate token (shown once; paste it ONLY into the Claude Code secure form, never into chat):"
  echo
  echo "    $token"
  echo
  echo "Clear the screen afterwards (clear) if others can see it."
else
  echo "Token unchanged."
fi
