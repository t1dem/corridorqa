import assert from "node:assert/strict";
import test from "node:test";
import { formatUsd, formatUsdUnits } from "../src/app/app/_client/data/money";

test("USD formatting keeps cents short and exact micro-unit remainders visible", () => {
  assert.equal(formatUsd(1.5), "$1.50");
  assert.equal(formatUsd(1), "$1.00");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(1.005), "$1.005");
  assert.equal(formatUsd(2.675), "$2.675");
  assert.equal(formatUsd(1.499999), "$1.499999");
  assert.equal(formatUsd(0.000001), "$0.000001");
  assert.equal(formatUsdUnits(1_500_000n), "$1.50");
  assert.equal(formatUsdUnits(1_005_000n), "$1.005");
  assert.equal(formatUsdUnits(999_999n), "$0.999999");
});
