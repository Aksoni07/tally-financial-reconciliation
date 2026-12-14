const AMOUNT_RE = /^-?(\d+|\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d+)?$/;

export function isValidAmount(raw: string): boolean {
  return AMOUNT_RE.test(raw.trim());
}


export function amountStorageProblem(raw: string): string | null {
  const plain = toPlainDecimal(raw).replace(/^-/, '');
  const [intPart, frac = ''] = plain.split('.');
  if (/[1-9]/.test(frac.slice(2))) {
    return 'has more than 2 significant decimal places; the database column ' +
      'is NUMERIC(20,2) and would round it';
  }
  if (intPart.replace(/^0+(?=\d)/, '').length > 18) {
    return 'has more than 18 integer digits and does not fit NUMERIC(20,2)';
  }
  return null;
}


export function toPlainDecimal(raw: string): string {
  return raw.trim().replace(/,/g, '');
}


const FOREX_RE =
  /^\s*-?[^\d@=\/\s-]*\s*\d[\d,]*(?:\.\d+)?\s*@\s*[^\d@=\/]*?\s*\d[\d,]*(?:\.\d+)?\s*\/\s*[^\d@=\/]*?\s*=\s*(-?)\s*[^\d@=\/\s-]*\s*(\d[\d,]*(?:\.\d+)?)\s*$/;

export function parseForexBase(raw: string): string | null {
  const m = FOREX_RE.exec(raw);
  if (!m) return null;
  const plain = (m[1] ?? '') + m[2].replace(/,/g, '');
  if (!isValidAmount(plain)) return null;
  return amountStorageProblem(plain) === null ? plain : null;
}
