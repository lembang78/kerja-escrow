import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { GiftCardContract } from "./contract.js";
import {
  EscrowContract,
  type EscrowRecord,
} from "./escrow.js";
import { chainTime, ProtocolSettings, type SettingsDeployment } from "./settings.js";

// Node-only helpers: reading configuration from the environment, persisting the
// Settings deployment, and wiring up a provider + wallet. Importing this in a
// browser bundle would pull in `node:fs` (via dotenv); frontends import the
// package root ("." → ./contract + ./settings), which already carries the
// bundled blueprint, and build their own BrowserWallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env, which is the cardano-init interface contract's connection
// seam — this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no Blockfrost project
//     id is needed, and the devnet's faucet (YACI_ADMIN_URL) can fund wallets.
//   • INDEXER_URL absent → talk to a public provider (Blockfrost API), which
//     needs DEMETER_API_KEY (primary: a Demeter Blockfrost port, since hosted
//     Blockfrost signups closed 1 Dec 2026) or, as a legacy fallback,
//     BLOCKFROST_PROJECT_ID.
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "demeter"; url: string }
  | { kind: "blockfrost"; projectId: string };

/**
 * Demeter Blockfrost port URL for a network. The API key goes in the host —
 * there is no key header — and a key only works on its own port's network,
 * so the port must be created for the same network as CARDANO_NETWORK.
 * Mesh's BlockfrostProvider treats a string starting with "http" as a
 * privately hosted Blockfrost base URL, which is exactly this form.
 */
export function demeterBlockfrostUrl(apiKey: string, network: Network): string {
  return `https://${apiKey}.cardano-${network}.blockfrost-m1.dmtr.host/api/v0`;
}

export type GiftCardEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
};

export type EnvResult =
  | { ok: true; env: GiftCardEnv }
  | { ok: false; missing: string[] };

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for CARDANO_NETWORK + the infrastructure connection details,
 * and the gitignored `.env.local` for secrets) without overriding anything
 * already set in `process.env`.
 *
 * Connecting to a local devnet (INDEXER_URL set): requires MNEMONIC.
 * Connecting to a public provider (INDEXER_URL absent): requires
 * DEMETER_API_KEY (or legacy BLOCKFROST_PROJECT_ID) and MNEMONIC.
 * CARDANO_NETWORK is optional (preview | preprod | mainnet; default preview)
 * and must match the network the Demeter Blockfrost port was created for.
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preview") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS))
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  // The connection seam: a local devnet (INDEXER_URL) wins over the public
  // provider; a Demeter key wins over a legacy Blockfrost project id.
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const demeterApiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    const projectId = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
    if (demeterApiKey) {
      provider = {
        kind: "demeter",
        url: demeterBlockfrostUrl(demeterApiKey, network),
      };
    } else if (projectId) {
      provider = { kind: "blockfrost", projectId };
    } else {
      missing.push(
        "DEMETER_API_KEY (or legacy BLOCKFROST_PROJECT_ID, or start a local devnet: INDEXER_URL)",
      );
      provider = { kind: "blockfrost", projectId };
    }
  }

  // A signing wallet is needed in both modes.
  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  if (config.kind === "demeter") {
    // Full base URL (key in the host); Mesh sends no project_id header.
    return new BlockfrostProvider(config.url);
  }
  return new BlockfrostProvider(config.projectId);
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: GiftCardEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * Where the Settings deployment is persisted. It names public chain data (a
 * seed UTxO and a key hash), so committing it is safe; it is per network, and
 * a reset devnet needs a fresh `just settings-init`.
 */
export const DEPLOYMENT_FILE = "settings.json";

export function loadDeployment(path = DEPLOYMENT_FILE): SettingsDeployment | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as SettingsDeployment;
}

export function saveDeployment(
  deployment: SettingsDeployment,
  path = DEPLOYMENT_FILE,
): void {
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
}

/**
 * Wire up a provider (Yaci devnet or Blockfrost, per the environment) and a
 * mnemonic-backed MeshWallet. The wallet is initialized and ready to use.
 */
