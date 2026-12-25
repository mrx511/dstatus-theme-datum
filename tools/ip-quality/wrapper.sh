#!/bin/sh
# ip-quality daily collector: run patched ip.sh (-4, and -6 if v6 egress), sanitize, POST to panel.
set -u
DIR=${IPQ_DIR:-/opt/ip-quality}
LOG="$DIR/wrapper.log"
NODE=$(cat "$DIR/node-name" 2>/dev/null)
TOKEN=$(cat "$DIR/token" 2>/dev/null)
URL=${IPQ_URL:-https://你的面板域名/ipq/report}
ts() { date '+%Y-%m-%dT%H:%M:%S%z'; }
log() { echo "$(ts) $*" >>"$LOG"; }
[ -n "$NODE" ] && [ -n "$TOKEN" ] || { log "missing node-name/token"; exit 1; }
# single-instance lock (mkdir is atomic; stale after 30min cleared)
if ! mkdir "$DIR/.lock" 2>/dev/null; then
  if [ -n "$(find "$DIR/.lock" -maxdepth 0 -mmin +30 2>/dev/null)" ]; then rmdir "$DIR/.lock" 2>/dev/null; mkdir "$DIR/.lock" 2>/dev/null || { log "locked"; exit 0; }
  else log "already running, skip"; exit 0; fi
fi
trap 'rmdir "$DIR/.lock" 2>/dev/null' EXIT INT TERM
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"; rmdir "$DIR/.lock" 2>/dev/null' EXIT INT TERM

sanitize() { # stdin json -> stdout sanitized or empty
  jq -c '
    def clean: walk(if type == "object"
      then with_entries(select(.key | test("^(ip|lat|lon|latitude|longitude|coordinates?|coord|mapUrl)$"; "i") | not))
      else . end);
    clean | if .head then .head |= del(.imageUrl) else . end
  ' 2>/dev/null
}
run_stack() { # $1 = 4|6 ; echoes sanitized json or "null"
  out="$TMP/v$1.json"; err="$TMP/v$1.err"
  if timeout 280 bash "$DIR/ip.sh" "-$1" -I -j -n >"$out" 2>"$err"; then
    s=$(sanitize <"$out")
    if [ -n "$s" ] && printf '%s' "$s" | jq -e '.head and .types and .factors' >/dev/null 2>&1; then
      printf '%s' "$s"; return 0
    fi
    log "v$1 invalid json: $(tail -c 300 "$err" | tr '\n' ' ')"
  else
    log "v$1 ip.sh exit=$? : $(tail -c 300 "$err" | tr '\n' ' ')"
  fi
  printf 'null'
}
V4=$(run_stack 4)
V6=null
# probe IPv6 egress first; no v6 -> ipv6 stays null (not an error)
if curl -6 -fsS --max-time 6 https://ipv6.icanhazip.com 2>/dev/null | grep -q ':' || \
   curl -6 -fsS --max-time 6 https://api6.ipify.org 2>/dev/null | grep -q ':'; then
  V6=$(run_stack 6)
else
  log "no ipv6 egress"
fi
if [ "$V4" = "null" ] && [ "$V6" = "null" ]; then log "both stacks failed, not posting"; exit 1; fi
NOW=$(date +%s)
jq -cn --arg node "$NODE" --argjson checkedAt "$NOW" --argjson ipv4 "$V4" --argjson ipv6 "$V6" \
  '{node:$node, checkedAt:$checkedAt, ipv4:$ipv4, ipv6:$ipv6}' >"$TMP/payload.json" || { log "payload build failed"; exit 1; }
code=$(curl -sS --max-time 30 -o "$TMP/resp" -w '%{http_code}' -X POST "$URL" \
  -H 'Content-Type: application/json' -H "X-IPQ-Token: $TOKEN" --data-binary @"$TMP/payload.json" 2>>"$LOG") || code=000
log "post http=$code v4=$([ "$V4" = null ] && echo null || echo ok) v6=$([ "$V6" = null ] && echo null || echo ok) resp=$(head -c 200 "$TMP/resp" 2>/dev/null | tr '\n' ' ')"
# keep log bounded
tail -n 200 "$LOG" >"$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"
[ "$code" = "200" ]
