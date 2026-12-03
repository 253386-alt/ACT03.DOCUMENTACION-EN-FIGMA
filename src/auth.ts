import { timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { API_KEY_SCOPES, type ApiKeyScope } from './domain/enums.ts';
import { ApiError, headerValue } from './errors.ts';
import { findApiKey } from './services/sites.ts';

export interface Principal {
  kind: 'master' | 'open' | 'key';
  keyId: string | null;
  siteId: string | null;
  scopes: ApiKeyScope[];
}

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
  }
}

const ALL_SCOPES: ApiKeyScope[] = [...API_KEY_SCOPES];

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function presentedToken(request: FastifyRequest): string | undefined {
  const apiKey = headerValue(request, 'x-api-key');
  if (apiKey) return apiKey;
  const authorization = headerValue(request, 'authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    return authorization.slice('bearer '.length).trim();
  }
  return undefined;
}

/**
 * Resuelve la identidad de la petición:
 * - `CMS_API_KEY` (variable de entorno) = llave maestra de la agencia.
 * - Claves creadas por sitio = acceso limitado a ese sitio y sus scopes.
 * - Sin `CMS_API_KEY` configurada = modo local abierto.
 */
export function createAuthHook(config: Config, db: Db) {
  return async function authenticate(request: FastifyRequest): Promise<void> {
    const token = presentedToken(request);

    if (!token) {
      if (config.apiKey) {
        throw new ApiError(
          401,
          'UNAUTHORIZED',
          'Falta una API key válida (x-api-key o Authorization: Bearer).',
        );
      }
      request.principal = { kind: 'open', keyId: null, siteId: null, scopes: ALL_SCOPES };
      return;
    }

    if (config.apiKey && safeEqual(token, config.apiKey)) {
      request.principal = { kind: 'master', keyId: null, siteId: null, scopes: ALL_SCOPES };
      return;
    }

    const key = findApiKey(db, token);
    if (!key) {
      throw new ApiError(401, 'UNAUTHORIZED', 'La API key no es válida o fue revocada.');
    }

    request.principal = {
      kind: 'key',
      keyId: key.keyId,
      siteId: key.siteId,
      scopes: key.scopes,
    };
  };
}

export function requirePrincipal(request: FastifyRequest): Principal {
  if (!request.principal) {
    throw new ApiError(401, 'UNAUTHORIZED', 'La petición no está autenticada.');
  }
  return request.principal;
}

export function requireScope(request: FastifyRequest, scope: ApiKeyScope): Principal {
  const principal = requirePrincipal(request);
  if (!principal.scopes.includes(scope)) {
    throw new ApiError(403, 'SCOPE_FORBIDDEN', `La API key no tiene el scope "${scope}".`, { scope });
  }
  return principal;
}

/** Solo la agencia (llave maestra o clave sin sitio) puede administrar sitios y plantillas. */
export function requireAdmin(request: FastifyRequest): Principal {
  const principal = requirePrincipal(request);
  if (principal.siteId !== null) {
    throw new ApiError(403, 'ADMIN_ONLY', 'Esta operación requiere una clave de la agencia.');
  }
  return principal;
}

export function assertSiteAccess(request: FastifyRequest, siteId: string): Principal {
  const principal = requirePrincipal(request);
  if (principal.siteId !== null && principal.siteId !== siteId) {
    throw new ApiError(403, 'SITE_FORBIDDEN', 'La API key no pertenece a este sitio.');
  }
  return principal;
}

/** Para claves de sitio fija el filtro; para la agencia respeta el solicitado. */
export function resolveSiteFilter(request: FastifyRequest, requested?: string): string | undefined {
  const principal = requirePrincipal(request);
  if (principal.siteId !== null) {
    if (requested !== undefined && requested !== principal.siteId) {
      throw new ApiError(403, 'SITE_FORBIDDEN', 'La API key no pertenece a este sitio.');
    }
    return principal.siteId;
  }
  return requested;
}
