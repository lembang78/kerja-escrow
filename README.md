# KerjaEscrow

Freelance escrow on Cardano. A client locks ADA, the freelancer marks the
work delivered, the client approves and the freelancer claims — or the money
refunds itself to the client when the deadline passes. A Settings pause can
freeze claims, but never traps funds: refund still works while paused.

Built for the **Cardano DevX Hackathon** (alwaystrue / IOG, 10–14 Dec 2026,
$20,000 pool). One core flow, end to end: one new Aiken validator composed
with the ContractsLibrary Settings protocol — no middleman, no fee, no trust.

```
Locked --(Deliver, freelancer signs)--> Delivered
Delivered --(Claim, client signs, not paused)--> Closed (funds to freelancer)
Locked/Delivered --(Refund, after deadline, anyone)--> Closed (funds to client)
Any state --(Pause via Settings)--> claims blocked, refund still allowed
```

One escrow = one UTxO locked at the `escrow` script address, carrying exactly
`amount` lovelace + exactly one beacon token minted by the one-shot
`escrow_token` policy. The beacon's asset name IS the escrow id, so no two
escrows can be confused. The closing payment (Claim/Refund) carries the
escrow id as its inline datum — the payment tag — which binds the payment to
that one escrow and keeps the submitter's change output from being mistaken
for the payment. Full spec: [`spec/escrow.md`](spec/escrow.md).

**Demo video (1:56, live preprod flow):** https://youtu.be/8f0BXI2Oq9k ·
**Pitch:** [`PITCH.pdf`](PITCH.pdf) · **Deployment record:** [`DEPLOYMENT.md`](DEPLOYMENT.md)

## Team

