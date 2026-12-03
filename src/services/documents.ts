import type { Db, DocumentRow } from '../db.ts';
import { tx } from '../db.ts';
import { normalizeBlocks, documentHasText, type BlockInput } from '../domain/blocks.ts';
import type { ContentType, DocumentStatus } from '../domain/enums.ts';
import { isContentTypeCompatible } from '../domain/enums.ts';
import { validateMetadata } from '../domain/metadata.ts';
import type {
  CanvasBlock,
  Document,
  FrozenTemplate,
  MetadataRule,
  Page,
  ReviewReport,
} from '../domain/types.ts';import { ApiError } from '../errors.ts';
import { uuidv7 } from '../ids.ts';
import { decodeCursor, encodeCursor } from '../lib/cursor.ts';
import { nowIso } from '../time.ts';
import { getTemplate } from './templates.ts';

export interface CreateDocumentInput {
  site_id: string;
  title: string;
  slug: string;
  content_type: ContentType;
  template_id: string;
  metadata_values?: Record<string, unknown>;
  canvas_blocks: BlockInput[];
}

export interface UpdateDocumentInput {
  title: string;
  slug: string;
  template_id?: string;
  metadata_values?: Record<string, unknown>;
  canvas_blocks: BlockInput[];
}

export interface ListDocumentsQuery {
  site_id?: string;
  status?: DocumentStatus;
  content_type?: ContentType;
  template_id?: string;
  cursor?: string;
  limit: number;
}

export interface ListPublishedQuery {
  cursor?: string;
  limit: number;
}

export interface PublishDocumentResult {
  document_id: string;
  status: 'PUBLICADO';
  published_at: string;
  frozen_template: FrozenTemplate;
}

export interface PublicLanding {
  slug: string;
  title: string;
  content_type: ContentType;
  layout: FrozenTemplate;
  metadata: Record<string, unknown>;
  blocks: CanvasBlock[];
  published_at: string;
  updated_at: string;
}

function parseJson<T>(value: string | null): T | undefined {
  if (value === null || value === '') return undefined;
  return JSON.parse(value) as T;
}

function rowToDocument(row: DocumentRow): Document {
  const frozen = parseJson<FrozenTemplate>(row.frozen_template);
  const review = parseJson<ReviewReport>(row.latest_review);
  return {
    document_id: row.document_id,
    site_id: row.site_id,
    slug: row.slug,
    title: row.title,
    content_type: row.content_type as ContentType,
    status: row.status as DocumentStatus,
    template_id: row.template_id,
    ...(frozen === undefined ? {} : { frozen_template: frozen }),
    metadata_values: parseJson<Record<string, unknown>>(row.metadata_values) ?? {},
    canvas_blocks: parseJson<CanvasBlock[]>(row.canvas_blocks) ?? [],
    ...(review === undefined ? {} : { latest_review: review }),
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.published_at === null ? {} : { published_at: row.published_at }),
  };
}

export function documentSummaryShape(document: Document) {
  return {
    document_id: document.document_id,
    site_id: document.site_id,
    slug: document.slug,
    title: document.title,
    content_type: document.content_type,
    status: document.status,
    template_id: document.template_id,
    created_at: document.created_at,
    updated_at: document.updated_at,
    ...(document.published_at === undefined ? {} : { published_at: document.published_at }),
  };
}

export function documentDetailShape(document: Document) {
  return document;
}

export function getDocumentRow(db: Db, documentId: string): DocumentRow | undefined {
  return db.prepare('SELECT * FROM documents WHERE document_id = ?').get(documentId) as
    | DocumentRow
    | undefined;
}

export function getDocument(db: Db, documentId: string): Document {
  const row = getDocumentRow(db, documentId);
  if (!row) {
    throw new ApiError(404, 'DOCUMENT_NOT_FOUND', `No existe el documento ${documentId}.`);
  }
  return rowToDocument(row);
}

