export interface AppRecord {
  id: string;
  slug: string;
  name: string;
  origins: string[];
  enabled: boolean;
  retentionDays: number;
  captureSampleRate: number;
  settings: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  disabledAt: number | null;
}

interface AppRow {
  id: string;
  slug: string;
  name: string;
  origins: string;
  enabled: number;
  retention_days: number;
  capture_sample_rate: number;
  settings: string;
  created_at: number;
  updated_at: number;
  disabled_at: number | null;
}

function mapAppRow(row: AppRow): AppRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    origins: JSON.parse(row.origins) as string[],
    enabled: row.enabled === 1,
    retentionDays: row.retention_days,
    captureSampleRate: row.capture_sample_rate,
    settings: JSON.parse(row.settings) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    disabledAt: row.disabled_at,
  };
}

export interface AppsRepo {
  create(input: {
    slug: string;
    name: string;
    origins: string[];
    retentionDays?: number;
    captureSampleRate?: number;
    settings?: Record<string, unknown>;
  }): Promise<AppRecord>;
  getById(id: string): Promise<AppRecord | null>;
  getBySlug(slug: string): Promise<AppRecord | null>;
  list(): Promise<AppRecord[]>;
  update(
    id: string,
    patch: Partial<Pick<AppRecord, "name" | "origins" | "retentionDays" | "captureSampleRate" | "settings">>,
  ): Promise<AppRecord | null>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
}

export function createAppsRepo(db: D1Database): AppsRepo {
  return {
    async create(input) {
      const now = Date.now();
      const id = `app_${crypto.randomUUID().replace(/-/g, "")}`;
      const retentionDays = input.retentionDays ?? 30;
      const captureSampleRate = input.captureSampleRate ?? 1;
      const settings = input.settings ?? {};
      await db
        .prepare(
          `INSERT INTO apps (id, slug, name, origins, enabled, retention_days, capture_sample_rate, settings, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          input.slug,
          input.name,
          JSON.stringify(input.origins),
          retentionDays,
          captureSampleRate,
          JSON.stringify(settings),
          now,
          now,
        )
        .run();
      return {
        id,
        slug: input.slug,
        name: input.name,
        origins: [...input.origins],
        enabled: true,
        retentionDays,
        captureSampleRate,
        settings: { ...settings },
        createdAt: now,
        updatedAt: now,
        disabledAt: null,
      };
    },

    async getById(id) {
      const row = await db.prepare(`SELECT * FROM apps WHERE id = ?`).bind(id).first<AppRow>();
      return row ? mapAppRow(row) : null;
    },

    async getBySlug(slug) {
      const row = await db.prepare(`SELECT * FROM apps WHERE slug = ?`).bind(slug).first<AppRow>();
      return row ? mapAppRow(row) : null;
    },

    async list() {
      const { results } = await db
        .prepare(`SELECT * FROM apps ORDER BY created_at DESC`)
        .all<AppRow>();
      return results.map(mapAppRow);
    },

    async update(id, patch) {
      const existing = await this.getById(id);
      if (!existing) return null;
      const now = Date.now();
      const next: AppRecord = {
        ...existing,
        name: patch.name ?? existing.name,
        origins: patch.origins ?? existing.origins,
        retentionDays: patch.retentionDays ?? existing.retentionDays,
        captureSampleRate: patch.captureSampleRate ?? existing.captureSampleRate,
        settings: patch.settings ?? existing.settings,
        updatedAt: now,
      };
      await db
        .prepare(
          `UPDATE apps
           SET name = ?, origins = ?, retention_days = ?, capture_sample_rate = ?, settings = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          next.name,
          JSON.stringify(next.origins),
          next.retentionDays,
          next.captureSampleRate,
          JSON.stringify(next.settings),
          now,
          id,
        )
        .run();
      return next;
    },

    async setEnabled(id, enabled) {
      const now = Date.now();
      await db
        .prepare(`UPDATE apps SET enabled = ?, disabled_at = ?, updated_at = ? WHERE id = ?`)
        .bind(enabled ? 1 : 0, enabled ? null : now, now, id)
        .run();
    },
  };
}