- **Roby Rusmana** (solo) — [@robyrusmana](https://github.com/lembang78) / `lembang78`

## Quick start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Frontend (one command)

```bash
just frontend    # serves the dApp at http://localhost:3000/
```

One screen, 5-second rule: big escrow status + amount + deadline countdown,
the four actions (Create escrow / Mark delivered / Approve & claim / Refund),
and the pause badge. Connect a CIP-30 wallet (Eternl / Lace / Nami) and save
a **Demeter API key** in the page — the key is stored only in your browser's
localStorage, never shipped with the page. Get one free (no card) at
[console.demeter.run](https://console.demeter.run): create a project, add a
Blockfrost port on **cardano-preprod**, copy its API key. (Hosted Blockfrost
signups closed 1 Dec 2026; a legacy Blockfrost `preprod…` project ID still
works as a fallback.) See [`frontend/`](frontend/),
[`frontend/.env.example`](frontend/.env.example) and
[`off-chain/.env.example`](off-chain/.env.example).

```bash
# .env.example (copy to off-chain/.env.local for the CLI)
DEMETER_API_KEY=         # Demeter Blockfrost port key (cardano-preprod)
BLOCKFROST_PROJECT_ID=   # legacy fallback only, if you already have one
MNEMONIC=                # throwaway test wallet — never a real seed
FREELANCER_MNEMONIC=     # second throwaway wallet for the Deliver step
```

## Escrow flow (CLI)

```bash
just -f off-chain/Justfile settings-init          # launch Settings (unpaused); saves settings.json
just -f off-chain/Justfile lock <freelancerAddr> <lovelace> <deadlineMs|ISO>
just -f off-chain/Justfile escrow-status          # LOCKED / DELIVERED / CLOSED + pause flag
just -f off-chain/Justfile deliver                # freelancer wallet signs
just -f off-chain/Justfile claim                  # client wallet signs; fails while paused
just -f off-chain/Justfile refund                 # anyone; refuses before the deadline; works while paused
just -f off-chain/Justfile pause                  # propose + apply pause_protocol = true
just -f off-chain/Justfile unpause
```

`lock` saves the escrow record to `off-chain/escrow.json` (public chain data:
seed UTxO, key hashes, addresses, lock tx hash). Deliver/Claim/Refund read it
back — they need the seed UTxO to re-derive the mint policy. The deadline
accepts POSIX ms or an ISO date (`2026-12-13T10:00:00Z`).

## ContractsLibrary (beta) — what is used and how

- **Settings** (`@contracts-library/meshjs` 0.2.0 off-chain,
  `contracts-library-aiken` 0.1.0 on-chain): one Settings instance gates
  Claim. Its `pause_protocol` flag is read by the escrow validator from the
  Settings UTxO (reference input). Pause is a two-step propose + apply flow
  with an apply delay (`just pause` / `just unpause`). The gift-card example
  that ships with the scaffold uses the same instance.
- **Gift card** (generated example, kept): the one-shot mint + redeem flow
  the escrow's beacon pattern is modelled on. It is not part of the escrow
  demo.
- The Settings validator ships precompiled in `@contracts-library/meshjs` —
  it is NOT in `blueprint/plutus.json`. Versions are pinned in
  `on-chain/aiken.toml` and `off-chain/package.json`; bump them together.

## Script addresses + policy IDs (preprod)

> **Deployed and proven live on preprod, 11 Dec 2026.** Full record with
> every transaction hash: [`DEPLOYMENT.md`](DEPLOYMENT.md). The escrow
> spend validator and beacon mint policy are parameterised by a seed UTxO,
> so each escrow gets its own script address and policy ID; the two
> proven escrows are listed below.

| Item | Address / policy ID |
|------|---------------------|
| Settings instance address | `addr_test1wp020ym6vezh7p4d8l4f5vrwy2ztap7xldfuy904fjffvmga6r73j` |
| Settings NFT policy | `5ea7937a66457f06ad3fea9a306e2284be87c6fb53c215f54c92966d73657474696e6773` |
| Escrow A (50 ADA, Lock→Deliver→Claim) script address | `addr_test1wzrx0gaxzu9xp0c25pa93fn7jj42vznmhlxpnqzfxw4aptg4nfnvv` |
| Escrow A beacon policy | `c07254dc2d05efbafca56b92cc95676e85f2a38b0724b6b417de33d6` |
| Escrow B (5 ADA, Lock→Refund) script address | `addr_test1wptfe0k0tngpwu55wf2d2g8gqh8vshy5hc77px366e2ttyswjnk7p` |
| Escrow B beacon policy | `fcba200870d99293c75820e9dc8ce3292f35dd27bd99a23e7a4be4c0` |
| Gift-card redeem validator / mint policy | Not deployed on preprod — scaffold example, not part of the escrow demo |

Proven live: Settings launch (unpaused), Lock 50 ADA → Deliver → Claim
(freelancer +50.000 tADA exactly), Lock 5 ADA → deadline → Refund, and
pause → unpause (final state unpaused). Transaction hashes and explorer
links are in [`DEPLOYMENT.md`](DEPLOYMENT.md).

To run it yourself (Demeter API key for a Blockfrost port on
cardano-preprod — free at [console.demeter.run](https://console.demeter.run);
the port's network must match `CARDANO_NETWORK=preprod` in `.env`):

```bash
cp off-chain/.env.example off-chain/.env.local   # fill in DEMETER_API_KEY + MNEMONIC
just -f off-chain/Justfile settings-init          # writes off-chain/settings.json
just -f off-chain/Justfile lock <freelancerAddr> 50000000 2026-12-20T10:00:00Z
just -f off-chain/Justfile deliver
just -f off-chain/Justfile claim
```

## Architecture

```
kerja-escrow/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken — escrow + escrow_token validators
├── off-chain/                  # MeshJS — gift-card + escrow builders, CLI, tests
├── frontend/                   # Single-page dApp (just frontend)
├── devnet/                     # Yaci DevKit — local throwaway chain
├── blueprint/                  # CIP-57 Plutus blueprint (plutus.json lands here after on-chain build)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

Validators (`on-chain/validators/escrow.ak`, 46 Aiken checks, all passing):
`escrow_token` one-shot mint/burn policy + `escrow` spend validator
(Deliver / Claim / Refund), reading the Settings pause flag. The closing
payment carries the escrow id as its inline datum (payment tag): it binds the
payment to one escrow and lets a client-submitted refund pass despite the
change output sharing the client's address. See `spec/escrow.md` and the
Day 3 commit (`8707362`) in the git history.

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission
logic written in TypeScript (`src/escrow.ts`: `EscrowContract` —
Lock / Deliver / Claim / Refund; `src/contract.ts`: gift card;
`src/settings.ts`: Settings). All builders return unsigned transactions;
nothing submits without the caller signing.

```bash
just build-off-chain
just test-off-chain
```

Off-chain tests (vitest): 23 passed, 1 skipped (integration, needs a devnet).
The escrow tests build real unsigned transactions against a mock provider and
run them through Mesh's local evaluator, which executes the actual Aiken
validators — offline tx-build tests, NOT end-to-end. See the header of
`off-chain/src/escrow.test.ts`.

## contracts-library (beta) — gift card

The gift card is gated by a **Settings** instance from IOG's
[contracts-library](https://github.com/input-output-hk/contracts-library):
while its `pause_protocol` flag is `true`, no gift card can be redeemed. The
Settings validator ships precompiled in `@contracts-library/meshjs`, so it
isn't in `blueprint/plutus.json`. Drive it from the off-chain component,
launching Settings before creating any gift card:

```bash
just -f off-chain/Justfile settings-init          # launch Settings (unpaused); saves settings.json
just -f off-chain/Justfile create <name> <lovelace>
just -f off-chain/Justfile pause                  # redeeming now fails
just -f off-chain/Justfile unpause
just -f off-chain/Justfile redeem <create-tx-hash>
```

The library is pre-release and not audited: its behavior and script hashes may
change between v0.x versions.

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit.
`just test-integration` spins it up, runs an integration smoke test, and tears
it down; `just -f devnet/Justfile dev` starts a persistent devnet that
off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

**Known limitation (this VM):** the local devnet does not come up here —
yaci-cli ignores the egress proxy when downloading its components, and its
port check reports free ports as busy (see the Day 1 and Day 3 build logs in
the git history). The devnet leg of `just test`
therefore skips; end-to-end moves to preprod once the provider key exists.

## Network

The active network is controlled by a single variable — `CARDANO_NETWORK` in
[`.env`](.env) — which every component reads at runtime. This project targets
**preprod** (the hackathon rules require validators deployed to preprod):

```bash
CARDANO_NETWORK=preprod
```

To target a different network, edit that one line to `preview`, `preprod`, or
`mainnet` and re-run your component's `just` task. Public networks also
require a provider API key — set `DEMETER_API_KEY` in
`off-chain/.env.local` (see `off-chain/.env.example`), for a Demeter
Blockfrost port on the same network.

## Development

`build`, `test`, and `clean` run from the top level. Some components also
expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not
every component has one (it's optional), so check with
`just -f <dir>/Justfile --list` and run it directly, e.g.
`just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection
details into `.env` and the off-chain component connects to it automatically;
with no local devnet it falls back to a public provider (Demeter's
Blockfrost port). You never wire this by hand — it follows the presence of
`INDEXER_URL` in `.env`.

## Build logs

Day-by-day build logs (what was built, exact test results, what is still
blocked) live in the git history — one commit per day:

- Day 1 scaffold: `5b5fad7` (+ config commits `8e40fd9`, `7bcce2b`)
- Day 2 validators: `4d1e32d` (escrow spec + Aiken validator, 30/30 tests)
- Day 3 builders + frontend: `8707362` (MeshJS builders + CLI + frontend,
  payment-tag validator fix, 43/43 tests)
- Day 4 polish + demo prep: this commit (see `DEMO.md`, `PITCH.md`,
  `INTERVIEW.md`)
