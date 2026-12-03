import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/index.ts';
import { loadConfig } from '../src/config.ts';

let app: FastifyInstance;
let templateId = '';
let defaultDocId = '';

before(async () => {
  const config = loadConfig({ databasePath: ':memory:', logLevel: 'silent', apiKey: '' });
  app = await buildApp({ config });
});

after(async () => {
  await app.close();
});

test('GET /health responde ok', async () => {
  const response = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, 'ok');
});

test('POST /api/v1/templates crea una plantilla por defecto', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/templates',
    payload: {
      name: 'Landing CV Base',
      target_type: 'LANDING_CV',
      is_default: true,
      allow_published_edit: false,
      metadata_contract: [{ field_key: 'meta_title', expected_type: 'STRING', is_required: true }],
      layout_structure: { sections: ['hero'] },
    },
  });
  assert.equal(response.statusCode, 201);
  const body = response.json();
  assert.match(body.template_id, /^[0-9a-f-]{36}$/);
  assert.equal(body.is_default, true);
  templateId = body.template_id;
});

test('GET /api/v1/templates pagina y devuelve la plantilla creada', async () => {
  const response = await app.inject({ method: 'GET', url: '/api/v1/templates?limit=10' });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].name, 'Landing CV Base');
});

test('POST inválido devuelve 400 VALIDATION_ERROR', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/templates',
    payload: { name: 'x' },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, 'VALIDATION_ERROR');
});

test('ruta inexistente devuelve 404 ROUTE_NOT_FOUND', async () => {
  const response = await app.inject({ method: 'GET', url: '/no-existe' });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error.code, 'ROUTE_NOT_FOUND');
});

async function createPublishedLanding(slug: string) {
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    payload: {
      title: `Landing ${slug}`,
      slug,
      content_type: 'LANDING_PAGE',
      template_id: templateId,
      metadata_values: { meta_title: `Meta ${slug}` },
      canvas_blocks: [
        {
          block_type: 'VISUAL_SECTION',
          order_index: 1,
          content_payload: { type: 'hero', title: 'Hola mundo' },
        },
      ],
    },
  });
  assert.equal(created.statusCode, 201);
  const document = created.json();
  defaultDocId = document.document_id;
  assert.equal(document.status, 'BORRADOR');

  const published = await app.inject({
    method: 'POST',
    url: `/api/v1/documents/${document.document_id}/publish`,
    payload: { override_review_warnings: false },
  });
  assert.equal(published.statusCode, 200);
  return { document, published: published.json() };
}

test('la landing no es pública antes de publicar', async () => {
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    payload: {
      title: 'Borrador privado',
      slug: 'borrador-privado',
      content_type: 'LANDING_PAGE',
      template_id: templateId,
      metadata_values: { meta_title: 'Borrador' },
      canvas_blocks: [
        { block_type: 'VISUAL_SECTION', order_index: 1, content_payload: { title: 'Borrador' } },
      ],
    },
  });
  assert.equal(created.statusCode, 201);

  const response = await app.inject({ method: 'GET', url: '/api/v1/public/landings/borrador-privado' });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error.code, 'LANDING_NOT_FOUND');
});

test('publicar congela la plantilla y expone la landing pública', async () => {
  const { published } = await createPublishedLanding('landing-externa');
  assert.equal(published.status, 'PUBLICADO');
  assert.equal(published.frozen_template.allow_published_edit, false);

  const response = await app.inject({ method: 'GET', url: '/api/v1/public/landings/landing-externa' });
  assert.equal(response.statusCode, 200);
  const landing = response.json();
  assert.equal(landing.slug, 'landing-externa');
  assert.equal(landing.blocks.length, 1);
  assert.equal(landing.blocks[0].content_payload.type, 'hero');
  assert.equal(landing.layout.metadata_contract[0].field_key, 'meta_title');
  assert.ok(response.headers.etag);
  assert.equal(response.headers['access-control-allow-origin'], '*');

  const cached = await app.inject({
    method: 'GET',
    url: '/api/v1/public/landings/landing-externa',
    headers: { 'if-none-match': response.headers.etag as string },
  });
  assert.equal(cached.statusCode, 304);
});

test('el índice público solo lista landings publicadas', async () => {
  const response = await app.inject({ method: 'GET', url: '/api/v1/public/landings' });
  assert.equal(response.statusCode, 200);
  const slugs = response.json().items.map((item: { slug: string }) => item.slug);
  assert.deepEqual(slugs, ['landing-externa']);
});

test('slug duplicado devuelve 409', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    payload: {
      title: 'Otra landing',
      slug: 'landing-externa',
      content_type: 'LANDING_PAGE',
      template_id: templateId,
      canvas_blocks: [
        { block_type: 'PARAGRAPH', order_index: 1, content_payload: { text: 'Texto' } },
      ],
    },
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, 'SLUG_ALREADY_EXISTS');
});

test('content_type incompatible devuelve 422', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    payload: {
      title: 'Blog en plantilla de landing',
      slug: 'blog-incompatible',
      content_type: 'DEV_BLOG',
      template_id: templateId,
      canvas_blocks: [
        { block_type: 'PARAGRAPH', order_index: 1, content_payload: { text: 'Texto' } },
      ],
    },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, 'CONTENT_TYPE_MISMATCH');
});

