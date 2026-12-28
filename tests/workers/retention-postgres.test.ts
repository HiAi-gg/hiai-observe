import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Opt in only on a disposable, freshly migrated local database. No server or
// network notification endpoint is used: the route runs in this test process.
describe.skipIf(process.env.OBSERVE_RETENTION_TEST !== "1")("PostgreSQL retention", () => {
  const key = randomUUID();
  const floor = "2001-01-01T00:00:00.000Z";
  let sql: typeof import("../../src/store/db.js").client;
  let routes: typeof import("../../src/workers/retention.js").adminRoutes;

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    expect(process.env.NODE_ENV).toBe("test");
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(url.hostname);
    expect(url.pathname).toBe("/observe_033_qa");
    expect(["", "?host=/var/run/postgresql", "?host=%2Fvar%2Frun%2Fpostgresql"]).toContain(
      url.search,
    );
    vi.stubEnv("ADMIN_API_KEY", key);
    vi.stubEnv("RETENTION_PRESERVE_BEFORE", floor);
    vi.stubEnv("RETENTION_DAYS", "30");
    const { client } = await import("../../src/store/db.js");
    sql = client;
    const [db] = await sql`SELECT current_database() AS name`;
    expect(db?.name).toBe("observe_033_qa");
    routes = (await import("../../src/workers/retention.js")).adminRoutes;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
  });

  it.each([0, 4999, 5000, 5200])(
    "deletes %i eligible rows, preserving older and fresh logs",
    async (count) => {
      const id = randomUUID();
      try {
        await sql`INSERT INTO logs (container_id, container_name, stream, message, timestamp)
        SELECT ${id}, 'retention', 'stdout', 'expired', ${floor}::timestamp
        FROM generate_series(1, ${count}::integer)`;
        await sql`INSERT INTO logs (container_id, container_name, stream, message, timestamp)
        VALUES (${id}, 'retention', 'stdout', 'protected', ${floor}::timestamp - interval '1 millisecond'),
               (${id}, 'retention', 'stdout', 'fresh', now())`;
        const response = await routes.handle(
          new Request("http://localhost/api/admin/cleanup", {
            method: "POST",
            headers: { authorization: `Bearer ${key}` },
          }),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          ok: true,
          totalDeleted: count,
          failedTables: [],
        });
        const remaining =
          await sql`SELECT message FROM logs WHERE container_id = ${id} ORDER BY timestamp`;
        expect(remaining.map((r) => r.message)).toEqual(["protected", "fresh"]);
        const [checkpoint] = await sql`SELECT last_success_at, needs_retry FROM retention_worker`;
        expect(new Date(checkpoint?.last_success_at).getTime()).toBeGreaterThan(
          Date.now() - 60_000,
        );
        expect(checkpoint?.needs_retry).toBe(false);
      } finally {
        await sql`DELETE FROM logs WHERE container_id = ${id}`;
      }
    },
  );
});
