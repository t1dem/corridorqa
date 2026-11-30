import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTRY_POINT_ADDRESSES, toDataSuffix } from "@celo/attribution-tags";
import { encodeFunctionData, parseAbi } from "viem";
import { verifyConfirmedAttributionTx } from "../src/lib/attribution-verify";

const hash = `0x${"a".repeat(64)}` as const;
const recipient = "0x2222222222222222222222222222222222222222";

test("a tagged plain transaction keeps its decoded attribution", async () => {
  const client = {
    getTransaction: async () => ({ input: toDataSuffix("celo_15daba53aafd"), to: recipient }),
    getTransactionReceipt: async () => ({ status: "success", logs: [] }),
  };

  const outcome = await verifyConfirmedAttributionTx(client, hash);
  assert.equal(outcome.status, "final");
  assert.deepEqual(outcome.status === "final" ? outcome.verification?.codes : null, ["celo_15daba53aafd"]);
});

test("an untagged plain transaction is a normal negative result", async () => {
  const client = {
    getTransaction: async () => ({ input: "0x12345678", to: recipient }),
    getTransactionReceipt: async () => ({ status: "success", logs: [] }),
  };

  assert.deepEqual(await verifyConfirmedAttributionTx(client, hash), { status: "final", verification: null });
});

test("a missing receipt is pending rather than a final negative result", async () => {
  let transactionCalls = 0;
  const client = {
    getTransaction: async () => {
      transactionCalls++;
      return { input: "0x12345678", to: recipient };
    },
    getTransactionReceipt: async () => null,
  };

  assert.deepEqual(await verifyConfirmedAttributionTx(client, hash), { status: "pending" });
  assert.equal(transactionCalls, 0);
});

test("a transaction lookup failure propagates instead of looking untagged", async () => {
  const client = {
    getTransaction: async () => {
      throw new Error("verification RPC unavailable");
    },
    getTransactionReceipt: async () => ({ status: "success", logs: [] }),
  };

  await assert.rejects(verifyConfirmedAttributionTx(client, hash), /verification RPC unavailable/);
});

test("a wrapped-operation receipt failure propagates instead of looking untagged", async () => {
  const abi = parseAbi([
    "function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, uint256 callGasLimit, uint256 verificationGasLimit, uint256 preVerificationGas, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)",
  ]);
  const input = encodeFunctionData({
    abi,
    functionName: "handleOps",
    args: [[{
      sender: recipient,
      nonce: 1n,
      initCode: "0x",
      callData: toDataSuffix("celo_15daba53aafd"),
      callGasLimit: 1n,
      verificationGasLimit: 1n,
      preVerificationGas: 1n,
      maxFeePerGas: 1n,
      maxPriorityFeePerGas: 1n,
      paymasterAndData: "0x",
      signature: "0x",
    }], recipient],
  });
  let receiptCalls = 0;
  const client = {
    getTransaction: async () => ({ input, to: ENTRY_POINT_ADDRESSES.v0_6 }),
    getTransactionReceipt: async () => {
      receiptCalls++;
      if (receiptCalls === 1) return { status: "success", logs: [] };
      throw new Error("receipt RPC unavailable");
    },
  };

  await assert.rejects(verifyConfirmedAttributionTx(client, hash), /receipt RPC unavailable/);
  assert.equal(receiptCalls, 2);
});
