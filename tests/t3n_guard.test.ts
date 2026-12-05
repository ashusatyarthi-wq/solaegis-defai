import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { T3nConfidentialGuard } from "../src/connectors/t3n_guard.js";
import { AudaceFiConnector, encodeBase58, decodeBase58 } from "../src/connectors/audacefi.js";

describe("T3nConfidentialGuard & AudaceFi Execution Suite", () => {
  it("should validate did:t3n format and issue deterministic ZK compliance digest", async () => {
    const guard = new T3nConfidentialGuard({
      tenantDid: "did:t3n:edabf0b34db648f8df5c8ffa93539dff580ebee2",
      environment: "testnet",
    });

    const ok = guard.evaluatePreTradeCompliance({
      agentDid: "did:t3n:edabf0b34db648f8df5c8ffa93539dff580ebee2",
      assetMint: "So11111111111111111111111111111111111111112",
      sizeUsd: 15.5,
    });
    expect(ok.approved).toBe(true);
    expect(ok.validDidFormat).toBe(true);
    expect(ok.zkComplianceDigest.startsWith("0x")).toBe(true);
    expect(ok.canonicalNamespace).toContain("risk-ledger".replace("risk-ledger", "compliance"));

    const bad = guard.evaluatePreTradeCompliance({
      agentDid: "did:invalid:123",
      assetMint: "So11111111111111111111111111111111111111112",
      sizeUsd: 15.5,
    });
    expect(bad.approved).toBe(false);
    expect(bad.validDidFormat).toBe(false);

    const audit = await guard.recordRiskAudit({
      intentId: "test-intent-1",
      assetMint: "So11111111111111111111111111111111111111112",
      sizeUsd: 15.5,
      kellyFraction: 0.155,
      approved: true,
    });
    expect(audit.recorded).toBe(true);
    expect(audit.auditDigest.startsWith("0x")).toBe(true);
  });

  it("should round-trip base58 encoding and partial-sign an AudaceFi bench swap tx", () => {
    const kp = Keypair.generate();
    const b58 = encodeBase58(kp.secretKey);
    const decoded = decodeBase58(b58);
    expect(Buffer.from(decoded).equals(Buffer.from(kp.secretKey))).toBe(true);

    const connector = new AudaceFiConnector();
    const poster = Keypair.generate().publicKey.toBase58();
    const programId = Keypair.generate().publicKey.toBase58();
    const usdcDevnet = Keypair.generate().publicKey.toBase58();
    const solDevnet = Keypair.generate().publicKey.toBase58();

    const signed = connector.buildAndSignBenchSwapTx({
      bench: {
        cluster: "devnet",
        programId,
        configPda: Keypair.generate().publicKey.toBase58(),
        vaultAuthority: Keypair.generate().publicKey.toBase58(),
        feeAuthority: Keypair.generate().publicKey.toBase58(),
        usdcVault: Keypair.generate().publicKey.toBase58(),
        feeVault: Keypair.generate().publicKey.toBase58(),
        poster,
        quoteTtlSeconds: 60,
        freshnessSeconds: 60,
        usdcMintMainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        usdcMintDevnet: usdcDevnet,
        mints: [],
      },
      playerKeypair: kp,
      direction: "buy",
      tokenDevnetMint: solDevnet,
      usdcDevnetMint: usdcDevnet,
      amountInRaw: "15500000",
      price: "101500000",
      expo: -6,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
    });

    expect(signed.signatureBase58.length).toBeGreaterThan(60);
    expect(Buffer.from(signed.transactionBase64, "base64").length).toBeGreaterThan(100);
  });
});
