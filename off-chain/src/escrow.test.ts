import {
  type BuiltTx,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  mConStr0,
  mConStr1,
  mConStr2,
  serializeData,
  type IFetcher,
  type Protocol,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  addressForPkh,
  decodeEscrowDatum,
  escrowDatumData,
  EscrowContract,
  getBundledEscrowValidators,
} from "./escrow.js";
import { hasBundledBlueprint } from "./contract.js";
import { protocolSettingsData, settingsRefFor, type SettingsDeployment } from "./settings.js";

// OFFLINE tx-build tests (NOT end-to-end): they construct real unsigned
// transactions with MeshJS TxBuilder against a mock provider and run them
// through Mesh's local evaluator, which executes the actual Aiken validators
// compiled in the blueprint. Nothing here is submitted to any chain, and a
// green run must never be reported as a devnet/preprod e2e pass.
//
// The mock provider serves: wallet UTxOs, the Settings UTxO, the escrow
// UTxO once locked, and Mesh's default protocol parameters + default V1/V2/V3
// cost models (the same lists Mesh ships for its local evaluator).

const bundled = hasBundledBlueprint();

const CLIENT_PKH = "aa".repeat(28);
const FREELANCER_PKH = "bb".repeat(28);
const SEED_TX_HASH = "00".repeat(32);
const SETTINGS_TX_HASH = "11".repeat(32);
const AMOUNT = 50_000_000n;
const DEADLINE = Date.now() + 3_600_000; // 1 h from now

const CLIENT_ADDR = addressForPkh(CLIENT_PKH, 0);
const FREELANCER_ADDR = addressForPkh(FREELANCER_PKH, 0);

const SETTINGS_DEPLOYMENT: SettingsDeployment = {
  seedUtxo: { txHash: SEED_TX_HASH, outputIndex: 1 },
  authKeyHash: "00".repeat(28),
  applyDelay: 0,
};

function settingsRef() {
  return settingsRefFor(SETTINGS_DEPLOYMENT, 0);
}

function utxo(txHash: string, outputIndex: number, address: string, amount: UTxO["output"]["amount"], plutusData?: string): UTxO {
  return {
    input: { txHash, outputIndex },
    output: { address, amount, ...(plutusData ? { plutusData } : {}) },
  };
}

function walletUtxo(txHash: string, outputIndex: number, address: string, lovelace: bigint): UTxO {
  return utxo(txHash, outputIndex, address, [{ unit: "lovelace", quantity: lovelace.toString() }]);
}

function settingsUtxo(): UTxO {
  const ref = settingsRef();
  const datumCbor = serializeData(
    settingsDatumToData({
      current: protocolSettingsData(false),
      next: null,
      nextApply: null,
    }),
    "Mesh",
  );
  return utxo(SETTINGS_TX_HASH, 0, ref.address, [
    { unit: "lovelace", quantity: "2000000" },
    { unit: ref.policyId + ref.tokenName, quantity: "1" },
  ], datumCbor);
}

type MockState = {
  /** UTxOs locked at the escrow script address, by escrow id. */
  locked: Map<string, UTxO>;
  /** UTxOs produced by a Lock tx hash (for getEscrowUtxo). */
  byTxHash: Map<string, UTxO[]>;
};

/**
 * A mock chain: wallet UTxOs for the client and freelancer, the Settings
 * UTxO, and whatever escrows the test has locked. Protocol parameters and
 * cost models come from Mesh's own defaults.
 */
