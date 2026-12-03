import { z } from 'zod';
import { isUuidV7 } from '../ids.ts';
import {
  API_KEY_SCOPES,
  BLOCK_TYPES,
  CONTENT_TYPES,
  DOCUMENT_STATUSES,
  EXPECTED_TYPES,
  FINDING_SEVERITIES,
  TARGET_TYPES,
} from './enums.ts';

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export const DATE_OR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;

export const uuidV7Schema = z
  .string()
  .refine(isUuidV7, { message: 'Debe ser un UUIDv7 de 36 caracteres con versión 7.' });

export const isoTimestampSchema = z
  .string()
  .regex(ISO_TIMESTAMP_RE, { message: 'Debe ser una estampa ISO 8601 con zona (ej. 2026-10-19T16:00:00Z).' });

export const metadataRuleSchema = z
  .object({
    field_key: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/, {
        message: 'field_key debe iniciar con minúscula y usar solo [a-z0-9_].',
      }),
    expected_type: z.enum(EXPECTED_TYPES),
    is_required: z.boolean(),
  })
  .strict();

export const layoutStructureSchema = z.record(z.string(), z.unknown());

export const createTemplateSchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    target_type: z.enum(TARGET_TYPES),
    is_default: z.boolean(),
    allow_published_edit: z.boolean(),
    metadata_contract: z.array(metadataRuleSchema).max(50),
    layout_structure: layoutStructureSchema,
  })
  .strict();

export const updateTemplateSchema = z
  .object({
    name: z.string().trim().min(3).max(120).optional(),
    target_type: z.enum(TARGET_TYPES).optional(),
    is_default: z.boolean().optional(),
    allow_published_edit: z.boolean().optional(),
    metadata_contract: z.array(metadataRuleSchema).max(50).optional(),
    layout_structure: layoutStructureSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Debes enviar al menos un campo a actualizar.',
  });

export const deleteTemplateSchema = z
  .object({
    fallback_template_id: uuidV7Schema.optional(),
  })
  .strict();

