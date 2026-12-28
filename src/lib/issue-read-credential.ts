import { z } from "zod";
import { config } from "./config.js";
import { matchesProjectGrant } from "./scoped-route-credential.js";

const keyPattern = /^oir_[a-f0-9]{64}$/;
const decimal = (minimum: number, maximum: number) =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]{0,4})$/)
    .refine((value) => Number(value) >= minimum && Number(value) <= maximum);
const querySchema = z
  .object({
    projectId: z.string().uuid(),
    status: z.enum(["unresolved", "resolved", "ignored"]).optional(),
    search: z
      .string()
      .min(1)
      .max(200)
      .refine((value) =>
        Array.from(value).every((character) => {
          const code = character.charCodeAt(0);
          return code >= 32 && code !== 127;
        }),
      )
      .optional(),
    environment: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .optional(),
    level: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,48}$/)
      .optional(),
    limit: decimal(1, 100).optional(),
    offset: decimal(0, 10000).optional(),
  })
  .strict();

export function issueReadKeyFromRequest(request: Request): string | undefined {
  if (request.headers.has("x-api-key")) return undefined;
  return /^Bearer (oir_[a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
}

export function isIssueReadRoute(request: Request): boolean {
  return request.method === "GET" && new URL(request.url).pathname === "/api/issues";
}

export function authorizeIssueRead(
  request: Request,
  key: string,
): { query: z.infer<typeof querySchema> } | { status: 400 | 403; error: string } {
  if (!isIssueReadRoute(request) || !keyPattern.test(key)) {
    return { status: 403, error: "Issue read access denied" };
  }

  const params = new URL(request.url).searchParams;
  const fields = [...params.entries()];
  const validated = querySchema.safeParse(Object.fromEntries(fields));
  if (!validated.success || fields.length !== new Set(params.keys()).size) {
    return { status: 400, error: "Exact projectId and bounded issue filters are required" };
  }

  if (!matchesProjectGrant(config.OBSERVE_ISSUE_READ_GRANTS, key, validated.data.projectId)) {
    return { status: 403, error: "Issue read access denied" };
  }
  return { query: validated.data };
}
