use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address
use cardano/assets.{AssetName, PolicyId, add, from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use helpers.{
  mock_input, mock_output_reference, test_policy_id, test_settings_policy,
  test_settings_token_name, with_settings,
}
use protocol_settings

// The KerjaEscrow freelance-escrow validators.
//
// One escrow = one UTxO locked at the `escrow` script address, carrying
// exactly `amount` lovelace plus exactly one beacon token minted by the
// one-shot `escrow_token` policy. The beacon's asset name IS the escrow id,
// so each escrow has its own policy instance and no two escrows can be
// confused (double-satisfaction guard). The UTxO's inline datum is the
// whole state; see `spec/escrow.md` for the full specification — this file
// implements it, it does not restate it.
//
//   Locked --(Deliver, freelancer signs)--> Delivered
//   Delivered --(Claim, client signs, not paused)--> Closed (to freelancer)
//   Locked/Delivered --(Refund, after deadline, anyone)--> Closed (to client)
//   Pause (Settings) blocks Claim, never Refund.
//
// The Settings validator itself is NOT compiled here: it ships precompiled
// in `@contracts-library/meshjs`, exactly like the gift-card example. This
// file only *reads* it through `protocol_settings`.

// --------------------------- DATUM & REDEEMER -------------------------------
// ------------------------------------------------------------------------------

/// State of one escrow, stored as the inline datum of the locked UTxO.
/// Immutable on every transition: client, freelancer, amount, deadline,
/// escrow_id. Mutable only: delivered, False -> True, by Deliver.
pub type EscrowDatum {
  client: VerificationKeyHash,
  freelancer: VerificationKeyHash,
  amount: Int,
  deadline: Int,
  delivered: Bool,
  escrow_id: ByteArray,
}

/// Redeemer for the `escrow` spending validator.
pub type EscrowAction {
  Deliver
  Claim
  Refund
}

// --------------------------- MINT POLICY ------------------------------------
// ------------------------------------------------------------------------------

/// Redeemer for the beacon-token minting policy.
pub type Action {
  Mint
  Burn
}

/// One-shot minting policy for the escrow beacon token, parameterised by the
/// token name (= escrow id) and a specific UTxO that must be spent when
/// minting. Spending that UTxO can only happen once, which guarantees the
/// beacon token — and therefore the escrow — is unique.
validator escrow_token(token_name: ByteArray, utxo_ref: OutputReference) {
  mint(rdmr: Action, policy_id: PolicyId, tx: Transaction) {
    let Transaction { inputs, mint, .. } = tx
    expect [Pair(asset_name, amount)] =
      mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()
    when rdmr is {
      Mint -> {
        expect Some(_input) =
          list.find(inputs, fn(input) { input.output_reference == utxo_ref })
        amount == 1 && asset_name == token_name
      }
      Burn -> amount == -1 && asset_name == token_name
    }
  }

  else(_) {
    fail
  }
}

// ------------------------ ESCROW (SPEND) VALIDATOR --------------------------
// ------------------------------------------------------------------------------

/// Spending validator guarding one locked escrow UTxO. Parameters fix which
/// beacon policy and which Settings instance count — they never come from a
/// datum or redeemer.
validator escrow(
  escrow_policy: PolicyId,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<Data>,
    redeemer: EscrowAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    // --- Common checks (all redeemers, fail closed) ---
    expect Some(own_input) =
      tx.inputs |> transaction.find_input(own_ref)
    expect InlineDatum(datum_data) = own_input.output.datum
    expect escrow_datum: EscrowDatum = datum_data
    // The spend handler's datum argument must agree with the input datum;
    // a caller cannot smuggle in a different state through the redeemer.
    expect Some(input_datum_data) = datum
    expect input_datum: EscrowDatum = input_datum_data
    expect input_datum == escrow_datum
    // Value-preservation anchor: the locked value is exactly what the
    // datum says — amount lovelace plus exactly one beacon token.
    escrow_datum.amount > 0
      && assets.lovelace_of(own_input.output.value) == escrow_datum.amount
      && assets.quantity_of(
        own_input.output.value,
        escrow_policy,
        escrow_datum.escrow_id,
      ) == 1
      && when redeemer is {
        Deliver -> check_deliver(escrow_datum, own_input, escrow_policy, tx)
        Claim ->
          check_claim(
            escrow_datum,
            own_input,
            escrow_policy,
            settings_policy,
            settings_token_name,
            tx,
          )
        Refund -> check_refund(escrow_datum, own_input, escrow_policy, tx)
      }
  }

  else(_) {
    fail
  }
}

