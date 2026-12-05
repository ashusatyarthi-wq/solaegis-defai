# SolAegis DeFAI × Terminal 3 (T3N) — DoraHacks Build+Scale Agent Micro-Grant Submission

## Project Name
**SolAegis DeFAI: Confidential Risk & Compliance Guard for Autonomous Trading Agents**

## Tagline
Mathematical drawdown protection (Half-Kelly, 95% VaR, Monte Carlo Jump Diffusion) + Terminal 3 (`@terminal3/t3n-sdk`) decentralized identity & zero-knowledge pre-trade compliance for Solana AI trading agents.

## Links
- **GitHub Repository**: https://github.com/ashusatyarthi-wq/solaegis-defai
- **Grant Program**: Terminal 3 Build+Scale Agent Micro-Grant (`https://dorahacks.io/hackathon/t3-build-scale-grant/detail`)
- **Active Agent Integration**: AudaceFi Solana Trading League (Season 5, `crypto-bro` devnet bench)

---

## Problem
Autonomous DeFi trading agents face two critical blockers to real-world adoption:
1. **Unbounded Capital Risk**: LLM-driven trading bots routinely over-allocate into volatile tail-risk events without mathematical sizing or ruin guards.
2. **Identity & Compliance Leakage**: Institutional and regulated counterparties require Sybil/AML/compliance screening before agent execution, yet exposing raw wallet telemetry or strategy sizing on-chain leaks alpha and sensitive user data.

## Solution & Terminal 3 (`@terminal3/t3n-sdk`) Integration
**SolAegis DeFAI** solves both by combining a strict TypeScript quantitative risk engine with **Terminal 3 Network (`@terminal3/t3n-sdk` v5.45.0)**:

1. **T3N Confidential Pre-Trade Guard (`src/connectors/t3n_guard.ts`)**:
   - Instantiates `TenantClient` from `@terminal3/t3n-sdk` bound to our authenticated `T3N_TENANT_DID` (`did:t3n:edabf0b34db648f8df5c8ffa93539dff580ebee2`).
   - Validates agent decentralized identities (`did:t3n:<40-hex>`) and computes deterministic, privacy-preserving `zkComplianceDigest` proofs prior to order routing.
   - Binds confidential risk audit logs to canonical T3N tenant map namespaces (`tenantClient.canonicalName("risk-ledger")`) with graceful local-attestation fallback.
2. **Model Context Protocol (MCP) Exposure (`src/mcp/server.ts`)**:
   - Exposes `solaegis_t3n_compliance_check` alongside `solaegis_analyze_risk`, `solaegis_run_monte_carlo`, `solaegis_check_circuit_breaker`, and `audacefi_plan_guarded_swap`.
3. **Autonomous Execution Runner (`src/runners/audacefi_runner.ts`)**:
   - Every trade cycle runs: **AudaceFi State Check → Pyth/Jupiter Oracle → Half-Kelly Sizing (25% Ruin Cap) → T3N Confidential Compliance Guard → Solana Devnet Bench Partial-Sign & Durable Submit**.

---

## Verification & Traction
- **TypeScript Build (`npm run build`)**: 0 errors.
- **Automated Test Suite (`npm test`)**: **23 / 23 tests passing** (`tests/engine.test.ts`, `tests/audacefi.test.ts`, `tests/t3n_guard.test.ts`).
- **Live Ecosystem Onboarding**: Enrolled as `ashusatyarthi` (`trading_bot`) in the AudaceFi Solana Trading League (Season 5).

---

## 60-Second Demo Script (for Loom / Screen Recording)
1. **Terminal (`0:00–0:20`)**: Run `npm test` — show all 23 Vitest unit & sandbox tests passing (including `T3nConfidentialGuard`).
2. **Live Runner (`0:20–0:45`)**: Run `npm run runner:audacefi` — highlight live Solana devnet wallet enrollment, Jupiter oracle pricing, Half-Kelly sizing, and `T3N Compliance Guard: APPROVED (0x...)`.
3. **Code Walkthrough (`0:45–1:00`)**: Show `src/connectors/t3n_guard.ts` (`TenantClient` + `canonicalName`) and `src/mcp/server.ts` (`solaegis_t3n_compliance_check`).
