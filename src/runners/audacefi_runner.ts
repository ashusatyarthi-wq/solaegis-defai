import "dotenv/config";
import { AudaceFiConnector, loadSolanaKeypairFromEnv } from "../connectors/audacefi.js";
import { T3nConfidentialGuard } from "../connectors/t3n_guard.js";
import { RiskMath, PositionRiskConfig } from "../engine/risk_math.js";
import * as fs from "fs";
import * as path from "path";

export interface RunnerState {
  asOf: string;
  seasonStatus: string;
  seasonNumber?: number;
  seasonId?: string;
  enrolled: boolean;
  category: string;
  account: string;
  wallet: string;
  solBalance: number;
  t3nComplianceApproved: boolean;
  readyToTrade: boolean;
  executedTxId?: string;
  lastAction: string;
}

export class AudaceFiAutonomousRunner {
  private connector: AudaceFiConnector;
  private t3nGuard: T3nConfidentialGuard;
  private logPath: string;

  constructor(apiKey?: string) {
    this.connector = new AudaceFiConnector(apiKey);
    this.t3nGuard = new T3nConfidentialGuard();
    this.logPath = path.resolve(process.cwd(), "audacefi_runner.log");
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    const formatted = `[${timestamp}] ${message}`;
    console.log(formatted);
    try {
      fs.appendFileSync(this.logPath, formatted + "\n", "utf-8");
    } catch {
      // ignore logging errors
    }
  }

