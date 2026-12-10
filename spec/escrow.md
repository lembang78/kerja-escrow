# KerjaEscrow protocol

> Escrow for freelance work on Cardano. Client locks ADA, freelancer marks
> delivery, client approves and the freelancer claims — or the money refunds
> to the client when the deadline passes. A Settings pause can freeze claims
> but never traps funds: refund still works while paused.
>
> Written Fri 11 Dec 2026 (Day 2) BEFORE the validator implementation, per
> the project spec rule. Source of intent: the KerjaEscrow prep spec written
> 8 Dec 2026 (idea, rubric mapping, state machine, invariants).

## Overview

One escrow = one UTxO locked at the `escrow` script address, carrying exactly
`amount` lovelace plus exactly one **beacon token** minted by the one-shot
`escrow_token` policy. The beacon's asset name IS the escrow id, so each
escrow has its own policy instance and no two escrows can be confused
(double-satisfaction guard). The UTxO's inline datum is the whole state.

```
Locked --(Deliver, freelancer signs)--> Delivered
Delivered --(Claim, client signs, not paused)--> Closed (funds to freelancer)
Locked --(Refund, after deadline, anyone)--> Closed (funds to client)
Delivered --(Refund, after deadline, anyone)--> Closed (funds to client)
Any state --(Pause via Settings)--> claims blocked, refund still allowed
```

## Actors

| Actor      | Role                                                                 |
|------------|----------------------------------------------------------------------|
| Client     | Locks ADA, approves delivery (signs Claim), gets refund on timeout. |
| Freelancer | Marks delivered (signs Deliver), claims after approval.             |
| Admin      | Owns the Settings instance: proposes/applies `pause_protocol` only. Cannot move funds, cannot change any escrow datum. |

## Assets

- **Lovelace**: the escrowed payment, `amount` (> 0), locked at the `escrow`
  script address.
- **Beacon token**: exactly `+1` under `escrow_token(token_name, utxo_ref)`,
  where `token_name == escrow_id`. Minted once at Lock (one-shot: the seed
  UTxO `utxo_ref` must be spent, and a UTxO can be spent only once), locked
  together with the lovelace, burned (`-1`) at Claim and at Refund. Burning
  it closes the escrow: a second Claim/Refund of the same escrow is
  impossible because the token no longer exists and the UTxO is spent.
- **Settings NFT**: identifies the contracts-library Settings instance that
  gates Claim. Fixed by validator parameters, never by datum or redeemer.

## Validators

### `escrow_token` (minting policy)

Parameters:

- `token_name: ByteArray`: the asset name of the beacon token (= escrow id).
- `utxo_ref: OutputReference`: the seed UTxO, which must be spent when minting.

Redeemer: `Action = Mint | Burn` (constructor 0 / 1).

Rules. In both cases, exactly one asset of this policy is minted or burned
in the transaction.

| Redeemer | Must hold                                                                      |
|----------|--------------------------------------------------------------------------------|
| `Mint`   | `utxo_ref` is among the inputs, and exactly `+1` of `token_name` is minted.   |
| `Burn`   | Exactly `-1` of `token_name` is burned.                                       |

### `escrow` (spending validator)

Parameters:

- `escrow_policy: PolicyId`: the `escrow_token` policy id for this escrow.
- `settings_policy: PolicyId`: the policy id of the settings NFT.
- `settings_token_name: AssetName`: the asset name of the settings NFT.

Datum (`EscrowDatum`, inline on the locked UTxO):

| Field        | Type              | Meaning                                                      |
|--------------|-------------------|--------------------------------------------------------------|
| `client`     | `VerificationKeyHash` | client PKH — approves Claim, receives Refund.            |
| `freelancer` | `VerificationKeyHash` | freelancer PKH — marks Deliver, receives Claim.        |
| `amount`     | `Int` (lovelace)  | escrowed payment, must be > 0.                              |
| `deadline`   | `Int` (POSIXTime, ms) | refund opens strictly after this time.               |
| `delivered`  | `Bool`            | `False` at Lock, `True` after Deliver.                      |
| `escrow_id`  | `ByteArray`       | unique id = beacon token asset name under `escrow_policy`.  |

Redeemer: `EscrowAction = Deliver | Claim | Refund` (constructor 0 / 1 / 2).

