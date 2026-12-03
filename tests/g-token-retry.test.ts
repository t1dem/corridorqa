import assert from "node:assert/strict";
import { test } from "node:test";
import { retryWithBackoff } from "../src/components/providers/retry-with-backoff";

test("token refresh retries transient failures before succeeding", async () => {
  let attempts = 0;
  const token = await retryWithBackoff(async () => {
    attempts += 1;
    if (attempts < 3) throw new Error("temporary token endpoint failure");
    return "fresh-token";
  }, () => true, [0, 0, 0]);
  assert.equal(token, "fresh-token");
  assert.equal(attempts, 3);
});

test("token refresh does not retry after the Firebase user changes", async () => {
  let attempts = 0;
  await assert.rejects(() => retryWithBackoff(async () => {
    attempts += 1;
    throw new Error("stale user token failure");
  }, () => false, [0, 0]));
  assert.equal(attempts, 1);
});
