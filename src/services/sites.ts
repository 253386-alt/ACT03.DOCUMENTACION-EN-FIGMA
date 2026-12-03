import { createHash, randomBytes } from 'node:crypto';
import type { ApiKeyRow, Db, SiteRow } from '../db.ts';
import { tx } from '../db.ts';
import type { ApiKeyScope } from '../domain/enums.ts';
import type { Page } from '../domain/types.ts';
import { ApiError } from '../errors.ts';
import { uuidv7 } from '../ids.ts';
import { decodeCursor, encodeCursor } from '../lib/cursor.ts';
import { nowIso } from '../time.ts';

export interface Site {
  site_id: string;
  site_key: string;
  name: string;
  domain?: string;
  theme: Record<string, unknown>;
  deploy_hook_url?: string;
  is_active: boolean;
  created_at: string;
}

export interface ApiKeyInfo {
  key_id: string;
  site_id: string | null;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  created_at: string;
  last_used_at?: string;
  revoked_at?: string;
}

export interface CreatedApiKey extends ApiKeyInfo {
  /** Solo se devuelve al crear la clave; no se guarda en claro. */
  api_key: string;
}

export interface CreateSiteInput {
  site_key: string;
  name: string;
  domain?: string;
  theme?: Record<string, unknown>;
  deploy_hook_url?: string;
}

export interface UpdateSiteInput {
  name?: string;
  domain?: string | null;
  theme?: Record<string, unknown>;
  deploy_hook_url?: string | null;
  is_active?: boolean;
}

export interface ListSitesQuery {
  cursor?: string;
  limit: number;
}

function rowToSite(row: SiteRow): Site {
  const theme = row.theme ? (JSON.parse(row.theme) as Record<string, unknown>) : {};
  return {
    site_id: row.site_id,
    site_key: row.site_key,
    name: row.name,
    ...(row.domain === null ? {} : { domain: row.domain }),
    theme,
    ...(row.deploy_hook_url === null ? {} : { deploy_hook_url: row.deploy_hook_url }),
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
  };
}

function apiKeyToInfo(row: ApiKeyRow): ApiKeyInfo {
  return {
    key_id: row.key_id,
    site_id: row.site_id,
    name: row.name,
    prefix: row.prefix,
    scopes: JSON.parse(row.scopes) as ApiKeyScope[],
    created_at: row.created_at,
    ...(row.last_used_at === null ? {} : { last_used_at: row.last_used_at }),
    ...(row.revoked_at === null ? {} : { revoked_at: row.revoked_at }),
  };
}

function hashKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

export function getSiteRow(db: Db, siteId: string): SiteRow | undefined {
  return db.prepare('SELECT * FROM sites WHERE site_id = ?').get(siteId) as SiteRow | undefined;
}

export function getSite(db: Db, siteId: string): Site {
  const row = getSiteRow(db, siteId);
  if (!row) {
    throw new ApiError(404, 'SITE_NOT_FOUND', `No existe el sitio ${siteId}.`);
  }
  return rowToSite(row);
}

export function getSiteByKey(db: Db, siteKey: string): Site {
  const row = db.prepare('SELECT * FROM sites WHERE site_key = ? COLLATE NOCASE').get(siteKey) as
    | SiteRow
    | undefined;
  if (!row) {
    throw new ApiError(404, 'SITE_NOT_FOUND', `No existe el sitio "${siteKey}".`);
  }
  return rowToSite(row);
}

