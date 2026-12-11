// KerjaEscrow frontend: one screen, preprod, CIP-30 wallet + a Blockfrost
// API provider (Demeter Blockfrost port, or a legacy Blockfrost project ID).
//
// Nothing here is faked: every status, amount, and countdown comes from the
// chain (Blockfrost API) or from the escrow record the CLI wrote
// (escrow.json). Without a wallet + a provider key the action buttons stay
// disabled and say why. No key or seed is shipped with this page.
import {
  adaToLovelace,
  escrowStatus,
  formatCountdown,
  lovelaceToAda,
  shorten,
} from "./lib.js";
import {
  decodeEscrowDatum,
  decodeSettings,
  EscrowContract,
  findEscrowUtxo,
  findSettingsUtxo,
  settingsRefFor,
} from "/lib/index.js";
import { BlockfrostProvider, BrowserWallet } from "@meshsdk/core";

const $ = (id) => document.getElementById(id);
const logEl = $("log");
const CARDANOSCAN = "https://preprod.cardanoscan.io/transaction/";

const state = {
  provider: null,
  wallet: null,
  walletAddress: "",
  walletName: "",
  settingsDeployment: null,
  settingsRef: null,
  paused: null,
  record: null, // escrow.json contents, when the server has one
  datum: null, // decoded EscrowDatumData of the loaded escrow
  escrowUtxo: null,
  countdownTimer: null,
};

function log(msg, kind = "") {
  const stamp = new Date().toLocaleTimeString();
  logEl.textContent = `[${stamp}] ${msg}\n${logEl.textContent}`;
  logEl.className = `mono ${kind}`;
}

// Some chain errors (e.g. a Blockfrost 403) arrive without a `.message`;
// show the raw value instead of "undefined".
function errMsg(err) {
  return err?.message ?? String(err);
}

function setBadge(el, text, cls) {
  el.textContent = text;
  el.className = `badge ${cls}`;
}

function providerKey() {
  return ($("provider-key").value || "").trim();
}

// What the user pasted → what Mesh's BlockfrostProvider wants:
//   • a full URL → used as-is (privately hosted Blockfrost base URL)
//   • a legacy Blockfrost project ID ("preprod…") → passed raw; Mesh derives
//     the hosted endpoint + project_id header from the prefix
//   • anything else → a Demeter API key. Demeter's Blockfrost port puts the
//     key in the host (no key header), and a key only works on its port's
//     network — this page is preprod, so the port must be cardano-preprod.
function providerArg(key) {
  if (key.startsWith("http")) return key;
  if (key.startsWith("preprod")) return key;
  return `https://${key}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`;
}

function providerReady() {
  if (!state.provider) {
    log("No chain provider: save a Demeter API key first.", "error");
    return false;
  }
  return true;
}

async function makeProvider() {
  const key = providerKey();
  if (!key) {
    state.provider = null;
    return null;
  }
  state.provider = new BlockfrostProvider(providerArg(key));
  return state.provider;
}

function makeContract() {
  if (!state.provider || !state.wallet || !state.settingsRef) return null;
  return new EscrowContract({
    provider: state.provider,
    network: "preprod",
    wallet: state.wallet,
    settings: state.settingsRef,
  });
}

async function refreshPause() {
  const badge = $("pause-badge");
  if (!state.provider || !state.settingsRef) {
    state.paused = null;
    setBadge(badge, "pause: unknown (no Settings)", "unknown");
    return;
  }
  try {
    const utxo = await findSettingsUtxo(state.provider, state.settingsRef);
    if (!utxo) {
      state.paused = null;
      setBadge(badge, "pause: Settings not on chain", "unknown");
      return;
    }
    state.paused = decodeSettings(utxo.output.plutusData).state.paused;
    setBadge(
      badge,
      state.paused ? "PAUSED — claims blocked" : "live — claims open",
      state.paused ? "paused" : "live",
    );
  } catch (err) {
    state.paused = null;
    setBadge(badge, "pause: unreadable", "unknown");
    log(`Could not read the Settings pause flag: ${errMsg(err)}`, "error");
  }
}

function renderEscrow() {
  const view = $("escrow-view");
  const empty = $("escrow-empty");
  if (!state.datum) {
    view.hidden = true;
    empty.hidden = false;
    return;
  }
  view.hidden = false;
  empty.hidden = true;
  const d = state.datum;
  const status = escrowStatus(d, Date.now(), state.paused);
  $("escrow-status").textContent = status.label;
  $("escrow-amount").textContent = lovelaceToAda(d.amount);
  $("escrow-detail").textContent = status.detail;
  $("escrow-meta").textContent =
    `escrow id ${shorten(d.escrowId)} · client ${shorten(d.client)} · freelancer ${shorten(d.freelancer)}` +
    (state.record ? `\nlock tx ${state.record.lockTxHash}` : "");
  $("deliver-btn").disabled = !state.wallet || d.delivered;
  $("claim-btn").disabled = !state.wallet || !status.claimOpen;
  $("refund-btn").disabled = !state.wallet || !status.refundOpen;
  const hints = [];
  if (!state.wallet) hints.push("connect a wallet to act");
  if (d.delivered && state.paused) hints.push("claims are paused — refund still works after the deadline");
  if (!d.delivered && !status.refundOpen) hints.push("refund opens after the deadline");
  $("action-hint").textContent = hints.join(" · ");
  tickCountdown();
}

