import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SEND_TIMEOUT_MESSAGE, SendStopped, throwIfStopped, withEndToEndTimeout,
} from "../src/app/app/_client/tester/flow/send-control";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("an already-cancelled send rejects without starting work", async () => {
  const controller = new AbortController();
  const failure = new SendStopped("cancel");
  controller.abort(failure);
  await assert.rejects(withEndToEndTimeout(async () => {
    assert.fail("Cancelled work started");
  }, controller, 100), (error) => error === failure);
});

test("an end-to-end cancellation stops before the guarded work can complete", async () => {
  const controller = new AbortController();
  let completed = false;
  const pending = withEndToEndTimeout(async (signal) => {
    await sleep(20);
    throwIfStopped(signal);
    completed = true;
    return "done";
  }, controller, 1000);
  setTimeout(() => controller.abort(new SendStopped("cancel")), 5);

  await assert.rejects(pending, (failure) => failure instanceof SendStopped && failure.reason === "cancel");
  await sleep(30);
  assert.equal(completed, false);
});

test("an end-to-end timeout aborts the request and reports the retry line", async () => {
  const controller = new AbortController();
  let completed = false;
  const pending = withEndToEndTimeout(async (signal) => {
    await sleep(30);
    throwIfStopped(signal);
    completed = true;
    return "done";
  }, controller, 5);

  await assert.rejects(pending, (failure) =>
    failure instanceof SendStopped && failure.reason === "timeout" && failure.message === SEND_TIMEOUT_MESSAGE);
  assert.equal(controller.signal.aborted, true);
  await sleep(35);
  assert.equal(completed, false);
});

test("finished work returns before the timeout", async () => {
  const controller = new AbortController();
  const result = await withEndToEndTimeout(async () => {
    await sleep(1);
    return "done";
  }, controller, 100);
  assert.equal(result, "done");
  assert.equal(controller.signal.aborted, false);
});
