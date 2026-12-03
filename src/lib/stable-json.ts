export function stableStringify(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input !== null && typeof input === 'object') {
      const output: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        output[key] = normalize((input as Record<string, unknown>)[key]);
      }
      return output;
    }
    return input;
  };
  return JSON.stringify(normalize(value));
}
