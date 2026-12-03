export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function nowMs(): number {
  return Date.now();
}

export function addMilliseconds(iso: string, milliseconds: number): string {
  return new Date(Date.parse(iso) + milliseconds).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function isExpired(iso: string): boolean {
  return Date.parse(iso) <= Date.now();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
