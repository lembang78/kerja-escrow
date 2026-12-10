import {
  applyParamsToScript,
  builtinByteString,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  guard,
  IFetcher,
  Integer,
  ISubmitter,
  List,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  NetworkInput,
  output,
  outputReference,
  pubKeyAddress,
  referenceInput,
  resolvePaymentKeyHash,
  resolveScriptHash,
  serializeAddressObj,
  spend,
  stringToHex,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
} from "@meshsdk/core";

import {
  bundledBlueprint,
  findSettingsUtxo,
  findValidator,
  LANGUAGE_VERSION,
  type Blueprint,
  type SettingsRef,
} from "./contract.js";

// Off-chain bindings for the KerjaEscrow escrow validators
// (`on-chain/validators/escrow.ak`, spec in `spec/escrow.md`). Framework
// agnostic like ./contract.ts — no Node-only dependencies — so a browser
// frontend can import it too. The on-chain blueprint is bundled in at build
// time (see scripts/bundle-blueprint.mjs).
//
// One escrow = one UTxO at the `escrow` script address, carrying exactly
// `amount` lovelace + exactly one beacon token minted by the one-shot
// `escrow_token` policy. The beacon's asset name IS the escrow id.
//
//   Lock    — client mints the beacon (+1) and locks amount + beacon.
//   Deliver — freelancer signs; continuation UTxO, delivered False -> True.
//   Claim   — client signs, Settings not paused; beacon burned (-1), the
//             freelancer is paid exactly `amount`.
//   Refund  — anyone, validity strictly after `deadline`; beacon burned
//             (-1), the client is paid exactly `amount`. Works while paused.
//
// Every method returns the built, UNSIGNED transaction: `await built.sign()`
// then `await built.submit()` (the wallet signs), or hand `built.tx` to your
// own signer. Nothing here submits anything.

/** The two compiled validators the escrow flow needs. */
export type EscrowValidators = {
  /** Compiled code of the `escrow_token` one-shot minting policy. */
  escrowToken: string;
  /** Compiled code of the `escrow` spending validator. */
  escrow: string;
};

/** Pull the escrow_token (mint) and escrow (spend) validators out of a blueprint. */
export function getEscrowValidators(blueprint: Blueprint): EscrowValidators {
  return {
    escrowToken: findValidator(blueprint, "escrow_token.mint"),
    escrow: findValidator(blueprint, "escrow.spend"),
  };
}

/** The escrow validators bundled at build time. Throws if none was bundled. */
export function getBundledEscrowValidators(): EscrowValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getEscrowValidators(bundledBlueprint);
}

/** A reference to the seed UTxO that parameterises an escrow. */
export type EscrowSeedUtxo = {
  txHash: string;
  outputIndex: number;
};

/**
 * The on-chain state of one escrow: the fields of the `EscrowDatum` inline
 * datum, in Aiken field order. `escrowId` is the beacon token's asset name,
 * as hex. `amount` is lovelace, `deadline` is POSIX ms.
 */
export type EscrowDatumData = {
  client: string;
  freelancer: string;
  amount: bigint;
  deadline: number;
  delivered: boolean;
  escrowId: string;
};

/**
 * The parameterised scripts and derived identifiers for a single escrow.
 * Pure: no wallet or network access, so it is safe to call from a frontend
 * to preview an address or policy id.
 */
export type EscrowScripts = {
  escrowTokenScript: string;
  policyId: string;
  escrowScript: string;
  escrowAddress: string;
  /** The full asset unit (policy id + hex escrow id) of the beacon token. */
  unit: string;
};

/**
 * Everything a later command needs to find and close an escrow again. All
 * public chain data — safe to persist (see `escrow.json`) and to commit.
 */
export type EscrowRecord = EscrowDatumData & {
  seedUtxo: EscrowSeedUtxo;
  policyId: string;
  escrowAddress: string;
  unit: string;
  /** Bech32 address of the client (pays at Lock, refunded on Refund). */
  clientAddress: string;
  /** Bech32 address of the freelancer (paid on Claim). */
  freelancerAddress: string;
  /** The Lock transaction that created the escrow UTxO. */
  lockTxHash: string;
};

/** Where the contracts read the chain and send transactions. */
export type EscrowProvider = IFetcher & ISubmitter;

/**
 * The default escrow id for a seed UTxO: the seed transaction hash itself.
 * A UTxO can be spent only once, so the id is unique per escrow, and 32
 * bytes is exactly the asset-name maximum. Callers may supply their own id
 * instead (see `assertEscrowId`).
 */
export function escrowIdForSeed(seed: EscrowSeedUtxo): string {
  return seed.txHash.toLowerCase();
}

