import json
import os
import sqlite3
from contextlib import contextmanager

from app.ids import uuidv7
from app.time_utils import now_iso

DEFAULT_SITE_KEY = "default"

CORE_SCHEMA = """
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
CREATE UNIQUE INDEX IF NOT EXISTS templates_one_default ON templates (is_default) WHERE is_default = 1;
CREATE INDEX IF NOT EXISTS templates_created ON templates (created_at, template_id);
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
"""

DOCUMENTS_TABLE = """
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
"""

DOCUMENTS_SCHEMA = (
    DOCUMENTS_TABLE
    + """
CREATE UNIQUE INDEX IF NOT EXISTS documents_site_slug ON documents (site_id, slug);
CREATE INDEX IF NOT EXISTS documents_status ON documents (status);
CREATE INDEX IF NOT EXISTS documents_site ON documents (site_id, status);
CREATE INDEX IF NOT EXISTS documents_template ON documents (template_id);
CREATE INDEX IF NOT EXISTS documents_created ON documents (created_at, document_id);
"""
)


def connect(path: str) -> sqlite3.Connection:
    if path != ":memory:":
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()
    return row is not None


def table_has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return any(r["name"] == column for r in rows)


def ensure_default_site(conn: sqlite3.Connection) -> str:
    row = conn.execute("SELECT site_id FROM sites WHERE site_key = ?", (DEFAULT_SITE_KEY,)).fetchone()
    if row:
        return row["site_id"]
    site_id = uuidv7()
    conn.execute(
        "INSERT INTO sites (site_id, site_key, name, domain, theme, deploy_hook_url, is_active, created_at) VALUES (?, ?, ?, NULL, '{}', NULL, 1, ?)",
        (site_id, DEFAULT_SITE_KEY, "Sitio por defecto", now_iso()),
    )
    conn.commit()
    return site_id


def migrate_documents_to_sites(conn: sqlite3.Connection) -> None:
    if not table_exists(conn, "documents"):
        return
    if table_has_column(conn, "documents", "site_id"):
        return
    default_site_id = ensure_default_site(conn)
    conn.execute("BEGIN IMMEDIATE;")
    try:
        conn.execute("ALTER TABLE documents RENAME TO documents_legacy;")
        conn.execute(DOCUMENTS_TABLE)
        conn.execute(
            """
            INSERT INTO documents
              (document_id, site_id, slug, title, content_type, status, template_id, frozen_template,
               metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at)
            SELECT document_id, ?, slug, title, content_type, status, template_id, frozen_template,
                   metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at
              FROM documents_legacy
            """,
            (default_site_id,),
        )
        conn.execute("DROP TABLE documents_legacy;")
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(CORE_SCHEMA)
    migrate_documents_to_sites(conn)
    conn.executescript(DOCUMENTS_SCHEMA)
    ensure_default_site(conn)
    conn.commit()


@contextmanager
def tx(conn: sqlite3.Connection):
    conn.execute("BEGIN IMMEDIATE;")
    try:
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise


def parse_json(value, fallback):
    if value is None or value == "":
        return fallback
    return json.loads(value)
