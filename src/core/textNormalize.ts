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
      .toLocaleLowerCase('tr')
      .replace(/i\u0307/g, 'i')
      .normalize('NFC');
  }

  return nfc.toLowerCase().normalize('NFC');
}

export const FOLD_FORM_PREFIX = '__fold__';

/**
 * Computes an accent-insensitive (diacritic-folded) lookup key from a normalized key.
 * Strips combining diacritical marks after NFD decomposition while preserving Turkish ı.
 */
export function foldAccentInsensitive(text: string, languageCode?: string): string {
  const norm = normalizeLookupKey(text, languageCode);
  if (!norm) return '';
  return norm
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC');
}

/**
 * Generates capitalisation variants (exact, lowercase, TitleCase, UPPERCASE)
 * respecting Turkish i/İ/I/ı rules when languageCode === 'tr'.
 */
export function collectCapitalisationVariants(text: string, languageCode?: string): string[] {
  const exact = normalizeExactSpelling(text);
  if (!exact) return [];
  const apos = normalizeApostrophes(exact);
  const lower = normalizeLookupKey(apos, languageCode);

  const toTitle = (s: string): string => {
    if (!s) return s;
    const chars = Array.from(s);
    const first =
      languageCode === 'tr'
        ? chars[0] === 'i'
          ? 'İ'
          : chars[0] === 'ı'
          ? 'I'
          : chars[0].toLocaleUpperCase('tr')
        : chars[0].toUpperCase();
    const rest =
      languageCode === 'tr'
        ? chars.slice(1).join('').toLocaleLowerCase('tr').replace(/i\u0307/g, 'i')
        : chars.slice(1).join('').toLowerCase();
    return `${first}${rest}`.normalize('NFC');
  };

  const upper =
    languageCode === 'tr'
      ? apos
          .replace(/i/g, 'İ')
          .replace(/ı/g, 'I')
          .toLocaleUpperCase('tr')
          .normalize('NFC')
      : apos.toUpperCase().normalize('NFC');

  const out = new Set<string>();
  for (const v of [exact, apos, lower, toTitle(lower), upper]) {
    if (v) out.add(v);
  }
  return Array.from(out);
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

/**
 * Collects normalized lookup forms PLUS `__fold__`-prefixed accent-folded keys
 * for O(1) indexed accent-insensitive dictionary lookup on non-Japanese packs.
 */
export function collectDictionaryForms(terms: string[], languageCode?: string): string[] {
  const out = new Set<string>(collectNormalizedForms(terms, languageCode));
  if (languageCode && languageCode !== 'ja') {
    for (const raw of terms) {
      if (!raw) continue;
      const folded = foldAccentInsensitive(raw, languageCode);
      if (folded) {
        out.add(`${FOLD_FORM_PREFIX}${folded}`);
      }
    }
  }
  return Array.from(out);
}