function tickCountdown() {
  if (!state.datum) return;
  $("escrow-countdown").textContent = formatCountdown(state.datum.deadline);
}

async function loadEscrowByRecord(record) {
  if (!providerReady()) return;
  state.record = record;
  const found = await findEscrowUtxo(
    state.provider,
    record.escrowAddress,
    record.escrowId,
  );
  if (!found) {
    state.datum = null;
    state.escrowUtxo = null;
    renderEscrow();
    log("Escrow record loaded, but no locked UTxO was found — the escrow is closed (claimed or refunded).");
    return;
  }
  state.datum = decodeEscrowDatum(found.output.plutusData);
  state.escrowUtxo = found;
  renderEscrow();
  log(`Loaded escrow ${shorten(record.escrowId)}: ${escrowStatus(state.datum, Date.now(), state.paused).label}.`);
}

async function loadEscrowByTxHash(txHash) {
  if (!providerReady()) return;
  const utxos = await state.provider.fetchUTxOs(txHash);
  const found = utxos.find((u) => u.output.plutusData !== undefined);
  if (!found) {
    log(`No output with an inline datum found in tx ${txHash}. Is that the Lock transaction?`, "error");
    return;
  }
  state.datum = decodeEscrowDatum(found.output.plutusData);
  state.escrowUtxo = found;
  state.record = null;
  renderEscrow();
  log("Loaded escrow from tx (read-only: actions need the escrow.json record with the seed UTxO).");
}

async function waitForTx(txHash, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await state.provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

async function submitBuilt(built) {
  // CIP-30 flow: the connected wallet signs the unsigned tx, the provider
  // submits it. `built.tx` is the unsigned CBOR hex.
  const signedTx = await state.wallet.signTx(built.tx);
  const txHash = await state.provider.submitTx(signedTx);
  log(`Submitted: ${CARDANOSCAN}${txHash}`);
  await waitForTx(txHash);
  return txHash;
}

async function refreshAll() {
  await refreshPause();
  if (state.record) await loadEscrowByRecord(state.record);
  else renderEscrow();
}

// --- wiring ---

function detectWallets() {
  const select = $("wallet-select");
  const api = window.cardano ?? {};
  const names = Object.keys(api).filter((n) => api[n]?.enable);
  select.innerHTML = names.length
    ? names.map((n) => `<option value="${n}">${n}</option>`).join("")
    : `<option value="">— no CIP-30 wallet found —</option>`;
  return names;
}

$("save-key-btn").addEventListener("click", async () => {
  const key = providerKey();
  if (!key) {
    log("Paste a Demeter API key first.", "error");
    return;
  }
  localStorage.setItem("kerjaescrow.providerKey", key);
  await makeProvider();
  log("Provider key saved (in this browser only).");
  await refreshAll();
});

$("connect-btn").addEventListener("click", async () => {
  const name = $("wallet-select").value;
  if (!name) {
    log("No CIP-30 wallet detected in this browser. Install Eternl or Lace and retry.", "error");
    return;
  }
  if (!providerReady()) return;
  try {
    state.wallet = await BrowserWallet.enable(name);
    state.walletName = name;
    state.walletAddress = await state.wallet.getChangeAddress();
    setBadge($("wallet-badge"), `wallet: ${name} · ${shorten(state.walletAddress)}`, "live");
    log(`Connected ${name} (${shorten(state.walletAddress)}).`);
    renderEscrow();
  } catch (err) {
    log(`Could not connect ${name}: ${errMsg(err)}`, "error");
  }
});

$("load-btn").addEventListener("click", async () => {
  const txHash = $("lock-tx").value.trim();
  if (!txHash) {
    log("Paste a Lock transaction hash first.", "error");
    return;
  }
  try {
    await loadEscrowByTxHash(txHash);
  } catch (err) {
    log(`Load failed: ${errMsg(err)}`, "error");
  }
});

$("create-btn").addEventListener("click", async () => {
  if (!providerReady() || !state.wallet) {
    log("Connect a wallet and save a Demeter API key first.", "error");
    return;
  }
  if (!state.settingsRef) {
    log("No Settings deployment loaded (settings.json missing on the server). Run `just settings-init` first.", "error");
    return;
  }
  const contract = makeContract();
  const freelancerAddress = $("freelancer-addr").value.trim();
  const deadlineMs = new Date($("deadline-input").value).getTime();
  const escrowId = $("escrow-id").value.trim() || undefined;
  let amount;
  try {
    amount = adaToLovelace($("amount-ada").value);
  } catch (err) {
    log(errMsg(err), "error");
    return;
  }
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs <= Date.now()) {
    log("Pick a deadline in the future.", "error");
    return;
  }
  try {
    log("Building the Lock transaction…");
    const { built, record } = await contract.lockEscrow({
      freelancerAddress,
      amount,
      deadline: deadlineMs,
      ...(escrowId ? { escrowId } : {}),
    });
    const txHash = await submitBuilt(built);
    state.record = { ...record, lockTxHash: txHash };
    $("lock-tx").value = txHash;
    log(`Escrow locked: ${lovelaceToAda(amount)} ADA. Policy ${record.policyId}.`, "ok");
    await loadEscrowByRecord(state.record);
  } catch (err) {
    log(`Lock failed: ${errMsg(err)}`, "error");
  }
});

