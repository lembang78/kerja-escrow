import { getBundledValidators, hasBundledBlueprint } from "./contract.js";
import {
  type EscrowRecord,
  getBundledEscrowValidators,
} from "./escrow.js";
import {
  createEscrowContractFromEnv,
  createGiftCardContractFromEnv,
  createWalletFromEnv,
  createWalletFromMnemonic,
  DEPLOYMENT_FILE,
  ESCROW_RECORD_FILE,
  type GiftCardEnv,
  loadDeployment,
  loadEnv,
  loadEscrowRecord,
  resolveNetwork,
  saveDeployment,
  saveEscrowRecord,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { chainTime, launchSettings } from "./settings.js";

// Runnable entry point for `just dev` / `npm start` and the Settings, gift
// card, and escrow commands. It submits real transactions when the blueprint
// is bundled and the required environment variables are present, and degrades
// to guidance otherwise. The blueprint is bundled from ../blueprint/plutus.json
// before this runs (the npm "pre" hooks call scripts/bundle-blueprint.mjs).
//
//   npm start                                 # status: blueprint + env + settings
//   npx tsx src/cli.ts settings-init [delayMs] # launch the Settings instance
//   npx tsx src/cli.ts pause | unpause         # propose + apply the pause flag
//   npx tsx src/cli.ts create <name> <lovelace>
//   npx tsx src/cli.ts redeem <createTxHash>
//   npx tsx src/cli.ts lock <freelancerAddr> <lovelace> <deadlineMs|ISO>
//   npx tsx src/cli.ts deliver | claim | refund | escrow-status

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const { giftCard, redeem } = getBundledValidators();
  const { escrowToken, escrow } = getBundledEscrowValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  gift_card (mint):  ${giftCard.length} hex chars`);
  console.log(`  redeem    (spend): ${redeem.length} hex chars`);
  console.log(`  escrow_token (mint): ${escrowToken.length} hex chars`);
  console.log(`  escrow    (spend): ${escrow.length} hex chars`);
  console.log("");

  const record = loadEscrowRecord();
  if (record !== null) {
    console.log(
      `Escrow record: ${Number(record.amount) / 1_000_000} ADA, ` +
        `deadline ${new Date(record.deadline).toISOString()}, ` +
        `lock tx ${record.lockTxHash.slice(0, 16)}…`,
    );
    console.log("");
  }

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }

  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  npx tsx src/cli.ts settings-init");
    return;
  }
  const { settings } = await createGiftCardContractFromEnv({ env: env.env, deployment });
  try {
    const state = await settings.read();
    console.log(`Settings: pause_protocol = ${state.paused}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending: pause_protocol = ${state.pending.paused} (apply after ${at})`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
}

function requireEnv(): GiftCardEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: ` +
        "npx tsx src/cli.ts settings-init",
    );
  }
  return createGiftCardContractFromEnv({ env, deployment });
}