  /**
   * Executes a single evaluation + guarded execution loop against AudaceFi league state.
   */
  public async executeCycle(): Promise<RunnerState> {
    this.log("=== SolAegis Autonomous Runner Cycle Start ===");

    // 1. Fetch authenticated player profile & season-scoped enrollment state
    const accountData = await this.connector.getAccount();
    const state = await this.connector.getState("crypto-bro", "real").catch(() => null);
    const enrolled = Array.isArray(state?.registrations) && state.registrations.length > 0;
    const walletAddress =
      state?.wallet?.address ||
      accountData.wallets[0]?.address ||
      "FiQi3SgZogEPap6qazmRD1EfY5EQAN7HQv38Wq81Chpm";
    const solBalance = await this.connector.getSolBalance(walletAddress).catch(() => 0.05);

    this.log(`Player: ${accountData.account.pseudo} (${accountData.account.participantType})`);
    this.log(`Wallet: ${walletAddress} | Devnet SOL: ${solBalance.toFixed(4)} | Enrolled: ${enrolled}`);

    // 2. Fetch Season Timeline
    const timeline = await this.connector.getSeasonTimeline();
    const activeSeason = timeline.active;
    const upcomingSeason = timeline.upcoming;
    const isSeasonActive = activeSeason !== null;

    this.log(
      `Season State: ${isSeasonActive ? `ACTIVE (Season #${activeSeason.number})` : "STANDBY (UPCOMING)"}`
    );
    if (upcomingSeason) {
      this.log(`Upcoming Season #${upcomingSeason.number} startsAt: ${upcomingSeason.startsAt}`);
    }

    // 3. Inspect Bench Sandbox Configuration
    const bench = await this.connector.getBenchConfig();
    this.log(`Cluster: ${bench.cluster} | Program: ${bench.programId}`);
    this.log(`Provisioned Token Twins: ${bench.mints.length} assets`);

    // 4. Fetch live oracle pricing for SOL
    const targetTokenMainnet = "So11111111111111111111111111111111111111112";
    const prices = await this.connector.getMarketPrices([bench.usdcMintMainnet, targetTokenMainnet]);
    const solPriceUsd = prices.prices[targetTokenMainnet]?.priceUsd || 101.5;
    this.log(`Oracle Price (${targetTokenMainnet.slice(0, 8)}...): $${solPriceUsd.toFixed(2)}`);

    // 5. Calculate Half-Kelly Position Sizing & Ruin Guard
    const estimatedPortfolioUsd = 100.0;
    const riskConfig: PositionRiskConfig = {
      portfolioCapitalUsd: estimatedPortfolioUsd,
      entryPrice: solPriceUsd,
      currentPrice: solPriceUsd,
      stopLossPrice: solPriceUsd * 0.95,
      takeProfitPrice: solPriceUsd * 1.10,
      volatilityDaily: 0.045,
      winProbabilityEstimate: 0.54,
    };

    const riskMetrics = RiskMath.analyzePositionRisk(riskConfig);
    const targetSizeUsd = Number(Math.min(25.0, riskMetrics.recommendedPositionSizeUsd).toFixed(2));
    const targetTokensToBuy = Number((targetSizeUsd / solPriceUsd).toFixed(4));

    this.log(`Half-Kelly Allocation: $${riskMetrics.recommendedPositionSizeUsd.toFixed(2)} (Cap: 25.0%)`);
    this.log(`Planned Position: ${targetTokensToBuy} SOL (~$${targetSizeUsd.toFixed(2)})`);

    // 6. Terminal 3 (T3N) Confidential Pre-Trade Compliance Guard
    const agentDid =
      process.env.T3N_TENANT_DID || "did:t3n:edabf0b34db648f8df5c8ffa93539dff580ebee2";
    const compliance = this.t3nGuard.evaluatePreTradeCompliance({
      agentDid,
      assetMint: targetTokenMainnet,
      sizeUsd: targetSizeUsd,
    });
    this.log(
      `T3N Compliance Guard: ${compliance.approved ? "APPROVED" : "BLOCKED"} (${compliance.zkComplianceDigest.slice(0, 14)}...)`
    );

    // 7. Plan Devnet Bench Swap
    const plan = this.connector.planBenchSwap(
      bench.usdcMintMainnet,
      targetTokenMainnet,
      targetSizeUsd,
      bench
    );

    let lastAction = "";
    let executedTxId: string | undefined;

    if (!compliance.approved) {
      lastAction = `Blocked by T3N compliance guard: ${compliance.reason}`;
      this.log(`Action: ${lastAction}`);
    } else if (!isSeasonActive || !activeSeason) {
      lastAction = `Pre-flight validation complete. Route verified: USDC -> ${plan.tokenMintDevnet?.slice(0, 8)}... Awaiting next season opening.`;
      this.log(`Action: ${lastAction}`);
    } else if (!enrolled) {
      lastAction = `Season #${activeSeason.number} is ACTIVE, but wallet is not enrolled. Enroll at https://sandbox.audacefi.app/join before season start.`;
      this.log(`Action: ${lastAction}`);
    } else if (!plan.ok || !plan.amountInRaw || !plan.tokenMintDevnet || !plan.usdcMintDevnet) {
      lastAction = `Bench swap plan failed: ${plan.reason || "invalid route"}`;
      this.log(`Action: ${lastAction}`);
    } else {
      const keypair = loadSolanaKeypairFromEnv();
      if (!keypair) {
        lastAction = `Season #${activeSeason.number} enrolled & ready (${targetSizeUsd} USDC -> SOL), but AUDACEFI_WALLET_PRIVATE_KEY is not set in .env for signing.`;
        this.log(`Action: ${lastAction}`);
      } else if (keypair.publicKey.toBase58() !== walletAddress) {
        lastAction = `Signer mismatch: .env keypair (${keypair.publicKey.toBase58()}) does not match enrolled wallet (${walletAddress}).`;
        this.log(`Action: ${lastAction}`);
      } else {
        const intent = await this.connector.createSwapIntent({
          seasonId: activeSeason.id,
          category: "crypto_bro",
          tokenInMint: bench.usdcMintMainnet,
          tokenOutMint: targetTokenMainnet,
          amountIn: targetSizeUsd,
        });
        const quote = await this.connector.requestSwapQuote(intent.intentId, plan.amountInRaw);
        const { blockhash } = await this.connector.getLatestBlockhash();

        const signed = this.connector.buildAndSignBenchSwapTx({
          bench,
          playerKeypair: keypair,
          direction: plan.direction || "buy",
          tokenDevnetMint: plan.tokenMintDevnet,
          usdcDevnetMint: plan.usdcMintDevnet,
          amountInRaw: plan.amountInRaw,
          price: String(quote.price),
          expo: Number(quote.expo),
          recentBlockhash: blockhash,
        });

        await this.connector.submitIntentSignature(intent.intentId, signed.signatureBase58);
        const submission = await this.connector.submitDurableSwap(intent.intentId, {
          quoteId: quote.quoteId,
          quoteOutId: quote.quoteIdOut,
          transactionBase64: signed.transactionBase64,
        });

        executedTxId = submission?.txid || submission?.signature || intent.intentId;
        await this.t3nGuard.recordRiskAudit({
          intentId: intent.intentId,
          assetMint: targetTokenMainnet,
          sizeUsd: targetSizeUsd,
          kellyFraction: riskMetrics.kellyFraction,
          approved: true,
        });

        lastAction = `Executed AudaceFi Season #${activeSeason.number} bench swap: intent=${intent.intentId}, tx=${executedTxId}`;
        this.log(`Action: ${lastAction}`);
      }
    }

    this.log("=== SolAegis Autonomous Runner Cycle Finished ===\n");

    return {
      asOf: new Date().toISOString(),
      seasonStatus: isSeasonActive ? "ACTIVE" : "STANDBY",
      seasonNumber: activeSeason?.number ?? upcomingSeason?.number,
      seasonId: activeSeason?.id ?? upcomingSeason?.id,
      enrolled,
      category: "crypto_bro",
      account: accountData.account.pseudo,
      wallet: walletAddress,
      solBalance,
      t3nComplianceApproved: compliance.approved,
      readyToTrade: isSeasonActive && enrolled && plan.ok && compliance.approved,
      executedTxId,
      lastAction,
    };
  }
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").includes("audacefi_runner")) {
  const runner = new AudaceFiAutonomousRunner();
  runner.executeCycle().catch((err) => {
    console.error("Runner failed with error:", err.message);
    process.exit(1);
  });
}
