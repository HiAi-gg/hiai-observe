import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// Like the retention tests, run only against the disposable local QA database.
it.skipIf(process.env.OBSERVE_RETENTION_TEST !== "1")(
  "rolls back DDL on receipt failure and allows a retry",
  async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    expect(process.env.NODE_ENV).toBe("test");
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toBe("/observe_033_qa");
    expect(["", "?host=/var/run/postgresql", "?host=%2Fvar%2Frun%2Fpostgresql"]).toContain(
      url.search,
    );
    const { client: sql } = await import("../../src/store/db.js");
    const [db] = await sql`select current_database() as name`;
    expect(db?.name).toBe("observe_033_qa");
    const table = `qa_${randomUUID().replaceAll("-", "")}`;
    const name = `${table}.sql`;
    const cwd = mkdtempSync(join(tmpdir(), "observe-migration-"));
    const file = join(cwd, "drizzle", name);
    const run = () =>
      spawnSync("bun", [resolve("scripts/migrate.ts")], { cwd, encoding: "utf8", timeout: 10000 });
    const state = async () =>
      (
        await sql`SELECT to_regclass(${table}) IS NOT NULL as created,
     EXISTS(SELECT 1 FROM _migrations WHERE name = ${name}) as recorded`
      )[0];
    try {
      mkdirSync(join(cwd, "drizzle"));
      const ddl = `CREATE TABLE ${table} (id int);`;
      // A temporary table shadows only this connection's journal during the insert.
      writeFileSync(
        file,
        `${ddl} CREATE TEMP TABLE _migrations(name text CONSTRAINT qa_refuse_receipt CHECK (false));`,
      );
      const failed = run();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("qa_refuse_receipt");
      expect(await state()).toEqual({ created: false, recorded: false });
      writeFileSync(file, ddl);
      expect(run().status).toBe(0);
      expect(await state()).toEqual({ created: true, recorded: true });
      expect(run().stdout).toContain("Migrations up to date");
    } finally {
      await sql`DROP TABLE IF EXISTS ${sql(table)}`;
      await sql`DELETE FROM _migrations WHERE name = ${name}`;
      await sql.end();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
