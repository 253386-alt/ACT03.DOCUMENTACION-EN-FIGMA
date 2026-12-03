import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { assertSiteAccess, createAuthHook, requireAdmin, requireScope, resolveSiteFilter } from './auth.ts';
import { loadConfig, type Config } from './config.ts';
import { DEFAULT_SITE_KEY, ensureDefaultSite, openDatabase, type Db } from './db.ts';
import { ApiError, headerValue, parse, registerErrorHandling } from './errors.ts';
import {
  apiKeyParamsSchema,
  createApiKeySchema,
  createDocumentSchema,
  createSiteSchema,
  createTemplateSchema,
  deleteTemplateSchema,
  documentParamsSchema,
  landingSlugParamsSchema,
  listDocumentsQuerySchema,
  listSitesQuerySchema,
  listTemplatesQuerySchema,
  publicLandingParamsSchema,
  publicLandingsQuerySchema,
  publicSiteLandingsParamsSchema,
  publishSchema,
  siteParamsSchema,
  templateParamsSchema,
  updateDocumentSchema,
  updateSiteSchema,
  updateTemplateSchema,
} from './domain/schemas.ts';
import { stableStringify } from './lib/stable-json.ts';
import {
  createDocument,
  deleteDocument,
  documentDetailShape,
  getDocument,
  getPublishedLanding,
  listDocuments,
  listPublishedLandings,
  publishDocument,
  updateDocument,
} from './services/documents.ts';
import {
  createApiKey,
  createSite,
  getSite,
  listApiKeys,
  listSites,
  revokeApiKey,
  updateSite,
} from './services/sites.ts';
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  templateCreateShape,
  templateListShape,
  templateUpdateShape,
  updateTemplate,
} from './services/templates.ts';
import { nowIso } from './time.ts';

const API_PREFIX = '/api/v1';

export interface BuildOptions {
  config?: Config;
  db?: Db;
}

function replyWithEtag<T>(request: FastifyRequest, reply: FastifyReply, payload: T): T | FastifyReply {
  const etag = `"${createHash('sha256').update(stableStringify(payload)).digest('base64url').slice(0, 32)}"`;
  reply.header('etag', etag);
  reply.header('cache-control', 'public, max-age=60, stale-while-revalidate=300');
  if (headerValue(request, 'if-none-match') === etag) {
    return reply.code(304).send();
  }
  return payload;
}

