import initialMigrationSql from "../migrations/0001_initial.sql?raw";

/**
 * Execute all statements from `0001_initial.sql` against a D1 database.
 * Intended for test setup inside `@cloudflare/vitest-plugin`.
 */
export async function applyInitialSchema(db: D1Database): Promise<void> {
  const withoutComments = initialMigrationSql.replace(/^--.*$/gm, "");
  const statements = withoutComments
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const sql of statements) {
    await db.prepare(sql).run();
  }
}

export function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /UNIQUE constraint failed/i.test(err.message);
}