function assertSlugAvailable(db: Db, siteId: string, slug: string, excludeId?: string): void {
  const row = db
    .prepare(
      excludeId === undefined
        ? 'SELECT document_id FROM documents WHERE site_id = ? AND slug = ?'
        : 'SELECT document_id FROM documents WHERE site_id = ? AND slug = ? AND document_id <> ?',
    )
    .get(...(excludeId === undefined ? [siteId, slug] : [siteId, slug, excludeId])) as
    | { document_id: string }
    | undefined;
  if (row) {
    throw new ApiError(
      409,
      'SLUG_ALREADY_EXISTS',
      `Ya existe un documento con el slug "${slug}" en este sitio.`,
    );
  }
}

function assertMetadata(
  contract: MetadataRule[],
  values: Record<string, unknown>,
  requireAll: boolean,
): void {
  const validation = validateMetadata(contract, values, { requireAll });
  if (validation.ok) return;
  throw new ApiError(
    422,
    requireAll ? 'METADATA_INCOMPLETE' : 'METADATA_INVALID',
    requireAll
      ? 'Faltan metadatos obligatorios o tienen un tipo incorrecto para publicar.'
      : 'metadata_values no cumple el contrato de la plantilla.',
    { missing: validation.missing, invalid: validation.invalid },
  );
}

/**
 * Contrato efectivo: si el documento ya fue publicado, manda la plantilla
 * congelada; si no, la plantilla vigente.
 */
function effectiveContract(document: Document): MetadataRule[] {
  return document.frozen_template?.metadata_contract ?? [];
}

function assertCompatible(targetType: Parameters<typeof isContentTypeCompatible>[0], contentType: ContentType): void {
  if (!isContentTypeCompatible(targetType, contentType)) {
    throw new ApiError(
      422,
      'CONTENT_TYPE_MISMATCH',
      `La plantilla no admite content_type "${contentType}".`,
      { content_type: contentType },
    );
  }
}

export function createDocument(db: Db, input: CreateDocumentInput): Document {
  return tx(db, () => {
    const site = db.prepare('SELECT site_id, is_active FROM sites WHERE site_id = ?').get(input.site_id) as
      | { site_id: string; is_active: number }
      | undefined;
    if (!site) {
      throw new ApiError(404, 'SITE_NOT_FOUND', `No existe el sitio ${input.site_id}.`);
    }
    if (!site.is_active) {
      throw new ApiError(409, 'SITE_INACTIVE', 'No puedes crear documentos en un sitio inactivo.');
    }

    const template = getTemplate(db, input.template_id);
    assertCompatible(template.target_type, input.content_type);
    assertSlugAvailable(db, input.site_id, input.slug);

    const metadata = input.metadata_values ?? {};
    assertMetadata(template.metadata_contract, metadata, false);
    const blocks = normalizeBlocks(input.canvas_blocks);

    const document: Document = {
      document_id: uuidv7(),
      site_id: input.site_id,
      slug: input.slug,
      title: input.title,
      content_type: input.content_type,
      status: 'BORRADOR',
      template_id: template.template_id,
      metadata_values: metadata,
      canvas_blocks: blocks,
      created_at: nowIso(),
      updated_at: nowIso(),
    };

    db.prepare(
      `INSERT INTO documents
        (document_id, site_id, slug, title, content_type, status, template_id, frozen_template,
         metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, NULL)`,
    ).run(
      document.document_id,
      document.site_id,
      document.slug,
      document.title,
      document.content_type,
      document.status,
      document.template_id,
      JSON.stringify(document.metadata_values),
      JSON.stringify(document.canvas_blocks),
      document.created_at,
      document.updated_at,
    );

    return document;
  });
}

export function listDocuments(db: Db, query: ListDocumentsQuery): Page<ReturnType<typeof documentSummaryShape>> {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (query.site_id) {
    where.push('site_id = ?');
    params.push(query.site_id);
  }
  if (query.status) {
    where.push('status = ?');
    params.push(query.status);
  }
  if (query.content_type) {
    where.push('content_type = ?');
    params.push(query.content_type);
  }
  if (query.template_id) {
    where.push('template_id = ?');
    params.push(query.template_id);
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    where.push('(created_at > ? OR (created_at = ? AND document_id > ?))');
    params.push(cursor.created_at, cursor.created_at, cursor.id);
  }

  const sql = `SELECT * FROM documents
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at ASC, document_id ASC
    LIMIT ?`;

  const rows = db.prepare(sql).all(...params, query.limit + 1) as unknown as DocumentRow[];
  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const items = pageRows.map((row) => documentSummaryShape(rowToDocument(row)));

  if (!hasMore || pageRows.length === 0) {
    return { items };
  }

  const last = pageRows[pageRows.length - 1]!;
  return {
    items,
    next_cursor: encodeCursor({ created_at: last.created_at, id: last.document_id }),
  };
}

