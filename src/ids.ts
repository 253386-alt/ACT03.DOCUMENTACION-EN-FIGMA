import { randomBytes } from 'node:crypto';

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let lastTimestamp = 0;
let sequence = 0;

/**
 * UUIDv7 (RFC 9562): 48 bits de timestamp Unix en ms, versión 7,
 * 12 bits de secuencia monótona y 62 bits aleatorios.
 */
export function uuidv7(): string {
  let timestamp = Date.now();
  if (timestamp <= lastTimestamp) {
    timestamp = lastTimestamp;
    sequence += 1;
    if (sequence > 0x0fff) {
      timestamp += 1;
      sequence = 0;
    }
  } else {
    lastTimestamp = timestamp;
    sequence = 0;
  }

  const bytes = randomBytes(16);
  const ts = BigInt(timestamp);
  for (let i = 0; i < 6; i += 1) {
    bytes[5 - i] = Number((ts >> BigInt(8 * i)) & 0xffn);
  }
  bytes[6] = 0x70 | ((sequence >> 8) & 0x0f);
  bytes[7] = sequence & 0xff;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isUuidV7(value: unknown): value is string {
  return typeof value === 'string' && UUID_V7_RE.test(value);
}
