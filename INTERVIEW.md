# KerjaEscrow — interview prep (alwaystrue recorded interview)

> The interview is a conversation about what you are building, not an exam
> (per the hackathon rules). At least one team member must complete it.
> Answers below are in **simple English** for Roby to say on camera, and
> every fact matches the repo as it is — including what is NOT done yet.
> Do not claim preprod, e2e, or a live demo until they have actually run.

## 1. What did you build?

**Q: What is KerjaEscrow?**
A: "Freelance escrow on Cardano. A client locks ADA in a smart contract.
The freelancer marks the work delivered. The client approves, and the
freelancer claims the money. If the work never comes, the money refunds
itself after the deadline. No middleman, no fee."

**Q: Who is it for?**
A: "Freelancers in Indonesia, like me. Small jobs — a logo, a website.
They cannot afford a platform that takes 20 percent, and they get paid
late or never. This gives them trust without a middleman."

**Q: Why did you pick this idea?**
A: "It is my own problem. I do freelance work. I know the pain. And it
fits four days: one core flow, end to end, nothing half-built."

## 2. How does it work?

**Q: Walk me through the flow.**
A: "Four steps. Lock: the client locks ADA plus a beacon token — the token
name is the escrow id, so every escrow is unique. Deliver: the freelancer
signs, delivered becomes true, no money moves. Claim: the client signs,
the freelancer gets the exact amount, the beacon burns and the escrow
closes. Refund: after the deadline, anyone can refund the client. And
pause: the admin can pause claims, but refund still works when paused —
money can never get stuck."

**Q: What is the beacon token for?**
A: "It is the escrow id, on-chain. One token per escrow, minted once from
a seed UTxO, burned when the escrow closes. A closed escrow cannot be
claimed again, because the token is gone and the UTxO is spent."

**Q: What is the payment tag?**
A: "The closing payment carries the escrow id as its inline datum. I
found the problem while testing: a wallet returns change to the sender,
so a client refunding himself has two outputs to his own address, and
the old check rejected it. And without the tag, one payment could close
two escrows. The tag fixes both — one payment, one escrow."

## 3. Tools: cardano-init and ContractsLibrary

**Q: How did you use cardano-init?**
A: "I scaffolded with cardano-init: Aiken on-chain, MeshJS off-chain,
Yaci devnet. `just build` and `just test` run everything. The first
commit is the generated project, untouched."

**Q: How did you use ContractsLibrary?**
A: "I used Settings as it ships. Its pause flag gates Claim: the escrow
validator reads the Settings UTxO as a reference input. Pause is propose
plus apply, with a delay. I did not re-implement pause — I composed it.
The gift-card example in the scaffold is kept, and my escrow reuses its
one-shot mint pattern for the beacon."

**Q: What is new, and what is library code?**
A: "New: the escrow validator, the escrow_token mint policy, the MeshJS
builders, the CLI, and the frontend. Library: Settings — pause flag,
propose and apply. That is written in the README."

## 4. Security

**Q: How do you know funds cannot get stuck?**
A: "Three paths out. Claim when delivered and not paused. Refund after
the deadline — no signature needed, no Settings reference, pause is not
checked. And Deliver works while paused, because it moves no money.
Every locked path has a reclaim path, and the refund tests cover it."

**Q: What stops someone stealing the escrow?**
A: "Deliver needs the freelancer's signature. Claim needs the client's
signature. The datum — client, freelancer, amount, deadline, escrow id —
cannot change on Deliver; only the delivered flag flips, false to true.
The validator checks the locked value is exactly the amount plus one
beacon, on every spend."

**Q: What about double-claim?**
A: "The beacon burns on close. The UTxO is spent. There is nothing left
to claim. And the payment tag means one payment cannot close two
escrows."

**Q: What if someone locks extra tokens into the escrow?**
A: "The validator checks the locked value coin by coin: exactly the
amount in lovelace, exactly one beacon, nothing else. If there is an
extra token, every spend is rejected — Deliver, Claim, and Refund. The
closing payment only checks lovelace, so without this the person who
submits the closing transaction could sweep the extra tokens. I found
this gap on day four and fixed it with three new tests."

## 5. Testing — answer honestly

**Q: How did you test it?**
A: "Aiken: 46 checks, all pass — happy path, rejected path, adversarial
path for every redeemer, including three new tests that a locked escrow
with an extra token in it is rejected on every spend. Off-chain: 17
MeshJS tests pass; they build real transactions against a mock provider
and run them through Mesh's local evaluator, which runs the real
validators. Frontend helpers: 4 of 4. And I click-tested the page in a
headless browser: it loads, the buttons give the right errors without a
wallet, and it saves the key locally."

**Q: Did you test end to end on a chain?**
A: "Not yet — that is honest. The local devnet does not start on my
build machine: yaci-cli downloads its components ignoring the proxy, and
its port check says free ports are busy. So end to end moves to preprod,
and that needs a provider key and two throwaway wallets. That is the next
step, before the final submit."

**Q: What is not done?**
A: "Preprod deployment — no script addresses yet, the README says TBD.
No preprod end-to-end run yet. And the demo is scripted but not recorded
yet. Everything else — validators, builders, CLI, frontend, tests — is
done and green."

## 6. You, and what's next

**Q: Who built this?**
A: "Only me, Roby Rusmana, solo, in four days. I am from Indonesia. I
build, I test, I write the spec first, then the code."

**Q: What would you do with more time?**
A: "First: preprod end to end, then mainnet with an audit-readiness
review. Then milestone escrows — partial delivery, partial payment. And a
Bahasa Indonesia UI, because my users speak Bahasa, not English."

**Q: Why should this win?**
A: "It is finished, it is tested, and it solves a real problem for real
people. No middleman takes a cut. And the money can never get stuck —
that is the whole point of escrow."
