/**
 * Shared Unicode & language-aware lookup key normalization utilities.
 */

const APOSTROPHE_VARIANTS_RE = /[\u2018\u2019\u201A\u201B\u02BC\u2032\uFF07]/g;

/**
 * Unifies curly and modifier apostrophe variants (e.g., `’`, `‘`) to straight `'`.
 */
export function normalizeApostrophes(text: string): string {
  return text.replace(APOSTROPHE_VARIANTS_RE, "'");
}

/**
 * Returns the exact trimmed spelling in Unicode NFC form.
 */
export function normalizeExactSpelling(text: string): string {
  return text.trim().normalize('NFC');
}

/**
 * Computes the canonical normalized lookup key:
 * - trimmed Unicode NFC
 * - curly and straight apostrophes unified to `'`
 * - Turkish (`tr`) dotted/dotless `i`/`İ`/`I`/`ı` casing handled properly
 * - lowercased
 */
export function normalizeLookupKey(text: string, languageCode?: string): string {
  const nfc = normalizeApostrophes(text.trim().normalize('NFC'));
  if (!nfc) return '';

  if (languageCode === 'tr') {
    return nfc
      .replace(/\u0130/g, 'i')
      .replace(/I/g, 'ı')
      .toLocaleLowerCase('tr-TR')
      .normalize('NFC');
  }

  return nfc.toLowerCase().normalize('NFC');
}

/**
 * Collects exact NFC spellings plus normalized lookup forms for indexing in `forms`.
 */
export function collectNormalizedForms(terms: string[], languageCode?: string): string[] {
  const out = new Set<string>();
  for (const raw of terms) {
    if (!raw) continue;
    const exact = normalizeExactSpelling(raw);
    if (!exact) continue;
    out.add(exact);

    const aposUnified = normalizeApostrophes(exact);
    if (aposUnified) out.add(aposUnified);

    const normalizedKey = normalizeLookupKey(exact, languageCode);
    if (normalizedKey) out.add(normalizedKey);
  }
  return Array.from(out);
}