Common checks (all redeemers — fail closed if any is missing):

- The validator's own input is resolved from the `Spend` purpose output
  reference, and its datum is an inline `EscrowDatum`.
- `amount > 0`.
- The own input carries **exactly** `amount` lovelace **and** exactly `1`
  beacon token (`escrow_policy`, asset name `escrow_id`) **and nothing
  else** — a per-coin exact-value check (`value == from_lovelace(amount) +
  beacon`), not a lovelace total. (Day 4: the original two-part check —
  lovelace == amount, beacon == 1 — let extra tokens sit in the escrow
  UTxO, and the closing payment check only verifies lovelace, so whoever
  submitted the closing tx could sweep those tokens as change. Exact
  equality closes that; three new `fail_*_with_extra_token_in_locked_value`
  tests prove it for Deliver, Claim, and Refund.) This is the
  value-preservation anchor: the locked value is exactly what the datum says.
- `extra_signatories` is checked per redeemer below — a redeemer alone never
  authorises a privileged transition.

| Redeemer | Must hold |
|----------|-----------|
| `Deliver` | `delivered == False`. `freelancer` is in `extra_signatories`. Exactly one continuation output exists at the same script address, with the same value, and an inline datum equal to the old datum except `delivered == True` (all other fields — client, freelancer, amount, deadline, escrow_id — unchanged). No mint/burn under `escrow_policy`. Pause is NOT consulted: marking delivery moves no funds. |
| `Claim` | `delivered == True`. `client` is in `extra_signatories` (approval). The Settings UTxO (reference input, settings NFT) reads `pause_protocol == False` — missing Settings reference input fails the transaction. Exactly `-1` of the beacon token is burned under `escrow_policy` (and nothing else under that policy). Exactly one output pays the freelancer (`payment_credential == VerificationKey(freelancer)`) exactly `amount` lovelace **and carries the escrow id as its inline datum** (the payment tag — see below). No output pays back to the escrow script address (the escrow closes). |
| `Refund` | The transaction validity range is entirely after `deadline` (`interval.is_entirely_after(validity_range, deadline)` — strictly after; a transaction valid exactly at the deadline is rejected, funds stay refundable one millisecond later). Anyone may submit it — no signature required. Exactly `-1` of the beacon token is burned under `escrow_policy`. Exactly one output pays the client (`payment_credential == VerificationKey(client)`) exactly `amount` lovelace **and carries the escrow id as its inline datum** (the payment tag — see below). No output pays back to the escrow script address. The Settings pause is NOT consulted and no Settings reference input is required — refund works while paused. |

### The payment tag (added Day 3, 12 Dec 2026)

The closing payment output (Claim to the freelancer, Refund to the client)
carries the escrow id as its inline datum. Two things a plain "one output
to the payee" check gets wrong, both proven by the Day 3 offline MeshJS
build tests (local script evaluation of real built transactions):

1. **Change.** The submitter's wallet returns change to the submitter. When
   the submitter IS the payee — the client submitting their own refund, or
   the freelancer submitting their own claim — the change output shares the
   payee's payment credential, and a bare credential filter sees two outputs
   and rejects a legitimate close. Change outputs carry no datum, so the tag
   excludes them. Before the tag, a client-submitted refund could never
   pass the validator.
2. **Sharing.** Without the tag, one payment output satisfies every escrow
   spent in the same transaction: after the deadline, anyone could spend two
   same-client same-amount escrows, pay the client once, and pocket the
   other escrow's funds as "change". The beacon alone does not stop this —
   each escrow has its own policy and burns its own beacon. The tag makes
   the payment unique per escrow: one output cannot carry two escrow ids.

Consequence for builders: Claim/Refund payment outputs MUST carry the inline
datum `escrow_id` (a bare byte string, not a record). The payee's wallet
receives a UTxO with a datum attached; spending it later is unaffected.

Deliberate conservative choices (recorded, not accidental):

- Refund is *strictly* after the deadline, not `>=`. A transaction whose
  validity interval merely touches the deadline is rejected. This is the
  safe side of the spec's "current time >= deadline": the funds are still
  always refundable, just not in the same millisecond the deadline hits.
