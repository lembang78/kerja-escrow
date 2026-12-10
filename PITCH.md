# KerjaEscrow — one-page pitch

> Cardano DevX Hackathon, 10–14 Dec 2026. Team: Roby Rusmana (solo).
> Repo: https://github.com/lembang78/kerja-escrow
> This file is the pitch in Markdown (no PDF tool on the build VM yet —
> export to PDF before the shortlist presentation if one is needed).
> Business Phase note: this pitch is IN the repo, so the Business Phase
> can be skipped — the market, model, and plan are stated here.

## The problem

Indonesian freelancers get paid late, partly, or never. A client abroad
says "send the work first, I pay after" — the freelancer sends it, the
client disappears. Or the client pays upfront and the freelancer
disappears. The platforms that fix this take 10–20% and hold the money
themselves: the freelancer trusts the platform instead of the client, and
pays for it. For a $200 logo or a $500 website, a 20% fee is a week's
groceries. Small freelancers cannot afford a middleman — and they are the
ones who need the trust most.

## The solution

KerjaEscrow is freelance escrow on Cardano with **no middleman and no
fee**. The client locks ADA in a smart contract; the freelancer marks the
work delivered; the client approves and the freelancer claims — in one
transaction, the exact amount. If the work never comes, the money refunds
itself to the client after the deadline. An admin can pause claims in an
emergency, but a pause can never trap funds: the refund path ignores the
pause flag. No account, no custody, no commission — the contract is the
escrow agent.

## How it works (one screen, one minute)

1. **Lock** — client locks 50 ADA + a one-shot beacon token (the escrow's
   unique id) at the escrow script. The beacon's asset name IS the escrow
   id, so no two escrows can ever be confused.
2. **Deliver** — freelancer signs; the locked UTxO continues with
   `delivered = true`. No money moves.
3. **Claim** — client signs approval; the freelancer receives exactly 50
   ADA and the beacon burns, closing the escrow. Blocked while paused.
4. **Refund** — after the deadline, anyone can refund the client exactly
   50 ADA. Works while paused, needs no signature. Funds can never get
   stuck.

Built with cardano-init + ContractsLibrary: one new Aiken validator
(`escrow` + `escrow_token`) composed with the library's Settings protocol
for the pause flag. Frontend: one page, `just frontend`, CIP-30 wallet +
Blockfrost preprod key.

## Why it wins (the five judging criteria)

| Criterion | Proof in this repo |
|---|---|
| Technical execution | One new validator + Settings composition; `just build` green; 46/46 Aiken checks (incl. 3 per-coin extra-token tests); MeshJS builders verified by offline tx-build tests that run the real validators locally. |
| Innovation + real-world applicability | Escrow is a real, unsolved pain for Indonesian freelancers; the payment-tag fix (closing payment carries the escrow id as inline datum) is a genuine eUTXO hardening found by testing, not by reading. |
| Completion | One core flow, end to end: Lock → Deliver → Claim / Refund + Pause. Nothing half-built; the demo runs it live on preprod in 60 seconds. |
| Security | eUTXO checklist enforced on-chain: datum validation on every transition, exact value preservation, `extra_signatories` on privileged moves, one-shot mint, reclaim path on every locked path; 22 adversarial `fail` tests. |
| Correct use of cardano-init + ContractsLibrary | Scaffolded with cardano-init (Aiken + MeshJS + Yaci), Settings used as shipped (propose + apply, pause flag read as a reference input), versions pinned, preprod deployment with script addresses in the README. |

## Business plan (short)

- **Users first:** Indonesian freelancers and the small clients who hire
  them — starting with the communities Roby already lives in (freelance
  groups, local dev chats). No sign-up: a wallet address is the account.
- **Money:** no fee on escrow v1 (trust is the product). Later, optional
  paid extras only: milestone splits, dispute arbitration by a chosen
  third party, and a small fee on fiat on/off-ramp partners — never a cut
  of the escrowed amount.
- **Moat:** the contract, not the company. Anyone can verify the escrow
  on-chain; the brand is "the escrow that cannot trap your money".
- **Next 90 days:** preprod → mainnet audit-readiness review, milestone
  escrows (partial delivery), Bahasa Indonesia UI, 10 real freelance jobs
  escrowed end to end with public tx links as proof.