export function updateDocument(db: Db, documentId: string, input: UpdateDocumentInput): Document {
  return tx(db, () => {
    const document = getDocument(db, documentId);
    const currentTemplate = getTemplate(db, document.template_id);

    if (document.status === 'PUBLICADO' && !currentTemplate.allow_published_edit) {
      throw new ApiError(
        409,
        'PUBLISHED_DOCUMENT_READONLY',
        'El documento está publicado y su plantilla no permite editar publicados.',
      );
    }

    if (input.template_id !== undefined && input.template_id !== document.template_id) {
      if (document.status === 'PUBLICADO') {
        throw new ApiError(
          409,
          'TEMPLATE_IMMUTABLE_WHEN_PUBLISHED',
          'No puedes cambiar la plantilla de un documento publicado.',
        );
      }
    }

    const nextTemplate =
      input.template_id !== undefined && input.template_id !== document.template_id
        ? getTemplate(db, input.template_id)
        : currentTemplate;

    assertCompatible(nextTemplate.target_type, document.content_type);
    assertSlugAvailable(db, document.site_id, input.slug, documentId);

    const metadata = input.metadata_values ?? document.metadata_values ?? {};
    const contract =
      document.frozen_template !== undefined ? effectiveContract(document) : nextTemplate.metadata_contract;
    assertMetadata(contract, metadata, false);

    const blocks = normalizeBlocks(input.canvas_blocks);
    const updatedAt = nowIso();

    db.prepare(
      `UPDATE documents
          SET title = ?, slug = ?, template_id = ?, metadata_values = ?, canvas_blocks = ?, updated_at = ?
        WHERE document_id = ?`,
    ).run(
      input.title,
      input.slug,
      nextTemplate.template_id,
      JSON.stringify(metadata),
      JSON.stringify(blocks),
      updatedAt,
      documentId,
    );

    return getDocument(db, documentId);
  });
}

export function deleteDocument(db: Db, documentId: string): { deleted_document_id: string } {
  return tx(db, () => {
    const document = getDocument(db, documentId);
    if (document.status === 'PUBLICADO') {
      throw new ApiError(
        409,
        'PUBLISHED_DOCUMENT_DELETE_FORBIDDEN',
        'Archiva o cambia el estado antes de eliminar un documento publicado.',
      );
    }
    db.prepare('DELETE FROM documents WHERE document_id = ?').run(documentId);
    return { deleted_document_id: documentId };
  });
}

export function publishDocument(
  db: Db,
  documentId: string,
  options: { override_review_warnings: boolean },
): PublishDocumentResult {
  return tx(db, () => {
    const document = getDocument(db, documentId);
    const template = getTemplate(db, document.template_id);
    const contract = document.frozen_template?.metadata_contract ?? template.metadata_contract;

    if (!documentHasText(document.canvas_blocks)) {
      throw new ApiError(
        422,
        'DOCUMENT_WITHOUT_TEXT',
        'El documento no tiene contenido textual suficiente para publicarse.',
      );
    }

    assertMetadata(contract, document.metadata_values ?? {}, true);

    const review = document.latest_review;
    if (review) {
      const errors = review.findings.filter((finding) => finding.severity === 'error');
      if (errors.length > 0) {
        throw new ApiError(422, 'REVIEW_HAS_ERRORS', 'La revisión encontró errores bloqueantes.', {
          findings: errors,
        });
      }
      const warnings = review.findings.filter((finding) => finding.severity === 'warning');
      if (warnings.length > 0 && !options.override_review_warnings) {
        throw new ApiError(
          422,
          'REVIEW_HAS_WARNINGS',
          'La revisión tiene advertencias; envía override_review_warnings=true para publicar igualmente.',
          { findings: warnings },
        );
      }
    }

    const frozen: FrozenTemplate = {
      layout_structure: template.layout_structure,
      metadata_contract: template.metadata_contract,
      allow_published_edit: template.allow_published_edit,
    };
    const publishedAt = nowIso();

    db.prepare(
      `UPDATE documents
          SET status = 'PUBLICADO', frozen_template = ?, published_at = ?, updated_at = ?
        WHERE document_id = ?`,
    ).run(JSON.stringify(frozen), publishedAt, publishedAt, documentId);

    return {
      document_id: documentId,
      status: 'PUBLICADO',
      published_at: publishedAt,
      frozen_template: frozen,
    };
  });
}

