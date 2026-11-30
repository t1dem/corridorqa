import assert from "node:assert/strict";
import { test } from "node:test";
import type { Id } from "../convex/_generated/dataModel";
import { createPreviewTesterBackend } from "../src/app/app/_client/data/preview/tester";
import { createStore } from "../src/app/app/_client/data/preview/store";

test("preview claims stop at task expiry and pausing the client does not pause other shops", async () => {
  const store = createStore();
  const tester = createPreviewTesterBackend(store);
  const ownTaskId = "demo_task_8" as Id<"tasks">;
  const otherTaskId = "demo_task_22" as Id<"tasks">;
  const shortExpiry = Date.now() + 5 * 60_000;
  store.set((current) => ({
    ...current,
    claims: [],
    tasks: current.tasks.map((task) => task._id === ownTaskId ? { ...task, expiresAt: shortExpiry } : task),
  }));

  const claim = await tester.claimTask({ taskId: ownTaskId });
  assert.equal(claim.expiresAt, shortExpiry);
  await tester.releaseClaim({ claimId: claim.claimId });

  store.set((current) => ({ ...current, policy: { ...current.policy, paused: true } }));
  await assert.rejects(tester.claimTask({ taskId: ownTaskId }), /Spending is paused/);
  const other = await tester.claimTask({ taskId: otherTaskId });
  assert.equal(other.taskId, otherTaskId);
});