/** An escrow id must be a hex asset name: even length, 1–32 bytes. */
export function assertEscrowId(escrowId: string): string {
  const id = escrowId.toLowerCase();
  if (!/^[0-9a-f]+$/.test(id) || id.length % 2 !== 0 || id.length > 64) {
    throw new Error(
      `Invalid escrow id "${escrowId}": must be hex, even length, at most 64 chars (32 bytes).`,
    );
  }
  return id;
}

/** An enterprise address (payment key only) for a payment key hash. */
export function addressForPkh(pkh: string, networkId: number): string {
  return serializeAddressObj(pubKeyAddress(pkh), networkId);
}

/** The payment key hash behind a bech32 address. Throws on a bad address. */
export function paymentKeyHashOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`Address ${address} has no payment key`);
  return pubKeyHash;
}

/**
 * `EscrowDatum` as Plutus data: `Constr 0 [client, freelancer, amount,
 * deadline, delivered, escrow_id]`, where `delivered` is `Constr 0 []`
 * (False) or `Constr 1 []` (True). Byte strings are hex, as Mesh expects.
 */
export function escrowDatumData(datum: EscrowDatumData) {
  return mConStr0([
    datum.client,
    datum.freelancer,
    datum.amount,
    datum.deadline,
    datum.delivered ? mConStr1([]) : mConStr0([]),
    datum.escrowId,
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

/** Decode an escrow UTxO's inline datum CBOR back into `EscrowDatumData`. */
export function decodeEscrowDatum(datumCbor: string): EscrowDatumData {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const fields = json.fields ?? [];
  // deserializeDatum returns constructor indexes as bigints; normalize.
  const constr = json.constructor;
  const constrIndex = typeof constr === "number" || typeof constr === "bigint" ? Number(constr) : null;
  if (constrIndex !== 0 || fields.length !== 6) {
    throw new Error("Datum is not an EscrowDatum (Constr 0 with 6 fields)");
  }
  const [client, freelancer, amount, deadline, delivered, escrowId] = fields as PlutusJson[];
  const deliveredRaw = delivered?.constructor;
  const deliveredIndex =
    typeof deliveredRaw === "number" || typeof deliveredRaw === "bigint"
      ? Number(deliveredRaw)
      : null;
  if (deliveredIndex !== 0 && deliveredIndex !== 1) {
    throw new Error("EscrowDatum.delivered is not a Bool constructor");
  }
  return {
    client: client?.bytes ?? "",
    freelancer: freelancer?.bytes ?? "",
    amount: BigInt(amount?.int ?? 0),
    deadline: Number(deadline?.int ?? 0),
    delivered: deliveredIndex === 1,
    escrowId: escrowId?.bytes ?? "",
  };
}

/** The escrow UTxO produced by a Lock transaction, with its decoded datum. */
export async function findEscrowUtxo(
  provider: IFetcher,
  escrowAddress: string,
  escrowId: string,
): Promise<{ utxo: UTxO; datum: EscrowDatumData } | undefined> {
  const utxos = await provider.fetchAddressUTxOs(escrowAddress);
  for (const utxo of utxos) {
    if (utxo.output.plutusData === undefined) continue;
    try {
      const datum = decodeEscrowDatum(utxo.output.plutusData);
      if (datum.escrowId.toLowerCase() === escrowId.toLowerCase()) {
        return { utxo, datum };
      }
    } catch {
      // Not an escrow datum — another UTxO at the same address.
    }
  }
  return undefined;
}

export type EscrowContractInput = {
  /** Reads chain state (UTxOs, protocol parameters, cost models) and submits. */
  provider: EscrowProvider;
  /**
   * The network transactions are built for: "preview", "preprod", "mainnet",
   * or a devnet's `customNetwork(...)`. Every address is checked against it.
   */
  network: NetworkInput;
  /**
   * The wallet that pays, gets the change, and signs. Which wallet this is
   * depends on the call: the client for Lock/Claim/Refund, the freelancer
   * for Deliver. Build one contract per role.
   */
  wallet: TxWallet;
  /** The Settings instance that can pause claims. */
  settings: SettingsRef;
};

export class EscrowContract {
  private readonly provider: EscrowProvider;
  private readonly wallet: TxWallet;
  private readonly settings: SettingsRef;
  private readonly builder: TxBuilder;
  private readonly escrowTokenCompiledCode: string;
  private readonly escrowCompiledCode: string;

  constructor(input: EscrowContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    // One builder builds every escrow transaction. It reads protocol
    // parameters and cost models from the provider, and works out the scripts'
    // execution units with Mesh's local evaluator.
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    const validators = getBundledEscrowValidators();
    this.escrowTokenCompiledCode = validators.escrowToken;
    this.escrowCompiledCode = validators.escrow;
  }

  /** Apply the (escrow id, seed UTxO) parameters to the one-shot mint policy. */
  private escrowTokenCbor(escrowIdHex: string, seed: EscrowSeedUtxo): string {
    return applyParamsToScript(
      this.escrowTokenCompiledCode,
      [builtinByteString(escrowIdHex), outputReference(seed.txHash, seed.outputIndex)],
      "JSON",
    );
  }

  /**
   * Apply the (beacon policy id, settings policy, settings token name)
   * parameters to the escrow spend script.
   */
  private escrowCbor(policyId: string): string {
    return applyParamsToScript(this.escrowCompiledCode, [
      policyId,
      this.settings.policyId,
      this.settings.tokenName,
    ]);
  }

  /**
   * Derive the parameterised scripts, policy id, and escrow address for an
   * escrow seeded by `seedUtxo` with id `escrowId` (default: the seed tx
   * hash). Pure: no wallet or network access.
   */
  getScripts(escrowId: string, seedUtxo: EscrowSeedUtxo): EscrowScripts {
    const idHex = assertEscrowId(escrowId);
    const escrowTokenScript = this.escrowTokenCbor(idHex, seedUtxo);
    const policyId = resolveScriptHash(escrowTokenScript, LANGUAGE_VERSION);
    const escrowScript = this.escrowCbor(policyId);
    return {
      escrowTokenScript,
      policyId,
      escrowScript,
      escrowAddress: this.builder.scriptAddress({
        code: escrowScript,
        version: LANGUAGE_VERSION,
      }),
      unit: policyId + idHex,
    };
  }

  /**
   * Build a transaction that mints the beacon token (+1) and locks `amount`
   * lovelace + the beacon at the escrow script address, with an inline
   * `EscrowDatum { delivered = False }`. The client wallet (this contract's
   * wallet) pays and signs. Returns the built, UNSIGNED transaction and the
   * escrow record to persist (save it — Deliver/Claim/Refund need it).
   *
   * `escrowId` defaults to the seed UTxO's tx hash (unique per escrow).
   * `deadline` is POSIX ms and must be in the future.
   */
  lockEscrow = async (args: {
    freelancerAddress: string;
    amount: bigint;
    deadline: number;
    escrowId?: string;
  }): Promise<{ built: BuiltTx; record: Omit<EscrowRecord, "lockTxHash"> }> => {
    const { freelancerAddress, amount, deadline } = args;
    if (amount <= 0n) throw new Error("Escrow amount must be > 0 lovelace");
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) {
      throw new Error("Escrow deadline must be a future POSIX time in ms");
    }
    const freelancer = resolvePaymentKeyHash(freelancerAddress);

    // The one-shot policy is parameterised by a UTxO the transaction spends,
    // so the token can never be minted again: take one of the wallet's.
    const { utxos, changeAddress } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    const client = paymentKeyHashOf(changeAddress);

    const escrowId = assertEscrowId(args.escrowId ?? escrowIdForSeed(seed));
    const { escrowTokenScript, policyId, escrowScript, escrowAddress, unit } =
      this.getScripts(escrowId, seed);
    const datum: EscrowDatumData = {
      client,
      freelancer,
      amount,
      deadline,
      delivered: false,
      escrowId,
    };

    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: { code: escrowTokenScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) },
          assets: { [escrowId]: 1n },
        }),
        output({
          address: escrowAddress,
          value: { lovelace: amount, [unit]: 1n },
          datum: { type: "inline", data: escrowDatumData(datum) },
          label: "escrow",
        }),
      ],
      { payer: this.wallet },
    );

    return {
      built,
      record: {
        ...datum,
        seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
        policyId,
        escrowAddress,
        unit,
        clientAddress: changeAddress,
        freelancerAddress,
      },
    };
  };

  /**
   * Build a transaction that marks the escrow delivered: the escrow UTxO
   * continues at the same script address with the same value and a datum
   * identical except `delivered = True`. The freelancer wallet (this
   * contract's wallet) pays and signs; the freelancer's key hash is added
   * as a required signer. No funds move, so this works while paused and
   * needs no Settings reference input. `record` is the escrow record saved
   * at Lock (its seed UTxO parameterises the scripts).
   */
  deliverEscrow = async (
    record: Pick<EscrowRecord, "escrowId" | "seedUtxo">,
    escrowUtxo: UTxO,
  ): Promise<BuiltTx> => {
    const datum = decodeEscrowDatum(escrowUtxo.output.plutusData!);
    if (datum.delivered) throw new Error("Escrow is already delivered");
    if (datum.escrowId.toLowerCase() !== record.escrowId.toLowerCase()) {
      throw new Error("Escrow UTxO does not match the escrow record");
    }
    const scripts = this.scriptsForRecord(record);
    const deliveredDatum: EscrowDatumData = { ...datum, delivered: true };

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: scripts.escrowScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) },
          label: "escrow",
        }),
        guard.pubKey({ keyHash: datum.freelancer }),
        output({
          address: scripts.escrowAddress,
          value: { lovelace: datum.amount, [scripts.unit]: 1n },
          datum: { type: "inline", data: escrowDatumData(deliveredDatum) },
          label: "escrow",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Build a transaction that closes the escrow and pays the freelancer
   * exactly `amount`: the beacon is burned (-1), the client signs (required
   * signer), and the Settings UTxO is attached as a reference input — the
   * build fails script evaluation while the protocol is paused. The payment
   * output carries the escrow id as its inline datum (the payment tag the
   * validator requires). The client wallet (this contract's wallet) pays
   * and signs. `record` is the escrow record saved at Lock.
   */
  claimEscrow = async (
    record: Pick<EscrowRecord, "escrowId" | "seedUtxo">,
    escrowUtxo: UTxO,
    freelancerAddress: string,
  ): Promise<BuiltTx> => {
    const datum = decodeEscrowDatum(escrowUtxo.output.plutusData!);
    if (!datum.delivered) {
      throw new Error("Escrow is not delivered yet — Claim requires delivery");
    }
    if (resolvePaymentKeyHash(freelancerAddress) !== datum.freelancer) {
      throw new Error("Freelancer address does not match the escrow datum");
    }
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settings);
    if (settingsUtxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.settings.address}. ` +
          "Launch the Settings instance first (`just settings-init`).",
      );
    }
    const scripts = this.scriptsForRecord(record);

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: scripts.escrowScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          label: "escrow",
        }),
        mint.plutus({
          script: { code: scripts.escrowTokenScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: { [datum.escrowId]: -1n },
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        guard.pubKey({ keyHash: datum.client }),
        output({
          address: freelancerAddress,
          value: { lovelace: datum.amount },
          // Payment tag: the escrow id as the output's inline datum. The
          // validator requires it — it binds this payment to this escrow
          // (one payment cannot close two escrows) and it keeps the
          // submitter's change output, which carries no datum, from being
          // mistaken for the payment. See spec/escrow.md.
          datum: { type: "inline", data: datum.escrowId },
          label: "freelancer",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Build a transaction that closes the escrow and refunds the client
   * exactly `amount`: the beacon is burned (-1) and the validity range
   * starts strictly after the deadline (`from: deadline + 1`). The payment
   * output carries the escrow id as its inline datum (the payment tag the
   * validator requires). Anyone may submit it — no signature and no Settings
   * reference input are required, so it works while paused. This contract's
   * wallet pays the fee and signs as submitter. `record` is the escrow
   * record saved at Lock.
   */
  refundEscrow = async (
    record: Pick<EscrowRecord, "escrowId" | "seedUtxo">,
    escrowUtxo: UTxO,
    clientAddress: string,
  ): Promise<BuiltTx> => {
    const datum = decodeEscrowDatum(escrowUtxo.output.plutusData!);
    if (resolvePaymentKeyHash(clientAddress) !== datum.client) {
      throw new Error("Client address does not match the escrow datum");
    }
    const scripts = this.scriptsForRecord(record);

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: scripts.escrowScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr2([]) },
          label: "escrow",
        }),
        mint.plutus({
          script: { code: scripts.escrowTokenScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: { [datum.escrowId]: -1n },
        }),
        // Strictly after the deadline: `from` becomes the first slot
        // starting at or after it, so deadline + 1 ms is the first valid
        // time. A tx valid exactly at the deadline is rejected on-chain.
        validity({ from: datum.deadline + 1 }),
        output({
          address: clientAddress,
          value: { lovelace: datum.amount },
          // Payment tag: the escrow id as the output's inline datum — see
          // claimEscrow above. Without it the validator rejects the refund,
          // and without the tag a client submitting their own refund would
          // fail on the change output sharing their credential.
          datum: { type: "inline", data: datum.escrowId },
          label: "client",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Re-derive the parameterised scripts for an existing escrow from its
   * record: the mint policy needs the seed UTxO (which the datum does not
   * carry), and the spend script needs the beacon policy id the mint
   * policy produces. The record saved at Lock has both.
   */
  scriptsForRecord(record: Pick<EscrowRecord, "escrowId" | "seedUtxo">): EscrowScripts {
    return this.getScripts(record.escrowId, record.seedUtxo);
  }

  /**
   * Find the escrow UTxO produced by a Lock transaction: the output
   * carrying an inline datum (the one locked at the escrow address).
   */
  getEscrowUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find((u) => u.output.plutusData !== undefined);
  };

  /** The escrow UTxO currently locked at `escrowAddress`, if any. */
  findLockedEscrow = async (
    escrowAddress: string,
    escrowId: string,
  ): Promise<{ utxo: UTxO; datum: EscrowDatumData } | undefined> => {
    return findEscrowUtxo(this.provider, escrowAddress, escrowId);
  };
}
