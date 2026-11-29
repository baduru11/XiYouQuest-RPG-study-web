// An in-memory stand-in for the `pg` module, for tests that drive the real
// Better Auth handler (lib/auth.ts) without a database server.
//
// better-auth 1.7 reaches the database on routes that 1.6 answered without it
// (OAuth state lives in the `verification` table). Each Pool gets a fresh
// PGlite database holding the Better Auth tables exactly as the migrations
// create them, so a schema the code no longer matches fails here too.
//
// Usage, at the top of a test file:
//   vi.mock("pg", async () => (await import("@/test/pglite-auth-pool")).pgModule());

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = join(process.cwd(), "supabase", "migrations");

/** Section 1 of 003 (the Better Auth schema and tables), then every later auth-table change. */
function authSchemaSql(): string {
  const base = readFileSync(join(MIGRATIONS, "003_hkust_sso_better_auth.sql"), "utf8");
  const end = base.indexOf("-- 2. ");
  if (end < 0) throw new Error("003_hkust_sso_better_auth.sql changed shape; update pglite-auth-pool.ts");
  const tablesOnly = base.slice(0, base.lastIndexOf("\n", base.lastIndexOf("-- ----", end)));
  const jwks17 = readFileSync(join(MIGRATIONS, "20261130090000_better_auth_1_7_jwks.sql"), "utf8");
  return `${tablesOnly}\n${jwks17}`;
}

type QueryResult = { command: string; rowCount: number; rows: unknown[] };

class PgliteClient {
  readonly #db: Promise<PGlite>;

  constructor(db: Promise<PGlite>) {
    this.#db = db;
  }

  async query(sql: string | { text: string; values?: unknown[] }, values?: unknown[]): Promise<QueryResult> {
    const text = typeof sql === "string" ? sql : sql.text;
    const params = typeof sql === "string" ? values : (sql.values ?? values);
    const res = await (await this.#db).query(text, params as never[]);
    const command = text.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
    return { command, rowCount: res.affectedRows ?? res.rows.length, rows: res.rows };
  }

  release(): void {}
}

// Fields are `#private`: better-auth's adapter treats any object with a `db`
// property as a Kysely wrapper.
class Pool {
  readonly #db: Promise<PGlite>;

  constructor() {
    this.#db = (async () => {
      const db = new PGlite();
      await db.exec(authSchemaSql());
      await db.exec("SET search_path = better_auth, public;");
      return db;
    })();
  }

  async connect(): Promise<PgliteClient> {
    return new PgliteClient(this.#db);
  }

  query(sql: string | { text: string; values?: unknown[] }, values?: unknown[]): Promise<QueryResult> {
    return new PgliteClient(this.#db).query(sql, values);
  }

  on(): this {
    return this;
  }

  async end(): Promise<void> {
    await (await this.#db).close();
  }
}

export function pgModule() {
  return { Pool, default: { Pool } };
}