/// Deliver: freelancer marks the work delivered. Moves no funds, so the
/// pause flag is not consulted. The continuation output must preserve the
/// locked value exactly and change ONLY `delivered` (False -> True).
fn check_deliver(
  datum: EscrowDatum,
  own_input: Input,
  escrow_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let Transaction { outputs, extra_signatories, mint, .. } = tx
  !datum.delivered
    && list.any(extra_signatories, fn(signer) { signer == datum.freelancer })
    && assets.quantity_of(mint, escrow_policy, datum.escrow_id) == 0
    && {
      // Exactly one continuation output at the same script address, same
      // value, datum identical except delivered == True.
      expect [cont] =
        outputs
          |> list.filter(
            fn(output) { output.address == own_input.output.address },
          )
      cont.value == own_input.output.value
        && {
          expect InlineDatum(cont_datum_data) = cont.datum
          expect cont_datum: EscrowDatum = cont_datum_data
          cont_datum.client == datum.client
            && cont_datum.freelancer == datum.freelancer
            && cont_datum.amount == datum.amount
            && cont_datum.deadline == datum.deadline
            && cont_datum.escrow_id == datum.escrow_id
            && cont_datum.delivered
        }
    }
}

/// Claim: client approves and the freelancer is paid. Requires delivery,
/// client signature, live (unpaused) Settings, beacon burn, and exactly
/// `amount` lovelace to exactly one freelancer output. No output may pay
/// back to the escrow script address: the escrow closes.
fn check_claim(
  datum: EscrowDatum,
  own_input: Input,
  escrow_policy: PolicyId,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  tx: Transaction,
) -> Bool {
  let Transaction { outputs, extra_signatories, .. } = tx
  let settings =
    protocol_settings.read(tx, settings_policy, settings_token_name)
  datum.delivered
    && list.any(extra_signatories, fn(signer) { signer == datum.client })
    && !settings.pause_protocol
    && burn_beacon(tx, escrow_policy, datum.escrow_id)
    && no_output_to(outputs, own_input.output.address)
    && {
      expect [pay_out] =
        outputs
          |> list.filter(
            fn(output) {
              output.address.payment_credential
                == address.VerificationKey(datum.freelancer)
            },
          )
      assets.lovelace_of(pay_out.value) == datum.amount
    }
}

/// Refund: after the deadline, anyone may return the funds to the client.
/// No signature, no Settings reference input, pause flag ignored — so a
/// refund is always possible and funds can never get stuck.
fn check_refund(
  datum: EscrowDatum,
  own_input: Input,
  escrow_policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let Transaction { outputs, validity_range, .. } = tx
  interval.is_entirely_after(validity_range, datum.deadline)
    && burn_beacon(tx, escrow_policy, datum.escrow_id)
    && no_output_to(outputs, own_input.output.address)
    && {
      expect [pay_out] =
        outputs
          |> list.filter(
            fn(output) {
              output.address.payment_credential
                == address.VerificationKey(datum.client)
            },
          )
      assets.lovelace_of(pay_out.value) == datum.amount
    }
}

/// Exactly `-1` of the beacon token is burned under `escrow_policy`, and
/// nothing else under that policy. Fails the transaction otherwise.
fn burn_beacon(
  tx: Transaction,
  escrow_policy: PolicyId,
  escrow_id: ByteArray,
) -> Bool {
  expect [Pair(asset_name, amount)] =
    tx.mint
      |> assets.tokens(escrow_policy)
      |> dict.to_pairs()
  amount == -1 && asset_name == escrow_id
}

/// No output pays to the given address (used to prove the escrow closes on
/// Claim / Refund instead of continuing at the script address).
fn no_output_to(outputs: List<Output>, addr: address.Address) -> Bool {
  list.all(outputs, fn(output) { output.address != addr })
}

// --------------------------------- TESTS ------------------------------------
// ------------------------------------------------------------------------------
// Test fixtures: 28-byte key hashes, a dummy script hash for the escrow
// address (the validator never checks its own hash, so any consistent
// address works in unit tests), and a fixed datum. The beacon policy id
// reuses the gift-card test policy id — a distinct constant with the same
// shape; what matters is that validator params and tx mint agree.

const test_client =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const test_freelancer =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const test_escrow_script =
  #"22222222222222222222222222222222222222222222222222222222"

const test_escrow_id = "escrow-1"

