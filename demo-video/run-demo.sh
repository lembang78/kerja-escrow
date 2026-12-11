#!/usr/bin/env bash
# KerjaEscrow demo run on Cardano preprod — real transactions, captured logs.
# Secrets stay in off-chain/.env.local; this script never prints them.
set -u
cd "$(dirname "$0")/../off-chain" || exit 1
LOG=../demo-video/logs
FREELANCER=addr_test1qqa7q3r78zs8unuasasuzwmtesm2uqv6fhr7mxmpg2g6sd0t7l0vtrdjyufklpqf9mhnv0yklkzws9k22h3wx579vzzsutktcd
CLIENT=addr_test1qqn9sddcl55qt0898x4970lq5wptewtjjcekzm2atwra7xpqpwnvza7d0ymekf27sr0v5rsl2pq3rpquat35mmp8xezqnqw73n

step () { # name, display-command, args...
  local name="$1" disp="$2"; shift 2
  echo "=== $name $(date -u +%FT%TZ) ===" | tee -a "$LOG/00-summary.log"
  { echo "\$ $disp"; timeout 300 npx tsx src/cli.ts "$@" 2>&1; echo "[exit $?]"; } | tee "$LOG/$name.log"
}
balance () { # label
  local label="$1" key; key=$(grep '^DEMETER_API_KEY=' .env.local | cut -d= -f2)
  for pair in "client $CLIENT" "freelancer $FREELANCER"; do
    set -- $pair
    local lov
    lov=$(curl -s -m 20 "https://${key}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0/addresses/$2" \
      | python3 -c "import sys,json; d=json.load(sys.stdin); print([a['quantity'] for a in d.get('amount',[]) if a['unit']=='lovelace'][0])" 2>/dev/null || echo "?")
    echo "$label $1: $lov lovelace" >> "$LOG/balances.log"
    python3 -c "print(f'  $1 balance: {int(\"$lov\")/1e6:,.6f} tADA')" 2>/dev/null || echo "  $1 balance: $lov"
  done
}

: > "$LOG/00-summary.log"; : > "$LOG/balances.log"
echo "network: $(grep '^CARDANO_NETWORK=' ../.env | cut -d= -f2)" | tee -a "$LOG/00-summary.log"
grep -q '^CARDANO_NETWORK=preprod' ../.env || { echo "ABORT: not preprod"; exit 1; }

echo "--- balances before ---" >> "$LOG/balances.log"; balance before | tee "$LOG/01-balances-before.log"

# Escrow B (refund): 10 ADA, deadline +6 minutes
B_DEADLINE=$(date -u -d '+6 minutes' +%FT%TZ)
step 02-lock-b "lock <freelancer> 10000000 $B_DEADLINE   # Escrow B, refund demo" lock "$FREELANCER" 10000000 "$B_DEADLINE"
cp escrow.json escrow-demo-b.json

# Escrow C (pause): 5 ADA, deadline +1 day, then deliver
C_DEADLINE=$(date -u -d '+1 day' +%FT%TZ)
step 03-lock-c "lock <freelancer> 5000000 $C_DEADLINE   # Escrow C, pause demo" lock "$FREELANCER" 5000000 "$C_DEADLINE"
step 04-deliver-c "deliver   # freelancer signs (Escrow C)" deliver
cp escrow.json escrow-demo-c.json
step 05-status-c "escrow-status   # Escrow C" escrow-status

# Escrow A (main flow): 50 ADA live
A_DEADLINE=$(date -u -d '+1 day' +%FT%TZ)
step 06-lock-a "lock <freelancer> 50000000 $A_DEADLINE   # Escrow A, main flow" lock "$FREELANCER" 50000000 "$A_DEADLINE"
cp escrow.json escrow-demo-a.json
step 07-status-a-locked "escrow-status" escrow-status
step 08-deliver-a "deliver   # freelancer signs" deliver
step 09-status-a-delivered "escrow-status" escrow-status
step 10-claim-a "claim   # client approves" claim
step 11-status-a-closed "escrow-status" escrow-status
echo "--- balances after claim A ---" >> "$LOG/balances.log"; balance after-claim | tee "$LOG/12-balances-after-claim.log"

# Escrow B refund after deadline (retry until chain time passes)
cp escrow-demo-b.json escrow.json
step 13-status-b "escrow-status   # Escrow B, refund escrow" escrow-status
for i in $(seq 1 14); do
  step 14-refund-b "refund   # deadline passed, anyone can submit" refund
  grep -q "Escrow refunded" "$LOG/14-refund-b.log" && break
  echo "refund not open yet, waiting 30s (try $i)" | tee -a "$LOG/00-summary.log"
  sleep 30
done
step 15-status-b-closed "escrow-status" escrow-status

# Pause demo on Escrow C
cp escrow-demo-c.json escrow.json
step 16-pause "pause   # admin emergency pause" pause
step 17-status-c-paused "escrow-status   # Escrow C while paused" escrow-status
step 18-claim-c-paused "claim   # attempt while PAUSED — must be rejected" claim
step 19-unpause "unpause   # back to live" unpause
step 20-status-c-final "escrow-status   # Escrow C final: DELIVERED, pause live" escrow-status

echo "--- balances final ---" >> "$LOG/balances.log"; balance final | tee "$LOG/21-balances-final.log"
echo "DONE $(date -u +%FT%TZ)" | tee -a "$LOG/00-summary.log"
grep -h "^  tx:\|Escrow \|status:\|pause:\|balance:" "$LOG"/*.log | tee -a "$LOG/00-summary.log"
