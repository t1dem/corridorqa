import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "viem";
import { ACTIVE_CORRIDORS, buildCashOutUrl, buildRipioOffRampUrl, CORRIDOR_TOKENS } from "../src/lib/celo-config";

const TESTER: Address = "0x2222222222222222222222222222222222222222";

test("every corridor has a cash-out provider and URL", () => {
  for (const corridor of ACTIVE_CORRIDORS) {
    const token = CORRIDOR_TOKENS[corridor];
    assert.ok(token.cashOut.provider);
    assert.ok(buildCashOutUrl({ corridor, humanAmount: "1.20", recipientAddress: TESTER }));
  }
});

test("non-Ripio cash-out entries keep issuer URLs and confirmed limits", () => {
  assert.equal(
    buildCashOutUrl({ corridor: "wBRL", humanAmount: "6.65", recipientAddress: TESTER }),
    buildRipioOffRampUrl({ corridor: "wBRL", humanAmount: "6.65", recipientAddress: TESTER }),
  );
  assert.equal(buildRipioOffRampUrl({ corridor: "cNGN", humanAmount: "1726", recipientAddress: TESTER }), null);
  assert.equal(buildCashOutUrl({ corridor: "IDRX", humanAmount: "20000", recipientAddress: TESTER }), "https://home.idrx.co/");
  assert.match(CORRIDOR_TOKENS.IDRX.cashOut.note ?? "", /Rp20,000/);
  assert.equal(buildCashOutUrl({ corridor: "cNGN", humanAmount: "1726", recipientAddress: TESTER }), "https://app.cngn.co/");
});
