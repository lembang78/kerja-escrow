// Pure helpers for the KerjaEscrow frontend. No imports, no DOM, no chain
// access — so they are unit-tested with `node --test` (see lib.test.mjs)
// and reused by app.js.

/** Lovelace -> ADA, as a short human string ("50", "50.5", "0.25"). */
export function lovelaceToAda(lovelace) {
  const ada = Number(lovelace) / 1_000_000;
  return Number.isInteger(ada) ? String(ada) : ada.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

/** ADA (decimal string/number) -> lovelace bigint. Throws on bad input. */
export function adaToLovelace(ada) {
  const s = String(ada).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) {
    throw new Error(`Invalid ADA amount "${ada}": use a number with at most 6 decimals`);
  }
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * 1_000_000n + BigInt((frac + "000000").slice(0, 6));
}

/** "1d 2h 3m 4s" until `deadlineMs`, or "passed … ago" once it has passed. */
export function formatCountdown(deadlineMs, nowMs = Date.now()) {
  const diff = deadlineMs - nowMs;
  const abs = Math.abs(diff);
  const s = Math.floor(abs / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0 || d > 0) parts.push(`${m}m`);
  parts.push(`${sec}s`);
  const text = parts.join(" ");
  return diff >= 0 ? text : `${text} ago`;
}

/**
 * The escrow's display state. `datum` is a decoded EscrowDatumData (or null
 * when no locked UTxO exists — the escrow is closed), `paused` is the
 * Settings pause flag (null when unknown).
 */
export function escrowStatus(datum, nowMs, paused) {
  if (datum === null) {
    return { label: "CLOSED", detail: "Claimed or refunded — no locked UTxO.", refundOpen: false, claimOpen: false };
  }
  const refundOpen = nowMs > datum.deadline;
  if (datum.delivered) {
    if (paused === true) {
      return { label: "DELIVERED · PAUSED", detail: "Delivered, but claims are paused. Refund still works after the deadline.", refundOpen, claimOpen: false };
    }
    return { label: "DELIVERED", detail: "Delivered — the client can approve and the freelancer can claim.", refundOpen, claimOpen: true };
  }
  if (refundOpen) {
    return { label: "LOCKED · REFUND OPEN", detail: "Deadline passed and not delivered — anyone can refund the client.", refundOpen, claimOpen: false };
  }
  return { label: "LOCKED", detail: "Waiting for the freelancer to mark delivery.", refundOpen, claimOpen: false };
}

/** Shorten a bech32 address / hash for display: first 12 … last 8. */
export function shorten(value) {
  if (!value || value.length <= 24) return value ?? "";
  return `${value.slice(0, 12)}…${value.slice(-8)}`;
}
