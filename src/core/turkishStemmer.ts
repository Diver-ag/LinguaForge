/**
 * Turkish candidate-lemma finder (heuristic suffix stripping), no dependencies.
 *
 * turkishCandidates("gidiyorum") -> [{ lemma: "gitmek", steps: 2, ... }, ...]
 *
 * It does NOT decide which candidate is right. It proposes possible dictionary forms,
 * ordered by likelihood (fewest suffixes removed first, then longer stems first),
 * and the app keeps only the candidates that really exist in the installed dictionary.
 *
 * Handles: case, plural, possessive and person endings, tenses (-yor, -dı, -mış, -acak, -ar/-ır, ...),
 * negation, ability (-abil), converbs (-ıp, -arak), participles (-dık/-duğ), apostrophe splits (Ankara'da),
 * consonant softening (kitabı -> kitap, gidiyor -> gitmek, çocuğu -> çocuk), vowel loss (ağzı -> ağız, burnu -> burun),
 * dropped final vowels before -yor (başlıyor -> başlamak), diyor/yiyor, and a few irregular pronouns.
 * Vowel harmony is handled by listing every vowel variant of each suffix.
 */

export interface TurkishCandidate {
  lemma: string;       // dictionary form to look up ("gitmek", "kitap", "okul")
  steps: number;       // how many suffixes were removed to get here (0 = the word itself)
  via: string[];       // the suffixes that were removed, the one next to the stem first
  kind: 'noun' | 'verb';
  stem: string;        // the stem that was left after removing the suffixes
}

