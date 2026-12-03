import type { Db, TemplateRow } from '../db.ts';
import { tx } from '../db.ts';
import type { TargetType } from '../domain/enums.ts';
import type { MetadataRule, Page, Template } from '../domain/types.ts';
import { ApiError } from '../errors.ts';
import { uuidv7 } from '../ids.ts';
import { nowIso } from '../time.ts';
import { decodeCursor, encodeCursor } from '../lib/cursor.ts';

export interface CreateTemplateInput {
  name: string;
  target_type: TargetType;
  is_default: boolean;
  allow_published_edit: boolean;
  metadata_contract: MetadataRule[];
  layout_structure: Record<string, unknown>;
}

export interface UpdateTemplateInput {
  name?: string;
  target_type?: TargetType;
  is_default?: boolean;
  allow_published_edit?: boolean;
  metadata_contract?: MetadataRule[];
  layout_structure?: Record<string, unknown>;
}

export interface ListTemplatesQuery {
  target_type?: TargetType;
  cursor?: string;
  limit: number;
}

export interface DeleteTemplateResult {
  deleted_template_id: string;
  reassigned_drafts_count: number;
  active_fallback_template_id: string;
}

function rowToTemplate(row: TemplateRow): Template {
  return {
    template_id: row.template_id,
    name: row.name,
    target_type: row.target_type as TargetType,
    is_default: Boolean(row.is_default),
    allow_published_edit: Boolean(row.allow_published_edit),
    metadata_contract: JSON.parse(row.metadata_contract) as MetadataRule[],
    layout_structure: JSON.parse(row.layout_structure) as Record<string, unknown>,
    created_at: row.created_at,
  };
}

export function templateListShape(template: Template) {
  return {
    template_id: template.template_id,
    name: template.name,
    target_type: template.target_type,
    is_default: template.is_default,
    allow_published_edit: template.allow_published_edit,
    metadata_contract: template.metadata_contract,
    layout_structure: template.layout_structure,
  };
}

export function templateUpdateShape(template: Template) {
  return {
    template_id: template.template_id,
    name: template.name,
    is_default: template.is_default,
    metadata_contract: template.metadata_contract,
    layout_structure: template.layout_structure,
  };
}

export function templateCreateShape(template: Template) {
  return {
    template_id: template.template_id,
    name: template.name,
    target_type: template.target_type,
    is_default: template.is_default,
    allow_published_edit: template.allow_published_edit,
    created_at: template.created_at,
  };
}

export function getTemplateRow(db: Db, templateId: string): TemplateRow | undefined {
  return db.prepare('SELECT * FROM templates WHERE template_id = ?').get(templateId) as
    | TemplateRow
    | undefined;
}

export function getTemplate(db: Db, templateId: string): Template {
  const row = getTemplateRow(db, templateId);
  if (!row) {
    throw new ApiError(404, 'TEMPLATE_NOT_FOUND', `No existe la plantilla ${templateId}.`);
  }
  return rowToTemplate(row);
}

