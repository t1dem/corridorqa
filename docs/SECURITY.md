# CorridorQA Security Model & Threat Analysis

> **Core principle:** *An LLM can be tricked. An Altana wallet cannot.*

CorridorQA autonomously pays strangers on the internet based on untrusted text and screen recordings. This document explicitly defines what is verified deterministically, what is defended economically, and how onchain Altana session policies bound worst-case loss.

---

## 1. Strict Separation of Authority

Worker-submitted evidence (notes, observed prices, screen recordings) is treated strictly as **untrusted data**:

- The Vision / LLM layer **never chooses** the payout amount, token corridor, or recipient wallet.
- Payout amount (`rewardUsdt`), target corridor (`wBRL / cNGN / IDRX / wCOP / wARS`), and target country come exclusively from the builder's database mission record.
- The recipient address is supplied by the tester with the upload, bound to the signed verification token, stored on the submission, and checked by `checkRecipientHygiene()` before any swap is quoted.

## 2. Defense-in-Depth Verification Pipeline

Submissions do not have one fixed-size checklist: hard failures stop the pipeline before later stages. Every submission starts with ten deterministic/context checks:

1. `nonce_ttl` **(hard):** the mission's one-time nonce (`CQ-XXXX-XXXX`) must still be within its expiration window.
2. `video_required` **(hard):** a screen recording is mandatory, and its bytes must parse as the declared MP4, WebM, or QuickTime container.
3. `video_duration` **(hard/soft):** checks container and declared durations against the 3–60 second bounds and compares them. Out-of-bounds durations are hard failures; missing, unparsed, or mismatched metadata is a soft failure.
4. `video_continuity_container` **(soft):** flags container evidence of multiple video tracks or edit-list segments.
5. `duplicate_hash` **(hard):** the video's SHA-256 digest must not match any previously accepted submission.
6. `asn_datacenter` **(hard):** blocks cloud hosting and VPN ASNs (`AWS`, `GCP`, `Azure`, `Hetzner`, `DigitalOcean`, `OVH`, `Mullvad`, `NordVPN`, etc.).
7. `network_unverified` **(soft):** requires usable ASN organization and geo-country telemetry before the network can count as attested.
8. `geo_consistency` **(soft):** compares edge Geo-IP country against the target market.
9. `mission_context` **(hard):** validates the target URL, nonce format, text sizes, and checklist presence.
10. `prompt_injection_text` **(hard):** scans untrusted text fields and mission context for instruction-override, payout-hijack, or nonce-disclosure payloads.

If `prompt_injection_text` fails, verification stops before the Vision call and before an FX preview is requested. Otherwise the verify route requests the Textile FX preview in parallel with verification. That preview is not a transaction. Any deterministic hard failure stops verification before the Vision call.

If no deterministic hard check fails, video inspection runs. It always evaluates `step_extraction` **(soft)** for usable per-step results. When the extractor returns a parseable result, the pipeline evaluates:

- `vision_injection` **(hard):** adversarial instructions embedded in the video or extracted text.
- `vision_confidence` **(soft):** extraction confidence must be at least 0.65.
- `live_video_authenticity` **(hard):** the footage must show live interaction and must not look like a static or AI-generated fake.
- `nonce_in_frame` **(hard):** the extracted nonce must exactly match the mission's active nonce.
- `tampering_check` **(hard):** the target app or URL must be visible, with no obvious video tampering signals.

When extraction is missing or malformed, `vision_unavailable` **(soft)** disables auto-approval instead. When the transcription pass fails, `transcript_unavailable` **(soft)** also disables auto-approval. The independent transcript scan adds `video_transcript_injection` **(hard)** when it detects instruction-like text and rejects the submission.

The settlement transaction is built later, after verification and approval create a payout.

### Honest Scope (What We Do NOT Claim)
We do **not** claim Vision models cryptographically prove GPS location. Instead, we raise spoofing cost above the `$1.20` micro-bounty (expiring nonce + in-frame video verification + ASN filtering + duplicate lock) and support multi-tester confirmation on critical checkout bugs.

## 3. Onchain Enforcement via Altana Smart Wallets

Even under a **full application/LLM compromise**, the agent only holds a scoped **Altana EIP-7702 Session Key** (`buildCorridorSessionPermissions()`):