- Claim and Refund pay *exactly* `amount` to exactly one output. Splitting
  the payment across two outputs, or paying `amount` twice, fails.
  Transaction fees are paid from the submitter's own inputs, never from the
  escrowed value. The payment output is identified by its datum tag
  (escrow id), not by address alone — so the submitter's change output to
  the same address does not confuse it.

## Transactions

### Lock (create)

| | |
|---|---|
| Inputs | Client's seed UTxO (`utxo_ref`), plus funding UTxOs. |
| Mint | `+1` beacon token under `escrow_token(escrow_id, utxo_ref)`, redeemer `Mint`. (Off-chain, Day 3.) |
| Outputs | `amount` lovelace + beacon token, locked at `escrow(escrow_policy, settings_policy, settings_token_name)` with inline `EscrowDatum { delivered = False, ... }`. |
| Checks (off-chain) | `amount > 0`, deadline in the future. On-chain Lock has no validator of its own: the escrow validator enforces the value/datum shape on every later spend. |

### Deliver

| | |
|---|---|
| Inputs | The escrow UTxO at the `escrow` address (redeemer `Deliver`, signed by freelancer). |
| Outputs | Same value, same script address, inline datum with `delivered = True`. |
| Reference inputs | None required. |

### Claim (approve + claim, one transaction)

| | |
|---|---|
| Inputs | The escrow UTxO (redeemer `Claim`, signed by client). |
| Reference inputs | The Settings UTxO (settings NFT). |
| Mint | `-1` beacon token under `escrow_token`, redeemer `Burn`. |
| Outputs | Exactly `amount` lovelace to the freelancer's key address, carrying the escrow id as its inline datum (payment tag). |

### Refund

| | |
|---|---|
| Inputs | The escrow UTxO (redeemer `Refund`, anyone). |
| Validity range | Entirely after `deadline`. |
| Mint | `-1` beacon token under `escrow_token`, redeemer `Burn`. |
| Outputs | Exactly `amount` lovelace to the client's key address, carrying the escrow id as its inline datum (payment tag). |
| Reference inputs | None required — works while paused. |

## Invariants (must hold in every test)

1. **Value preservation.** No transaction extracts more lovelace than was
   deposited: Claim pays the freelancer exactly `amount`, Refund pays the
   client exactly `amount`, Deliver preserves the locked value exactly.
2. **Authorisation.** Only the freelancer can mark delivered; only the
   client can approve (Claim). A redeemer alone authorises nothing.
3. **Claim gating.** Claim is impossible before delivery, and impossible
   while paused.
4. **Refund timing.** Refund is impossible before the deadline.
5. **No stuck funds.** After the deadline a refund is always possible —
   no signature, no Settings reference, no pause flag in the way.
6. **Pause never traps funds.** The refund path ignores the pause flag.
7. **Datum hijacking impossible.** Client, freelancer, amount, deadline and
   escrow id are unchanged on the Deliver continuation; the only mutable
   field is `delivered`, `False -> True`, only by freelancer signature.
8. **Uniqueness / no double-spend.** One beacon token per escrow (one-shot
   mint), burned on close; a closed escrow cannot be claimed or refunded
   again. **And one payment cannot close two escrows:** the closing payment
   output carries the escrow id as its inline datum (payment tag), so a
   transaction spending two escrows needs two distinct tagged payments.
9. **Per-coin value preservation.** The locked value is exactly `amount`
   lovelace + 1 beacon token, nothing else. No extra token can be locked
   into an escrow, and none can be swept out by a closing transaction:
   Deliver preserves the exact value, Claim/Refund pay exactly `amount`
   lovelace and burn the beacon. (Day 4 tightening — see the common-checks
   note above.)

## Threat model

What the validator defends against, and what it deliberately does not.
Every handled attack has at least one `fail` test in
`on-chain/validators/escrow.ak`; every out-of-scope item is a design
choice, not an oversight.

