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
    it("alerts at once with the reason when a job reports a failure, then recovers", async () => {
      const { uptimeResults } = await import("../../src/alerts/rules-engine.js");
      const { dispatchAlert } = await import("../../src/alerts/dispatcher.js");
      const { recordHeartbeat } = await import("../../src/store/uptime.js");
      const rule = await setup(1);
      const hash = randomUUID();
      await sql`update uptime_monitors set type='heartbeat', heartbeat_token_hash=${hash} where project_id=${rule.projectId}`;
      expect(await recordHeartbeat(hash, new Date(Date.now() - 2000), "disk 95% full")).toBe(true);
      const [failure] = (await uptimeResults(rule)).filter((r) => r.triggered);
      expect(failure?.message).toBe('"1" reported a failure: disk 95% full');
      if (!failure) throw new Error("Missing reported failure");
      await dispatchAlert(rule, failure);
      expect(await recordHeartbeat(hash, new Date(Date.now() - 1000))).toBe(true);
      const [recovery] = (await uptimeResults(rule)).filter((r) => r.recovered);
      expect(recovery?.message).toContain("recovered");

      // A late job has no reported reason, so one missed call stays below the threshold.
      await sql`insert into uptime_checks(monitor_id,response_time_ms,success,error) select id,0,false,'Heartbeat overdue by 5s' from uptime_monitors where project_id=${rule.projectId}`;
      expect((await uptimeResults(rule)).some((r) => r.triggered && !r.recovered)).toBe(false);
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
    it("respects heartbeat grace period, resume boundaries, overdue alerts, and recovery in uptimeResults", async () => {
      const { uptimeResults } = await import("../../src/alerts/rules-engine.js");
      const { dispatchAlert } = await import("../../src/alerts/dispatcher.js");
      const { hashHeartbeatToken, monitorsPlugin } = await import("../../src/api/monitors.js");
      const { recordHeartbeat } = await import("../../src/store/uptime.js");
      const { runUptimeTick, stopUptimeWorker } = await import(
        "../../src/monitoring/uptime-worker.js"
      );

      const baseRule = await setup(0);
      const missingRule = {
        ...baseRule,
        condition: { type: "uptime_missing" as const, threshold: 3, operator: "gte" as const },
      };
      const downRule = {
        ...baseRule,
        condition: { type: "uptime_down" as const, threshold: 3, operator: "gte" as const },
      };

      // 1. 60s interval + 300s grace at 210s: still within deadline (150s left)
      const [graceMon] = await sql<{ id: string }[]>`
        insert into uptime_monitors(project_id, name, url, type, interval_seconds, heartbeat_grace_seconds, heartbeat_token_hash, created_at)
        values (${baseRule.projectId}, 'Grace job', 'heartbeat:', 'heartbeat', 60, 300, ${hashHeartbeatToken(randomUUID())}, now() - interval '210 seconds')
        returning id`;
      if (!graceMon) throw new Error("Failed to insert grace monitor");

      const graceMissing = (await uptimeResults(missingRule)).find(
        (r) => r.monitorId === graceMon.id,
      );
      expect(graceMissing?.currentValue).toBe(0);
      expect(graceMissing?.triggered).toBe(false);

      // 2. Two-hour-old paused monitor with no checks: resuming must not report 120 missed intervals or record a check
      const [noChecksMon] = await sql<{ id: string }[]>`
        insert into uptime_monitors(project_id, name, url, type, interval_seconds, heartbeat_grace_seconds, active, heartbeat_token_hash, created_at)
        values (${baseRule.projectId}, 'Paused empty', 'heartbeat:', 'heartbeat', 60, 60, false, ${hashHeartbeatToken(randomUUID())}, now() - interval '2 hours')
        returning id`;
      if (!noChecksMon) throw new Error("Failed to insert paused monitor");

      const resumeEmpty = await monitorsPlugin.handle(
        new Request(`http://localhost/api/monitors/${noChecksMon.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ active: true }),
        }),
      );
      expect(resumeEmpty.status).toBe(200);
      const emptyChecks =
        await sql`select id from uptime_checks where monitor_id=${noChecksMon.id}`;
      expect(emptyChecks).toHaveLength(0);
      const emptyMissing = (await uptimeResults(missingRule)).find(
        (r) => r.monitorId === noChecksMon.id,
      );
      expect(emptyMissing?.currentValue).toBe(0);
      expect(emptyMissing?.triggered).toBe(false);

      // 3. Paused monitor with 3 historical failures: resuming keeps history, records no ping, and does not fire uptime_down
      const overdueToken = randomUUID();
      const [failedMon] = await sql<{ id: string }[]>`
        insert into uptime_monitors(project_id, name, url, type, interval_seconds, heartbeat_grace_seconds, active, heartbeat_token_hash, created_at)
        values (${baseRule.projectId}, 'Backup job', 'heartbeat:', 'heartbeat', 60, 60, false, ${hashHeartbeatToken(overdueToken)}, now() - interval '2 hours')
        returning id`;
      if (!failedMon) throw new Error("Failed to insert failed monitor");

      await sql`
        insert into uptime_checks(monitor_id, status_code, response_time_ms, error, success, checked_at)
        select ${failedMon.id}, null, 0, 'Heartbeat overdue', false, now() - (i * interval '1 minute') - interval '10 minutes'
        from generate_series(1, 3) i`;

      const resumeFailed = await monitorsPlugin.handle(
        new Request(`http://localhost/api/monitors/${failedMon.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ active: true }),
        }),
      );
      expect(resumeFailed.status).toBe(200);

      const historyCount =
        await sql`select id, success from uptime_checks where monitor_id=${failedMon.id}`;
      expect(historyCount).toHaveLength(3);
      expect(historyCount.every((r) => r.success === false)).toBe(true);
      expect((await uptimeResults(downRule)).some((r) => r.monitorId === failedMon.id)).toBe(false);

      // 4. Real overdue job triggers uptime_down, and a real heartbeat ping recovers it
      stopUptimeWorker();
      await sql`
        update uptime_monitors
        set last_heartbeat_at = now() - interval '10 minutes'
        where id = ${failedMon.id}`;

      const nowMs = Date.now();
      await runUptimeTick(nowMs);
      await runUptimeTick(nowMs + 60_000);
      await runUptimeTick(nowMs + 120_000);

      const [overdue] = (await uptimeResults(downRule)).filter(
        (r) => r.monitorId === failedMon.id && r.triggered,
      );
      expect(overdue).toBeDefined();
      expect(overdue?.currentValue).toBe(3);
      if (!overdue) throw new Error("Expected overdue alert");
      await dispatchAlert(downRule, overdue);

      const pinged = await recordHeartbeat(hashHeartbeatToken(overdueToken));
      expect(pinged).toBe(true);
      const [recovered] = (await uptimeResults(downRule)).filter(
        (r) => r.monitorId === failedMon.id && r.recovered,
      );
      expect(recovered).toBeDefined();
      expect(recovered?.triggered).toBe(true);
    });
    it("rolls back last_heartbeat_at if inserting the heartbeat check fails", async () => {
      const { hashHeartbeatToken } = await import("../../src/api/monitors.js");
      const { recordHeartbeat } = await import("../../src/store/uptime.js");

      const rule = await setup(0);
      const token = randomUUID();
      const [mon] = await sql<{ id: string }[]>`
        insert into uptime_monitors(project_id, name, url, type, interval_seconds, heartbeat_grace_seconds, heartbeat_token_hash)
        values (${rule.projectId}, 'Atomic job', 'heartbeat:', 'heartbeat', 60, 60, ${hashHeartbeatToken(token)})
        returning id`;
      if (!mon) throw new Error("Failed to insert atomic monitor");

      const fnName = `fail_hb_check_${mon.id.replaceAll("-", "")}`;
      await sql.unsafe(`
        create or replace function ${fnName}() returns trigger as $$
        begin
          if NEW.monitor_id = '${mon.id}'::uuid then
            raise exception 'simulated check insert failure';
          end if;
          return NEW;
        end;
        $$ language plpgsql;
      `);
      await sql.unsafe(`
        create trigger ${fnName}_trg before insert on uptime_checks
        for each row execute function ${fnName}();
      `);

      try {
        await expect(recordHeartbeat(hashHeartbeatToken(token))).rejects.toThrow();
        const [after] = await sql<{ last_heartbeat_at: Date | null }[]>`
          select last_heartbeat_at from uptime_monitors where id=${mon.id}`;
        expect(after?.last_heartbeat_at).toBeNull();
        const checks = await sql`select id from uptime_checks where monitor_id=${mon.id}`;
        expect(checks).toHaveLength(0);
      } finally {
        await sql.unsafe(`drop trigger if exists ${fnName}_trg on uptime_checks;`);
        await sql.unsafe(`drop function if exists ${fnName}();`);
      }
    });
  },
);