export function createSite(db: Db, input: CreateSiteInput): Site {
  return tx(db, () => {
    if (db.prepare('SELECT site_id FROM sites WHERE site_key = ? COLLATE NOCASE').get(input.site_key)) {
      throw new ApiError(409, 'SITE_KEY_ALREADY_EXISTS', `Ya existe el sitio "${input.site_key}".`);
    }
    if (
      input.domain !== undefined &&
      db.prepare('SELECT site_id FROM sites WHERE domain = ? COLLATE NOCASE').get(input.domain)
    ) {
      throw new ApiError(409, 'SITE_DOMAIN_ALREADY_EXISTS', `El dominio ${input.domain} ya está en uso.`);
    }

    const site: Site = {
      site_id: uuidv7(),
      site_key: input.site_key,
      name: input.name,
      ...(input.domain === undefined ? {} : { domain: input.domain }),
      theme: input.theme ?? {},
      ...(input.deploy_hook_url === undefined ? {} : { deploy_hook_url: input.deploy_hook_url }),
      is_active: true,
      created_at: nowIso(),
    };

    db.prepare(
      `INSERT INTO sites (site_id, site_key, name, domain, theme, deploy_hook_url, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      site.site_id,
      site.site_key,
      site.name,
      site.domain ?? null,
      JSON.stringify(site.theme),
      site.deploy_hook_url ?? null,
      site.created_at,
    );

    return site;
  });
}

export function listSites(db: Db, query: ListSitesQuery): Page<Site> {
  const params: Array<string | number> = [];
  let cursorClause = '';
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    cursorClause = 'WHERE created_at > ? OR (created_at = ? AND site_id > ?)';
    params.push(cursor.created_at, cursor.created_at, cursor.id);
  }

  const rows = db
    .prepare(`SELECT * FROM sites ${cursorClause} ORDER BY created_at ASC, site_id ASC LIMIT ?`)
    .all(...params, query.limit + 1) as unknown as SiteRow[];

  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const items = pageRows.map(rowToSite);

  if (!hasMore || pageRows.length === 0) {
    return { items };
  }

  const last = pageRows[pageRows.length - 1]!;
  return {
    items,
    next_cursor: encodeCursor({ created_at: last.created_at, id: last.site_id }),
  };
}

export function updateSite(db: Db, siteId: string, input: UpdateSiteInput): Site {
  return tx(db, () => {
    const row = getSiteRow(db, siteId);
    if (!row) {
      throw new ApiError(404, 'SITE_NOT_FOUND', `No existe el sitio ${siteId}.`);
    }

    if (
      input.domain !== undefined &&
      input.domain !== null &&
      input.domain.toLowerCase() !== row.domain?.toLowerCase()
    ) {
      const duplicate = db
        .prepare('SELECT site_id FROM sites WHERE domain = ? COLLATE NOCASE AND site_id <> ?')
        .get(input.domain, siteId);
      if (duplicate) {
        throw new ApiError(409, 'SITE_DOMAIN_ALREADY_EXISTS', `El dominio ${input.domain} ya está en uso.`);
      }
    }

    const updates: string[] = [];
    const params: Array<string | number | null> = [];

    if (input.name !== undefined) {
      updates.push('name = ?');
      params.push(input.name);
    }
    if (input.domain !== undefined) {
      updates.push('domain = ?');
      params.push(input.domain);
    }
    if (input.theme !== undefined) {
      updates.push('theme = ?');
      params.push(JSON.stringify(input.theme));
    }
    if (input.deploy_hook_url !== undefined) {
      updates.push('deploy_hook_url = ?');
      params.push(input.deploy_hook_url);
    }
    if (input.is_active !== undefined) {
      updates.push('is_active = ?');
      params.push(input.is_active ? 1 : 0);
    }

    if (updates.length > 0) {
      db.prepare(`UPDATE sites SET ${updates.join(', ')} WHERE site_id = ?`).run(...params, siteId);
    }

    return getSite(db, siteId);
  });
}

export function createApiKey(
  db: Db,
  input: { site_id: string | null; name: string; scopes: ApiKeyScope[] },
): CreatedApiKey {
  if (input.site_id !== null) {
    getSite(db, input.site_id);
  }

  const apiKey = `cms_${randomBytes(24).toString('base64url')}`;
  const now = nowIso();
  const row: ApiKeyRow = {
    key_id: uuidv7(),
    site_id: input.site_id,
    name: input.name,
    prefix: apiKey.slice(0, 12),
    key_hash: hashKey(apiKey),
    scopes: JSON.stringify(input.scopes),
    created_at: now,
    last_used_at: null,
    revoked_at: null,
  };

  db.prepare(
    `INSERT INTO api_keys (key_id, site_id, name, prefix, key_hash, scopes, created_at, last_used_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
  ).run(
    row.key_id,
    row.site_id,
    row.name,
    row.prefix,
    row.key_hash,
    row.scopes,
    row.created_at,
  );

  return { ...apiKeyToInfo(row), api_key: apiKey };
}

export function listApiKeys(db: Db, siteId: string): ApiKeyInfo[] {
  getSite(db, siteId);
  const rows = db
    .prepare('SELECT * FROM api_keys WHERE site_id = ? ORDER BY created_at ASC, key_id ASC')
    .all(siteId) as unknown as ApiKeyRow[];
  return rows.map(apiKeyToInfo);
}

export function revokeApiKey(db: Db, siteId: string, keyId: string): ApiKeyInfo {
  getSite(db, siteId);
  const row = db
    .prepare('SELECT * FROM api_keys WHERE site_id = ? AND key_id = ?')
    .get(siteId, keyId) as ApiKeyRow | undefined;
  if (!row) {
    throw new ApiError(404, 'API_KEY_NOT_FOUND', `No existe la clave ${keyId} para este sitio.`);
  }
  if (row.revoked_at === null) {
    const revokedAt = nowIso();
    db.prepare('UPDATE api_keys SET revoked_at = ? WHERE key_id = ?').run(revokedAt, keyId);
    row.revoked_at = revokedAt;
  }
  return apiKeyToInfo(row);
}

export interface ResolvedApiKey {
  keyId: string;
  siteId: string | null;
  scopes: ApiKeyScope[];
}

/** Busca una clave activa por su valor en claro. Devuelve null si no existe o fue revocada. */
export function findApiKey(db: Db, apiKey: string): ResolvedApiKey | null {
  const row = db
    .prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL')
    .get(hashKey(apiKey)) as ApiKeyRow | undefined;
  if (!row) return null;

  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE key_id = ?').run(nowIso(), row.key_id);

  return {
    keyId: row.key_id,
    siteId: row.site_id,
    scopes: JSON.parse(row.scopes) as ApiKeyScope[],
  };
}
