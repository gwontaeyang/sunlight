export function doiOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || !/^10\.\d{4,9}\/[^\s<>\\\u0000-\u001f\u007f]+$/u.test(value)) return null;
  return value.split('/').some(p => p === '.' || p === '..') ? null : value;
}
