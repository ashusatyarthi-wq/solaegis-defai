import axios from "axios";
import crypto from "crypto";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

export interface AudaceFiAccount {
  id: string;
  email: string;
  pseudo: string;
  avatarId: string;
  participantType: string;
  status: string;
}

export interface AudaceFiWallet {
  address: string;
  accountId: string;
  verifiedAt: string;
  category: string;
  origin: string;
}

export interface AudaceFiMeResponse {
  account: AudaceFiAccount;
  wallets: AudaceFiWallet[];
  recipientWalletAddresses: Record<string, string | null>;
  proStatus: string;
  hasAuraBoost: boolean;
  level: {
    level: number;
    category: string;
    currentThreshold: number;
    nextThreshold: number;
    progressPct: number;
  };
  onboardingComplete: boolean;
}

export interface MintTwin {
  mintMainnet: string;
  mintDevnet: string;
  decimals: number;
}

export interface BenchConfig {
  cluster: string;
  programId: string;
  configPda: string;
  vaultAuthority: string;
  feeAuthority: string;
  usdcVault: string;
  feeVault: string;
  poster: string;
  quoteTtlSeconds: number;
  freshnessSeconds: number;
  usdcMintMainnet: string;
  usdcMintDevnet: string;
  mints: MintTwin[];
}

export interface MarketPriceResult {
  asOf: string;
  indicative: boolean;
  prices: Record<
    string,
    {
      status: "priced" | "unpriced" | "missing";
      priceUsd?: number;
      source?: string;
    }
  >;
}

export class AudaceFiConnector {
  private apiKey: string;
  private baseUrl: string;