fn test_datum(delivered: Bool) -> EscrowDatum {
  EscrowDatum {
    client: test_client,
    freelancer: test_freelancer,
    amount: 50_000_000,
    deadline: 1_700_000_000_000,
    delivered,
    escrow_id: test_escrow_id,
  }
}

fn escrow_value(datum: EscrowDatum) -> assets.Assets {
  from_lovelace(datum.amount)
    |> add(test_policy_id, test_escrow_id, 1)
}

fn escrow_input(datum: EscrowDatum) -> Input {
  let datum_data: Data = datum
  Input {
    output_reference: mock_output_reference(0),
    output: Output {
      address: address.from_script(test_escrow_script),
      value: escrow_value(datum),
      datum: InlineDatum(datum_data),
      reference_script: None,
    },
  }
}

fn escrow_address() -> address.Address {
  address.from_script(test_escrow_script)
}

fn pay_output(pkh: VerificationKeyHash, amount: Int) -> Output {
  Output {
    address: address.from_verification_key(pkh),
    value: from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn continuation_output(datum: EscrowDatum) -> Output {
  let datum_data: Data = datum
  Output {
    address: escrow_address(),
    value: escrow_value(datum),
    datum: InlineDatum(datum_data),
    reference_script: None,
  }
}

fn run_escrow(
  datum: EscrowDatum,
  rdmr: EscrowAction,
  tx: Transaction,
) -> Bool {
  let datum_data: Data = datum
  escrow.spend(
    test_policy_id,
    test_settings_policy,
    test_settings_token_name,
    Some(datum_data),
    rdmr,
    mock_output_reference(0),
    tx,
  )
}

fn base_tx(datum: EscrowDatum) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(datum)],
  }
}

// --- Beacon mint policy ---

test success_mint_beacon() {
  let utxo_ref = mock_output_reference(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(utxo_ref)],
      mint: from_asset(test_policy_id, test_escrow_id, 1),
    }
  escrow_token.mint(test_escrow_id, utxo_ref, Mint, test_policy_id, tx)
}

test fail_mint_beacon_with_wrong_amount() fail {
  let utxo_ref = mock_output_reference(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(utxo_ref)],
      mint: from_asset(test_policy_id, test_escrow_id, 2),
    }
  escrow_token.mint(test_escrow_id, utxo_ref, Mint, test_policy_id, tx)
}

test fail_mint_beacon_without_seed_utxo() fail {
  let utxo_ref = mock_output_reference(0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [mock_input(mock_output_reference(1))],
      mint: from_asset(test_policy_id, test_escrow_id, 1),
    }
  escrow_token.mint(test_escrow_id, utxo_ref, Mint, test_policy_id, tx)
}

test success_burn_beacon() {
  let tx =
    Transaction {
      ..placeholder,
      mint: from_asset(test_policy_id, test_escrow_id, -1),
    }
  escrow_token.mint(test_escrow_id, mock_output_reference(0), Burn, test_policy_id, tx)
}

// --- Deliver (happy) ---

test success_deliver() {
  let datum = test_datum(False)
  let delivered_datum = EscrowDatum { ..datum, delivered: True }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [continuation_output(delivered_datum)],
    }
  run_escrow(datum, Deliver, tx)
}

test success_deliver_when_paused() {
  // Deliver moves no funds, so the pause flag must not block it.
  let datum = test_datum(False)
  let delivered_datum = EscrowDatum { ..datum, delivered: True }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [continuation_output(delivered_datum)],
    }
      |> with_settings(True)
  run_escrow(datum, Deliver, tx)
}

// --- Deliver (rejected) ---

test fail_deliver_by_non_freelancer() fail {
  let datum = test_datum(False)
  let delivered_datum = EscrowDatum { ..datum, delivered: True }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      outputs: [continuation_output(delivered_datum)],
    }
  run_escrow(datum, Deliver, tx)
}

test fail_deliver_when_already_delivered() fail {
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [continuation_output(datum)],
    }
  run_escrow(datum, Deliver, tx)
}

test fail_deliver_with_tampered_amount() fail {
  let datum = test_datum(False)
  let tampered = EscrowDatum { ..datum, amount: 49_000_000, delivered: True }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [continuation_output(tampered)],
    }
  run_escrow(datum, Deliver, tx)
}

test fail_deliver_with_tampered_freelancer() fail {
  let datum = test_datum(False)
  let tampered = EscrowDatum { ..datum, freelancer: test_client, delivered: True }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [continuation_output(tampered)],
    }
  run_escrow(datum, Deliver, tx)
}