- **Per-token weekly spend cap:** Hard onchain limit in `USD₮` (6 decimals, e.g. `10_000_000n` = `$10.00`). Per-client weekly caps are application limits enforced in the database, while the onchain weekly cap of the Altana session is a single budget shared by all clients.
- **Contract allowlist:** Restricted strictly to:
  - `USD₮.approve(address,uint256)` (`0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`)
  - Textile FX `LimitOrderReactor` (`0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3`)
  - `transfer(address,uint256)` on the 5 verified corridor tokens only
- **Residual risk — bare `approve`:** Contract+selector permissions cannot bind call arguments, so the session's `USD₮.approve(address,uint256)` permission can be used to approve an arbitrary spender. A stolen session key can move `USD₮` outside Textile FX and outside the app's recipient checks. The allowance lives in the token contract, so it survives session expiry and revocation. We have not confirmed that approved amounts count against the onchain weekly `USD₮` cap.
- **What bounds that loss:** client deposits do not go to the payout wallet. They go to a separate wallet (`CLIENT_DEPOSIT_ADDRESS`) whose key is never on the server. The payout wallet holds only a float, topped up by hand from the deposit wallet, so a leaked session key can lose at most that float. `pnpm float:sweep` moves anything above the float back to the deposit wallet with the admin key. The server refuses to scan deposits when the two addresses are equal or the deposit address is unset. Deposits are credited only from blocks Celo marks safe, about two minutes behind the head, because the L2 sequencer can still replace newer ones.
- **Monitoring:** every 10 minutes `payoutWatch.check` reads the payout wallet's `USD₮` balance and its `Approval` events. It sends a Telegram alert to `OPERATOR_TELEGRAM_CHAT_ID` for any approval to a spender other than the Textile reactor, any approval above one mission's maximum, and a float below `PAYOUT_FLOAT_ALERT_USDT` (default 5). On an unexpected approval, revoke the session (`pnpm session:revoke -- --execute`) and reset the allowance to zero from the admin wallet.
- **1-click revocation:** The builder's admin key can revoke the session on Celo Mainnet in one transaction (`pnpm session:revoke -- --execute`).
- **Accepted risk — one confirmation:** A payout is marked paid once its receipt has one confirmation, not after Celo finality, so a tester sees the result right away. If a reorg drops that block, the app shows a payout the tester never got. At micro-bounty amounts we accept this and would settle such a case by hand.
- **Resend after a lost relay response:** The app resends only after a finalized-chain scan past the signed Textile order deadline finds no matching transfer. This relies on the reactor refusing late or repeated fills, which we checked on the deployed contracts: the Textile `LimitOrderReactor` (`0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3`) pulls the taker's `USD₮` through the canonical Permit2 (`0x000000000022D473030F116dDEE9F6B43aC78BA3`, set in the reactor's constructor). Permit2's `permitWitnessTransferFrom` reverts with `SignatureExpired` once `block.timestamp` passes the deadline and marks each nonce used, so a signed order fills at most once and never after its deadline. The settlement batch (approve, `execute`, local-token transfer) is atomic, so a failed fill sends nothing to the tester.

## 3a. Client withdrawals

A client can withdraw the whole available balance, from $1, to the wallet they linked for deposits. Money held for open checks stays. The request takes the amount off the balance at once, so it cannot fund a check while it is being sent, and only one request can be open at a time. The operator gets a Telegram alert and sends the `USD₮` from the deposit wallet by hand. `celoDeposits:confirmWithdrawal` then marks it paid only after it finds, in a block Celo marks safe (posted to Ethereum), a `USD₮` transfer of exactly that amount from the deposit wallet to that address, and each transaction can settle one withdrawal. `clientLedger:cancelWithdrawal` puts the amount back on the balance. The ledger audit (`checkConsistency`) counts withdrawals as money out.

## 4. Anti-Sybil & Circular-Transfer Protection

- `checkRecipientHygiene()` validates only recipient format, reserved/protocol addresses, and self-payment back to the treasury wallet. Wallet independence is not verified automatically.
- `evaluatePolicyPreFlight()` blocks circular transfers back to the treasury wallet.
- Recipients receive local stablecoins directly without needing pre-funded gas from the treasury, avoiding treasury-to-tester funding links.