export const listTemplatesQuerySchema = z
  .object({
    target_type: z.enum(TARGET_TYPES).optional(),
    cursor: z.string().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const blockInputSchema = z
  .object({
    block_id: uuidV7Schema.optional(),
    block_type: z.enum(BLOCK_TYPES),
    order_index: z.number().int().positive(),
    content_payload: z.record(z.string(), z.unknown()),
    style_config: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const canvasBlocksSchema = z.array(blockInputSchema).max(500);

export const createDocumentSchema = z
  .object({
    site_id: uuidV7Schema.optional(),
    title: z.string().trim().min(5).max(200),
    slug: z.string().regex(SLUG_RE, { message: 'slug debe cumplir ^[a-z0-9]+(?:-[a-z0-9]+)*$.' }).max(200),
    content_type: z.enum(CONTENT_TYPES),
    template_id: uuidV7Schema,
    metadata_values: z.record(z.string(), z.unknown()).optional(),
    canvas_blocks: canvasBlocksSchema,
  })
  .strict();

export const updateDocumentSchema = z
  .object({
    title: z.string().trim().min(5).max(200),
    slug: z.string().regex(SLUG_RE, { message: 'slug debe cumplir ^[a-z0-9]+(?:-[a-z0-9]+)*$.' }).max(200),
    template_id: uuidV7Schema.optional(),
    metadata_values: z.record(z.string(), z.unknown()).optional(),
    canvas_blocks: canvasBlocksSchema,
  })
  .strict();

export const findingSchema = z
  .object({
    line: z.number().int().positive().optional(),
    issue: z.string().min(1).max(500),
    severity: z.enum(FINDING_SEVERITIES).optional(),
    block_id: uuidV7Schema.optional(),
  })
  .strict();

export const reviewReportSchema = z
  .object({
    report_id: uuidV7Schema,
    findings: z.array(findingSchema).max(200),
    audited_at: isoTimestampSchema,
  })
  .strict();

export const publishSchema = z
  .object({
    override_review_warnings: z.boolean().default(false),
  })
  .strict();

export const emptyBodySchema = z.object({}).strict();

export const documentParamsSchema = z
  .object({
    document_id: uuidV7Schema,
  })
  .strict();

export const templateParamsSchema = z
  .object({
    template_id: uuidV7Schema,
  })
  .strict();

export const listDocumentsQuerySchema = z
  .object({
    site_id: uuidV7Schema.optional(),
    status: z.enum(DOCUMENT_STATUSES).optional(),
    content_type: z.enum(CONTENT_TYPES).optional(),
    template_id: uuidV7Schema.optional(),
    cursor: z.string().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const landingSlugParamsSchema = z
  .object({
    slug: z.string().regex(SLUG_RE, { message: 'slug inválido.' }).max(200),
  })
  .strict();

export const publicLandingParamsSchema = z
  .object({
    site_key: z.string().regex(SLUG_RE, { message: 'site_key inválido.' }).max(64),
    slug: z.string().regex(SLUG_RE, { message: 'slug inválido.' }).max(200),
  })
  .strict();

export const publicSiteLandingsParamsSchema = z
  .object({
    site_key: z.string().regex(SLUG_RE, { message: 'site_key inválido.' }).max(64),
  })
  .strict();

export const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const createSiteSchema = z
  .object({
    site_key: z
      .string()
      .regex(SLUG_RE, { message: 'site_key debe cumplir ^[a-z0-9]+(?:-[a-z0-9]+)*$.' })
      .min(2)
      .max(64),
    name: z.string().trim().min(2).max(120),
    domain: z.string().regex(DOMAIN_RE, { message: 'domain debe ser un hostname, ej. www.micliente.com.' }).max(253).optional(),
    theme: z.record(z.string(), z.unknown()).optional(),
    deploy_hook_url: z.string().url().max(500).optional(),
  })
  .strict();

export const updateSiteSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    domain: z.string().regex(DOMAIN_RE).max(253).nullable().optional(),
    theme: z.record(z.string(), z.unknown()).optional(),
    deploy_hook_url: z.string().url().max(500).nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Debes enviar al menos un campo a actualizar.',
  });

export const siteParamsSchema = z
  .object({
    site_id: uuidV7Schema,
  })
  .strict();

export const listSitesQuerySchema = z
  .object({
    cursor: z.string().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const createApiKeySchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    scopes: z
      .array(z.enum(API_KEY_SCOPES))
      .min(1)
      .max(API_KEY_SCOPES.length)
      .refine((scopes) => new Set(scopes).size === scopes.length, {
        message: 'Los scopes no pueden repetirse.',
      }),
  })
  .strict();

export const apiKeyParamsSchema = z
  .object({
    site_id: uuidV7Schema,
    key_id: uuidV7Schema,
  })
  .strict();

export const publicLandingsQuerySchema = z
  .object({
    cursor: z.string().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const metricsQuerySchema = z
  .object({
    date_from: z.string().regex(DATE_OR_TIMESTAMP_RE).optional(),
    date_to: z.string().regex(DATE_OR_TIMESTAMP_RE).optional(),
  })
  .strict();

export const blockDeltaSchema = z
  .object({
    block_id: uuidV7Schema.optional(),
    block_type: z.enum(BLOCK_TYPES).optional(),
    order_index: z.number().int().positive().optional(),
    content_payload: z.record(z.string(), z.unknown()).optional(),
    style_config: z.record(z.string(), z.unknown()).optional(),
    deleted: z.boolean().optional(),
  })
  .strict();

export const previewClientMessageSchema = z
  .object({
    session_id: z.string().min(1),
    delta_canvas_blocks: z.array(blockDeltaSchema).max(500).optional(),
    delta_metadata_values: z.record(z.string(), z.unknown()).optional(),
    type: z.literal('ping').optional(),
  })
  .strict();
