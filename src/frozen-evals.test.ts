// Freezes the eval set: fails when evals/cases.json or a recording changes without a matching update to
// evals/FROZEN.sha256, so a build agent cannot quietly weaken what it is graded on.
// To change one on purpose: UPDATE_FROZEN=1 pnpm test, then commit evals/FROZEN.sha256 with the reason.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const hashFile = join(root, "evals", "FROZEN.sha256");

function currentHashes(): string {
  const files = ["evals/cases.json", ...readdirSync(join(root, "evals", "recordings")).map((f) => `evals/recordings/${f}`)];
  return (
    files
      .sort()
      .map((f) => `${createHash("sha256").update(readFileSync(join(root, f))).digest("hex")}  ${f}`)
      .join("\n") + "\n"
  );
}

test("eval cases and recordings match evals/FROZEN.sha256", () => {
  const now = currentHashes();
  if (process.env.UPDATE_FROZEN === "1") writeFileSync(hashFile, now);
  assert.equal(readFileSync(hashFile, "utf8"), now, "An eval fixture changed. If deliberate: UPDATE_FROZEN=1 pnpm test, then commit evals/FROZEN.sha256.");
});
