/**
 * What `doctor --upload` sends. The server validates it with the same schema.
 *
 * Every text field is a fixed list or a narrow pattern, so a path, name, URL or
 * secret has no place to go.
 */
import { z } from "zod";
import { DOCTOR_CODES, OBSERVE_CODES, UNKNOWN_CODE } from "./codes.js";
import { CHECK_RESULTS, CLIENTS, COMPONENTS, REASONS, SEVERITIES } from "./types.js";

export const MAX_UPLOAD_BYTES = 256 * 1024;
export const MAX_UPLOAD_FINDINGS = 1_000;
export const ENVIRONMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export const UPLOAD_CODES: string[] = [
  ...Object.keys(OBSERVE_CODES),
  ...Object.keys(DOCTOR_CODES),
  UNKNOWN_CODE,
];

const count = z.number().int().min(0).max(100_000);

export const uploadSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    scanId: z.uuid(),
    scannedAt: z.iso.datetime(),
    scannerVersion: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z]{1,8}\.?\d{0,4})?$/),
    environment: z.string().regex(ENVIRONMENT_PATTERN),
    /** Which folders were checked. A keyed hash, so it says nothing about them. */
    scopeId: z.string().regex(/^scope_[0-9a-f]{32}$/),
    coverage: z
      .array(
        z.strictObject({
          client: z.enum(CLIENTS).optional(),
          component: z.enum(COMPONENTS),
          result: z.enum(CHECK_RESULTS),
          reason: z.enum([...REASONS, "not-requested"]).optional(),
          count: count.min(1),
        }),
      )
      .min(1)
      .max(200),
    summary: z.strictObject({
      checked: count,
      critical: count,
      errors: count,
      warnings: count,
      info: count,
    }),
    findings: z
      .array(
        z.strictObject({
          code: z.enum(UPLOAD_CODES),
          severity: z.enum(SEVERITIES),
          client: z.enum(CLIENTS),
          component: z.enum(COMPONENTS),
          fingerprint: z.string().regex(/^[0-9a-f]{32}$/),
        }),
      )
      .max(MAX_UPLOAD_FINDINGS),
  })
  .superRefine(({ coverage, summary, findings }, context) => {
    const wrong = (path: string[]) =>
      context.addIssue({ code: "custom", path, message: "Inconsistent" });
    const total = (severity: string) => findings.filter((f) => f.severity === severity).length;
    const checked = coverage.reduce((n, c) => n + (c.result === "checked" ? c.count : 0), 0);
    if (summary.checked !== checked) wrong(["summary", "checked"]);
    if (summary.critical !== total("critical")) wrong(["summary", "critical"]);
    if (summary.errors !== total("error")) wrong(["summary", "errors"]);
    if (summary.warnings !== total("warning")) wrong(["summary", "warnings"]);
    if (summary.info !== total("info")) wrong(["summary", "info"]);
    if (new Set(findings.map((f) => f.fingerprint)).size !== findings.length) wrong(["findings"]);
    if (coverage.some((c) => c.reason === "not-requested" && c.result !== "skipped")) {
      wrong(["coverage"]);
    }
  });

export type Upload = z.infer<typeof uploadSchema>;
export type UploadCoverage = Upload["coverage"][number];
export type UploadFinding = Upload["findings"][number];
