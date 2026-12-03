export const TARGET_TYPES = ['LANDING_CV', 'DEV_BLOG', 'DEV_PROFILE', 'GENERIC'] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export const CONTENT_TYPES = ['LANDING_PAGE', 'DEV_BLOG', 'PROFILE'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export const DOCUMENT_STATUSES = ['BORRADOR', 'EN_REVISION', 'PUBLICADO', 'ARCHIVADO'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const BLOCK_TYPES = [
  'HEADING',
  'PARAGRAPH',
  'CODE',
  'IMAGE',
  'QUOTE',
  'LIST',
  'DIVIDER',
  'VISUAL_SECTION',
  'EMBED',
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

export const EXPECTED_TYPES = ['STRING', 'INT', 'FLOAT', 'BOOLEAN', 'DATE', 'URL', 'JSON'] as const;
export type ExpectedType = (typeof EXPECTED_TYPES)[number];

export const LIFECYCLE_STAGES = ['LANZAMIENTO', 'CRECIMIENTO', 'MADUREZ', 'DECLIVE'] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export const FINDING_SEVERITIES = ['error', 'warning', 'info'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const API_KEY_SCOPES = ['read', 'write', 'publish'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/**
 * Un content_type es válido para un target_type cuando la plantilla y el
 * documento describen el mismo tipo de pieza editorial.
 */
export const CONTENT_TYPE_COMPATIBILITY: Record<TargetType, readonly ContentType[]> = {
  LANDING_CV: ['LANDING_PAGE'],
  DEV_BLOG: ['DEV_BLOG'],
  DEV_PROFILE: ['PROFILE'],
  GENERIC: ['LANDING_PAGE', 'DEV_BLOG', 'PROFILE'],
};

export function isContentTypeCompatible(targetType: TargetType, contentType: ContentType): boolean {
  return CONTENT_TYPE_COMPATIBILITY[targetType].includes(contentType);
}