function toPublicLanding(document: Document): PublicLanding {
  const layout = document.frozen_template;
  if (!layout || document.published_at === undefined) {
    throw new ApiError(404, 'LANDING_NOT_FOUND', 'No hay una landing publicada con ese slug.');
  }
  return {
    slug: document.slug,
    title: document.title,
    content_type: document.content_type,
    layout,
    metadata: document.metadata_values ?? {},
    blocks: [...document.canvas_blocks].sort((a, b) => a.order_index - b.order_index),
    published_at: document.published_at,
    updated_at: document.updated_at,
  };
}

export function getPublishedLanding(db: Db, siteKey: string, slug: string): PublicLanding {
  assertActiveSite(db, siteKey);
  const row = db
    .prepare(
      `SELECT d.* FROM documents d
         JOIN sites s ON s.site_id = d.site_id
        WHERE s.site_key = ? COLLATE NOCASE AND s.is_active = 1
          AND d.slug = ? AND d.status = 'PUBLICADO'`,
    )
    .get(siteKey, slug) as DocumentRow | undefined;
  if (!row) {
    throw new ApiError(404, 'LANDING_NOT_FOUND', `No hay una landing publicada con el slug "${slug}".`);
  }
  return toPublicLanding(rowToDocument(row));
}

function assertActiveSite(db: Db, siteKey: string): void {
  const row = db
    .prepare('SELECT site_id FROM sites WHERE site_key = ? COLLATE NOCASE AND is_active = 1')
    .get(siteKey) as { site_id: string } | undefined;
  if (!row) {
    throw new ApiError(404, 'SITE_NOT_FOUND', `No hay un sitio activo con la clave "${siteKey}".`);
  }
}

export function listPublishedLandings(
  db: Db,
  siteKey: string,
  query: ListPublishedQuery,
): Page<Pick<PublicLanding, 'slug' | 'title' | 'content_type' | 'published_at' | 'updated_at'>> {
  assertActiveSite(db, siteKey);

  const params: Array<string | number> = [siteKey];
  let cursorClause = '';
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    cursorClause = 'AND (d.published_at > ? OR (d.published_at = ? AND d.document_id > ?))';
    params.push(cursor.created_at, cursor.created_at, cursor.id);
  }

  const rows = db
    .prepare(
      `SELECT d.* FROM documents d
         JOIN sites s ON s.site_id = d.site_id
        WHERE s.site_key = ? COLLATE NOCASE AND s.is_active = 1
          AND d.status = 'PUBLICADO' ${cursorClause}
        ORDER BY d.published_at ASC, d.document_id ASC
        LIMIT ?`,
    )
    .all(...params, query.limit + 1) as unknown as DocumentRow[];

  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const items = pageRows.map((row) => {
    const landing = toPublicLanding(rowToDocument(row));
    return {
      slug: landing.slug,
      title: landing.title,
      content_type: landing.content_type,
      published_at: landing.published_at,
      updated_at: landing.updated_at,
    };
  });

  if (!hasMore || pageRows.length === 0) {
    return { items };
  }

  const last = pageRows[pageRows.length - 1]!;
  return {
    items,
    next_cursor: encodeCursor({ created_at: last.published_at!, id: last.document_id }),
  };
}