function mockProvider(state: MockState) {
  const clientUtxos = [
    walletUtxo(SEED_TX_HASH, 0, CLIENT_ADDR, 25_000_000n),
    walletUtxo(SEED_TX_HASH, 2, CLIENT_ADDR, 25_000_000n),
    walletUtxo(SEED_TX_HASH, 3, CLIENT_ADDR, 25_000_000n),
    walletUtxo(SEED_TX_HASH, 4, CLIENT_ADDR, 25_000_000n),
  ];
  const freelancerUtxos = [
    walletUtxo("22".repeat(32), 0, FREELANCER_ADDR, 25_000_000n),
    walletUtxo("22".repeat(32), 1, FREELANCER_ADDR, 25_000_000n),
  ];
  const provider = {
    fetchUTxOs: async (txHash: string) => state.byTxHash.get(txHash) ?? [],
    fetchAddressUTxOs: async (address: string) => {
      if (address === CLIENT_ADDR) return clientUtxos;
      if (address === FREELANCER_ADDR) return freelancerUtxos;
      if (address === settingsRef().address) return [settingsUtxo()];
      return [...state.locked.values()].filter((u) => u.output.address === address);
    },
    fetchProtocolParameters: async (): Promise<Protocol> =>
      DEFAULT_PROTOCOL_PARAMETERS as Protocol,
    fetchCostModels: async () => [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
    fetchLatestBlock: async () => ({
      slot: 1_000_000,
      hash: "33".repeat(32),
      time: Math.floor(Date.now() / 1000),
      blockHeight: 1000,
    }),
    get: async (path: string) => {
      if (path === "blocks/latest") {
        return { slot: 1_000_000, time: Math.floor(Date.now() / 1000) };
      }
      return {};
    },
    submitTx: async (): Promise<string> => {
      throw new Error("mock provider never submits");
    },
  };
  return provider as unknown as IFetcher;
}

function mockWallet(address: string): TxWallet {
  return {
    getChangeAddress: async () => address,
    getUsedAddresses: async () => [address],
    getUnusedAddresses: async () => [],
    getRewardAddresses: async () => [],
  } as unknown as TxWallet;
}

function contractFor(address: string, state: MockState): EscrowContract {
  return new EscrowContract({
    provider: mockProvider(state) as never,
    network: "preprod",
    wallet: mockWallet(address),
    settings: settingsRef(),
  });
}

/** The escrow output of a built Lock tx, as a spendable Mesh UTxO. */
function escrowUtxoFromLock(built: BuiltTx, escrowAddress: string): UTxO {
  const out = built.outputs.find((o) => o.address === escrowAddress);
  if (!out) throw new Error("Lock tx has no escrow output");
  const datum =
    out.datum?.type === "inline" ? out.datum.data.content : undefined;
  return {
    input: { txHash: built.txHash, outputIndex: out.outputIndex },
    output: {
      address: out.address,
      amount: Object.entries(out.value).map(([unit, quantity]) => ({
        unit,
        quantity: quantity.toString(),
      })),
      ...(datum ? { plutusData: datum } : {}),
    },
  };
}

/** The inline datum CBOR of a built output, if it holds one. */
function datumCborOf(out: BuiltTx["outputs"][number]): string | undefined {
  return out.datum?.type === "inline" ? out.datum.data.content : undefined;
}

describe("Escrow off-chain", () => {
  it.runIf(bundled)("bundles both escrow validators from the blueprint", () => {
    const { escrowToken, escrow } = getBundledEscrowValidators();
    expect(escrowToken.length).toBeGreaterThan(0);
    expect(escrow.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)("derives a policy id and escrow address from the bundled blueprint", () => {
    const state: MockState = { locked: new Map(), byTxHash: new Map() };
    const contract = contractFor(CLIENT_ADDR, state);
    const scripts = contract.getScripts(SEED_TX_HASH, { txHash: SEED_TX_HASH, outputIndex: 0 });

    expect(scripts.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(scripts.escrowAddress.startsWith("addr_test")).toBe(true);
    expect(scripts.unit).toBe(scripts.policyId + SEED_TX_HASH);
  });

  it.runIf(bundled)("binds the escrow address to the Settings instance and the seed", () => {
    const state: MockState = { locked: new Map(), byTxHash: new Map() };
    const contract = contractFor(CLIENT_ADDR, state);
    const seed = { txHash: SEED_TX_HASH, outputIndex: 0 };
    const a = contract.getScripts(SEED_TX_HASH, seed);
    const b = contract.getScripts(SEED_TX_HASH, { txHash: SEED_TX_HASH, outputIndex: 1 });
    // Same escrow id, different seed UTxO: a different one-shot policy.
    expect(b.policyId).not.toBe(a.policyId);
    expect(b.escrowAddress).not.toBe(a.escrowAddress);
  });

  it("round-trips the escrow datum through encode/decode", () => {
    for (const delivered of [false, true]) {
      const datum = {
        client: CLIENT_PKH,
        freelancer: FREELANCER_PKH,
        amount: AMOUNT,
        deadline: DEADLINE,
        delivered,
        escrowId: SEED_TX_HASH,
      };
      const cbor = serializeData(escrowDatumData(datum), "Mesh");
      expect(decodeEscrowDatum(cbor)).toEqual(datum);
    }
  });

  it.runIf(bundled)(
    "builds a Lock tx offline: mints +1 beacon and locks amount + beacon",
    async () => {
      const state: MockState = { locked: new Map(), byTxHash: new Map() };
      const contract = contractFor(CLIENT_ADDR, state);
      const { built, record } = await contract.lockEscrow({
        freelancerAddress: FREELANCER_ADDR,
        amount: AMOUNT,
        deadline: DEADLINE,
      });

      expect(built.tx).toMatch(/^[0-9a-f]+$/);
      expect(built.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect(record.policyId).toMatch(/^[0-9a-f]{56}$/);
      expect(record.escrowId).toBe(SEED_TX_HASH);
      expect(record.client).toBe(CLIENT_PKH);
      expect(record.freelancer).toBe(FREELANCER_PKH);

      // The seed UTxO is spent.
      expect(
        built.inputs.some(
          (i) => i.txHash === SEED_TX_HASH && i.outputIndex === 0,
        ),
      ).toBe(true);

      // Exactly one escrow output, at the script address, with the exact
      // locked value and a datum decoding to delivered = False.
      const escrowOutputs = built.outputs.filter(
        (o) => o.address === record.escrowAddress,
      );
      expect(escrowOutputs).toHaveLength(1);
      const escrowOut = escrowOutputs[0]!;
      expect(escrowOut.value.lovelace).toBe(AMOUNT);
      expect(escrowOut.value[record.unit]).toBe(1n);
      const datum = decodeEscrowDatum(datumCborOf(escrowOut)!);
      expect(datum).toEqual({
        client: CLIENT_PKH,
        freelancer: FREELANCER_PKH,
        amount: AMOUNT,
        deadline: DEADLINE,
        delivered: false,
        escrowId: SEED_TX_HASH,
      });

      // The mint redeemer is Mint (Constr 0); the local evaluator ran the
      // one-shot policy and accepted the build.
      const mintRedeemers = built.redeemers.filter((r) => r.tag === "MINT");
      expect(mintRedeemers).toHaveLength(1);
      expect(mintRedeemers[0]!.data).toBe(serializeData(mConStr0([]), "Mesh"));
    },
  );

  it.runIf(bundled)(
    "builds the full Lock -> Deliver -> Claim flow offline",
    async () => {
      const state: MockState = { locked: new Map(), byTxHash: new Map() };
      const client = contractFor(CLIENT_ADDR, state);
      const freelancer = contractFor(FREELANCER_ADDR, state);

      const { built: lockBuilt, record } = await client.lockEscrow({
        freelancerAddress: FREELANCER_ADDR,
        amount: AMOUNT,
        deadline: DEADLINE,
      });
      const lockRecord = { ...record, lockTxHash: lockBuilt.txHash };
      const lockedUtxo = escrowUtxoFromLock(lockBuilt, record.escrowAddress);
      state.locked.set(record.escrowId, lockedUtxo);
      state.byTxHash.set(lockBuilt.txHash, [lockedUtxo]);

      // Deliver (freelancer wallet): continuation output, delivered = True,
      // freelancer required as signer, no mint, no Settings reference.
      const deliverBuilt = await freelancer.deliverEscrow(lockRecord, lockedUtxo);
      expect(deliverBuilt.signers.keyHashes).toContain(FREELANCER_PKH);
      expect(deliverBuilt.referenceInputs).toHaveLength(0);
      const spendRedeemers = deliverBuilt.redeemers.filter((r) => r.tag === "SPEND");
      expect(spendRedeemers).toHaveLength(1);
      expect(spendRedeemers[0]!.data).toBe(serializeData(mConStr0([]), "Mesh"));
      const contOutputs = deliverBuilt.outputs.filter(
        (o) => o.address === record.escrowAddress,
      );
      expect(contOutputs).toHaveLength(1);
      const contDatum = decodeEscrowDatum(datumCborOf(contOutputs[0]!)!);
      expect(contDatum.delivered).toBe(true);
      expect(contDatum.amount).toBe(AMOUNT);
      expect(contDatum.client).toBe(CLIENT_PKH);

      // Claim (client wallet): pays the freelancer exactly `amount`, burns
      // the beacon, reads the Settings UTxO, client required as signer.
      const deliveredUtxo = escrowUtxoFromLock(deliverBuilt, record.escrowAddress);
      const claimBuilt = await client.claimEscrow(lockRecord, deliveredUtxo, FREELANCER_ADDR);
      expect(claimBuilt.signers.keyHashes).toContain(CLIENT_PKH);
      expect(
        claimBuilt.referenceInputs.some((u) => u.txHash === SETTINGS_TX_HASH),
      ).toBe(true);
      const claimSpend = claimBuilt.redeemers.filter((r) => r.tag === "SPEND");
      expect(claimSpend).toHaveLength(1);
      expect(claimSpend[0]!.data).toBe(serializeData(mConStr1([]), "Mesh"));
      const claimMint = claimBuilt.redeemers.filter((r) => r.tag === "MINT");
      expect(claimMint).toHaveLength(1);
      expect(claimMint[0]!.data).toBe(serializeData(mConStr1([]), "Mesh"));
      // The payment is the output to the freelancer carrying the escrow id
      // as its inline datum (the payment tag); the change output, if any,
      // goes to the client's address, not the freelancer's.
      const payOutputs = claimBuilt.outputs.filter(
        (o) =>
          o.address === FREELANCER_ADDR &&
          datumCborOf(o) === serializeData(SEED_TX_HASH, "Mesh"),
      );
      expect(payOutputs).toHaveLength(1);
      expect(payOutputs[0]!.value.lovelace).toBe(AMOUNT);
      // The escrow closes: no output back to the script address.
      expect(
        claimBuilt.outputs.some((o) => o.address === record.escrowAddress),
      ).toBe(false);
    },
  );

  it.runIf(bundled)(
    "builds a Refund tx offline: validity strictly after the deadline, no Settings ref",
    async () => {
      const state: MockState = { locked: new Map(), byTxHash: new Map() };
      const client = contractFor(CLIENT_ADDR, state);

      const { built: lockBuilt, record } = await client.lockEscrow({
        freelancerAddress: FREELANCER_ADDR,
        amount: AMOUNT,
        deadline: DEADLINE,
      });
      const lockRecord = { ...record, lockTxHash: lockBuilt.txHash };
      const lockedUtxo = escrowUtxoFromLock(lockBuilt, record.escrowAddress);

      const refundBuilt = await client.refundEscrow(lockRecord, lockedUtxo, CLIENT_ADDR);
      // Validity starts strictly after the deadline (deadline + 1 ms).
      expect(refundBuilt.validity).toBeDefined();
      expect(refundBuilt.validity!.from ?? Number.POSITIVE_INFINITY).toBeGreaterThanOrEqual(
        DEADLINE + 1,
      );
      expect(refundBuilt.referenceInputs).toHaveLength(0);
      const spendRedeemers = refundBuilt.redeemers.filter((r) => r.tag === "SPEND");
      expect(spendRedeemers).toHaveLength(1);
      expect(spendRedeemers[0]!.data).toBe(serializeData(mConStr2([]), "Mesh"));
      // The payment is the output to the client carrying the escrow id as
      // its inline datum (the payment tag). The change output also goes to
      // the client — same address, no datum — so address alone cannot pick
      // the payment out; the tag is what distinguishes them.
      const payOutputs = refundBuilt.outputs.filter(
        (o) =>
          o.address === CLIENT_ADDR &&
          datumCborOf(o) === serializeData(SEED_TX_HASH, "Mesh"),
      );
      expect(payOutputs).toHaveLength(1);
      expect(payOutputs[0]!.value.lovelace).toBe(AMOUNT);
      // And the change output is really there (this is the case the tag
      // exists for): two outputs to the client in total.
      expect(
        refundBuilt.outputs.filter((o) => o.address === CLIENT_ADDR),
      ).toHaveLength(2);
    },
  );

  it.runIf(bundled)("refuses to build invalid escrow transactions", async () => {
    const state: MockState = { locked: new Map(), byTxHash: new Map() };
    const client = contractFor(CLIENT_ADDR, state);

    await expect(
      client.lockEscrow({ freelancerAddress: FREELANCER_ADDR, amount: 0n, deadline: DEADLINE }),
    ).rejects.toThrow("amount must be > 0");
    await expect(
      client.lockEscrow({
        freelancerAddress: FREELANCER_ADDR,
        amount: AMOUNT,
        deadline: Date.now() - 1000,
      }),
    ).rejects.toThrow("deadline must be a future");

    const { built: lockBuilt, record } = await client.lockEscrow({
      freelancerAddress: FREELANCER_ADDR,
      amount: AMOUNT,
      deadline: DEADLINE,
    });
    const lockRecord = { ...record, lockTxHash: lockBuilt.txHash };
    const lockedUtxo = escrowUtxoFromLock(lockBuilt, record.escrowAddress);

    // Claim before delivery is refused off-chain.
    await expect(
      client.claimEscrow(lockRecord, lockedUtxo, FREELANCER_ADDR),
    ).rejects.toThrow("not delivered");
    // Refund to the wrong address is refused off-chain.
    await expect(
      client.refundEscrow(lockRecord, lockedUtxo, FREELANCER_ADDR),
    ).rejects.toThrow("does not match the escrow datum");
    // Claim to the wrong freelancer address is refused off-chain.
    const deliveredDatum = {
      client: CLIENT_PKH,
      freelancer: FREELANCER_PKH,
      amount: AMOUNT,
      deadline: DEADLINE,
      delivered: true,
      escrowId: SEED_TX_HASH,
    };
    const deliveredUtxo = utxo(
      "44".repeat(32),
      0,
      record.escrowAddress,
      [
        { unit: "lovelace", quantity: AMOUNT.toString() },
        { unit: record.unit, quantity: "1" },
      ],
      serializeData(escrowDatumData(deliveredDatum), "Mesh"),
    );
    await expect(
      client.claimEscrow(lockRecord, deliveredUtxo, CLIENT_ADDR),
    ).rejects.toThrow("does not match the escrow datum");
  });
});
