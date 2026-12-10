// Unit tests for frontend/lib.js (pure helpers, no browser needed).
// Run: node --test frontend/lib.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import {
  adaToLovelace,
  escrowStatus,
  formatCountdown,
  lovelaceToAda,
  shorten,
} from "./lib.js";

test("lovelaceToAda / adaToLovelace round-trip", () => {
  assert.equal(lovelaceToAda(50_000_000n), "50");
  assert.equal(lovelaceToAda(50_500_000n), "50.5");
  assert.equal(lovelaceToAda(1n), "0.000001");
  assert.equal(adaToLovelace("50"), 50_000_000n);
  assert.equal(adaToLovelace("50.5"), 50_500_000n);
  assert.equal(adaToLovelace("0.000001"), 1n);
  assert.throws(() => adaToLovelace("1.0000001"), /at most 6 decimals/);
  assert.throws(() => adaToLovelace("abc"), /Invalid ADA amount/);
});

test("formatCountdown counts down and reports passed time", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatCountdown(now + 90_000, now), "1m 30s");
  assert.equal(formatCountdown(now + 90061_000, now), "1d 1h 1m 1s");
  assert.equal(formatCountdown(now - 3_600_000, now), "1h 0m 0s ago");
});

test("escrowStatus labels every state", () => {
  const now = 1_700_000_000_000;
  const locked = { delivered: false, deadline: now + 3_600_000 };
  const delivered = { delivered: true, deadline: now + 3_600_000 };
  const overdue = { delivered: false, deadline: now - 1_000 };

  assert.equal(escrowStatus(locked, now, false).label, "LOCKED");
  assert.equal(escrowStatus(locked, now, false).claimOpen, false);
  assert.equal(escrowStatus(delivered, now, false).label, "DELIVERED");
  assert.equal(escrowStatus(delivered, now, false).claimOpen, true);
  assert.equal(escrowStatus(delivered, now, true).label, "DELIVERED · PAUSED");
  assert.equal(escrowStatus(delivered, now, true).claimOpen, false);
  assert.equal(escrowStatus(overdue, now, false).label, "LOCKED · REFUND OPEN");
  assert.equal(escrowStatus(overdue, now, false).refundOpen, true);
  assert.equal(escrowStatus(null, now, false).label, "CLOSED");
});

test("shorten truncates long identifiers", () => {
  assert.equal(shorten("addr_test1" + "ab".repeat(30)), "addr_test1ab…abababab");
  assert.equal(shorten("short"), "short");
});