export function createTemplate(db: Db, input: CreateTemplateInput): Template {
  if (input.metadata_contract.length === 0) {
    throw new ApiError(
      422,
      'METADATA_CONTRACT_EMPTY',
      'metadata_contract debe contener al menos una regla.',
    );
  }

  return tx(db, () => {
    const duplicate = db
      .prepare('SELECT template_id FROM templates WHERE name = ? COLLATE NOCASE')
      .get(input.name);
    if (duplicate) {
      throw new ApiError(409, 'TEMPLATE_NAME_ALREADY_EXISTS', `Ya existe una plantilla llamada "${input.name}".`);
    }

    const total = (db.prepare('SELECT COUNT(*) AS n FROM templates').get() as { n: number }).n;
    const defaultCount = (
      db.prepare('SELECT COUNT(*) AS n FROM templates WHERE is_default = 1').get() as { n: number }
    ).n;

    const shouldBeDefault = input.is_default || total === 0 || defaultCount === 0;
    if (shouldBeDefault) {
      db.prepare('UPDATE templates SET is_default = 0 WHERE is_default = 1').run();
    }

    const template: Template = {
      template_id: uuidv7(),
      name: input.name,
      target_type: input.target_type,
      is_default: shouldBeDefault,
      allow_published_edit: input.allow_published_edit,
      metadata_contract: input.metadata_contract,
      layout_structure: input.layout_structure,
      created_at: nowIso(),
    };

    db.prepare(
      `INSERT INTO templates
        (template_id, name, target_type, is_default, allow_published_edit, metadata_contract, layout_structure, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      template.template_id,
      template.name,
      template.target_type,
      template.is_default ? 1 : 0,
      template.allow_published_edit ? 1 : 0,
      JSON.stringify(template.metadata_contract),
      JSON.stringify(template.layout_structure),
      template.created_at,
    );

    return template;
  });
}

export function listTemplates(db: Db, query: ListTemplatesQuery): Page<ReturnType<typeof templateListShape>> {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (query.target_type) {
    where.push('target_type = ?');
    params.push(query.target_type);
  }

  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    where.push('(created_at > ? OR (created_at = ? AND template_id > ?))');
    params.push(cursor.created_at, cursor.created_at, cursor.id);
  }

  const sql = `SELECT * FROM templates
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at ASC, template_id ASC
    LIMIT ?`;

  const rows = db.prepare(sql).all(...params, query.limit + 1) as unknown as TemplateRow[];
  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const items = pageRows.map((row) => templateListShape(rowToTemplate(row)));

  if (!hasMore || pageRows.length === 0) {
    return { items };
  }

  const last = pageRows[pageRows.length - 1]!;
  return {
    items,
    next_cursor: encodeCursor({ created_at: last.created_at, id: last.template_id }),
  };
}

export function updateTemplate(db: Db, templateId: string, input: UpdateTemplateInput): Template {
  return tx(db, () => {
    const row = getTemplateRow(db, templateId);
    if (!row) {
      throw new ApiError(404, 'TEMPLATE_NOT_FOUND', `No existe la plantilla ${templateId}.`);
    }

    if (input.target_type !== undefined && input.target_type !== row.target_type) {
      throw new ApiError(
        409,
        'IMMUTABLE_FIELD',
        'target_type es inmutable después de crear la plantilla.',
        { field: 'target_type' },
      );
    }
    if (
      input.allow_published_edit !== undefined &&
      input.allow_published_edit !== Boolean(row.allow_published_edit)
    ) {
      throw new ApiError(
        409,
        'IMMUTABLE_FIELD',
        'allow_published_edit es inmutable después de crear la plantilla.',
        { field: 'allow_published_edit' },
      );
    }

    if (input.name !== undefined && input.name !== row.name) {
      const duplicate = db
        .prepare('SELECT template_id FROM templates WHERE name = ? COLLATE NOCASE AND template_id <> ?')
        .get(input.name, templateId);
      if (duplicate) {
        throw new ApiError(
          409,
          'TEMPLATE_NAME_ALREADY_EXISTS',
          `Ya existe una plantilla llamada "${input.name}".`,
        );
      }
    }

    if (input.metadata_contract !== undefined && input.metadata_contract.length === 0) {
      throw new ApiError(
        422,
        'METADATA_CONTRACT_EMPTY',
        'metadata_contract debe contener al menos una regla.',
      );
    }

    if (input.is_default === false && Boolean(row.is_default)) {
      throw new ApiError(
        422,
        'LAST_DEFAULT_TEMPLATE',
        'No puedes quitar is_default a la única plantilla por defecto.',
      );
    }

    if (input.is_default === true && !row.is_default) {
      db.prepare('UPDATE templates SET is_default = 0 WHERE is_default = 1').run();
    }

    const updates: string[] = [];
    const params: Array<string | number> = [];

    if (input.name !== undefined) {
      updates.push('name = ?');
      params.push(input.name);
    }
    if (input.is_default !== undefined) {
      updates.push('is_default = ?');
      params.push(input.is_default ? 1 : 0);
    }
    if (input.metadata_contract !== undefined) {
      updates.push('metadata_contract = ?');
      params.push(JSON.stringify(input.metadata_contract));
    }
    if (input.layout_structure !== undefined) {
      updates.push('layout_structure = ?');
      params.push(JSON.stringify(input.layout_structure));
    }

    if (updates.length > 0) {
      db.prepare(`UPDATE templates SET ${updates.join(', ')} WHERE template_id = ?`).run(
        ...params,
        templateId,
      );
    }

    return rowToTemplate(getTemplateRow(db, templateId)!);
  });
}

export function deleteTemplate(
  db: Db,
  templateId: string,
  fallbackTemplateId: string | undefined,
): DeleteTemplateResult {
  return tx(db, () => {
    const row = getTemplateRow(db, templateId);
    if (!row) {
      throw new ApiError(404, 'TEMPLATE_NOT_FOUND', `No existe la plantilla ${templateId}.`);
    }

    const total = (db.prepare('SELECT COUNT(*) AS n FROM templates').get() as { n: number }).n;
    if (total <= 1) {
      throw new ApiError(
        409,
        'LAST_TEMPLATE',
        'No puedes eliminar la única plantilla del sistema.',
      );
    }

    if (fallbackTemplateId !== undefined) {
      if (fallbackTemplateId === templateId || !getTemplateRow(db, fallbackTemplateId)) {
        throw new ApiError(
          422,
          'FALLBACK_TEMPLATE_NOT_FOUND',
          `La plantilla de reemplazo ${fallbackTemplateId} no existe.`,
        );
      }
    }

    let chosenId: string;
    if (!row.is_default && fallbackTemplateId) {
      chosenId = fallbackTemplateId;
    } else {
      const newest = db
        .prepare(
          `SELECT template_id FROM templates
            WHERE template_id <> ?
            ORDER BY created_at DESC, template_id DESC
            LIMIT 1`,
        )
        .get(templateId) as { template_id: string } | undefined;
      if (!newest) {
        throw new ApiError(409, 'LAST_TEMPLATE', 'No hay plantilla de reemplazo disponible.');
      }
      chosenId = newest.template_id;
    }

    const updatedAt = nowIso();
    const reassignment = db
      .prepare(
        `UPDATE documents
            SET template_id = ?, updated_at = ?
          WHERE status IN ('BORRADOR', 'EN_REVISION')`,
      )
      .run(chosenId, updatedAt);

    db.prepare('DELETE FROM templates WHERE template_id = ?').run(templateId);

    if (Boolean(row.is_default)) {
      db.prepare('UPDATE templates SET is_default = 0 WHERE is_default = 1').run();
      db.prepare('UPDATE templates SET is_default = 1 WHERE template_id = ?').run(chosenId);
    }

    const defaultCount = (
      db.prepare('SELECT COUNT(*) AS n FROM templates WHERE is_default = 1').get() as { n: number }
    ).n;
    if (defaultCount === 0) {
      db.prepare('UPDATE templates SET is_default = 1 WHERE template_id = ?').run(chosenId);
    }

    return {
      deleted_template_id: templateId,
      reassigned_drafts_count: Number(reassignment.changes),
      active_fallback_template_id: chosenId,
    };
  });
}
