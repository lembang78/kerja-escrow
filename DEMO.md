# KerjaEscrow — 60-second demo script (preprod)

> Status: **script written 10 Dec 2026; preprod deployment proven live
> 11 Dec 2026** (Settings, Lock→Deliver→Claim 50 ADA, Lock→Refund 5 ADA,
> pause→unpause — see [`DEPLOYMENT.md`](DEPLOYMENT.md)). The video itself
> is NOT recorded yet; recording uses the §0 setup with fresh escrows.
> Every click below maps to a real button in `frontend/index.html` / a real
> command in `off-chain/src/cli.ts` — no step is invented.
>
> Known frontend limit the script works around: loading an escrow by tx
> hash is **read-only** — Deliver / Claim / Refund need the escrow record
> (`off-chain/escrow.json`, which holds the seed UTxO the mint policy is
> parameterised by; the datum does not contain it). So the demo switches
> escrows by swapping the record file and reloading the page (§0 step 3),
> never by pasting a tx hash and expecting the action buttons to work.

## 0. Setup before recording (off camera, ~5 minutes)

1. `just frontend` running — the dApp at http://localhost:3000/ — and a
   terminal next to it (split screen: browser left, terminal right).
2. Eternl (preprod network) with **two accounts**: `Client` and
   `Freelancer`, funded from the preprod faucet (one claim = 10,000 tADA).
   The scripted demo locks 10 + 5 + 50 = 65 ADA from the client at once,
   plus Settings/fees/collateral, so the client needs **~75 tADA minimum**
   and the freelancer ~10–20 tADA — one faucet claim per wallet covers
   both easily. The Demeter API key is saved in the page (section 1 ·
   Connect).
3. On preprod, already done via the CLI:
   - `just -f off-chain/Justfile settings-init` (Settings live, unpaused).
   - **Escrow B** created (10 ADA, deadline = recording time + 3 minutes)
     — the refund escrow. Right after its `lock`, copy the record aside:
     `cp off-chain/escrow.json off-chain/escrow-b.json`.
   - **Escrow C** created (5 ADA, deadline +1 day) and already marked
     delivered (`just -f off-chain/Justfile deliver` with the freelancer
     wallet) — the pause escrow. Then
     `cp off-chain/escrow.json off-chain/escrow-c.json`.
   - Escrow A (50 ADA) is created **live on camera** in the first 10 seconds.
4. Check the page once before recording: pause badge reads
   "live — claims open", wallet badge shows the connected account.

## 1. The 60 seconds (narration + exact clicks)

| Time | Say (simple English, on camera) | Do (exact click / command) |
|------|----------------------------------|----------------------------|
| 0:00–0:08 | "Freelancers in Indonesia get paid late, or never. KerjaEscrow locks the payment on Cardano first — no middleman, no fee." | In section 3 · Create escrow: freelancer address = Freelancer account address, Amount `50`, Deadline tomorrow. Click **Create escrow**. Approve in Eternl (Client account). |
| 0:08–0:12 | "Fifty ADA is now locked at the escrow script. Only the delivery can move it." | Point at the status card: **LOCKED · 50 ADA**, deadline countdown ticking, Lock tx link in the Activity log. |
| 0:12–0:20 | "The freelancer finishes the work and marks it delivered." | Switch Eternl to the **Freelancer** account (extension popup, one click). Click **Mark delivered**. Approve in Eternl. |
| 0:20–0:24 | "Delivered — but the money has not moved. Only the client can release it." | Point at the status card: **DELIVERED · 50 ADA**. |
| 0:24–0:34 | "The client approves, and the freelancer claims. One transaction, exact amount." | Switch Eternl back to the **Client** account. Click **Approve & claim**. Approve in Eternl. |
| 0:34–0:38 | "Claimed. Fifty ADA to the freelancer, nothing to a middleman." | Point at the status card: **CLOSED**, and the Cardanoscan link in the Activity log. |
| 0:38–0:48 | "If the work never comes, the money refunds itself after the deadline." | In the terminal: `cp off-chain/escrow-b.json off-chain/escrow.json`, reload the page (it auto-loads the record). Status: **LOCKED · REFUND OPEN**, deadline passed. Click **Refund**. Approve in Eternl. Status: **CLOSED** — 10 ADA back to the client. |
| 0:48–0:56 | "And if something goes wrong, the admin can pause claims — but a pause can never trap the money." | In the terminal: `cp off-chain/escrow-c.json off-chain/escrow.json` and `just -f off-chain/Justfile pause`. Reload the page (status: **DELIVERED**, badge: **PAUSED — claims blocked**). Click **Approve & claim** — it is **rejected** (watch the Activity log: the validator refuses while paused). |
| 0:56–1:00 | "Refund still works while paused. That is KerjaEscrow." | Point at the pause badge: **PAUSED — claims blocked**. End. (Optional closing line on camera: "The refund path ignores the pause flag — no funds can get stuck.") |

## 2. If something goes wrong while recording

- **Wallet switching eats time:** do the Deliver step in the terminal
  instead — `just -f off-chain/Justfile deliver` (uses
  `FREELANCER_MNEMONIC`) — and keep the browser for Create / Claim /
  Refund. The on-screen flow is identical; only the signer changes.
- **A transaction is slow to confirm:** keep talking over the countdown;
  the page waits up to 3 minutes for confirmation (`waitForTx`) and then
  reloads the escrow. Do not cut — a live confirmation is good demo proof.
- **Claim rejected before the pause step:** check the badge. If it says
  PAUSED, the Settings instance was paused by an earlier take — run
  `just -f off-chain/Justfile unpause` and re-record from the Claim step.
- **Refund button is greyed out:** the deadline has not passed yet — the
  button only enables when `now > deadline`. Wait for the countdown to hit
  zero, or re-create escrow B with a nearer deadline.
- **"Loaded by tx hash (read-only)" in the log:** the action buttons need
  the escrow record, not a pasted tx hash — swap `escrow.json` (§0 step 3)
  and reload instead.

## 3. What the demo proves (for the judges)

1. Real preprod transactions: Lock (mint beacon + lock), Deliver, Claim,
   Refund — all visible on Cardanoscan from the Activity log links.
2. The pause control works: Claim rejected while paused, Refund unaffected.
3. The whole core flow fits in one screen and one minute — no slides.