/* ------------------------------ Multi-sitio ------------------------------ */

let siteB: { site_id: string; site_key: string; domain?: string };
let siteBKey = '';
let siteBDocumentId = '';

test('crear un sitio con dominio', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/sites',
    payload: { site_key: 'cliente-b', name: 'Cliente B', domain: 'cliente-b.example' },
  });
  assert.equal(response.statusCode, 201);
  siteB = response.json();
  assert.equal(siteB.site_key, 'cliente-b');
  assert.equal(siteB.domain, 'cliente-b.example');
});

test('crear una clave de sitio y no volver a exponerla', async () => {
  const created = await app.inject({
    method: 'POST',
    url: `/api/v1/sites/${siteB.site_id}/keys`,
    payload: { name: 'Editor Cliente B', scopes: ['read', 'write', 'publish'] },
  });
  assert.equal(created.statusCode, 201);
  const body = created.json();
  assert.match(body.api_key, /^cms_/);
  assert.equal(body.site_id, siteB.site_id);
  siteBKey = body.api_key;

  const list = await app.inject({ method: 'GET', url: `/api/v1/sites/${siteB.site_id}/keys` });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items[0].api_key, undefined);
  assert.equal(list.json().items[0].prefix, siteBKey.slice(0, 12));
});

test('el mismo slug puede repetirse en sitios distintos', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    headers: { 'x-api-key': siteBKey },
    payload: {
      title: 'Landing del Cliente B',
      slug: 'landing-externa',
      content_type: 'LANDING_PAGE',
      template_id: templateId,
      metadata_values: { meta_title: 'Cliente B' },
      canvas_blocks: [
        { block_type: 'VISUAL_SECTION', order_index: 1, content_payload: { title: 'Cliente B' } },
      ],
    },
  });
  assert.equal(response.statusCode, 201);
  const document = response.json();
  assert.equal(document.site_id, siteB.site_id);
  siteBDocumentId = document.document_id;
});

test('una clave de sitio no puede leer documentos de otro sitio', async () => {
  const response = await app.inject({
    method: 'GET',
    url: `/api/v1/documents/${defaultDocId}`,
    headers: { 'x-api-key': siteBKey },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, 'SITE_FORBIDDEN');
});

test('una clave de sitio solo lista su propio sitio', async () => {
  const response = await app.inject({
    method: 'GET',
    url: '/api/v1/documents',
    headers: { 'x-api-key': siteBKey },
  });
  assert.equal(response.statusCode, 200);
  const items = response.json().items;
  assert.equal(items.length, 1);
  assert.equal(items[0].site_id, siteB.site_id);
  assert.equal(items[0].slug, 'landing-externa');
});

test('una clave de solo lectura no puede crear documentos', async () => {
  const readKey = await app.inject({
    method: 'POST',
    url: `/api/v1/sites/${siteB.site_id}/keys`,
    payload: { name: 'Solo lectura', scopes: ['read'] },
  });
  assert.equal(readKey.statusCode, 201);

  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/documents',
    headers: { 'x-api-key': readKey.json().api_key },
    payload: {
      title: 'No debería crearse',
      slug: 'solo-lectura',
      content_type: 'LANDING_PAGE',
      template_id: templateId,
      canvas_blocks: [
        { block_type: 'PARAGRAPH', order_index: 1, content_payload: { text: 'Texto' } },
      ],
    },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, 'SCOPE_FORBIDDEN');
});

test('el endpoint público por sitio aísla las landings', async () => {
  const published = await app.inject({
    method: 'POST',
    url: `/api/v1/documents/${siteBDocumentId}/publish`,
    headers: { 'x-api-key': siteBKey },
    payload: { override_review_warnings: false },
  });
  assert.equal(published.statusCode, 200);

  const own = await app.inject({ method: 'GET', url: '/api/v1/public/sites/cliente-b/landings/landing-externa' });
  assert.equal(own.statusCode, 200);
  assert.equal(own.json().title, 'Landing del Cliente B');

  const otherSlug = await app.inject({
    method: 'GET',
    url: '/api/v1/public/sites/cliente-b/landings/borrador-privado',
  });
  assert.equal(otherSlug.statusCode, 404);

  const unknownSite = await app.inject({
    method: 'GET',
    url: '/api/v1/public/sites/no-existe/landings/landing-externa',
  });
  assert.equal(unknownSite.statusCode, 404);
  assert.equal(unknownSite.json().error.code, 'SITE_NOT_FOUND');

  const legacy = await app.inject({ method: 'GET', url: '/api/v1/public/landings/landing-externa' });
  assert.equal(legacy.statusCode, 200);
  assert.equal(legacy.json().title, 'Landing landing-externa');
});

test('un sitio inactivo no sirve landings públicas', async () => {
  const paused = await app.inject({
    method: 'PATCH',
    url: `/api/v1/sites/${siteB.site_id}`,
    payload: { is_active: false },
  });
  assert.equal(paused.statusCode, 200);

  const response = await app.inject({
    method: 'GET',
    url: '/api/v1/public/sites/cliente-b/landings/landing-externa',
  });
  assert.equal(response.statusCode, 404);

  const resumed = await app.inject({
    method: 'PATCH',
    url: `/api/v1/sites/${siteB.site_id}`,
    payload: { is_active: true },
  });
  assert.equal(resumed.statusCode, 200);
});