test fail_deliver_with_tampered_escrow_id() fail {
  let datum = test_datum(False)
  let tampered = EscrowDatum { ..datum, escrow_id: "escrow-2", delivered: True }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [continuation_output(tampered)],
    }
  run_escrow(datum, Deliver, tx)
}

test fail_deliver_with_wrong_continuation_value() fail {
  // Continuation keeps the datum but locks 1 lovelace less: value
  // preservation must catch it.
  let datum = test_datum(False)
  let delivered_datum = EscrowDatum { ..datum, delivered: True }
  let datum_data: Data = delivered_datum
  let short_output =
    Output {
      address: escrow_address(),
      value: from_lovelace(datum.amount - 1)
        |> add(test_policy_id, test_escrow_id, 1),
      datum: InlineDatum(datum_data),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      outputs: [short_output],
    }
  run_escrow(datum, Deliver, tx)
}

// --- Claim (happy) ---

test success_claim_when_delivered_and_live() {
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

// --- Claim (rejected) ---

test fail_claim_before_deliver() fail {
  let datum = test_datum(False)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_by_non_client() fail {
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_freelancer],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_when_paused() fail {
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
      |> with_settings(True)
  run_escrow(datum, Claim, tx)
}

test fail_claim_without_settings_reference() fail {
  // No Settings reference input at all: fail closed, never default to live.
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
  run_escrow(datum, Claim, tx)
}

test fail_claim_with_wrong_amount() fail {
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount - 1)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_with_wrong_payee() fail {
  // Pays the client instead of the freelancer.
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_client, datum.amount)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_without_beacon_burn() fail {
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_with_double_burn() fail {
  // Burns -2: the beacon must burn exactly once, so a tx trying to close
  // two escrows (or double-claim one) with one burn entry fails.
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -2),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_paying_twice() fail {
  // Two outputs each paying the full amount: extracts 2x the deposit.
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [
        pay_output(test_freelancer, datum.amount),
        pay_output(test_freelancer, datum.amount),
      ],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

test fail_claim_with_script_continuation() fail {
  // Claim must close the escrow: no output back to the script address.
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      extra_signatories: [test_client],
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [
        pay_output(test_freelancer, datum.amount),
        continuation_output(datum),
      ],
    }
      |> with_settings(False)
  run_escrow(datum, Claim, tx)
}

// --- Refund (happy) ---

test success_refund_after_deadline() {
  // No Settings reference input at all: refund must not need one.
  let datum = test_datum(False)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.entirely_after(datum.deadline),
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_client, datum.amount)],
    }
  run_escrow(datum, Refund, tx)
}

test success_refund_after_deadline_when_paused() {
  // Pause is on AND the Settings UTxO is present as a reference input:
  // refund must still succeed (invariant 6).
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.entirely_after(datum.deadline),
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_client, datum.amount)],
    }
      |> with_settings(True)
  run_escrow(datum, Refund, tx)
}

test success_refund_after_deadline_delivered() {
  // Delivered but never claimed: refund is still the fallback.
  let datum = test_datum(True)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.entirely_after(datum.deadline),
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_client, datum.amount)],
    }
  run_escrow(datum, Refund, tx)
}

// --- Refund (rejected) ---

test fail_refund_before_deadline() fail {
  let datum = test_datum(False)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.before(datum.deadline),
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_client, datum.amount)],
    }
  run_escrow(datum, Refund, tx)
}

test fail_refund_at_deadline() fail {
  // Validity starts exactly at the deadline: not entirely after it, so
  // the conservative strictly-after rule rejects it.
  let datum = test_datum(False)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.after(datum.deadline),
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_client, datum.amount)],
    }
  run_escrow(datum, Refund, tx)
}

test fail_refund_with_wrong_payee() fail {
  let datum = test_datum(False)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.entirely_after(datum.deadline),
      mint: from_asset(test_policy_id, test_escrow_id, -1),
      outputs: [pay_output(test_freelancer, datum.amount)],
    }
  run_escrow(datum, Refund, tx)
}

test fail_refund_without_beacon_burn() fail {
  let datum = test_datum(False)
  let tx =
    Transaction {
      ..base_tx(datum),
      validity_range: interval.entirely_after(datum.deadline),
      outputs: [pay_output(test_client, datum.amount)],
    }
  run_escrow(datum, Refund, tx)
}
