import { z } from "zod";
import { config } from "./config.js";
import { matchesProjectGrant } from "./scoped-route-credential.js";

const bearerPattern = /^Bearer (osi_[a-f0-9]{64})$/;
const storePath = /^\/api\/([^/]+)\/store$/;
const receiptPath = /^\/api\/([^/]+)\/store\/receipts\/[a-f0-9]{32}$/;
const recoveryPath = /^\/api\/([^/]+)\/store\/receipts\/[a-f0-9]{32}\/recovery$/;
const projectIdSchema = z.string().uuid();

export function scopedSentryProject(request: Request): string | undefined {
  if (request.headers.has("x-api-key")) return undefined;
  const key = bearerPattern.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!key) return undefined;

  const url = new URL(request.url);
  if (url.search) return undefined;
  const recovery = request.method === "PATCH" ? recoveryPath.exec(url.pathname) : null;
  if (recovery && recovery[1] !== config.OBSERVE_CAPACITY_RECOVERY_PROJECT_ID) return undefined;
  const pattern =
    request.method === "POST"
      ? storePath
      : request.method === "GET"
        ? receiptPath
        : recovery
          ? recoveryPath
          : undefined;
  const project = projectIdSchema.safeParse(pattern?.exec(url.pathname)?.[1]);
  if (!project.success) return undefined;

  return matchesProjectGrant(config.OBSERVE_SENTRY_INGEST_GRANTS, key, project.data)
    ? project.data
    : undefined;
}
