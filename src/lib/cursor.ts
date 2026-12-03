import { ApiError } from '../errors.ts';

export interface CursorPayload {
  created_at: string;
  id: string;
}

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<CursorPayload>;
    if (typeof parsed.created_at !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('cursor incompleto');
    }
    return { created_at: parsed.created_at, id: parsed.id };
  } catch {
    throw new ApiError(400, 'INVALID_CURSOR', 'El cursor de paginación no es válido.');
  }
}