export async function createWalletFromEnv(env: GiftCardEnv): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { wallet, provider } = await createWalletFromMnemonic(
    env,
    env.mnemonic,
  );
  return { wallet, provider };
}

/**
 * Wire up a provider and a MeshWallet from an explicit mnemonic. The wallet
 * and the contracts share this one provider object on purpose (see
 * `createWalletFromEnv`).
 */
export async function createWalletFromMnemonic(
  env: GiftCardEnv,
  mnemonic: string[],
): Promise<{ wallet: MeshWallet; provider: ChainProvider }> {
  // The wallet and the contracts share this one provider object on purpose:
  // MeshWallet reads its UTxOs through the provider's shared cache (kept for
  // 10 s), and a submit clears that cache, so the next build sees the UTxOs
  // the last one spent as gone.
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic },
  });
  await wallet.init();
  return { wallet, provider };
}

/**
 * Wire up the provider, a wallet, the Settings instance in `deployment`, and
 * an EscrowContract gated by it. Backend convenience; a frontend constructs
 * ProtocolSettings / EscrowContract directly with its own wallet. The wallet
 * is the caller's: the client wallet for Lock/Claim/Refund, the freelancer
 * wallet for Deliver.
 */
export async function createEscrowContractFromEnv(options: {
  env: GiftCardEnv;
  deployment: SettingsDeployment;
  wallet: MeshWallet;
  provider: ChainProvider;
}): Promise<{
  contract: EscrowContract;
  settings: ProtocolSettings;
}> {
  const { env, deployment, wallet, provider } = options;
  const network = await resolveNetwork(env, provider);

  const settings = new ProtocolSettings({ provider, wallet, network, deployment });
  const contract = new EscrowContract({
    provider,
    network,
    wallet,
    settings: settings.ref,
  });

  return { contract, settings };
}

/**
 * Where the escrow record is persisted. It names public chain data (a seed
 * UTxO, key hashes, addresses, the lock tx hash), so committing it is safe;
 * it is per escrow, and a new Lock overwrites it. Deliver/Claim/Refund read
 * it back — they need the seed UTxO to re-derive the mint policy.
 */
export const ESCROW_RECORD_FILE = "escrow.json";

export function loadEscrowRecord(path = ESCROW_RECORD_FILE): EscrowRecord | null {
  if (!existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf-8")) as EscrowRecord;
  // JSON stores the lovelace amount as a decimal string (BigInt is not JSON).
  return { ...raw, amount: BigInt(raw.amount as unknown as string) };
}

export function saveEscrowRecord(
  record: EscrowRecord,
  path = ESCROW_RECORD_FILE,
): void {
  writeFileSync(
    path,
    `${JSON.stringify(
      { ...record, amount: record.amount.toString() },
      null,
      2,
    )}\n`,
  );
}
export async function createGiftCardContractFromEnv(options: {
  env: GiftCardEnv;
  deployment: SettingsDeployment;
}): Promise<{
  contract: GiftCardContract;
  settings: ProtocolSettings;
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { env, deployment } = options;
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);

  const settings = new ProtocolSettings({ provider, wallet, network, deployment });
  const contract = new GiftCardContract({
    provider,
    network,
    wallet,
    settings: settings.ref,
  });

  return { contract, settings, wallet, provider };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). Indexers
 * return 404 for a not-yet-included tx, so errors are retried. With `address`,
 * also wait until that address lists the tx's outputs: a public indexer can
 * serve a tx before its address index catches up, and the next command would
 * see a stale wallet.
 */
export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await provider.fetchUTxOs(txHash)).length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash))
      )
        return;
    } catch {
      // not indexed yet
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/**
 * Wait until the chain (its latest block) reaches `time` (POSIX ms), so a
 * validity range starting there is accepted.
 */
export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(2000);
  }
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op on Blockfrost (use a pre-funded wallet
 * there). Requires YACI_ADMIN_URL to have been published to ../.env by the
 * devnet's `just dev`.
 *
 * `ada` is the amount in **ADA** (Yaci's topup unit), not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
