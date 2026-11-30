import assert from "node:assert/strict";
import { test } from "node:test";
import { validTaskLinkReturn } from "../src/app/app/_client/shell/return-path";

const secret = "a3f9c2e17b4d48e0915c6d2f8e0b7a41c5d3e9f2a6b8c0d1e4f7a2b5c8d9e0f1";
const taskPath = `/t/${secret}`;

test("a task link return path is accepted exactly", () => {
  assert.equal(secret.length, 64);
  assert.equal(validTaskLinkReturn(taskPath), taskPath);
});

test("task link return rejects redirects and other paths", () => {
  for (const value of [
    null,
    "",
    "/app",
    `/t/${secret.toUpperCase()}`,
    `${taskPath}/`,
    `${taskPath}?cashout=1`,
    "/t/../app",
    `/t/${secret.slice(1)}`,
    `//evil.example${taskPath}`,
    `https://evil.example${taskPath}`,
    `javascript:alert(1)//${taskPath}`,
  ]) {
    assert.equal(validTaskLinkReturn(value), null, value ?? "null");
  }
});
