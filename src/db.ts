import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { uuidv7 } from './ids.ts';
import { nowIso } from './time.ts';

export type Db = DatabaseSync;

export const DEFAULT_SITE_KEY = 'default';

export interface SiteRow {
  site_id: string;
  site_key: string;
  name: string;
  domain: string | null;
  theme: string;
  deploy_hook_url: string | null;
  is_active: number;
  created_at: string;
}

export interface ApiKeyRow {
  key_id: string;
  site_id: string | null;
  name: string;
  prefix: string;
  key_hash: string;
  scopes: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface TemplateRow {
  template_id: string;
  name: string;
  target_type: string;
  is_default: number;
  allow_published_edit: number;
  metadata_contract: string;
  layout_structure: string;
  created_at: string;
}

export interface DocumentRow {
  document_id: string;
  site_id: string;
  slug: string;
  title: string;
  content_type: string;
  status: string;
  template_id: string;
  frozen_template: string | null;
  metadata_values: string;
  canvas_blocks: string;
  latest_review: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

export interface IdempotencyRow {
  scope: string;
  key: string;
  request_hash: string;
  state: string;
  status_code: number | null;
  response_body: string | null;
  created_at: string;
  expires_at: string;
}

export interface ReviewJobRow {
  job_id: string;
  document_id: string;
  status: string;
  attempts: number;
  created_at: string;
  updated_at: string;
  error: string | null;
}

const CORE_SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
  site_id TEXT PRIMARY KEY,
  site_key TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  domain TEXT UNIQUE COLLATE NOCASE,
  theme TEXT NOT NULL DEFAULT '{}',
  deploy_hook_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sites_created ON sites (created_at, site_id);

CREATE TABLE IF NOT EXISTS api_keys (
  key_id TEXT PRIMARY KEY,
  site_id TEXT REFERENCES sites (site_id),
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS api_keys_site ON api_keys (site_id, created_at);

CREATE TABLE IF NOT EXISTS templates (
  template_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  target_type TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  allow_published_edit INTEGER NOT NULL CHECK (allow_published_edit IN (0, 1)),
  metadata_contract TEXT NOT NULL,
  layout_structure TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS templates_one_default
  ON templates (is_default) WHERE is_default = 1;

CREATE INDEX IF NOT EXISTS templates_created
  ON templates (created_at, template_id);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  status_code INTEGER,
  response_body TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);

CREATE INDEX IF NOT EXISTS idempotency_expiry ON idempotency_keys (expires_at);

CREATE TABLE IF NOT EXISTS review_jobs (
  job_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);

CREATE INDEX IF NOT EXISTS review_jobs_status ON review_jobs (status, created_at);
`;

const DOCUMENTS_TABLE = `
CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites (site_id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  content_type TEXT NOT NULL,
  status TEXT NOT NULL,
  template_id TEXT NOT NULL,
  frozen_template TEXT,
  metadata_values TEXT NOT NULL DEFAULT '{}',
  canvas_blocks TEXT NOT NULL,
  latest_review TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);
`;

const DOCUMENTS_SCHEMA = `
${DOCUMENTS_TABLE}

CREATE UNIQUE INDEX IF NOT EXISTS documents_site_slug ON documents (site_id, slug);
CREATE INDEX IF NOT EXISTS documents_status ON documents (status);
CREATE INDEX IF NOT EXISTS documents_site ON documents (site_id, status);
CREATE INDEX IF NOT EXISTS documents_template ON documents (template_id);
CREATE INDEX IF NOT EXISTS documents_created ON documents (created_at, document_id);
`;

function tableExists(db: Db, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name: string } | undefined;
  return row !== undefined;
}

function tableHasColumn(db: Db, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

/**
 * Crea el sitio por defecto si no existe. Sirve para instalaciones nuevas y
 * para migrar datos anteriores a la noción de sitios.
 */
export function ensureDefaultSite(db: Db): string {
  const existing = db
    .prepare('SELECT site_id FROM sites WHERE site_key = ?')
    .get(DEFAULT_SITE_KEY) as { site_id: string } | undefined;
  if (existing) return existing.site_id;

  const siteId = uuidv7();
  db.prepare(
    `INSERT INTO sites (site_id, site_key, name, domain, theme, deploy_hook_url, is_active, created_at)
     VALUES (?, ?, ?, NULL, '{}', NULL, 1, ?)`,
  ).run(siteId, DEFAULT_SITE_KEY, 'Sitio por defecto', nowIso());
  return siteId;
}

/**
 * Migra bases de datos anteriores a multi-sitio: reconstruye `documents` con
 * `site_id` y unicidad de slug por sitio, asignando todo al sitio por defecto.
 */
function migrateDocumentsToSites(db: Db): void {
  if (!tableExists(db, 'documents')) return;
  if (tableHasColumn(db, 'documents', 'site_id')) return;

  const defaultSiteId = ensureDefaultSite(db);

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec('ALTER TABLE documents RENAME TO documents_legacy;');
    db.exec(DOCUMENTS_TABLE);
    db.prepare(
      `INSERT INTO documents
        (document_id, site_id, slug, title, content_type, status, template_id, frozen_template,
         metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at)
       SELECT document_id, ?, slug, title, content_type, status, template_id, frozen_template,
              metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at
         FROM documents_legacy`,
    ).run(defaultSiteId);
    db.exec('DROP TABLE documents_legacy;');
    db.exec('COMMIT;');
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // SQLite pudo haber revertido la transacción por su cuenta.
    }
    throw error;
  }
}

export function openDatabase(path: string): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(CORE_SCHEMA);
  migrateDocumentsToSites(db);
  db.exec(DOCUMENTS_SCHEMA);
  ensureDefaultSite(db);
  return db;
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // La transacción ya pudo haber sido revertida por SQLite.
    }
    throw error;
  }
}

export function parseJson<T>(value: string | null, fallback: T): T {
  if (value === null || value === '') return fallback;
  return JSON.parse(value) as T;
}
