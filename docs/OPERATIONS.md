# Running CorridorQA with real money

Commands below run against the Convex deployment in `.env.local`. Add `--prod` to `npx convex …` for production.

## Wallets

There are two wallets, and they must stay different.

- **Deposit wallet** (`CLIENT_DEPOSIT_ADDRESS`). Clients send `USD₮` on Celo here, and you send withdrawals from here. Make it a hardware or offline wallet. Its key never goes on a server or into `.env.local`.
- **Payout wallet** (`ALTANA_WALLET_ADDRESS`). The Altana wallet that pays testers. The server holds its session key, so keep only a float in it: enough for the payouts you expect before the next top-up.

## First setup

1. Create the deposit wallet and copy its address.
2. Set the variables on Convex:
   ```sh
   npx convex env set CLIENT_DEPOSIT_ADDRESS 0x…
   npx convex env set OPERATOR_TELEGRAM_CHAT_ID <your chat id>
   npx convex env set PAYOUT_FLOAT_ALERT_USDT 5
   ```
   For the chat id, link Telegram in the app and copy `chatId` from your row in the `telegramLinks` table in the Convex dashboard.
3. Move everything above the float out of the payout wallet. Check the quote first, then send:
   ```sh
   pnpm float:sweep -- --keep 20
   pnpm float:sweep -- --keep 20 --execute
   ```
4. Switch `GEMINI_API_KEY` to a key from a paid Google AI Studio project. On the free tier Google may use the prompts, testers' recordings included, to improve its products.

The deposit scanner keeps one cursor per deposit address. A new one starts at the current block, or at `CELO_DEPOSIT_START_BLOCK` if that is set, and only counts transfers to the new address. A client who sent money to the old address after the switch has to be credited by hand.

## Topping up the float

Send `USD₮` from the deposit wallet to the payout wallet. You get a Telegram alert when the float drops below `PAYOUT_FLOAT_ALERT_USDT`; it repeats every 6 hours while the float stays low.

## A client without a browser wallet

Linking needs MetaMask or another browser wallet, and an exchange can't sign the link message. Such a client sends `USD₮` on Celo straight to the payout wallet, and you credit it once the block is safe:

```sh
npx convex run celoDeposits:creditOperatorFunding '{"ownerId":"…","txHash":"0x…","amountUsdt":"4"}'
```

It checks that the transaction moved at least that much `USD₮` into the payout wallet, and each transaction can be credited once. Credit less than was sent if part of it pays the relay fee for the session grant. The money stays in the payout wallet, so it counts toward the float.

## Withdrawals

A client presses Withdraw on the Balance page. The amount leaves their balance at once and you get a Telegram alert with the amount and address.

```sh
npx convex run clientLedger:pendingWithdrawals
```

Send exactly `amountUsdt` `USD₮` from the deposit wallet to `toAddress`. Wait two or three minutes, until Celo marks the block safe (its data is posted to Ethereum), then:

```sh
npx convex run celoDeposits:confirmWithdrawal '{"withdrawalId":"…","txHash":"0x…"}'
```

It checks the transfer on Celo (same amount, from the deposit wallet, to that address) before marking the withdrawal paid, and the client gets a Telegram message. If you can't send it:

```sh
npx convex run clientLedger:cancelWithdrawal '{"withdrawalId":"…"}'
```

The amount goes back to the client's balance.

## Alerts

| Alert | What to do |
| --- | --- |
| Withdrawal request | Send it as above. |
| `USD₮` approval to an unknown spender, or above one mission's maximum | Assume the session key leaked. Revoke it with `pnpm session:revoke -- --execute`, then set the allowance to zero from the admin wallet. |
| Low float | Top up from the deposit wallet. |
| Relay fee above the cap | Altana re-quotes the fee when it sends, so the per-payout cap can't stop it in advance. Check the fee on Celoscan. If it keeps happening, revoke the session until the relay fees are back to normal. |

## A payout that says "check manually"

If the relay replaces a payout transaction, the app keeps the first hash and won't take the new one. The payout stays failed with "The payout may have been sent", the money isn't sent twice, and retry stays blocked. Find the payout's `callsId` in the `payouts` table, look up its transaction on Celoscan from the payout wallet around `sendStartedAt`, and if the tester got the local token, tell the client and settle the task by hand.

## Dry run before opening to clients

1. Send $2–3 `USD₮` to the deposit address from a linked test account and check that it appears in the account's history.
2. Publish a $1 check, record it from a tester account, approve it, and confirm the tester wallet got the local token on Celoscan.
3. Withdraw the rest from the test account and confirm it with `celoDeposits:confirmWithdrawal`.
4. Run `npx convex run clientLedger:checkConsistency '{"ownerId":"…"}'` for the test account. `consistent` must be `true`.