$("deliver-btn").addEventListener("click", async () => {
  if (!state.wallet || !state.record || !state.escrowUtxo) {
    if (state.wallet && !state.record) log("This escrow was loaded by tx hash (read-only). Actions need the escrow.json record — put it in off-chain/escrow.json and reload the page.", "error");
    return;
  }
  try {
    log("Building the Deliver transaction (sign with the freelancer wallet)…");
    const built = await makeContract().deliverEscrow(state.record, state.escrowUtxo);
    const txHash = await submitBuilt(built);
    log(`Delivered. Tx ${txHash}`, "ok");
    await refreshAll();
  } catch (err) {
    log(`Deliver failed: ${errMsg(err)}`, "error");
  }
});

$("claim-btn").addEventListener("click", async () => {
  if (!state.wallet || !state.record || !state.escrowUtxo) {
    if (state.wallet && !state.record) log("This escrow was loaded by tx hash (read-only). Actions need the escrow.json record — put it in off-chain/escrow.json and reload the page.", "error");
    return;
  }
  try {
    log("Building the Claim transaction (sign with the client wallet)…");
    const built = await makeContract().claimEscrow(
      state.record,
      state.escrowUtxo,
      state.record.freelancerAddress,
    );
    const txHash = await submitBuilt(built);
    log(`Claimed: ${lovelaceToAda(state.record.amount)} ADA to the freelancer. Tx ${txHash}`, "ok");
    await refreshAll();
  } catch (err) {
    log(`Claim failed: ${errMsg(err)}`, "error");
  }
});

$("refund-btn").addEventListener("click", async () => {
  if (!state.wallet || !state.record || !state.escrowUtxo) {
    if (state.wallet && !state.record) log("This escrow was loaded by tx hash (read-only). Actions need the escrow.json record — put it in off-chain/escrow.json and reload the page.", "error");
    return;
  }
  try {
    log("Building the Refund transaction…");
    const built = await makeContract().refundEscrow(
      state.record,
      state.escrowUtxo,
      state.record.clientAddress,
    );
    const txHash = await submitBuilt(built);
    log(`Refunded: ${lovelaceToAda(state.record.amount)} ADA to the client. Tx ${txHash}`, "ok");
    await refreshAll();
  } catch (err) {
    log(`Refund failed: ${errMsg(err)}`, "error");
  }
});

// --- init ---

(async function init() {
  detectWallets();
  // Migrate the pre-Demeter storage key if that is all this browser has.
  const savedKey =
    localStorage.getItem("kerjaescrow.providerKey") ??
    localStorage.getItem("kerjaescrow.blockfrost") ??
    "";
  if (savedKey) {
    $("provider-key").value = savedKey;
    await makeProvider();
  }
  try {
    const res = await fetch("/settings.json");
    if (res.ok) {
      state.settingsDeployment = await res.json();
      state.settingsRef = settingsRefFor(state.settingsDeployment, 0);
      log("Settings deployment loaded from the server (settings.json).");
    }
  } catch {
    // no settings.json yet — Create stays disabled with a hint
  }
  try {
    const res = await fetch("/escrow.json");
    if (res.ok) {
      const record = await res.json();
      record.amount = BigInt(record.amount);
      $("lock-tx").value = record.lockTxHash;
      if (state.provider) await loadEscrowByRecord(record);
      else state.record = record;
    }
  } catch {
    // no escrow.json yet — nothing to auto-load
  }
  await refreshPause();
  renderEscrow();
  state.countdownTimer = setInterval(tickCountdown, 1000);
})();
