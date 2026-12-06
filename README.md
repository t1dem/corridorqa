# CorridorQA

**A person in São Paulo, Lagos or Jakarta opens your site on their own phone and records the screen. An agent checks the recording, and the tester is paid $1–2 in local stablecoin on Celo.**

[Live app](https://corridorqa.t1demdev.workers.dev) · [Demo, no account](https://corridorqa.t1demdev.workers.dev/app?demo) · [Onchain proof](https://corridorqa.t1demdev.workers.dev/proof) · [Video, 2 min](https://www.youtube.com/watch?v=8oQs_d_w3D0) · [Security model](docs/SECURITY.md)

<img src="docs/review.png" width="700" alt="A finished check in the demo: the tester's phone recording of a Pix checkout on the left, four passed steps with timecodes in the middle, Approve and pay $1.50 on the right">

<sub>Built for [Agents Open for Business](https://loops.house/agents-open-for-business) on Celo. Tracks: Stablecoin Corridors (Textile FX) and Altana Smart Agentic Wallets.</sub>

## In 30 seconds

- **The problem.** A checkout that works from a datacenter can break on a cheap Android in Brazil, where Pix is the only way to pay. Only a person in the country sees that, and paying them $1.20 by card or bank transfer costs more than $1.20.
- **A corridor** is a route from dollars to a local stablecoin in one Celo transaction: USD₮ goes through a Textile FX order and comes out as `wBRL` for Brazil. CorridorQA runs five: Brazil (`wBRL`), Nigeria (`cNGN`), Indonesia (`IDRX`), Colombia (`wCOP`) and Argentina (`wARS`). The payout costs cents in fees.
- **The agent** watches the recording and decides pass or fail. The amount and the recipient never come from the model. An Altana wallet caps what the agent can spend, and the owner can switch it off with one transaction.

## It ran on mainnet

The first real check: KON, an independent tester in Brazil, ran our own site [Proofed](https://proofed.neptunescodm.workers.dev/) on a phone before its launch and was paid 5.87 wBRL.

| What happened | Proof |
|---|---|
| Altana agent wallet, EIP-7702 | [`0x62bfeAD1…5450`](https://celoscan.io/address/0x62bfeAD13858189E62BFE427b0f0b387eEb25450) |
| KON paid: 1 USD₮ → 5.87 wBRL, tagged `celo_15daba53aafd` (check with `pnpm verify:tag <hash>`) | [`0x4dbed855…911c`](https://celoscan.io/tx/0x4dbed8551d669c637f2c95f4719311baa3cd7c25cdda4132aaff3627c797911c) |
| The owner revoked the agent's session key. After it, `pnpm session:check` showed the key gone and the payout call refused by the relay | [`0xf6a04e0c…1a23`](https://celoscan.io/tx/0xf6a04e0c6a493e1a7577d5ea99e02d190aaa57c77c86baee0b5035b93fe81a23) |
| New session key: $10 a week, 14 days, allowed to call only `USD₮.approve`, the Textile reactor and `transfer` on the five corridor tokens | [`0x6f122fff…5c93`](https://celoscan.io/tx/0x6f122ffffd7235367d66cccbcd30b845267feb07ae7b0ff4bab8a17f95d15c93) |
| Agent identity, ERC-8004 #10299 | [8004scan](https://www.8004scan.io/agents/celo/10299) |

New payouts show up on [/proof](https://corridorqa.t1demdev.workers.dev/proof) with their Celoscan links.

## How a check works

1. **The client posts a check:** a link, up to ten steps in plain words, a country and a reward of $1–2.
2. **A tester in that country takes it,** types a one-time code on screen and records the steps on their phone.
3. **The agent checks the recording.** Plain code goes first: code expiry, video format, a replay lock, VPN and datacenter networks. Then Gemini watches the video step by step and looks for fakes and injected instructions. Full list in [docs/SECURITY.md](docs/SECURITY.md#2-defense-in-depth-verification-pipeline).
4. **The tester is paid** once the client approves, or right away if the client chose auto-pay. It is one Altana transaction: approve the exact USD₮ amount, fill a Textile FX order, send the local token to the tester's wallet. If any step fails, nothing moves.

| Country | Token | Payment methods a check can ask for |
|---|---|---|
| Brazil | `wBRL` | Pix, Nubank, Mercado Pago |
| Nigeria | `cNGN` | OPay, PalmPay, bank transfer |
| Indonesia | `IDRX` | GoPay, OVO, DANA, QRIS |
| Colombia | `wCOP` | Nequi, Daviplata, PSE |
| Argentina | `wARS` | Mercado Pago, MODO |

## What the agent can't be talked into

- **The model never picks the amount or the recipient.** The amount comes from the client's check, the wallet from the tester's signed token. The model only reads the video.
- **The wallet sets the limits onchain.** The session key has a weekly USD₮ cap, an expiry and the allowlist above, so the agent can't pay a contract outside it. If the server leaks the key, the loss is bounded by the small float kept on the payout wallet; client deposits sit in a separate wallet. Details in [docs/SECURITY.md](docs/SECURITY.md#3-onchain-enforcement-via-altana-smart-wallets).
- **A Textile order fills once.** The reactor pulls USD₮ through Permit2, which rejects a used nonce or an expired deadline.

`pnpm redteam` runs an honest check and five attacks, with no keys needed. The honest check is approved and gets a live FX quote; the five attacks are stopped.

## Run it

```sh
git clone https://github.com/t1dem/corridorqa.git && cd corridorqa
pnpm install && cp .env.example .env.local

pnpm test               # unit tests
pnpm redteam            # an honest check and five attacks, no keys needed
pnpm fx:preview 1.20    # live Textile FX quotes for $1.20 in all five corridors
pnpm dev                # http://localhost:3000, demo at /app?demo
```

Wallet scripts: `wallet:init` creates the wallet keys in `.env.local`. `session:grant`, `session:revoke` and `settle` only quote unless you pass `--execute`. `session:check` never sends anything.

### Run a payout on Celo mainnet

Required env names: `ALTANA_ADMIN_PRIVATE_KEY`, `ALTANA_SESSION_PRIVATE_KEY`, `ALTANA_WALLET_ADDRESS`, `TEXTILE_API_KEY`. Optional overrides: `CELO_RPC_URL`, `CELO_ATTRIBUTION_TAG`.

1. `pnpm wallet:init`
2. Fund the Altana wallet. Use USD₮ for payouts and CELO for the one-time Altana KeyStore fee charged on grant. The grant quote shows the current fee; it was about 11.24 CELO at the time of writing.
3. `pnpm session:grant` and check the quote.
4. `pnpm session:grant --execute`
5. `pnpm session:check`
6. `pnpm settle --corridor wBRL --amount 1.20 --recipient 0x... --dry-run`
7. `pnpm settle --corridor wBRL --amount 1.20 --recipient 0x... --execute`
8. `pnpm verify:tag <hash>`

Stack: Next.js on Cloudflare Workers, Convex, Firebase sign-in, Gemini (`gemini-3.5-flash-lite`), Altana SDK, Textile FX RFQ v2, Celo mainnet.

## Track requirements

| Requirement | How CorridorQA meets it | Check it |
|---|---|---|
| Textile FX conversion in the product flow | Every payout fills a Textile RFQ v2 order, USD₮ to `wBRL`, `cNGN`, `IDRX`, `wCOP` or `wARS`, inside the transaction that pays the tester | `pnpm fx:preview 1.20`. Code: `src/lib/textile-fx.ts`, `convex/payoutSettlement.ts` |
| Local stablecoin reaches a recipient outside the team | KON, a tester in Brazil, received 5.87 wBRL | [`0x4dbed855…911c`](https://celoscan.io/tx/0x4dbed8551d669c637f2c95f4719311baa3cd7c25cdda4132aaff3627c797911c), [/proof](https://corridorqa.t1demdev.workers.dev/proof) |
| Attribution tag on every counted transaction | `celo_15daba53aafd` (ERC-8021: `altana,corridorqa,celo_15daba53aafd`) is appended to every settlement batch | `pnpm verify:tag <tx hash>` or `GET /api/verify-tx?hash=0x…` |
| ERC-8004 agent identity | Agent #10299, registered from the agent wallet | [8004scan](https://www.8004scan.io/agents/celo/10299) |
| Altana wallet under a session key with a spend cap, allowlist and expiry | `buildCorridorSessionPermissions()` in `src/lib/altana-policy.ts` | `GET /api/treasury` reads the wallet's balance and registered keys from Celo RPC |
| Revoke shown, agent stopped | Revoke tx above; `pnpm session:check` before and after | [`0xf6a04e0c…1a23`](https://celoscan.io/tx/0xf6a04e0c6a493e1a7577d5ea99e02d190aaa57c77c86baee0b5035b93fe81a23) |
| A named user with a real job | Proofed needed its site checked on a real phone in Brazil before launch. KON did the check and was paid | [/proof](https://corridorqa.t1demdev.workers.dev/proof), "Named user" |

<details>
<summary>Contracts and every transaction</summary>

| | Address |
|---|---|
| Altana agent wallet | [`0x62bfeAD13858189E62BFE427b0f0b387eEb25450`](https://celoscan.io/address/0x62bfeAD13858189E62BFE427b0f0b387eEb25450) |
| USD₮ (6 decimals) | `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` |
| Textile FX LimitOrderReactor | `0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| Altana KeyStore | `0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c` |
| ERC-8004 identity registry | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` |

| What | Transaction |
|---|---|
| ERC-8004 identity, agent #10299 | [`0x7ed43ad8…f1e7`](https://celoscan.io/tx/0x7ed43ad8771005f723d4d0ca00efc91f330c60bb487bce1ec1ce9a9f4109f1e7) |
| First session key granted | [`0xfea492fc…b8a8`](https://celoscan.io/tx/0xfea492fc0e3cbfaa580af6d397b594c4c1fec3f96407868b6bfb9fdbd062b8a8) |
| First payout: 1 USD₮ → 5.87 wBRL to KON in Brazil | [`0x4dbed855…911c`](https://celoscan.io/tx/0x4dbed8551d669c637f2c95f4719311baa3cd7c25cdda4132aaff3627c797911c) |
| First session key revoked | [`0x159cb20a…990f`](https://celoscan.io/tx/0x159cb20a6413cef3ba2dc9035a203e65f3cb7aee289bfe7c9245e6c52160990f) |
| Second session key granted | [`0x99e5c2b4…6908`](https://celoscan.io/tx/0x99e5c2b4aca16855874e256b26987c30595b741b6cd67e4cee091b2b550d6908) |
| Second session key revoked | [`0xf6a04e0c…1a23`](https://celoscan.io/tx/0xf6a04e0c6a493e1a7577d5ea99e02d190aaa57c77c86baee0b5035b93fe81a23) |
| Third session key granted, in use now | [`0x6f122fff…5c93`](https://celoscan.io/tx/0x6f122ffffd7235367d66cccbcd30b845267feb07ae7b0ff4bab8a17f95d15c93) |

</details>

## Limits

- **Location isn't proven cryptographically.** It comes from the tester's network, checked against VPN and datacenter lists, plus what the video shows. Faking it costs more than a $1–2 reward, but it can be done.
- **`approve` can't be bound to a spender.** Altana permissions bind a contract and a function, not the arguments, so a leaked session key could approve another spender. That is why the payout wallet keeps only a small float, and a watcher alerts on any approval to anyone but the Textile reactor.
- **A payout counts as paid after one confirmation**, so the tester sees it at once. If a reorg drops that block, we settle it by hand.

[Security model](docs/SECURITY.md) · [Product spec](docs/APP-SPEC.md)
