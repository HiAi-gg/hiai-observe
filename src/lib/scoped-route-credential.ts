import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const grantsSchema = z
  .array(
    z
      .object({
        projectId: z.string().uuid(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  )
  .max(100);

export function isReservedRouteKey(key: string): boolean {
  return key.startsWith("otr_") || key.startsWith("oir_") || key.startsWith("osi_");
}

export function matchesProjectGrant(
  raw: string | undefined,
  key: string,
  projectId: string,
): boolean {
  try {
    const grants = grantsSchema.parse(JSON.parse(raw ?? "[]"));
    const hash = createHash("sha256").update(key).digest();
    const matches = grants.filter((grant) =>
      timingSafeEqual(hash, Buffer.from(grant.sha256, "hex")),
    );
    return matches.length === 1 && matches[0]?.projectId === projectId;
  } catch {
    return false;
  }
}
