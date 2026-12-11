import { afterEach, describe, expect, it } from "vitest";

import { demeterBlockfrostUrl, loadEnv } from "./node.js";

// Provider selection from the environment (.env seam): INDEXER_URL (local
// devnet) wins, then DEMETER_API_KEY (Demeter Blockfrost port), then the
// legacy BLOCKFROST_PROJECT_ID. No network access in these tests.

const KEYS = [
  "CARDANO_NETWORK",
  "INDEXER_URL",
  "YACI_ADMIN_URL",
  "DEMETER_API_KEY",
  "BLOCKFROST_PROJECT_ID",
  "MNEMONIC",
] as const;

const saved = new Map<string, string | undefined>();

function setEnv(vars: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const key of KEYS) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    if (key in vars) process.env[key] = vars[key];
    else delete process.env[key];
  }
}

afterEach(() => {
  for (const key of KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

const MNEMONIC = "test test test test test test test test test test test junk";

describe("demeterBlockfrostUrl", () => {
  it("puts the key in the host for the port's network", () => {
    expect(demeterBlockfrostUrl("dmtr_example", "preprod")).toBe(
      "https://dmtr_example.cardano-preprod.blockfrost-m1.dmtr.host/api/v0",
    );
    expect(demeterBlockfrostUrl("dmtr_example", "preview")).toBe(
      "https://dmtr_example.cardano-preview.blockfrost-m1.dmtr.host/api/v0",
    );
  });
});

describe("loadEnv provider selection", () => {
  it("uses the Demeter Blockfrost port URL when DEMETER_API_KEY is set", () => {
    setEnv({
      CARDANO_NETWORK: "preprod",
      DEMETER_API_KEY: "dmtr_example",
      MNEMONIC,
    });
    const result = loadEnv([]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.provider).toEqual({
        kind: "demeter",
        url: "https://dmtr_example.cardano-preprod.blockfrost-m1.dmtr.host/api/v0",
      });
    }
  });

  it("prefers DEMETER_API_KEY over a legacy BLOCKFROST_PROJECT_ID", () => {
    setEnv({
      CARDANO_NETWORK: "preprod",
      DEMETER_API_KEY: "dmtr_example",
      BLOCKFROST_PROJECT_ID: "preprodLegacyExample",
      MNEMONIC,
    });
    const result = loadEnv([]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.env.provider.kind).toBe("demeter");
  });

  it("keeps BLOCKFROST_PROJECT_ID working as the legacy fallback", () => {
    setEnv({
      CARDANO_NETWORK: "preprod",
      BLOCKFROST_PROJECT_ID: "preprodLegacyExample",
      MNEMONIC,
    });
    const result = loadEnv([]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.provider).toEqual({
        kind: "blockfrost",
        projectId: "preprodLegacyExample",
      });
    }
  });

  it("lets a local devnet (INDEXER_URL) win over both keys", () => {
    setEnv({
      CARDANO_NETWORK: "preprod",
      INDEXER_URL: "http://localhost:8080/api/v1/",
      DEMETER_API_KEY: "dmtr_example",
      MNEMONIC,
    });
    const result = loadEnv([]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.env.provider.kind).toBe("yaci");
  });

  it("names DEMETER_API_KEY first when no provider key is set", () => {
    setEnv({ CARDANO_NETWORK: "preprod", MNEMONIC });
    const result = loadEnv([]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing.join(" ")).toContain("DEMETER_API_KEY");
    }
  });
});
