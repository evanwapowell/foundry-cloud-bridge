#!/usr/bin/env bash
# End-to-end test against a stand-in Foundry: gate + bridge + CLI. No network, no real server.
# Usage: bash test/run.sh
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
FOUNDRY="node $ROOT/bin/foundry"
unset FOUNDRY_LOGIN_URL FOUNDRY_GATE_TOKEN   # ignore the cloud environment's settings
export FOUNDRY_URL=http://127.0.0.1:30000
export FOUNDRY_BRIDGE_SOCK=$WORK/bridge.sock FOUNDRY_BRIDGE_LOG=$WORK/bridge.log
TOKEN=test-token-$RANDOM
pass=0; fail=0
check() {  # check <name> <expected substring> <actual>
  if [[ "$3" == *"$2"* ]]; then echo "ok   $1"; pass=$((pass+1)); else echo "FAIL $1: expected '$2' in: $3"; fail=$((fail+1)); fi
}

secrets() {  # secrets <world key>
  cat > "$WORK/secrets.json" <<EOF
{ "tokenSha256": "$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)", "worlds": { "$1": { "userId": "U1", "password": "pw" } } }
EOF
}
secrets testworld
node "$ROOT/test/mock-foundry.mjs" > "$WORK/mock.log" 2>&1 & MOCK=$!
GATE_SECRETS=$WORK/secrets.json node "$ROOT/gate/gate.mjs" > "$WORK/gate.log" 2>&1 & GATE=$!
cleanup() { $FOUNDRY stop >/dev/null 2>&1; kill $MOCK $GATE 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT
for _ in $(seq 50); do curl -s -o /dev/null http://127.0.0.1:30000/api/status && curl -s -o /dev/null http://127.0.0.1:30001/ && break; sleep 0.1; done

# Gate on its own
check "gate: no token -> 403" 403 "$(curl -s -o /dev/null -w '%{http_code}' $FOUNDRY_URL/claude-login)"
check "gate: token -> 302 /game" "302 /game" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H "Authorization: Bearer $TOKEN" $FOUNDRY_URL/claude-login | sed 's#http://127.0.0.1:30000##')"
secrets otherworld
check "gate: world not configured -> 503" 503 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" $FOUNDRY_URL/claude-login)"
secrets '*'
check "gate: '*' entry covers any world" 302 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" $FOUNDRY_URL/claude-login)"

# Bridge without a token fails clearly
check "bridge: no token -> clear error" "token missing or wrong" "$(FOUNDRY_GATE_TOKEN= $FOUNDRY start 2>&1)"

export FOUNDRY_GATE_TOKEN=$TOKEN
check "start: logged in as Claude GM" '"user": "Claude GM"' "$($FOUNDRY start 2>&1)"
check "status: ready" '"state": "ready"' "$($FOUNDRY status 2>&1)"
check "eval: expression" '"cell": "C7"' "$($FOUNDRY eval 'GM.board()' 2>&1)"
check "eval: Map serialised" '"grid": 50' "$($FOUNDRY eval 'GM.board().scene' 2>&1)"
check "eval: 'token' keys kept" '"tokenId": "t1"' "$($FOUNDRY eval 'GM.board()' 2>&1)"
check "eval: body with return + await" '"done"' "$($FOUNDRY eval 'const r = await GM.slow(); return r' 2>&1)"
check "eval: stdin" '"api": "mock"' "$(echo 'GM.info()' | $FOUNDRY eval - 2>&1)"
check "eval: --raw" "done" "$($FOUNDRY eval --raw 'GM.slow()' 2>&1)"
check "eval: circular" '[Circular]' "$($FOUNDRY eval 'GM.circ()' 2>&1)"
out=$($FOUNDRY eval 'GM.boom()' 2>&1); code=$?
check "eval: JS error reported" "JS error: kaboom" "$out"; check "eval: JS error exit 1" 1 "$code"
check "eval: state kept between calls" 7 "$($FOUNDRY eval 'globalThis.x = 7' >/dev/null; $FOUNDRY eval 'globalThis.x' 2>&1)"

printf 'hello art' > "$WORK/art.webp"
check "upload: path returned" "worlds/test/art/art.webp" "$($FOUNDRY upload "$WORK/art.webp" --to worlds/test/art 2>&1)"
check "upload: bytes arrived" '"text":"hello art"' "$(curl -s $FOUNDRY_URL/__uploads)"

shot=$($FOUNDRY screenshot "$WORK/s.png" 2>&1)
check "screenshot: file written" "PNG" "$(file "$shot" 2>&1)"
check "console: captured" "mock game ready" "$($FOUNDRY console 2>&1)"

curl -s $FOUNDRY_URL/__expire >/dev/null
$FOUNDRY eval 'location.reload()' >/dev/null 2>&1; sleep 1
check "session expired -> logs in again" '"api": "mock"' "$($FOUNDRY eval 'GM.info()' 2>&1)"

# Login-host mode: the gate on its own host sets the cookie for the Foundry domain and redirects there
GATE_PORT=30002 GATE_GAME_URL=http://game.test GATE_SECRETS=$WORK/secrets.json node "$ROOT/gate/gate.mjs" > "$WORK/gate2.log" 2>&1 & GATE2=$!
for _ in $(seq 50); do curl -s -o /dev/null http://127.0.0.1:30002/ && break; sleep 0.1; done
hdrs=$(curl -s -D - -o /dev/null -H "Authorization: Bearer $TOKEN" http://127.0.0.1:30002/claude-login)
check "login host: absolute redirect" "Location: http://game.test/game" "$hdrs"
check "login host: cookie for game domain" "Domain=game.test" "$hdrs"
kill $GATE2

for i in 1 2 3 4 5; do curl -s -o /dev/null -H 'Authorization: Bearer wrong' $FOUNDRY_URL/claude-login; done
check "gate: locks after 5 bad tokens" 429 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" $FOUNDRY_URL/claude-login)"

check "stop" '"stopped"' "$($FOUNDRY stop 2>&1)"
echo "--- $pass passed, $fail failed"
[ $fail -eq 0 ]
