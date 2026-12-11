import { describe, expect, it } from "vitest";
import {
  createLogMessageRedactor,
  redactLogMessage,
  redactLogPayload,
} from "../../src/lib/log-redaction.js";

describe("log redaction", () => {
  it("removes environment blocks, nested credentials and Redis auth parameters", () => {
    const message = JSON.stringify({
      status: 401,
      config: { Env: ["HOME=hidden-environment-path", "OPENROUTER_API_KEY=private-token"] },
      req: { headers: { authorization: "Bearer private-bearer", "x-api-key": "private-x-api" } },
      clientSecret: "private-client",
      err: {
        name: "ReplyError",
        code: "NOPERM",
        command: { name: "auth", args: ["private-redis"] },
      },
    });
    const output = redactLogMessage(message);
    expect(output).not.toContain("private-");
    expect(output).not.toContain("hidden-environment");
    expect(JSON.parse(output)).toMatchObject({
      status: 401,
      config: { Env: "[REDACTED]" },
      err: { name: "ReplyError", code: "NOPERM", command: { name: "auth", args: "[REDACTED]" } },
    });
  });

  it("redacts authorization, cookies, URL credentials, encoded query names and text env dumps", () => {
    for (const [input, secrets] of [
      ["request Authorization: Bearer test-auth-value code=401", ["test-auth-value"]],
      [
        "Cookie: id=private-cookie; csrf=private-csrf\ncode=502",
        ["private-cookie", "private-csrf"],
      ],
      ["postgresql://alice:private-dsn@pg.internal/db", ["alice", "private-dsn"]],
      ["GET https://test.example/?api%5Fkey=private-query&limit=1", ["private-query"]],
      ["OPENROUTER_API_KEY=private-env request_id=fixture-1", ["private-env"]],
      [
        'runtime env={HOME: "private-directory", FLAG: "private-flag"}',
        ["private-directory", "private-flag"],
      ],
    ] as const) {
      const result = redactLogMessage(input);
      expect(result).toContain("[REDACTED]");
      for (const secret of secrets) expect(result).not.toContain(secret);
    }
  });

  it("keeps credential markers stable through repeated sinks and recognizes service secret aliases", () => {
    const input = [
      "Cookie: session=private-cookie",
      "SMTP_PASS=private-mail",
      "AWS_SECRET_ACCESS_KEY=private-aws",
      "password_confirmation=private-confirmation",
      "WEBHOOK_URL=https://test.example/private-webhook",
    ].join("\n");
    const cleaned = redactLogMessage(input);
    expect(cleaned).not.toContain("private-");
    expect(redactLogMessage(cleaned)).toBe(cleaned);
    expect(redactLogPayload({ secretAccessKey: "private-sdk", smtpPass: "private-smtp" })).toEqual({
      secretAccessKey: "[REDACTED]",
      smtpPass: "[REDACTED]",
    });
  });

  it("scrubs OTLP keyed attributes, header pairs and encoded payloads", () => {
    const output = JSON.stringify(
      redactLogPayload({
        signal: 502,
        attrs: [
          { key: "http.request.header.authorization", value: { stringValue: "private-header" } },
          { key: "db.response.status_code", value: { stringValue: "NOPERM" } },
        ],
        headers: [
          ["Cookie", "private-cookie"],
          ["Accept", "application/json"],
        ],
        body: { bytesValue: "private-bytes" },
      }),
    );
    expect(output).not.toContain("private-");
    expect(output).toContain("NOPERM");
    expect(output).toContain("application/json");
  });

  it("retains a log message following the end of a split PEM frame sequence", () => {
    const redact = createLogMessageRedactor();
    expect(redact("-----BEGIN PRIVATE KEY-----")).toBe("[REDACTED]");
    expect(redact("encoded-private-key-body")).toBe("[REDACTED]");
    expect(redact("-----END PRIVATE KEY-----")).toBe("[REDACTED]");
    expect(redact("Docker worker ready")).toBe("Docker worker ready");
  });
});