async function settingsInit(applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);

  // On a local devnet, top the wallet up from the faucet so a fresh wallet has
  // funds + collateral. Amount is in ADA. No-op (and not needed) on Blockfrost.
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }

  const { built, deployment } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
  });
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);
  saveDeployment(deployment);

  console.log("Settings launched with pause_protocol = false.");
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}; gift cards are bound to it.`);
}

async function setPaused(paused: boolean): Promise<void> {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();

  // The settings validator rejects a proposal that doesn't change the value.
  const state = await settings.read();
  if (state.paused === paused && state.pending === null) {
    console.log(`Already pause_protocol = ${paused}; nothing to do.`);
    return;
  }

  let applyAfter: number;
  if (state.pending?.paused === paused) {
    applyAfter = state.pending.applyAfter;
    console.log(`pause_protocol = ${paused} is already proposed; applying it.`);
  } else {
    const proposal = await settings.proposePaused(paused);
    await proposal.built.sign();
    await proposal.built.submit();
    const proposeTx = proposal.built.txHash;
    console.log(`Proposed pause_protocol = ${paused}.`);
    console.log(`  tx: ${proposeTx}`);
    await waitForTx(provider, proposeTx, address);
    applyAfter = proposal.applyAfter;
  }

  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, applyAfter);

  const apply = await settings.apply();
  await apply.sign();
  await apply.submit();
  const applyTx = apply.txHash;
  await waitForTx(provider, applyTx, address);
  console.log(`Applied: pause_protocol = ${paused}.`);
  console.log(`  tx: ${applyTx}`);
}

async function create(tokenName: string, lovelace: string): Promise<void> {
  const { contract, wallet, provider } = await connect();

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000"); // 10,000 ADA
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const built = await contract.createGiftCard(tokenName, { lovelace: BigInt(lovelace) });
  await built.sign(); // the wallet signs
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);

  console.log(`Gift card "${tokenName}" created.`);
  console.log(`  tx: ${txHash}`);
  console.log("Redeem it with:");
  console.log(`  npx tsx src/cli.ts redeem ${txHash}`);
}

async function redeem(createTxHash: string): Promise<void> {
  const { contract, provider, wallet } = await connect();

  const giftCardUtxo = await contract.getGiftCardUtxo(createTxHash);
  if (giftCardUtxo === undefined) {
    throw new Error(
      `No gift-card UTxO (output with an inline datum) found in tx ${createTxHash}.`,
    );
  }

  const built = await contract.redeemGiftCard(giftCardUtxo);
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, await wallet.getChangeAddress());

  console.log("Gift card redeemed; assets released to your wallet.");
  console.log(`  tx: ${txHash}`);
}

// --- Escrow (KerjaEscrow) ---

/** The freelancer's mnemonic, when the run uses a second wallet for them. */
function freelancerMnemonic(): string[] | null {
  const raw = (process.env.FREELANCER_MNEMONIC ?? "").trim();
  return raw ? raw.split(/\s+/) : null;
}

/**
 * Connect an EscrowContract with the wallet for `role`: the client wallet
 * (MNEMONIC) for Lock/Claim/Refund, the freelancer wallet
 * (FREELANCER_MNEMONIC when set, else MNEMONIC with a warning) for Deliver.
 */
async function connectEscrow(role: "client" | "freelancer") {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: ` +
        "npx tsx src/cli.ts settings-init",
    );
  }
  let mnemonic = env.mnemonic;
  if (role === "freelancer") {
    const freelancer = freelancerMnemonic();
    if (freelancer) {
      mnemonic = freelancer;
    } else {
      console.log(
        "Note: FREELANCER_MNEMONIC is not set, using MNEMONIC — that wallet " +
          "must be the freelancer's, or Deliver will fail on-chain.",
      );
    }
  }
  const { wallet, provider } = await createWalletFromMnemonic(env, mnemonic);
  const { contract, settings } = await createEscrowContractFromEnv({
    env,
    deployment,
    wallet,
    provider,
  });
  return { contract, settings, wallet, provider, env };
}

function requireEscrowRecord(): EscrowRecord {
  const record = loadEscrowRecord();
  if (record === null) {
    throw new Error(
      `No escrow record (${ESCROW_RECORD_FILE} missing). Lock an escrow first: ` +
        "npx tsx src/cli.ts lock <freelancerAddress> <lovelace> <deadlineMs|ISO>",
    );
  }
  return record;
}

async function findLockedEscrowUtxo(
  contract: Awaited<ReturnType<typeof connectEscrow>>["contract"],
  record: EscrowRecord,
) {
  // Scan the script address for the CURRENT escrow UTxO. The Lock tx's
  // output is stale after Deliver spends it (its datum still says
  // delivered=false), so it must not win over the live UTxO — that made
  // Claim refuse a delivered escrow on preprod (11 Dec 2026).
  const found = await contract.findLockedEscrow(record.escrowAddress, record.escrowId);
  if (found === undefined) {
    throw new Error(
      `No locked escrow UTxO found at ${record.escrowAddress} for escrow ` +
        `${record.escrowId} — it may already be closed (claimed/refunded).`,
    );
  }
  return found.utxo;
}

function parseDeadline(raw: string): number {
  const asNumber = Number(raw);
  if (Number.isSafeInteger(asNumber)) return asNumber;
  const asDate = Date.parse(raw);
  if (Number.isSafeInteger(asDate)) return asDate;
  throw new Error(
    `usage: lock <freelancerAddress> <lovelace> <deadlineMs|ISO date> — ` +
      `deadline "${raw}" is neither POSIX ms nor a parseable date`,
  );
}

async function lock(
  freelancerAddress: string,
  lovelace: string,
  deadlineRaw: string,
): Promise<void> {
  const { contract, provider, wallet } = await connectEscrow("client");
  const amount = BigInt(lovelace);
  const deadline = parseDeadline(deadlineRaw);

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000"); // 10,000 ADA
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const { built, record } = await contract.lockEscrow({
    freelancerAddress,
    amount,
    deadline,
  });
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, address);
  saveEscrowRecord({ ...record, lockTxHash: txHash });

  console.log(`Escrow locked: ${Number(amount) / 1_000_000} ADA for ${freelancerAddress}.`);
  console.log(`  escrow id: ${record.escrowId}`);
  console.log(`  policy id: ${record.policyId}`);
  console.log(`  script address: ${record.escrowAddress}`);
  console.log(`  deadline: ${new Date(deadline).toISOString()}`);
  console.log(`  tx: ${txHash}`);
  console.log(`  record saved to ${ESCROW_RECORD_FILE}; run Deliver / Claim / Refund against it.`);
}

