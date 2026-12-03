import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { DEFAULT_SITE_KEY, openDatabase } from '../src/db.ts';

const LEGACY_SCHEMA = `
CREATE TABLE documents (
  document_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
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
CREATE INDEX documents_status ON documents (status);
`;

test('migra una base anterior a multi-sitio sin perder documentos', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cms-migrate-'));
  const path = join(dir, 'cms.db');

  try {
    const legacy = new DatabaseSync(path);
    legacy.exec(LEGACY_SCHEMA);
    legacy
      .prepare(
        `INSERT INTO documents
          (document_id, slug, title, content_type, status, template_id, frozen_template,
           metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, '{}', ?, NULL, ?, ?, NULL)`,
      )
      .run(
        '01a20000-0000-7000-8000-000000000001',
        'vieja-landing',
        'Landing anterior',
        'LANDING_PAGE',
        'BORRADOR',
        '01a20000-0000-7000-8000-000000000002',
        JSON.stringify([{ block_id: 'b1', block_type: 'PARAGRAPH', order_index: 1, content_payload: { text: 'Hola' } }]),
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z',
      );
    legacy.close();

    const db = openDatabase(path);

    const columns = db.prepare('PRAGMA table_info(documents)').all() as unknown as Array<{ name: string }>;
    assert.ok(columns.some((column) => column.name === 'site_id'));

    const row = db.prepare('SELECT site_id, slug, title FROM documents').get() as
      | { site_id: string; slug: string; title: string }
      | undefined;
    assert.ok(row);
    assert.equal(row.slug, 'vieja-landing');
    assert.equal(row.title, 'Landing anterior');

    const site = db.prepare('SELECT site_key FROM sites WHERE site_id = ?').get(row.site_id) as
      | { site_key: string }
      | undefined;
    assert.equal(site?.site_key, DEFAULT_SITE_KEY);

    const index = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'documents_site_slug'")
      .get() as { name: string } | undefined;
    assert.equal(index?.name, 'documents_site_slug');

    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