| Attack | Handled? | How |
|---|---|---|
| Claim before delivery | Yes | `delivered == True` required; `fail_claim_before_deliver`. |
| Claim by non-client / Deliver by non-freelancer | Yes | `extra_signatories` checked per redeemer; a redeemer alone authorises nothing. |
| Claim while paused | Yes | Settings `pause_protocol == False` read from the reference input; missing Settings reference fails closed. |
| Refund before deadline | Yes | Validity range must be entirely after `deadline` (strictly after — a tx valid exactly at the deadline is rejected). |
| Double-claim / double-refund | Yes | Beacon burns (-1) on close; the UTxO is spent; nothing is left to claim. |
| One payout closing two escrows (satisfaction attack) | Yes | Payment tag: the closing payment carries the escrow id as inline datum; one output cannot carry two ids. `fail_*_with_payment_tagged_for_other_escrow`. |
| Change output mistaken for the payment | Yes | Change carries no datum, so the tag excludes it; a client-submitted refund and a freelancer-submitted claim both pass. `success_*_with_change_*`. |
| Datum hijacking (tampered client / freelancer / amount / deadline / id on Deliver) | Yes | Continuation datum must equal the old datum except `delivered`; all other fields unchanged. `fail_deliver_with_tampered_*`. |
| Value tampering (short continuation, wrong payment amount, paying twice, script continuation) | Yes | Exact value checks on every transition; exactly one tagged payment of exactly `amount`; no output back to the script on close. |
| Extra tokens locked in / swept out of an escrow | Yes | Per-coin exact-value check on the locked UTxO (Day 4); `fail_*_with_extra_token_in_locked_value` for all three redeemers. |
| Beacon minted twice / wrong amount / without seed UTxO | Yes | One-shot mint policy: seed UTxO must be spent, exactly +1, asset name == escrow id. |
| Missing Settings reference on Claim | Yes | Fails closed — never defaults to "live". |
| Admin stealing funds or changing an escrow | Yes (by design) | The Settings admin can only propose/apply `pause_protocol`. The admin is not a signatory on any escrow transition and cannot change any datum. |
| Stuck funds (pause traps money, deadline never opens refund) | Yes | Refund ignores pause, needs no signature and no Settings reference; it is always possible after the deadline. |

**Deliberately out of scope (accepted risks, not bugs):**

- **Dispute / arbitration.** If the client never approves, there is no
  judge: the freelancer is paid only on approval, and the client is
  refunded only after the deadline. A malicious client can stall payment
  until the deadline and then take the refund; a malicious freelancer can
  mark undone work delivered. The deadline bounds the damage; arbitration
  is a future feature, not a v1 promise.
- **Deadline choice.** The client picks the deadline at Lock. A deadline
  of 1 minute or 10 years is the client's own choice; the validator does
  not second-guess it.
- **Off-chain key management.** The CLI holds throwaway mnemonics in
  `.env.local` (gitignored). A leaked mnemonic loses that wallet's funds;
  the validator cannot protect a compromised key.
- **Front-running / MEV.** Transactions are public before confirmation;
  the protocol has no commit-reveal and no ordering guarantees. Nothing in
  the escrow state rewards reordering: the only race is two closers
  spending the same UTxO, and the ledger accepts only one.
- **Settings admin trust.** Whoever owns the Settings instance can pause
  claims indefinitely. Pausing cannot steal or trap funds (refund always
  works), but it can delay payment — the admin is trusted not to abuse the
  pause, and the pause is visible on-chain.
- **Multi-asset escrow.** v1 is lovelace only (plus the beacon). The
  per-coin check enforces that; accepting other assets is a future design
  decision, not an accident.

## Out of scope

- Partial payment / milestone splits (one escrow = one amount, one delivery).
- Dispute / arbitration (client simply does not approve; refund is the
  fallback after the deadline).
- Multi-asset escrow (lovelace only in v1; the beacon is the only token).
- Changing client/freelancer/amount/deadline after Lock (immutable by design).

## Implementation

- Validators: `on-chain/validators/escrow.ak` (Aiken), `escrow_token` +
  `escrow`, reusing `on-chain/lib/protocol_settings.ak` (Settings read) and
  `on-chain/lib/helpers.ak` (test fixtures).
- Transactions: `off-chain/` (MeshJS) — Day 3.
- Compiled validators: `blueprint/plutus.json` (CIP-57 blueprint).
- Tests: `on-chain/validators/escrow.ak` test block (Aiken `aiken check`),
  happy / rejected / adversarial per redeemer — see the test list in the
  file header. Devnet e2e is BLOCKED on this VM (yaci-cli port-check false
  positive, see the Day 1 build log in the git history);
  e2e moves to preprod on Day 3.