export async function buildApp(options: BuildOptions = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const db = options.db ?? openDatabase(config.databasePath);
  const defaultSiteId = ensureDefaultSite(db);

  const app = Fastify({
    logger: { level: config.logLevel },
    bodyLimit: 5 * 1024 * 1024,
  });

  registerErrorHandling(app);
  app.decorateRequest('principal', null);
  app.addHook('onClose', async () => {
    db.close();
  });

  const authenticate = createAuthHook(config, db);

  const health = async () => {
    const row = db.prepare('SELECT 1 AS ok').get() as { ok: number };
    return {
      status: row.ok === 1 ? 'ok' : 'degraded',
      service: 'cms-core-api',
      version: '0.1.0',
      time: nowIso(),
      database: config.databasePath,
    };
  };

  app.get('/health', health);
  app.get(`${API_PREFIX}/health`, health);

  app.get('/', async () => ({
    service: 'cms-core-api',
    version: '0.1.0',
    docs: {
      health: ['/health', `${API_PREFIX}/health`],
      sites: {
        list: `GET ${API_PREFIX}/sites`,
        create: `POST ${API_PREFIX}/sites`,
        detail: `GET ${API_PREFIX}/sites/:site_id`,
        update: `PATCH ${API_PREFIX}/sites/:site_id`,
        keys: `GET|POST ${API_PREFIX}/sites/:site_id/keys`,
        revokeKey: `DELETE ${API_PREFIX}/sites/:site_id/keys/:key_id`,
      },
      templates: {
        list: `GET ${API_PREFIX}/templates`,
        create: `POST ${API_PREFIX}/templates`,
        detail: `GET ${API_PREFIX}/templates/:template_id`,
        update: `PATCH ${API_PREFIX}/templates/:template_id`,
        remove: `DELETE ${API_PREFIX}/templates/:template_id`,
      },
      documents: {
        list: `GET ${API_PREFIX}/documents`,
        create: `POST ${API_PREFIX}/documents`,
        detail: `GET ${API_PREFIX}/documents/:document_id`,
        update: `PATCH ${API_PREFIX}/documents/:document_id`,
        remove: `DELETE ${API_PREFIX}/documents/:document_id`,
        publish: `POST ${API_PREFIX}/documents/:document_id/publish`,
      },
      public: {
        list: `GET ${API_PREFIX}/public/sites/:site_key/landings`,
        detail: `GET ${API_PREFIX}/public/sites/:site_key/landings/:slug`,
        legacyDefaultSite: `GET ${API_PREFIX}/public/landings/:slug`,
      },
    },
    auth: config.apiKey ? 'x-api-key o Authorization: Bearer' : 'abierta (CMS_API_KEY vacío)',
  }));

  app.register(
    async (scope) => {
      scope.addHook('preHandler', authenticate);

      /* ----------------------------- Sitios ----------------------------- */

      scope.get('/sites', async (request) => {
        requireAdmin(request);
        const query = parse(listSitesQuerySchema, request.query);
        return listSites(db, query);
      });

      scope.post('/sites', async (request, reply) => {
        requireAdmin(request);
        const input = parse(createSiteSchema, request.body);
        return reply.code(201).send(createSite(db, input));
      });

      scope.get('/sites/:site_id', async (request) => {
        requireAdmin(request);
        const { site_id } = parse(siteParamsSchema, request.params);
        return getSite(db, site_id);
      });

      scope.patch('/sites/:site_id', async (request) => {
        requireAdmin(request);
        const { site_id } = parse(siteParamsSchema, request.params);
        const input = parse(updateSiteSchema, request.body);
        return updateSite(db, site_id, input);
      });

      scope.get('/sites/:site_id/keys', async (request) => {
        requireAdmin(request);
        const { site_id } = parse(siteParamsSchema, request.params);
        return { items: listApiKeys(db, site_id) };
      });

      scope.post('/sites/:site_id/keys', async (request, reply) => {
        requireAdmin(request);
        const { site_id } = parse(siteParamsSchema, request.params);
        const input = parse(createApiKeySchema, request.body);
        return reply.code(201).send(createApiKey(db, { site_id, ...input }));
      });

      scope.delete('/sites/:site_id/keys/:key_id', async (request) => {
        requireAdmin(request);
        const { site_id, key_id } = parse(apiKeyParamsSchema, request.params);
        return revokeApiKey(db, site_id, key_id);
      });

      /* --------------------------- Plantillas --------------------------- */

      scope.get('/templates', async (request) => {
        requireAdmin(request);
        const query = parse(listTemplatesQuerySchema, request.query);
        return listTemplates(db, query);
      });

      scope.post('/templates', async (request, reply) => {
        requireAdmin(request);
        const input = parse(createTemplateSchema, request.body);
        const created = createTemplate(db, input);
        return reply.code(201).send(templateCreateShape(created));
      });

      scope.get('/templates/:template_id', async (request) => {
        requireAdmin(request);
        const { template_id } = parse(templateParamsSchema, request.params);
        return templateListShape(getTemplate(db, template_id));
      });

      scope.patch('/templates/:template_id', async (request) => {
        requireAdmin(request);
        const { template_id } = parse(templateParamsSchema, request.params);
        const input = parse(updateTemplateSchema, request.body);
        return templateUpdateShape(updateTemplate(db, template_id, input));
      });

      scope.delete('/templates/:template_id', async (request) => {
        requireAdmin(request);
        const { template_id } = parse(templateParamsSchema, request.params);
        const fallback = parse(deleteTemplateSchema, request.body ?? {});
        return deleteTemplate(db, template_id, fallback.fallback_template_id);
      });

      /* --------------------------- Documentos --------------------------- */

      scope.get('/documents', async (request) => {
        requireScope(request, 'read');
        const query = parse(listDocumentsQuerySchema, request.query);
        const siteId = resolveSiteFilter(request, query.site_id);
        return listDocuments(db, { ...query, site_id: siteId });
      });

      scope.post('/documents', async (request, reply) => {
        requireScope(request, 'write');
        const input = parse(createDocumentSchema, request.body);
        const siteId = resolveSiteFilter(request, input.site_id) ?? defaultSiteId;
        const created = createDocument(db, { ...input, site_id: siteId });
        return reply.code(201).send(documentDetailShape(created));
      });

      scope.get('/documents/:document_id', async (request) => {
        requireScope(request, 'read');
        const { document_id } = parse(documentParamsSchema, request.params);
        const document = getDocument(db, document_id);
        assertSiteAccess(request, document.site_id);
        return documentDetailShape(document);
      });

      scope.patch('/documents/:document_id', async (request) => {
        requireScope(request, 'write');
        const { document_id } = parse(documentParamsSchema, request.params);
        const existing = getDocument(db, document_id);
        assertSiteAccess(request, existing.site_id);
        const input = parse(updateDocumentSchema, request.body);
        return documentDetailShape(updateDocument(db, document_id, input));
      });

      scope.delete('/documents/:document_id', async (request) => {
        requireScope(request, 'write');
        const { document_id } = parse(documentParamsSchema, request.params);
        const existing = getDocument(db, document_id);
        assertSiteAccess(request, existing.site_id);
        return deleteDocument(db, document_id);
      });

      scope.post('/documents/:document_id/publish', async (request) => {
        requireScope(request, 'publish');
        const { document_id } = parse(documentParamsSchema, request.params);
        const existing = getDocument(db, document_id);
        assertSiteAccess(request, existing.site_id);
        const body = parse(publishSchema, request.body ?? {});
        return publishDocument(db, document_id, body);
      });
    },
    { prefix: API_PREFIX },
  );

  app.register(
    async (scope) => {
      await scope.register(cors, { origin: '*' });

      scope.get('/public/sites/:site_key/landings', async (request, reply) => {
        const { site_key } = parse(publicSiteLandingsParamsSchema, request.params);
        const query = parse(publicLandingsQuerySchema, request.query);
        return replyWithEtag(request, reply, listPublishedLandings(db, site_key, query));
      });

      scope.get('/public/sites/:site_key/landings/:slug', async (request, reply) => {
        const { site_key, slug } = parse(publicLandingParamsSchema, request.params);
        return replyWithEtag(request, reply, getPublishedLanding(db, site_key, slug));
      });

      // Compatibilidad: el sitio por defecto sigue disponible sin site_key.
      scope.get('/public/landings', async (request, reply) => {
        const query = parse(publicLandingsQuerySchema, request.query);
        return replyWithEtag(request, reply, listPublishedLandings(db, DEFAULT_SITE_KEY, query));
      });

      scope.get('/public/landings/:slug', async (request, reply) => {
        const { slug } = parse(landingSlugParamsSchema, request.params);
        return replyWithEtag(request, reply, getPublishedLanding(db, DEFAULT_SITE_KEY, slug));
      });
    },
    { prefix: API_PREFIX },
  );

  return app;
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const config = loadConfig();
  const app = await buildApp({ config });
  await app.listen({ host: config.host, port: config.port });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'cerrando servidor');
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, 'error al cerrar');
      process.exit(1);
    }
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}