async function deliver(): Promise<void> {
  const { contract, provider, wallet } = await connectEscrow("freelancer");
  const record = requireEscrowRecord();
  const escrowUtxo = await findLockedEscrowUtxo(contract, record);

  const built = await contract.deliverEscrow(record, escrowUtxo);
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, await wallet.getChangeAddress());

  console.log("Escrow marked delivered.");
  console.log(`  tx: ${txHash}`);
  console.log("The client can now approve and claim it.");
}

async function claim(): Promise<void> {
  const { contract, provider, wallet } = await connectEscrow("client");
  const record = requireEscrowRecord();
  const escrowUtxo = await findLockedEscrowUtxo(contract, record);

  const built = await contract.claimEscrow(record, escrowUtxo, record.freelancerAddress);
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, await wallet.getChangeAddress());

  console.log(
    `Escrow claimed: ${Number(record.amount) / 1_000_000} ADA paid to ${record.freelancerAddress}.`,
  );
  console.log(`  tx: ${txHash}`);
}

async function refund(): Promise<void> {
  const { contract, provider, wallet } = await connectEscrow("client");
  const record = requireEscrowRecord();
  const now = await chainTime(provider);
  if (now < record.deadline) {
    const waitMs = record.deadline - now;
    const mins = Math.ceil(waitMs / 60_000);
    console.log(
      `Refund is not open yet: the deadline is ${new Date(record.deadline).toISOString()} ` +
        `(about ${mins} min from the chain's now). Nothing was submitted.`,
    );
    return;
  }
  const escrowUtxo = await findLockedEscrowUtxo(contract, record);

  const built = await contract.refundEscrow(record, escrowUtxo, record.clientAddress);
  await built.sign();
  await built.submit();
  const { txHash } = built;
  await waitForTx(provider, txHash, await wallet.getChangeAddress());

  console.log(
    `Escrow refunded: ${Number(record.amount) / 1_000_000} ADA back to ${record.clientAddress}.`,
  );
  console.log(`  tx: ${txHash}`);
}

async function escrowStatus(): Promise<void> {
  const { contract, settings } = await connectEscrow("client");
  const record = loadEscrowRecord();
  if (record === null) {
    console.log(`No escrow record (${ESCROW_RECORD_FILE} missing). Lock one first:`);
    console.log("  npx tsx src/cli.ts lock <freelancerAddress> <lovelace> <deadlineMs|ISO>");
    return;
  }
  let paused: boolean | null = null;
  try {
    paused = (await settings.read()).paused;
  } catch {
    paused = null;
  }
  const found = await contract.findLockedEscrow(record.escrowAddress, record.escrowId);
  const ada = Number(record.amount) / 1_000_000;
  console.log(`Escrow ${record.escrowId.slice(0, 16)}…`);
  console.log(`  amount: ${ada} ADA`);
  console.log(`  deadline: ${new Date(record.deadline).toISOString()}`);
  if (found === undefined) {
    console.log("  status: CLOSED (no locked UTxO — claimed or refunded)");
  } else {
    console.log(`  status: ${found.datum.delivered ? "DELIVERED" : "LOCKED"}`);
    console.log(`  lock tx: ${record.lockTxHash}`);
  }
  console.log(
    `  pause: ${paused === null ? "unknown (Settings UTxO not readable)" : paused ? "PAUSED — claims blocked, refunds still work" : "live"}`,
  );
  console.log(`  script address: ${record.escrowAddress}`);
  console.log(`  policy id: ${record.policyId}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      await printStatus();
      break;
    case "settings-init": {
      const delay = Number(args[0] ?? "0");
      if (!Number.isSafeInteger(delay) || delay < 0) {
        throw new Error("usage: settings-init [applyDelayMs]");
      }
      await settingsInit(delay);
      break;
    }
    case "pause":
      await setPaused(true);
      break;
    case "unpause":
      await setPaused(false);
      break;
    case "create":
      if (args.length < 2) {
        throw new Error("usage: create <tokenName> <lovelace>");
      }
      await create(args[0]!, args[1]!);
      break;
    case "redeem":
      if (args.length < 1) {
        throw new Error("usage: redeem <createTxHash>");
      }
      await redeem(args[0]!);
      break;
    case "lock":
      if (args.length < 3) {
        throw new Error(
          "usage: lock <freelancerAddress> <lovelace> <deadlineMs|ISO date>",
        );
      }
      await lock(args[0]!, args[1]!, args[2]!);
      break;
    case "deliver":
      await deliver();
      break;
    case "claim":
      await claim();
      break;
    case "refund":
      await refund();
      break;
    case "escrow-status":
      await escrowStatus();
      break;
    default:
      throw new Error(
        `Unknown command "${command}". ` +
          "Use: status | settings-init | pause | unpause | create | redeem | " +
          "lock | deliver | claim | refund | escrow-status",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
