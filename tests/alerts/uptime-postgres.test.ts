import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() =>
  vi.fn(async (_payload: unknown, _config: Record<string, string>) => ({ ok: true })),
);
vi.mock("../../src/alerts/notifiers/email.js", () => ({ sendEmailAlert: mail }));

describe.skipIf(process.env.OBSERVE_RETENTION_TEST !== "1")(
  "alert pipeline on isolated PostgreSQL",
  () => {
    let sql: typeof import("../../src/store/db.js").client;
    const ids: string[] = [];
    async function setup(size: number) {
      const projectId = randomUUID();
      await sql`insert into projects(id,name,slug) values (${projectId},'test',${projectId})`;
      ids.push(projectId);
      const id = randomUUID();
      await sql`insert into alerts(id,name,project_id,channels,condition) values (${id},'Check',${projectId},'[]','{"type":"uptime_down","threshold":3,"operator":"gte"}')`;
      await sql`insert into uptime_monitors(project_id,name,url) select ${projectId}, i::text,'http://localhost' from generate_series(1,${size}::int) i`;
      return {
        id,
        projectId,
        name: "Check",
        severity: "warning" as const,
        condition: { type: "uptime_down" as const, threshold: 3, operator: "gte" as const },
        channels: [],
        isActive: true,
        cooldownSeconds: 60,
        createdAt: new Date(),
      };
    }
    beforeAll(async () => {
      const url = new URL(process.env.DATABASE_URL ?? "");
      expect(url.hostname).toBe("127.0.0.1");
      expect(url.pathname).toBe("/observe_033_qa");
      expect(process.env.NODE_ENV).toBe("test");
      vi.stubEnv("ENCRYPTION_KEY", randomUUID().replaceAll("-", "").repeat(2));
      sql = (await import("../../src/store/db.js")).client;
      const [row] = await sql`select current_database() as name`;
      expect(row?.name).toBe("observe_033_qa");
    });
    afterAll(async () => {
      const { deleteProjectData } = await import("../../src/store/projects.js");
      for (const id of ids) await deleteProjectData(id);
      await sql?.end();
      vi.unstubAllEnvs();
    });
    it.each([
      [1, 2, 200],
      [38, 3, 503],
      [100, 5, 503],
    ])("evaluates %i monitors at threshold %i with HTTP %i", async (size, n, status) => {
      const { uptimeResults } = await import("../../src/alerts/rules-engine.js");
      const { dispatchAlert } = await import("../../src/alerts/dispatcher.js");
      const rule = await setup(size);
      rule.condition.threshold = n;
      await sql`insert into uptime_checks(monitor_id,status_code,response_time_ms,success,checked_at)
   select id,case when name='1' then ${status} else 200 end,10,name!='1', now()-i*interval '1 minute'
   from uptime_monitors cross join generate_series(1,${n}::int) i where project_id=${rule.projectId}`;
      const failures = (await uptimeResults(rule)).filter((s) => s.triggered);
      expect(failures).toHaveLength(1);
      const [failure] = failures;
      if (!failure) throw new Error("Missing failed check");
      expect(failure.currentValue).toBe(n);
      expect(failure.message).toContain('"1"');
      expect((await dispatchAlert(rule, failure)).delivery).toBe("journal");
      await sql`insert into uptime_checks(monitor_id,status_code,response_time_ms,success) values(${failure.monitorId ?? ""},200,9,true)`;
      const [recovery] = (await uptimeResults(rule)).filter((s) => s.recovered);
      if (!recovery) throw new Error("Missing recovery");
      await dispatchAlert(rule, recovery, "recovered");
      expect((await uptimeResults(rule)).some((s) => s.recovered)).toBe(false);
      await sql`update uptime_monitors set active=false where project_id=${rule.projectId}`;
      expect(await uptimeResults(rule)).toHaveLength(0);
    });
    it("detects missing spans without counting another project or expired samples", async () => {
      const { checkCondition } = await import("../../src/alerts/rules-engine.js");
      const a = await setup(0);
      const b = await setup(0);
      const rule = {
        ...a,
        condition: {
          type: "trace_count" as const,
          operator: "lt" as const,
          threshold: 1,
          duration: 300,
        },
      };
      await sql`insert into traces(project_id,trace_id,span_id,name,start_time) values
        (${a.projectId},'old','a','test',now()-interval '10 minutes'),
        (${b.projectId},'new','b','test',now())`;
      expect((await checkCondition(rule)).triggered).toBe(true);
      expect((await checkCondition({ ...rule, projectId: b.projectId })).triggered).toBe(false);
    });
    it("isolates missing checks, history and recovery by monitor and project", async () => {
      const { uptimeResults } = await import("../../src/alerts/rules-engine.js");
      const { alertsRoutes } = await import("../../src/api/alerts.js");
      const { dispatchAlert } = await import("../../src/alerts/dispatcher.js");
      const a = await setup(2),
        b = await setup(1);
      await sql`update uptime_monitors set created_at=now()-interval '10 minutes' where project_id=${a.projectId}`;
      const rule = {
        ...a,
        condition: { type: "uptime_missing" as const, threshold: 2, operator: "gte" as const },
      };
      const results = await uptimeResults(rule);
      expect(results.filter((r) => r.triggered)).toHaveLength(2);
      for (const r of results) await dispatchAlert(rule, r);
      for (const [project, expected] of [
        [a, 2],
        [b, 0],
      ] as const) {
        const res = await alertsRoutes.handle(
          new Request(`http://localhost/api/alerts/history?projectId=${project.projectId}`),
        );
        expect((await res.json()).items).toHaveLength(expected);
      }
    });
    it("uses the same saved SMTP settings for tests and background dispatch, with no secrets in history", async () => {
      const { notificationsRoutes } = await import("../../src/api/notifications.js");
      const { dispatchAlert } = await import("../../src/alerts/dispatcher.js");
      const rule = await setup(1);
      const pass = randomUUID();
      const base = "http://localhost/api/notifications/email";
      const fields = {
        host: "smtp.invalid",
        user: "test",
        from: "a@example.invalid",
        to: "b@example.invalid",
      };
      for (const config of [{ ...fields, pass }, fields]) {
        const res = await notificationsRoutes.handle(
          new Request(base, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ projectId: rule.projectId, config }),
          }),
        );
        expect(res.ok).toBe(true);
      }
      const test = await notificationsRoutes.handle(
        new Request(`${base}/test?projectId=${rule.projectId}`, { method: "POST" }),
      );
      expect(test.ok).toBe(true);
      const result = { triggered: true, message: "Test", currentValue: 3, threshold: 3 };
      expect((await dispatchAlert(rule, result)).delivery).toBe("delivered");
      expect(mail.mock.calls.map(([, c]) => c.pass === pass)).toEqual([true, true]);
      const rows = await sql`select context from alert_history where alert_id=${rule.id}`;
      expect(JSON.stringify(rows)).not.toContain(pass);
      expect(JSON.stringify(rows)).not.toContain(fields.to);
    });
  },
);
