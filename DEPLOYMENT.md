# KerjaEscrow — preprod deployment record

Deployed and proven live on **Cardano preprod** on 11 Dec 2026
(≈16:04–16:24 WIB) via the repo CLI and a Demeter Blockfrost preprod
port. Every transaction below is on
[preprod.cardanoscan.io](https://preprod.cardanoscan.io). No secrets in
this file: the Demeter key and wallet mnemonics live only in the
gitignored `off-chain/.env.local`.

## Wallets (throwaway test wallets)

| Role | Address |
|------|---------|
| Client (Settings owner, pays/signs Lock + Claim) | `addr_test1qqn9sddcl55qt0898x4970lq5wptewtjjcekzm2atwra7xpqpwnvza7d0ymekf27sr0v5rsl2pq3rpquat35mmp8xezqnqw73n` |
| Freelancer (signs Deliver, receives Claim) | `addr_test1qqa7q3r78zs8unuasasuzwmtesm2uqv6fhr7mxmpg2g6sd0t7l0vtrdjyufklpqf9mhnv0yklkzws9k22h3wx579vzzsutktcd` |

Funding: client 1,000 tADA
([tx](https://preprod.cardanoscan.io/transaction/98e6ffd1ece503a80773ac975515c17dfcf27808c88092453d80571ecf3b7564)),
freelancer 10,000 tADA from the official preprod faucet.

## Settings instance (ContractsLibrary, pause gate)

- Launch tx: [`a701193eafb741ad7723c111d27707cabe0b558341266a42294e9a6f515439ff`](https://preprod.cardanoscan.io/transaction/a701193eafb741ad7723c111d27707cabe0b558341266a42294e9a6f515439ff)
  (`pause_protocol = false`, apply delay 0)
- Settings address: `addr_test1wp020ym6vezh7p4d8l4f5vrwy2ztap7xldfuy904fjffvmga6r73j`
- Settings NFT policy: `5ea7937a66457f06ad3fea9a306e2284be87c6fb53c215f54c92966d73657474696e6773`
  (asset name `settings`)
- Record: `off-chain/settings.json` (seed UTxO + auth key hash
  `265835b8fd2805bce539aa5f3fe0a382bcb9729633616d5d5b87df18` = client key)

## Escrow A — Lock → Deliver → Claim (50 ADA)

The escrow spend validator and beacon mint policy are parameterised by a
seed UTxO, so each escrow has its own script address and policy ID.

- Escrow id: `a701193eafb741ad7723c111d27707cabe0b558341266a42294e9a6f515439ff`
- Script address: `addr_test1wzrx0gaxzu9xp0c25pa93fn7jj42vznmhlxpnqzfxw4aptg4nfnvv`
  (script hash `8667a3a6170a60bf0aa07a58a67e94aaa60a7bbfcc19804933abd0ad`)
- Beacon policy: `c07254dc2d05efbafca56b92cc95676e85f2a38b0724b6b417de33d6`
- Amount 50 ADA, deadline 2026-12-20T10:00:00Z
- Lock: [`2a15aa82afb1afee95e5bfaa7c4299bef41619590ceb45f67748f8708588a774`](https://preprod.cardanoscan.io/transaction/2a15aa82afb1afee95e5bfaa7c4299bef41619590ceb45f67748f8708588a774) → status LOCKED
- Deliver (freelancer signs): [`eed946f26880cad33264b764b58f31c24b3357b1832d2109b9b3062b49336f2a`](https://preprod.cardanoscan.io/transaction/eed946f26880cad33264b764b58f31c24b3357b1832d2109b9b3062b49336f2a) → status DELIVERED
- Claim (client approves): [`1b09948e8ca5915a2ae6472e0d0dd673eed0e16f9c960da1498e929a38653dc0`](https://preprod.cardanoscan.io/transaction/1b09948e8ca5915a2ae6472e0d0dd673eed0e16f9c960da1498e929a38653dc0) → status CLOSED
- Freelancer balance 8,999.499366 → 9,049.499366 tADA (**+50.000 exactly**);
  client paid the claim fee (~0.36 tADA).
- Record preserved in `off-chain/escrow-a.json`.

Bug found and fixed during this run: the CLI preferred the Lock tx's
output UTxO (datum `delivered=false`, already spent by Deliver) over the
live script UTxO, so Claim refused a delivered escrow. `findLockedEscrowUtxo`
in `off-chain/src/cli.ts` now scans the script address for the current UTxO.

## Escrow B — Lock → deadline → Refund (5 ADA)

- Escrow id: `1b09948e8ca5915a2ae6472e0d0dd673eed0e16f9c960da1498e929a38653dc0`
- Script address: `addr_test1wptfe0k0tngpwu55wf2d2g8gqh8vshy5hc77px366e2ttyswjnk7p`
  (script hash `569cbecf5cd01772947254d520e805cec85c94be3de09a3ad654b592`)
- Beacon policy: `fcba200870d99293c75820e9dc8ce3292f35dd27bd99a23e7a4be4c0`
- Amount 5 ADA, deadline 2026-12-11T09:11:29Z
- Lock: [`38d754e0bc3b096dd804e7ecf04fb409ead3abf93e5c472593ce15d5eb740d37`](https://preprod.cardanoscan.io/transaction/38d754e0bc3b096dd804e7ecf04fb409ead3abf93e5c472593ce15d5eb740d37) → status LOCKED
- Early refund attempts were correctly refused by the CLI until chain time
  passed the deadline (preprod block time lagged wall clock by ~3 minutes).
- Refund: [`d6f8a67c1a91c6c5435eb7a05b99ea99563f3275fba89f14a1b3afb38a8bdf3a`](https://preprod.cardanoscan.io/transaction/d6f8a67c1a91c6c5435eb7a05b99ea99563f3275fba89f14a1b3afb38a8bdf3a) → status CLOSED, 5 ADA back to the client (minus fees).
- Record preserved in `off-chain/escrow-b.json` (also the current
  `off-chain/escrow.json`).

## Pause / unpause proof

- Pause propose: [`558e2145f48b51682480bfae39fc65489e4d9cdc2a1c11d4e403b1351883ec35`](https://preprod.cardanoscan.io/transaction/558e2145f48b51682480bfae39fc65489e4d9cdc2a1c11d4e403b1351883ec35)
- Pause apply: [`2d7ae1e4f5666e9d00999d20314ea03a8559607c8fadd9a557192b05ef62d4bd`](https://preprod.cardanoscan.io/transaction/2d7ae1e4f5666e9d00999d20314ea03a8559607c8fadd9a557192b05ef62d4bd)
  → `escrow-status` showed **PAUSED — claims blocked, refunds still work**
- Unpause propose: [`38f1c7ba69209a3719cabe47f9de6416f6fce8c510212276e4e8d3f60160c0d4`](https://preprod.cardanoscan.io/transaction/38f1c7ba69209a3719cabe47f9de6416f6fce8c510212276e4e8d3f60160c0d4)
- Unpause apply: [`72384778c275ba1d1123b6e93c81c32084b405e4ce4011ba5478023f5c01c2ae`](https://preprod.cardanoscan.io/transaction/72384778c275ba1d1123b6e93c81c32084b405e4ce4011ba5478023f5c01c2ae)
  → final state **pause: live** (unpaused), as required.

## Final balances (after all of the above)

- Client: 945.811660 tADA
- Freelancer: 9,049.499366 tADA

## Commands used

`just` was not installed on the build VM, so the equivalent component
commands were run directly (same recipes as the Justfiles):

```bash
cd on-chain && aiken build && cp -f plutus.json ../blueprint/plutus.json
cd ../off-chain && npm run build && npm run test   # 23 passed, 1 skipped
npx tsx src/cli.ts settings-init 0
npx tsx src/cli.ts lock <freelancerAddr> 50000000 2026-12-20T10:00:00Z
npx tsx src/cli.ts escrow-status   # LOCKED
npx tsx src/cli.ts deliver
npx tsx src/cli.ts escrow-status   # DELIVERED
npx tsx src/cli.ts claim
npx tsx src/cli.ts escrow-status   # CLOSED
npx tsx src/cli.ts lock <freelancerAddr> 5000000 <deadline ~4 min out>
npx tsx src/cli.ts refund          # after deadline + chain-time lag
npx tsx src/cli.ts pause
npx tsx src/cli.ts unpause         # final state unpaused
```

With `just` installed these are `just build`,
`just -f off-chain/Justfile settings-init`, `... lock`, `... deliver`,
`... claim`, `... refund`, `... pause`, `... unpause`.

## Demo video run (11 Dec 2026, ~17:01–17:16 WIB)

Fresh escrows created for `demo-video/kerjaescrow-demo.mp4` (real CLI flow
on preprod, captured logs in `demo-video/logs/`; records
`off-chain/escrow-demo-{a,b,c}.json`):

- Escrow B (refund, 10 ADA, deadline 2026-12-11T10:07:01Z):
  Lock [`5679ed477b6c6798b88fff82711002c50c958964c198168b1994655fe3f6e7b1`](https://preprod.cardanoscan.io/transaction/5679ed477b6c6798b88fff82711002c50c958964c198168b1994655fe3f6e7b1)
  → Refund [`698502906e7c051855ece2ac45d2b7ae4e87299991ab58507ff0cd1e92619305`](https://preprod.cardanoscan.io/transaction/698502906e7c051855ece2ac45d2b7ae4e87299991ab58507ff0cd1e92619305)
  → CLOSED, 10 ADA back to client.
- Escrow C (pause, 5 ADA, deadline 2026-12-12T10:01:50Z):
  Lock [`2694ca4abb24e601808d1c159f51e17d2164ad88000c7262c443c829b14a7fa2`](https://preprod.cardanoscan.io/transaction/2694ca4abb24e601808d1c159f51e17d2164ad88000c7262c443c829b14a7fa2)
  → Deliver [`21c9688141ee410fa4de9233287e098c817b4f48e633eb573f1c9995da7c6e54`](https://preprod.cardanoscan.io/transaction/21c9688141ee410fa4de9233287e098c817b4f48e633eb573f1c9995da7c6e54)
  → claim while PAUSED rejected by script evaluation (no tx submitted)
  → left DELIVERED, claimable, pause live.
- Escrow A (main flow, 50 ADA, deadline 2026-12-12T10:02:32Z):
  Lock [`64609ffeb0529715c92b345025ebfd85d2afd6656aa79f43b3c8a12e1cd4e8f5`](https://preprod.cardanoscan.io/transaction/64609ffeb0529715c92b345025ebfd85d2afd6656aa79f43b3c8a12e1cd4e8f5)
  → Deliver [`6ef9420634de901e93b223c90fc4ea195f627ab7b0653e7f252238b4ee5a92b9`](https://preprod.cardanoscan.io/transaction/6ef9420634de901e93b223c90fc4ea195f627ab7b0653e7f252238b4ee5a92b9)
  → Claim [`a235cd309d9f4b6fc4a5356b654e8645bf021ef09b781ea99c5509ab48b97b9c`](https://preprod.cardanoscan.io/transaction/a235cd309d9f4b6fc4a5356b654e8645bf021ef09b781ea99c5509ab48b97b9c)
  → CLOSED, 50 ADA to freelancer.
- Pause propose [`0c5ec1af4b0dbe0a1fc4ae47405b3e24f7f4100a90ed07f0ec3ee8c5166cbc54`](https://preprod.cardanoscan.io/transaction/0c5ec1af4b0dbe0a1fc4ae47405b3e24f7f4100a90ed07f0ec3ee8c5166cbc54),
  apply [`52554fa7ebba983c1037c9a1a3f0566cdd9f9fa3cc61cc5abda7c173a4784ce2`](https://preprod.cardanoscan.io/transaction/52554fa7ebba983c1037c9a1a3f0566cdd9f9fa3cc61cc5abda7c173a4784ce2);
  unpause propose [`701ada65d86e8a01ba15ddd6e922b1c1fc9d2bfab5134360bdf9d5e0e4b1e8c5`](https://preprod.cardanoscan.io/transaction/701ada65d86e8a01ba15ddd6e922b1c1fc9d2bfab5134360bdf9d5e0e4b1e8c5),
  apply [`fa5c60dee9ff8ae63a7cf797d333916abff897e92cd2d9ade49f1be5beb1c7aa`](https://preprod.cardanoscan.io/transaction/fa5c60dee9ff8ae63a7cf797d333916abff897e92cd2d9ade49f1be5beb1c7aa)
  → final state pause: live (unpaused).
- Balances after demo run: client 888.220974 tADA (5 ADA still locked in
  Escrow C), freelancer 9,098.834673 tADA.