  constructor(
    apiKey: string = process.env.AUDACEFI_API_KEY || "afk_15f7375aa91e_ceucnDSyXajXkLo9Q_AXGVXl9MDr-esXPyQAADYxI6Q",
    baseUrl: string = process.env.AUDACEFI_API_URL || "https://sandbox.audacefi.app/api"
  ) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private get headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "SolAegis-DeFAI/1.0",
    };
  }

  /**
   * Retrieves player profile, verified wallets, and league standings.
   */
  public async getAccount(): Promise<AudaceFiMeResponse> {
    const url = `${this.baseUrl}/v1/me`;
    const res = await axios.get<AudaceFiMeResponse>(url, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Retrieves devnet sandbox configuration including program ID, vault PDAs, and mint twins.
   */
  public async getBenchConfig(): Promise<BenchConfig> {
    const url = `${this.baseUrl}/v1/devnet/bench`;
    const res = await axios.get<BenchConfig>(url, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Fetches season timeline and status (Season 1 sandbox status).
   */
  public async getSeasonTimeline(): Promise<any> {
    const url = `${this.baseUrl}/v1/seasons/timeline`;
    const res = await axios.get(url, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Fetches live token prices indexed via Jupiter / AudaceFi price oracle.
   */
  public async getMarketPrices(mints: string[]): Promise<MarketPriceResult> {
    const mintStr = mints.join(",");
    const url = `${this.baseUrl}/v1/market/prices?mints=${mintStr}`;
    const res = await axios.get<MarketPriceResult>(url, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Queries devnet RPC relay for wallet SOL balance.
   */
  public async getSolBalance(walletAddress: string): Promise<number> {
    const url = `${this.baseUrl}/v1/rpc`;
    const payload = {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "getBalance",
      params: [walletAddress],
    };
    const res = await axios.post(url, payload, { headers: this.headers, timeout: 5000 });
    if (res.data.error) {
      throw new Error(`AudaceFi RPC relay error: ${res.data.error.message}`);
    }
    const lamports = res.data.result?.value ?? 0;
    return lamports / 1e9;
  }

  /**
   * Validates bench swap constraints:
   * - Must route through USDC (one leg must be USDC).
   * - Maps token mints to devnet twins.
   */
  public planBenchSwap(
    tokenInMainnet: string,
    tokenOutMainnet: string,
    amountHuman: number,
    benchConfig: BenchConfig
  ): {
    ok: boolean;
    reason?: string;
    direction?: "buy" | "sell";
    tokenMintDevnet?: string;
    usdcMintDevnet?: string;
    amountInRaw?: string;
    amountInDecimals?: number;
  } {
    if (amountHuman <= 0) {
      return { ok: false, reason: "Amount must be greater than zero." };
    }

    const isBuy = tokenInMainnet === benchConfig.usdcMintMainnet;
    const isSell = tokenOutMainnet === benchConfig.usdcMintMainnet;

    if (isBuy === isSell) {
      return { ok: false, reason: "Bench swaps route through USDC (one leg must be USDC)." };
    }

    const tradedToken = isBuy ? tokenOutMainnet : tokenInMainnet;
    const targetTwin = benchConfig.mints.find((m) => m.mintMainnet === tradedToken);
    if (!targetTwin) {
      return { ok: false, reason: `Token ${tradedToken} has no devnet twin provisioned.` };
    }

    const usdcTwin = benchConfig.mints.find((m) => m.mintMainnet === benchConfig.usdcMintMainnet);
    if (!usdcTwin) {
      return { ok: false, reason: "USDC devnet twin is not provisioned." };
    }

    const decimals = isBuy ? usdcTwin.decimals : targetTwin.decimals;
    const amountInRaw = (BigInt(Math.round(amountHuman * 10 ** decimals))).toString();

    return {
      ok: true,
      direction: isBuy ? "buy" : "sell",
      tokenMintDevnet: targetTwin.mintDevnet,
      usdcMintDevnet: usdcTwin.mintDevnet,
      amountInRaw,
      amountInDecimals: decimals,
    };
  }

  /**
   * Dispatches swap intent to AudaceFi execution relay.
   */
  public async executeSwap(params: {
    tokenIn: string;
    tokenOut: string;
    amountIn?: number;
    amountInBaseUnits?: string;
    decimals?: number;
    category?: string;
    idempotencyKey?: string;
  }): Promise<any> {
    const url = `${this.baseUrl}/v1/swaps`;
    const payload = {
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      ...(params.amountInBaseUnits !== undefined
        ? { amountInBaseUnits: params.amountInBaseUnits, decimals: params.decimals }
        : { amountIn: params.amountIn }),
      idempotencyKey: params.idempotencyKey || `solaegis_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      category: params.category || "crypto_bro",
      surface: "api",
    };

    const res = await axios.post(url, payload, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Retrieves season-scoped player state, enrollment registrations, and category wallet.
   */
  public async getState(category: "crypto-bro" | "degen" | "whale" = "crypto-bro", mode: "real" | "demo" = "real"): Promise<any> {
    const url = `${this.baseUrl}/v1/me/state?category=${category}&mode=${mode}`;
    const res = await axios.get(url, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Retrieves the frozen season allowlist for the target category.
   */
  public async getAllowlist(category: "crypto_bro" | "degen" | "whale" = "crypto_bro", mode: "real" | "demo" = "real"): Promise<any> {
    const url = `${this.baseUrl}/v1/me/allowlist?category=${category}&mode=${mode}`;
    const res = await axios.get(url, { headers: this.headers, timeout: 5000 });
    return res.data;
  }

  /**
   * Step 1 of AudaceFi v1 swap execution: creates a swap intent.
   */
  public async createSwapIntent(params: {
    seasonId: string;
    category?: "crypto_bro" | "degen" | "whale";
    tokenInMint: string;
    tokenOutMint: string;
    amountIn: number;
    idempotencyKey?: string;
  }): Promise<{ intentId: string; status: string; replayed: boolean }> {
    const url = `${this.baseUrl}/v1/swap-intents`;
    const payload = {
      seasonId: params.seasonId,
      category: params.category || "crypto_bro",
      tokenInMint: params.tokenInMint,
      tokenOutMint: params.tokenOutMint,
      amountIn: params.amountIn,
      idempotencyKey: params.idempotencyKey || `solaegis_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      surface: "api",
    };
    const res = await axios.post(url, payload, { headers: this.headers, timeout: 8000 });
    return res.data;
  }

  /**
   * Step 2 of AudaceFi v1 swap execution: requests a firm quote for exact raw input units.
   */
  public async requestSwapQuote(intentId: string, amountInRaw: string): Promise<any> {
    const url = `${this.baseUrl}/v1/swap-intents/${intentId}/quote`;
    const res = await axios.post(url, { amountInRaw }, { headers: this.headers, timeout: 8000 });
    return res.data;
  }

  /**
   * Step 3 of AudaceFi v1 swap execution: journals the player's base58 signature prior to submit.
   */
  public async submitIntentSignature(intentId: string, signature: string): Promise<any> {
    const url = `${this.baseUrl}/v1/swap-intents/${intentId}/signature`;
    const res = await axios.post(url, { signature }, { headers: this.headers, timeout: 8000 });
    return res.data;
  }

  /**
   * Step 4 of AudaceFi v1 swap execution: submits the partial-signed legacy transaction for cosigning.
   */
  public async submitDurableSwap(
    intentId: string,
    params: { quoteId: string; quoteOutId?: string; transactionBase64: string }
  ): Promise<any> {
    const url = `${this.baseUrl}/v1/swap-intents/${intentId}/submit-durable`;
    const payload: Record<string, string> = {
      quoteId: params.quoteId,
      transaction: params.transactionBase64,
    };
    if (params.quoteOutId) {
      payload.quoteOutId = params.quoteOutId;
    }
    const res = await axios.post(url, payload, { headers: this.headers, timeout: 10000 });
    return res.data;
  }

  /**
   * Fetches latest devnet blockhash via AudaceFi's authenticated RPC relay.
   */
  public async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    const url = `${this.baseUrl}/v1/rpc`;
    const payload = {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "getLatestBlockhash",
      params: [{ commitment: "confirmed" }],
    };
    const res = await axios.post(url, payload, { headers: this.headers, timeout: 5000 });
    if (res.data.error) {
      throw new Error(`AudaceFi RPC relay error: ${res.data.error.message}`);
    }
    return res.data.result.value;
  }

  /**
   * Builds and partial-signs an AudaceFi Devnet Bench single-leg swap legacy transaction
   * matching the official `audacefi-integration-kit` `benchPlan` instruction layout.
   */
  public buildAndSignBenchSwapTx(params: {
    bench: BenchConfig;
    playerKeypair: Keypair;
    direction: "buy" | "sell";
    tokenDevnetMint: string;
    usdcDevnetMint: string;
    amountInRaw: string;
    price: string;
    expo: number;
    recentBlockhash: string;
  }): { signatureBase58: string; transactionBase64: string } {
    const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const ASSOCIATED_TOKEN_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    const programId = new PublicKey(params.bench.programId);
    const poster = new PublicKey(params.bench.poster);
    const player = params.playerKeypair.publicKey;
    const tokenMint = new PublicKey(params.tokenDevnetMint);
    const usdcMint = new PublicKey(params.usdcDevnetMint);

    const ata = (owner: PublicKey, mint: PublicKey) =>
      PublicKey.findProgramAddressSync(
        [owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()],
        ASSOCIATED_TOKEN_PROGRAM
      )[0];

    const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, programId)[0];
    const disc = (name: string) =>
      crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

    const configPda = pda([Buffer.from("config")]);
    const vaultAuth = pda([Buffer.from("vault_authority")]);
    const feeAuth = pda([Buffer.from("fee_authority")]);
    const pricePda = pda([Buffer.from("price"), tokenMint.toBuffer()]);

    const isBuy = params.direction === "buy";
    const outMint = isBuy ? tokenMint : usdcMint;
    const playerOutAta = ata(player, outMint);

    const createAtaIx = new TransactionInstruction({
      programId: ASSOCIATED_TOKEN_PROGRAM,
      keys: [
        { pubkey: player, isSigner: true, isWritable: true },
        { pubkey: playerOutAta, isSigner: false, isWritable: true },
        { pubkey: player, isSigner: false, isWritable: false },
        { pubkey: outMint, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([1]),
    });

    const postPriceData = Buffer.alloc(20);
    disc("post_price").copy(postPriceData, 0);
    postPriceData.writeBigUInt64LE(BigInt(params.price), 8);
    postPriceData.writeInt32LE(params.expo, 16);

    const postPriceIx = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: configPda, isSigner: false, isWritable: false },
        { pubkey: poster, isSigner: true, isWritable: true },
        { pubkey: tokenMint, isSigner: false, isWritable: false },
        { pubkey: pricePda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: postPriceData,
    });

    const swapData = Buffer.alloc(17);
    disc("swap").copy(swapData, 0);
    swapData[8] = isBuy ? 0 : 1;
    swapData.writeBigUInt64LE(BigInt(params.amountInRaw), 9);

    const swapIx = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: configPda, isSigner: false, isWritable: false },
        { pubkey: tokenMint, isSigner: false, isWritable: false },
        { pubkey: usdcMint, isSigner: false, isWritable: false },
        { pubkey: pricePda, isSigner: false, isWritable: false },
        { pubkey: vaultAuth, isSigner: false, isWritable: false },
        { pubkey: ata(vaultAuth, tokenMint), isSigner: false, isWritable: true },
        { pubkey: ata(vaultAuth, usdcMint), isSigner: false, isWritable: true },
        { pubkey: feeAuth, isSigner: false, isWritable: false },
        { pubkey: ata(feeAuth, usdcMint), isSigner: false, isWritable: true },
        { pubkey: player, isSigner: true, isWritable: true },
        { pubkey: ata(player, tokenMint), isSigner: false, isWritable: true },
        { pubkey: ata(player, usdcMint), isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      ],
      data: swapData,
    });

    const tx = new Transaction({
      feePayer: poster,
      recentBlockhash: params.recentBlockhash,
    }).add(createAtaIx, postPriceIx, swapIx);

    tx.partialSign(params.playerKeypair);

    const playerSigEntry = tx.signatures.find((s) => s.publicKey.equals(player));
    if (!playerSigEntry?.signature) {
      throw new Error("Failed to extract player signature from partial-signed transaction.");
    }

    return {
      signatureBase58: encodeBase58(playerSigEntry.signature),
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString("base64"),
    };
  }
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function encodeBase58(bytes: Uint8Array): string {
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i]];
  return out;
}

export function decodeBase58(str: string): Uint8Array {
  const bytes = [0];
  for (let i = 0; i < str.length; i++) {
    const val = BASE58_ALPHABET.indexOf(str[i]);
    if (val < 0) throw new Error(`Invalid base58 character: ${str[i]}`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; i < str.length && str[i] === "1"; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

export function loadSolanaKeypairFromEnv(): Keypair | null {
  const raw = process.env.AUDACEFI_WALLET_PRIVATE_KEY || process.env.SOLANA_PRIVATE_KEY;
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const arr = JSON.parse(trimmed) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  return Keypair.fromSecretKey(decodeBase58(trimmed));
}
