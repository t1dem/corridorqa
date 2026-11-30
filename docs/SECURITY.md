# CorridorQA Security Model & Threat Analysis

> **Core principle:** *An LLM can be tricked. An Altana wallet cannot.*

CorridorQA autonomously pays strangers on the internet based on untrusted text and screenshots. This document explicitly defines what is verified deterministically, what is defended economically, and how onchain Altana session policies bound worst-case loss.

---

## 1. Strict Separation of Authority

Worker-submitted evidence (notes, observed prices, screenshots) is treated strictly as **untrusted data**:

- The Vision / LLM layer **never chooses** the payout amount, token corridor, or recipient wallet.
- Payout amount (`rewardUsdt`), target corridor (`wBRL / cNGN / IDRX / wCOP / wARS`), and target country come exclusively from the builder's database mission record.
- The recipient address is bound to the submission and checked by `checkRecipientHygiene()` before any swap is quoted.

## 2. Defense-in-Depth Verification Pipeline

Every submission runs through 8 explicit checks before any quote or transaction is built:

1. `nonce_ttl` **(hard):** Mission's one-time nonce (`CQ-XXXX-XXXX`) must still be within its expiration window.
2. `duplicate_hash` **(hard):** SHA-256 digest of the evidence artifact must not match any previously accepted submission (blocks replay attacks).
3. `asn_datacenter` **(hard):** Blocks cloud hosting & VPN ASNs (`AWS`, `GCP`, `Azure`, `Hetzner`, `DigitalOcean`, `OVH`, `Mullvad`, `NordVPN`, etc.).
4. `geo_consistency` **(soft):** Compares edge Geo-IP country against target market; mismatches route to `NEEDS_HUMAN_REVIEW`.
5. `prompt_injection_text` **(hard):** Regex shield scans untrusted text fields for instruction-override / payout-hijack payloads and halts the pipeline immediately (zero Vision call, zero FX quote, zero payout).
6. `vision_injection` **(hard):** Isolated JSON-only Vision prompt instructs the model to flag adversarial instructions embedded inside screenshots.
7. `nonce_in_frame` **(hard):** Extracted nonce from evidence must match the mission's active nonce.
8. `tampering_check` **(hard):** Checks target app visibility and obvious screenshot tampering signals.

### Honest Scope (What We Do NOT Claim)
We do **not** claim Vision models cryptographically prove GPS location. Instead, we raise spoofing cost above the `$1.20` micro-bounty (expiring nonce + photo/in-frame verification + ASN filtering + duplicate lock) and support multi-tester confirmation on critical checkout bugs.

## 3. Onchain Enforcement via Altana Smart Wallets

Even under a **full application/LLM compromise**, the agent only holds a scoped **Altana EIP-7702 Session Key** (`buildCorridorSessionPermissions()`):

- **Per-token weekly spend cap:** Hard onchain limit in `USD₮` (6 decimals, e.g. `10_000_000n` = `$10.00`). Per-client weekly caps are application limits enforced in the database, while the onchain weekly cap of the Altana session is a single budget shared by all clients.
- **Contract allowlist:** Restricted strictly to:
  - `USD₮.approve(address,uint256)` (`0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`)
  - Textile FX `LimitOrderReactor` (`0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3`)
  - `transfer(address,uint256)` on the 5 verified corridor tokens only
- **Residual risk — bare `approve`:** Contract+selector permissions cannot bind call arguments, so the session's `USD₮.approve(address,uint256)` permission can be used to approve an arbitrary spender. A stolen session key can move `USD₮` outside Textile FX and outside the app's recipient checks; Textile routing does not limit this. The allowance lives in the token contract, so it survives session expiry and revocation. We have not confirmed that approved amounts count against the onchain weekly `USD₮` cap, so we claim no loss bound for this path.
- **Operational mitigation:** Grant with the lowest usable weekly cap and a short expiry (`pnpm session:grant -- --expiry-days <n>`), and revoke the session after the payout window. Revocation only blocks new session calls. Watch `USD₮` `Approval` events where the treasury wallet is the owner, and reset any unexpected allowance to zero from the admin wallet.
- **1-click revocation:** The builder's admin key can revoke the session on Celo Mainnet in one transaction (`pnpm session:revoke -- --execute`).
- **Accepted risk — one confirmation:** A payout is marked paid once its receipt has one confirmation, not after Celo finality, so a tester sees the result right away. If a reorg drops that block, the app shows a payout the tester never got. At micro-bounty amounts we accept this and would settle such a case by hand.
- **Resend after a lost relay response:** The app resends only after a finalized-chain scan past the signed Textile order deadline finds no matching transfer. This assumes the Textile `LimitOrderReactor` rejects fills after the deadline, as UniswapX-style reactors do. We have not verified the deployed contract independently.

## 4. Anti-Sybil & Circular-Transfer Protection

- `checkRecipientHygiene()` validates only recipient format, reserved/protocol addresses, and self-payment back to the treasury wallet. Wallet independence is not verified automatically.
- `evaluatePolicyPreFlight()` blocks circular transfers back to the treasury wallet.
- Recipients receive local stablecoins directly without needing pre-funded gas from the treasury, avoiding treasury-to-tester funding links.
