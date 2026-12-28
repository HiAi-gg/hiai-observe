import { expect, it } from "vitest";
import {
  DOCTOR_CODES,
  OBSERVE_CODES,
  UNKNOWN_CODE,
  UNKNOWN_DOCTOR_CODE,
} from "../../packages/hiai-observe/src/doctor/codes.js";

// The dashboard is built without this repository's other folders, so it has a copy.
// Update it with: bunx vitest run tests/doctor/codes.test.ts -u
it("gives the dashboard the same explanations", async () => {
  const all = { ...OBSERVE_CODES, ...DOCTOR_CODES, [UNKNOWN_CODE]: UNKNOWN_DOCTOR_CODE };
  const texts = Object.fromEntries(
    Object.entries(all).map(([code, { explanation, action }]) => [code, { explanation, action }]),
  );
  await expect(`${JSON.stringify(texts, null, 2)}\n`).toMatchFileSnapshot(
    "../../frontend/src/lib/agent-health-codes.json",
  );
});
