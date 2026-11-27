# CorridorQA

> **Autonomous Geo-QA & Local-Currency Settlement Agent on Celo.**
> An AI agent that hires real testers on live mobile devices in Brazil, Nigeria, Indonesia, and Argentina to verify localized onboarding/checkouts before release — enforcing spending caps onchain via **Altana Smart Wallets** and settling payouts atomically from `USD₮` into `wBRL / cNGN / IDRX / wARS` via **Textile FX**.

Built for **Celo — Agents Open for Business** (Loops House):
- **Track 1:** Stablecoin Corridors (Textile FX RFQ v2)
- **Track 4:** Altana Smart Agentic Wallets (ERC-7702 Session Keys, Spend Caps, ERC-8004, `usebuy.ai` x402)

## Architecture (WIP — Active Build)

1. **Builder / Named User** funds an Altana Smart Wallet in `USD₮` and grants CorridorQA a bounded **onchain session key** (strict spend cap, Textile-only contract allowlist, 1-click revoke).
2. **Pre-check (`usebuy.ai` x402):** CorridorQA runs a baseline datacenter check paid from the same session cap, then creates a Geo-QA mission with a one-time **nonce** and pre-work onchain budget proof.
3. **Human Tester Verification (Fraud Checklist, Not Magic Vision):**
   - One-time session nonce visible in-frame / search field + TTL
   - Edge Geo-IP & VPN/datacenter ASN filtering + perceptual/SHA-256 duplicate blocking
   - Isolated Vision JSON extraction (worker content is data-only; payout amount & recipient address come strictly from DB, never from LLM output)
   - Prompt-injection defense: even if an attacker tricks the model, **Altana's onchain spend cap & allowlist physically revert unauthorized transfers**
4. **Atomic 1-Tx Settlement on Celo Mainnet:**
   - `[approve USD₮ -> Textile FX swap -> transfer local stablecoin (wBRL/cNGN/IDRX/wARS)]`
   - Automatically tagged with our Celo ERC-8021 attribution tag (`celo_...`) and verified via `@celo/attribution-tags`
   - Generates a verifiable `/proof` audit page + off-ramp deep link (Ripio Ramp for supported corridors)

## Quickstart

```bash
pnpm install
cp .env.example .env.local
# Fill in keys in .env.local
pnpm fx:preview
pnpm dev
```

*(Active development in progress — mainnet proofs, ERC-8004 agent ID, and full reproduction steps will be published here prior to AskBots Review #2.)*
