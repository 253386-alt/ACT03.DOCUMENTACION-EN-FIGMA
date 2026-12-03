import type { ExpectedType } from './enums.ts';
import type { MetadataRule } from './types.ts';

export interface MetadataViolation {
  field_key: string;
  expected_type: ExpectedType;
  received: string;
  reason: 'MISSING' | 'TYPE_MISMATCH';
}

export interface MetadataValidation {
  ok: boolean;
  missing: string[];
  invalid: MetadataViolation[];
}

function receivedType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export function matchesExpectedType(value: unknown, expected: ExpectedType): boolean {
  switch (expected) {
    case 'STRING':
      return typeof value === 'string';
    case 'INT':
      return typeof value === 'number' && Number.isInteger(value);
    case 'FLOAT':
      return typeof value === 'number' && Number.isFinite(value);
    case 'BOOLEAN':
      return typeof value === 'boolean';
    case 'DATE':
      return (
        typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) &&
        !Number.isNaN(Date.parse(value))
      );
    case 'URL':
      if (typeof value !== 'string') return false;
      try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
      } catch {
        return false;
      }
    case 'JSON':
      return typeof value === 'object' && value !== null;
    default:
      return false;
  }
}

export function validateMetadata(
  contract: MetadataRule[],
  values: Record<string, unknown>,
  options: { requireAll: boolean },
): MetadataValidation {
  const missing: string[] = [];
  const invalid: MetadataViolation[] = [];

  for (const rule of contract) {
    const hasValue = Object.prototype.hasOwnProperty.call(values, rule.field_key);
    if (!hasValue) {
      if (options.requireAll && rule.is_required) missing.push(rule.field_key);
      continue;
    }
    const value = values[rule.field_key];
    if (value === undefined) {
      if (options.requireAll && rule.is_required) missing.push(rule.field_key);
      continue;
    }
    if (!matchesExpectedType(value, rule.expected_type)) {
      invalid.push({
        field_key: rule.field_key,
        expected_type: rule.expected_type,
        received: receivedType(value),
        reason: 'TYPE_MISMATCH',
      });
    }
  }

  return { ok: missing.length === 0 && invalid.length === 0, missing, invalid };
}