const VOWELS = 'aeıioöuü';
const BACK = 'aıou';
const hasVowel = (s: string) => /[aeıioöuü]/.test(s);
const lastVowel = (s: string) => { for (let i = s.length - 1; i >= 0; i--) if (VOWELS.includes(s[i])) return s[i]; return ''; };
const lowerTr = (s: string) => s.toLocaleLowerCase('tr').replace(/i\u0307/g, 'i').replace(/[\u2019\u2018\u02bc`\u00b4]/g, "'");
const infinitive = (stem: string) => stem + (BACK.includes(lastVowel(stem)) ? 'mak' : 'mek');

// Every vowel variant of each suffix (harmony) and its common consonant variants (d/t, y/n/s buffers).
const SUFFIXES: string[] = Array.from(new Set([
  // plural
  'lar', 'ler',
  // possessive and person endings
  'ım', 'im', 'um', 'üm', 'ın', 'in', 'un', 'ün', 'ı', 'i', 'u', 'ü', 'sı', 'si', 'su', 'sü', 'm', 'n', 'k',
  'mız', 'miz', 'muz', 'müz', 'ımız', 'imiz', 'umuz', 'ümüz', 'nız', 'niz', 'nuz', 'nüz', 'ınız', 'iniz', 'unuz', 'ünüz',
  'sın', 'sin', 'sun', 'sün', 'sınız', 'siniz', 'sunuz', 'sünüz', 'ız', 'iz', 'uz', 'üz',
  // cases and postpositional endings
  'da', 'de', 'ta', 'te', 'dan', 'den', 'tan', 'ten', 'a', 'e', 'ya', 'ye', 'na', 'ne',
  'nı', 'ni', 'nu', 'nü', 'yı', 'yi', 'yu', 'yü', 'nın', 'nin', 'nun', 'nün',
  'la', 'le', 'yla', 'yle', 'ca', 'ce', 'ça', 'çe', 'ki', 'daki', 'deki', 'taki', 'teki', 'ndan', 'nden', 'nda', 'nde',
  // verb endings: tenses
  'yor', 'ıyor', 'iyor', 'uyor', 'üyor', 'dı', 'di', 'du', 'dü', 'tı', 'ti', 'tu', 'tü',
  'mış', 'miş', 'muş', 'müş', 'acak', 'ecek', 'yacak', 'yecek', 'ar', 'er', 'ır', 'ir', 'ur', 'ür', 'maz', 'mez',
  'sa', 'se', 'sak', 'sek',
  // negation, infinitive, verbal nouns
  'ma', 'me', 'mak', 'mek', 'mı', 'mi', 'mu', 'mü', 'mıyor', 'miyor', 'muyor', 'müyor',
  // converbs and participles
  'ıp', 'ip', 'up', 'üp', 'yıp', 'yip', 'yup', 'yüp', 'arak', 'erek', 'yarak', 'yerek', 'ken',
  'dık', 'dik', 'duk', 'dük', 'tık', 'tik', 'tuk', 'tük', 'dığ', 'diğ', 'duğ', 'düğ', 'tığ', 'tiğ', 'tuğ', 'tüğ',
  'acağ', 'eceğ', 'yacağ', 'yeceğ',
  // ability, passive, causative, reflexive
  'abil', 'ebil', 'yabil', 'yebil', 'ıl', 'il', 'ul', 'ül', 'dır', 'dir', 'dur', 'dür', 'tır', 'tir', 'tur', 'tür',
  // common derivational endings
  'lık', 'lik', 'luk', 'lük', 'lı', 'li', 'lu', 'lü', 'sız', 'siz', 'suz', 'süz', 'cı', 'ci', 'cu', 'cü', 'çı', 'çi', 'çu', 'çü',
  // copula
  'dır', 'dir',
])).sort((a, b) => b.length - a.length);

const IRREGULAR: Record<string, string> = {
  bana: 'ben', beni: 'ben', benim: 'ben', bende: 'ben', benden: 'ben',
  sana: 'sen', seni: 'sen', senin: 'sen', sende: 'sen', senden: 'sen',
  ona: 'o', onu: 'o', onun: 'o', onda: 'o', ondan: 'o', onlar: 'o', onları: 'o', onlara: 'o',
  buna: 'bu', bunu: 'bu', bunun: 'bu', bunda: 'bu', bundan: 'bu', bunlar: 'bu',
  şuna: 'şu', şunu: 'şu', şunun: 'şu', şundan: 'şu', suyu: 'su', suyun: 'su', suya: 'su',
  bize: 'biz', bizi: 'biz', bizim: 'biz', size: 'siz', sizi: 'siz', sizin: 'siz',
  neyi: 'ne', neye: 'ne', nedir: 'ne', kime: 'kim', kimi: 'kim', kimin: 'kim',
};

// Endings that only verbs take. If one was removed, verb readings are ranked before noun readings.
const STRONG_VERBAL = new Set([
  'yor', 'ıyor', 'iyor', 'uyor', 'üyor', 'mıyor', 'miyor', 'muyor', 'müyor',
  'mış', 'miş', 'muş', 'müş', 'acak', 'ecek', 'yacak', 'yecek', 'acağ', 'eceğ', 'yacağ', 'yeceğ',
  'abil', 'ebil', 'yabil', 'yebil', 'ıp', 'ip', 'up', 'üp', 'yıp', 'yip', 'yup', 'yüp',
  'arak', 'erek', 'yarak', 'yerek', 'ma', 'me', 'mak', 'mek', 'maz', 'mez',
  'dık', 'dik', 'duk', 'dük', 'tık', 'tik', 'tuk', 'tük', 'dığ', 'diğ', 'duğ', 'düğ', 'tığ', 'tiğ', 'tuğ', 'tüğ',
]);

const SOFTEN_BACK: Record<string, string> = { b: 'p', c: 'ç', d: 't', 'ğ': 'k', g: 'k' };

function nounVariants(stem: string, allowSoften: boolean, allowVowelLoss: boolean): string[] {
  const out = [stem];
  const last = stem[stem.length - 1];
  if (allowSoften && SOFTEN_BACK[last]) out.push(stem.slice(0, -1) + SOFTEN_BACK[last]);      // kitab -> kitap, çocuğ -> çocuk
  // lost vowel: ağz -> ağız, burn -> burun, oğl -> oğul (two consonants at the end, one vowel-initial ending)
  if (allowVowelLoss && stem.length >= 3 && !VOWELS.includes(stem[stem.length - 1]) && !VOWELS.includes(stem[stem.length - 2])) {
    for (const v of ['ı', 'i', 'u', 'ü']) out.push(stem.slice(0, -1) + v + stem[stem.length - 1]);
  }
  return out;
}

const DROPPED_VOWEL_ENDINGS = new Set(['ıyor', 'iyor', 'uyor', 'üyor']);

function verbBases(stem: string, innermost: string): string[] {
  const out: string[] = [];
  const startsWithVowel = innermost !== '' && VOWELS.includes(innermost[0]);
  if (stem === 'di') out.push('de');           // diyor -> demek
  if (stem === 'yi') out.push('ye');           // yiyor -> yemek
  if (stem.endsWith('yi') && stem.length > 2) out.push(stem.slice(0, -2) + 'ye');
  out.push(stem);
  const last = stem[stem.length - 1];
  if (startsWithVowel && SOFTEN_BACK[last]) out.push(stem.slice(0, -1) + SOFTEN_BACK[last]);   // gid -> git
  // final vowel dropped before -ıyor: başl -> başla / söyl -> söyle
  if (DROPPED_VOWEL_ENDINGS.has(innermost) && !VOWELS.includes(last)) out.push(stem + (BACK.includes(lastVowel(stem)) ? 'a' : 'e'));
  return out;
}

export interface TurkishOptions {
  maxSteps?: number;
  /** Names get no suffix stripping: only the word itself (or the part before an apostrophe) is proposed. */
  properNoun?: boolean;
}

export function turkishCandidates(surface: string, opts: TurkishOptions = {}): TurkishCandidate[] {
  const maxSteps = opts.maxSteps ?? 4;
  const w = lowerTr(surface.trim());
  if (!w) return [];
  const found = new Map<string, TurkishCandidate>();
  const add = (lemma: string, steps: number, via: string[], kind: 'noun' | 'verb', stem: string = lemma) => {
    if (!lemma || lemma.length < 2) return;
    const key = `${kind}:${lemma}`;
    const cur = found.get(key);
    if (!cur || steps < cur.steps) found.set(key, { lemma, steps, via, kind, stem });
  };

  if (IRREGULAR[w]) add(IRREGULAR[w], 1, ['irregular'], 'noun');

  // Names with an apostrophe (Ankara'da -> ankara) are never stripped further.
  let start = w;
  let startSteps = 0;
  let startVia: string[] = [];
  if (w.includes("'")) {
    const [base, rest] = w.split("'");
    if (base && hasVowel(base)) { add(base, 1, [rest || "'"], 'noun'); return [...found.values()]; }
  }
  if (opts.properNoun) { add(start, 0, [], 'noun'); return [...found.values()]; }

  const seen = new Set<string>([start]);
  let frontier = [{ stem: start, steps: startSteps, via: startVia }];
  const reached = [...frontier];
  for (let depth = startSteps; depth < maxSteps; depth++) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      for (const s of SUFFIXES) {
        if (node.stem.length - s.length < 2 || !node.stem.endsWith(s)) continue;
        // One-letter endings (-m, -n, -k: person/possessive) only ever close a word, never sit inside a chain.
        if (s.length === 1 && 'mnk'.includes(s) && node.steps > startSteps) continue;
        const stem = node.stem.slice(0, -s.length);
        if (!hasVowel(stem) || seen.has(stem)) continue;
        seen.add(stem);
        const n = { stem, steps: node.steps + 1, via: [s, ...node.via] };
        next.push(n);
        reached.push(n);
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }

  for (const r of reached) {
    const innermost = r.via[0] ?? ''; // via lists the ending next to the stem first
    const vowelEnding = innermost !== '' && VOWELS.includes(innermost[0]);
    for (const v of nounVariants(r.stem, r.steps >= 1 && vowelEnding, r.steps === 1 && vowelEnding)) add(v, r.steps, r.via, 'noun', r.stem);
    if (r.steps >= 1) for (const bse of verbBases(r.stem, innermost)) add(infinitive(bse), r.steps, r.via, 'verb', r.stem);
  }
  // A word may itself be a verb infinitive (gitmek) or noun: depth 0 is covered by nounVariants(w).
  // Order: fewest suffixes removed; then the kind that fits the removed endings (verb endings -> verbs, otherwise
  // nouns); then the LONGER remaining stem (okul before oku).
  const kindRank = (c: TurkishCandidate) => {
    const verbal = c.via.some((v) => STRONG_VERBAL.has(v));
    return (c.kind === 'verb') === verbal ? 0 : 1;
  };
  return [...found.values()].sort((a, b) => a.steps - b.steps || kindRank(a) - kindRank(b) || b.stem.length - a.stem.length);
}

/** Convenience: first candidate that exists in the dictionary (exists = a lookup function you provide). */
export function firstKnownLemma(surface: string, exists: (lemma: string) => boolean): TurkishCandidate | null {
  for (const c of turkishCandidates(surface)) if (exists(c.lemma)) return c;
  return null;
}
