import { ApiError } from '../errors.ts';
import { uuidv7 } from '../ids.ts';
import type { BlockType } from './enums.ts';
import type { CanvasBlock } from './types.ts';

export interface BlockInput {
  block_id?: string;
  block_type: BlockType;
  order_index: number;
  content_payload: Record<string, unknown>;
  style_config?: Record<string, unknown>;
}

export interface BlockDelta {
  block_id?: string;
  block_type?: BlockType;
  order_index?: number;
  content_payload?: Record<string, unknown>;
  style_config?: Record<string, unknown>;
  deleted?: boolean;
}

/**
 * Valida que los order_index sean positivos y únicos, ordena los bloques y
 * reindexa de forma contigua 1..N (invariante List[1..N]).
 */
export function normalizeBlocks(input: BlockInput[]): CanvasBlock[] {
  if (input.length === 0) {
    throw new ApiError(422, 'CANVAS_BLOCKS_REQUIRED', 'El documento debe tener al menos un bloque de lienzo.');
  }

  const seenOrders = new Set<number>();
  const seenIds = new Set<string>();

  for (const block of input) {
    if (seenOrders.has(block.order_index)) {
      throw new ApiError(422, 'BLOCK_ORDER_INVALID', `order_index duplicado: ${block.order_index}.`, {
        order_index: block.order_index,
      });
    }
    seenOrders.add(block.order_index);

    if (block.block_id) {
      if (seenIds.has(block.block_id)) {
        throw new ApiError(422, 'BLOCK_ID_DUPLICATED', `block_id duplicado: ${block.block_id}.`, {
          block_id: block.block_id,
        });
      }
      seenIds.add(block.block_id);
    }
  }

  return [...input]
    .sort((a, b) => a.order_index - b.order_index)
    .map((block, index) => ({
      block_id: block.block_id ?? uuidv7(),
      block_type: block.block_type,
      order_index: index + 1,
      content_payload: block.content_payload,
      ...(block.style_config === undefined ? {} : { style_config: block.style_config }),
    }));
}

const TEXT_KEYS = ['text', 'content', 'code', 'markdown', 'title', 'caption', 'alt', 'label', 'quote'];

export function blockHasText(block: CanvasBlock): boolean {
  for (const key of TEXT_KEYS) {
    const value = block.content_payload[key];
    if (typeof value === 'string' && value.trim().length > 0) return true;
  }
  const items = block.content_payload.items;
  if (Array.isArray(items)) {
    return items.some((item) => typeof item === 'string' && item.trim().length > 0);
  }
  return false;
}

export function documentHasText(blocks: CanvasBlock[]): boolean {
  return blocks.some(blockHasText);
}

export function extractBlockText(block: CanvasBlock): string {
  const parts: string[] = [];
  for (const key of TEXT_KEYS) {
    const value = block.content_payload[key];
    if (typeof value === 'string') parts.push(value);
  }
  const items = block.content_payload.items;
  if (Array.isArray(items)) {
    for (const item of items) {
      if (typeof item === 'string') parts.push(item);
    }
  }
  return parts.join(' ').trim();
}

/**
 * Aplica deltas efímeros de la sesión de previsualización. No persiste nada:
 * el resultado vive solo en la conexión WebSocket.
 */
export function applyBlockDeltas(current: CanvasBlock[], deltas: BlockDelta[]): CanvasBlock[] {
  if (deltas.length === 0) return current;

  const byId = new Map(current.map((block) => [block.block_id, { ...block }]));
  let maxOrder = current.reduce((max, block) => Math.max(max, block.order_index), 0);

  for (const delta of deltas) {
    if (delta.deleted) {
      if (!delta.block_id) {
        throw new ApiError(422, 'BLOCK_DELTA_INVALID', 'Un delta de borrado requiere block_id.');
      }
      byId.delete(delta.block_id);
      continue;
    }

    const existing = delta.block_id ? byId.get(delta.block_id) : undefined;
    if (existing) {
      byId.set(existing.block_id, {
        ...existing,
        ...(delta.block_type === undefined ? {} : { block_type: delta.block_type }),
        ...(delta.content_payload === undefined ? {} : { content_payload: delta.content_payload }),
        ...(delta.style_config === undefined ? {} : { style_config: delta.style_config }),
      });
      continue;
    }

    if (!delta.block_type || !delta.content_payload) {
      throw new ApiError(
        422,
        'BLOCK_DELTA_INVALID',
        'Un bloque nuevo requiere block_type y content_payload.',
        { block_id: delta.block_id ?? null },
      );
    }

    maxOrder += 1;
    const created: CanvasBlock = {
      block_id: delta.block_id ?? uuidv7(),
      block_type: delta.block_type,
      order_index: maxOrder,
      content_payload: delta.content_payload,
      ...(delta.style_config === undefined ? {} : { style_config: delta.style_config }),
    };
    byId.set(created.block_id, created);
  }

  return normalizeBlocks([...byId.values()]);
}
