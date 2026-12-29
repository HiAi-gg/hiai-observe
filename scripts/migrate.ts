/**
 * Apply Drizzle SQL migrations on startup using only production dependencies
 * (the `postgres` client) — no drizzle-kit (a devDependency) and no network.
 *
 * Applies every `drizzle/*.sql` file in filename order, tracking applied files
 * in a `_migrations` table. Commit the migration and its receipt together.
 * Files using CREATE INDEX CONCURRENTLY must instead be restartable and
 * consist of plain semicolon-separated statements run in autocommit mode.
 * The SQL directory also contains migrations outside the Drizzle journal.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required to run migrations");
  process.exit(1);
}

const dir = "./drizzle";
const client = postgres(url, { max: 1 });
const sql = await client.reserve();

try {
  // Wait between attempts outside a SQL statement. A blocking lock query
  // would hold a transaction snapshot while CREATE INDEX CONCURRENTLY waits.
  for (;;) {
    const [lock] = await sql<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_lock(hashtextextended(current_schema() || ':hiai-observe-migrations', 0))
        AS acquired`;
    if (lock?.acquired) break;
    await Bun.sleep(250);
  }
  await sql`CREATE TABLE IF NOT EXISTS _migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;

  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  let applied = 0;

  for (const file of files) {
    const [exists] = await sql`SELECT 1 FROM _migrations WHERE name = ${file}`;
    if (exists) continue;

    const content = await readFile(join(dir, file), "utf8");

    if (/concurrently/i.test(content)) {
      // CREATE INDEX CONCURRENTLY cannot run in a transaction — run each
      // statement individually in autocommit. Statements must be idempotent.
      const statements = content
        .split(";")
        .map((s) => s.trim())
        .filter(
          (s) =>
            s.length > 0 &&
            !s.split("\n").every((line) => {
              const t = line.trim();
              return t === "" || t.startsWith("--");
            }),
        );
      for (const statement of statements) {
        await sql.unsafe(statement);
      }
      await sql`INSERT INTO _migrations (name) VALUES (${file})`;
    } else {
      // Apply atomically so a crash mid-migration rolls back cleanly.
      await sql`BEGIN`;
      try {
        await sql.unsafe(content);
        await sql`INSERT INTO _migrations (name) VALUES (${file})`;
        await sql`COMMIT`;
      } catch (error) {
        await sql`ROLLBACK`;
        throw error;
      }
    }

    console.log(`applied ${file}`);
    applied++;
  }

  console.log(applied > 0 ? `Migrations applied (${applied})` : "Migrations up to date");
} catch (err) {
  console.error("Migration failed:", err);
  process.exitCode = 1;
} finally {
  sql.release();
  await client.end();
}
