import { createHash } from 'node:crypto';
import type { Db, IdempotencyRow } from '../db.ts';
import { ApiError } from '../errors.ts';
import { addMilliseconds, nowIso } from '../time.ts';
import { stableStringify } from '../lib/stable-json.ts';

const KEY_RE = /^[A-Za-z0-9._:-]{1,255}$/;

export interface IdempotentRequest {
  key: string | undefined;
  method: string;
  url: string;
  body: unknown;
}

export interface IdempotentOptions {
  scope: string;
  ttlMs: number;
}

export interface IdempotentResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

function hashRequest(request: IdempotentRequest): string {
  return createHash('sha256')
    .update(
      stableStringify({
        method: request.method,
        url: request.url,
        body: request.body ?? null,
      }),
    )
    .digest('hex');
}

function readRow(db: Db, scope: string, key: string): IdempotencyRow | undefined {
  return db
    .prepare('SELECT * FROM idempotency_keys WHERE scope = ? AND key = ?')
    .get(scope, key) as IdempotencyRow | undefined;
}

/**
 * Idempotencia persistente (24h o 1h según el endpoint). Guarda la respuesta
 * completa y la reproduce ante reintentos con la misma clave y el mismo cuerpo.
 */
export async function withIdempotency<T>(
  db: Db,
  request: IdempotentRequest,
  options: IdempotentOptions,
  handler: () => Promise<{ statusCode: number; body: T }>,
): Promise<IdempotentResult<T>> {
  const key = request.key?.trim();
  if (!key) {
    throw new ApiError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Este endpoint requiere el encabezado Idempotency-Key.',
    );
  }
  if (!KEY_RE.test(key)) {
    throw new ApiError(
      400,
      'IDEMPOTENCY_KEY_INVALID',
      'Idempotency-Key debe tener entre 1 y 255 caracteres [A-Za-z0-9._:-].',
    );
  }

  const now = nowIso();
  db.prepare('DELETE FROM idempotency_keys WHERE expires_at <= ?').run(now);

  const requestHash = hashRequest(request);
  const existing = readRow(db, options.scope, key);

  if (existing) {
    if (existing.request_hash !== requestHash) {
      throw new ApiError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'La Idempotency-Key ya fue usada con un cuerpo distinto.',
      );
    }
    if (existing.state !== 'completed' || existing.status_code === null || existing.response_body === null) {
      throw new ApiError(
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        'Hay una operación en curso con esta Idempotency-Key; reintenta en unos segundos.',
      );
    }
    return {
      statusCode: existing.status_code,
      body: JSON.parse(existing.response_body) as T,
      replayed: true,
    };
  }

  const expiresAt = addMilliseconds(now, options.ttlMs);

  try {
    db.prepare(
      `INSERT INTO idempotency_keys
        (scope, key, request_hash, state, status_code, response_body, created_at, expires_at)
       VALUES (?, ?, ?, 'in_progress', NULL, NULL, ?, ?)`,
    ).run(options.scope, key, requestHash, now, expiresAt);
  } catch {
    const raced = readRow(db, options.scope, key);
    if (raced) {
      throw new ApiError(
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        'Hay una operación en curso con esta Idempotency-Key; reintenta en unos segundos.',
      );
    }
    throw new ApiError(500, 'IDEMPOTENCY_STORE_ERROR', 'No se pudo registrar la Idempotency-Key.');
  }

  try {
    const result = await handler();
    db.prepare(
      `UPDATE idempotency_keys
          SET state = 'completed', status_code = ?, response_body = ?
        WHERE scope = ? AND key = ?`,
    ).run(result.statusCode, JSON.stringify(result.body), options.scope, key);
    return { ...result, replayed: false };
  } catch (error) {
    db.prepare('DELETE FROM idempotency_keys WHERE scope = ? AND key = ?').run(options.scope, key);
    throw error;
  }
}
