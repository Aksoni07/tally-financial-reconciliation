
export function decodeCharRefs(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => fromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g,           (_m, d: string) => fromCode(parseInt(d, 10)));
}

function fromCode(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return '';
  if (n < 32 && n !== 9 && n !== 10 && n !== 13) return '';
  return String.fromCodePoint(n);
}
