export type ZhPinyinMode = 'marks' | 'numbers' | 'off';

export interface ParsedPinyinSyllable {
  /** Lowercase canonical base using 'ü' (not 'v'/'u:') */
  base: string;
  /** Tone 1-4, or 5 for neutral tone */
  tone: 1 | 2 | 3 | 4 | 5;
  /** Original raw text if unparseable as pinyin */
  raw?: string;
}

const TONE_MARK_DECODE: Record<string, { plain: string; tone: 1 | 2 | 3 | 4 }> = {
  ā: { plain: 'a', tone: 1 },
  á: { plain: 'a', tone: 2 },
  ǎ: { plain: 'a', tone: 3 },
  à: { plain: 'a', tone: 4 },
  ē: { plain: 'e', tone: 1 },
  é: { plain: 'e', tone: 2 },
  ě: { plain: 'e', tone: 3 },
  è: { plain: 'e', tone: 4 },
  ī: { plain: 'i', tone: 1 },
  í: { plain: 'i', tone: 2 },
  ǐ: { plain: 'i', tone: 3 },
  ì: { plain: 'i', tone: 4 },
  ō: { plain: 'o', tone: 1 },
  ó: { plain: 'o', tone: 2 },
  ǒ: { plain: 'o', tone: 3 },
  ò: { plain: 'o', tone: 4 },
  ū: { plain: 'u', tone: 1 },
  ú: { plain: 'u', tone: 2 },
  ǔ: { plain: 'u', tone: 3 },
  ù: { plain: 'u', tone: 4 },
  ǖ: { plain: 'ü', tone: 1 },
  ǘ: { plain: 'ü', tone: 2 },
  ǚ: { plain: 'ü', tone: 3 },
  ǜ: { plain: 'ü', tone: 4 },
  Ā: { plain: 'a', tone: 1 },
  Á: { plain: 'a', tone: 2 },
  Ǎ: { plain: 'a', tone: 3 },
  À: { plain: 'a', tone: 4 },
  Ē: { plain: 'e', tone: 1 },
  É: { plain: 'e', tone: 2 },
  Ě: { plain: 'e', tone: 3 },
  È: { plain: 'e', tone: 4 },
  Ī: { plain: 'i', tone: 1 },
  Í: { plain: 'i', tone: 2 },
  Ǐ: { plain: 'i', tone: 3 },
  Ì: { plain: 'i', tone: 4 },
  Ō: { plain: 'o', tone: 1 },
  Ó: { plain: 'o', tone: 2 },
  Ǒ: { plain: 'o', tone: 3 },
  Ò: { plain: 'o', tone: 4 },
  Ū: { plain: 'u', tone: 1 },
  Ú: { plain: 'u', tone: 2 },
  Ǔ: { plain: 'u', tone: 3 },
  Ù: { plain: 'u', tone: 4 },
  Ǖ: { plain: 'ü', tone: 1 },
  Ǘ: { plain: 'ü', tone: 2 },
  Ǚ: { plain: 'ü', tone: 3 },
  Ǜ: { plain: 'ü', tone: 4 },
  ń: { plain: 'n', tone: 2 },
  ň: { plain: 'n', tone: 3 },
  ǹ: { plain: 'n', tone: 4 },
  Ń: { plain: 'n', tone: 2 },
  Ň: { plain: 'n', tone: 3 },
  Ǹ: { plain: 'n', tone: 4 },
  ḿ: { plain: 'm', tone: 2 },
  Ḿ: { plain: 'm', tone: 2 },
};

const TONE_MARK_ENCODE: Record<string, [string, string, string, string]> = {
  a: ['ā', 'á', 'ǎ', 'à'],
  e: ['ē', 'é', 'ě', 'è'],
  i: ['ī', 'í', 'ǐ', 'ì'],
  o: ['ō', 'ó', 'ǒ', 'ò'],
  u: ['ū', 'ú', 'ǔ', 'ù'],
  ü: ['ǖ', 'ǘ', 'ǚ', 'ǜ'],
  n: ['n', 'ń', 'ň', 'ǹ'],
  m: ['m', 'ḿ', 'm', 'm'],
};

/** Complete set of valid tone-less Mandarin pinyin syllables (using 'v' for 'ü'). */
const VALID_PINYIN_SYLLABLES = new Set<string>([
  'a', 'ai', 'an', 'ang', 'ao',
  'ba', 'bai', 'ban', 'bang', 'bao', 'bei', 'ben', 'beng', 'bi', 'bian', 'biao', 'bie', 'bin', 'bing', 'bo', 'bu',
  'ca', 'cai', 'can', 'cang', 'cao', 'ce', 'cen', 'ceng', 'cha', 'chai', 'chan', 'chang', 'chao', 'che', 'chen', 'cheng', 'chi', 'chong', 'chou', 'chu', 'chua', 'chuai', 'chuan', 'chuang', 'chui', 'chun', 'chuo', 'ci', 'cong', 'cou', 'cu', 'cuan', 'cui', 'cun', 'cuo',
  'da', 'dai', 'dan', 'dang', 'dao', 'de', 'dei', 'den', 'deng', 'di', 'dia', 'dian', 'diao', 'die', 'ding', 'diu', 'dong', 'dou', 'du', 'duan', 'dui', 'dun', 'duo',
  'e', 'ei', 'en', 'eng', 'er',
  'fa', 'fan', 'fang', 'fei', 'fen', 'feng', 'fiao', 'fo', 'fou', 'fu',
  'ga', 'gai', 'gan', 'gang', 'gao', 'ge', 'gei', 'gen', 'geng', 'gong', 'gou', 'gu', 'gua', 'guai', 'guan', 'guang', 'gui', 'gun', 'guo',
  'ha', 'hai', 'han', 'hang', 'hao', 'he', 'hei', 'hen', 'heng', 'hm', 'hng', 'hong', 'hou', 'hu', 'hua', 'huai', 'huan', 'huang', 'hui', 'hun', 'huo',
  'ji', 'jia', 'jian', 'jiang', 'jiao', 'jie', 'jin', 'jing', 'jiong', 'jiu', 'ju', 'juan', 'jue', 'jun',
  'ka', 'kai', 'kan', 'kang', 'kao', 'ke', 'kei', 'ken', 'keng', 'kong', 'kou', 'ku', 'kua', 'kuai', 'kuan', 'kuang', 'kui', 'kun', 'kuo',
  'la', 'lai', 'lan', 'lang', 'lao', 'le', 'lei', 'leng', 'li', 'lia', 'lian', 'liang', 'liao', 'lie', 'lin', 'ling', 'liu', 'lo', 'long', 'lou', 'lu', 'luan', 'lun', 'luo', 'lv', 'lve',
  'm', 'ma', 'mai', 'man', 'mang', 'mao', 'me', 'mei', 'men', 'meng', 'mi', 'mian', 'miao', 'mie', 'min', 'ming', 'miu', 'mo', 'mou', 'mu',
  'n', 'na', 'nai', 'nan', 'nang', 'nao', 'ne', 'nei', 'nen', 'neng', 'ng', 'ni', 'nian', 'niang', 'niao', 'nie', 'nin', 'ning', 'niu', 'nong', 'nou', 'nu', 'nuan', 'nun', 'nuo', 'nv', 'nve',
  'o', 'ou',
  'pa', 'pai', 'pan', 'pang', 'pao', 'pei', 'pen', 'peng', 'pi', 'pian', 'piao', 'pie', 'pin', 'ping', 'po', 'pou', 'pu',
  'qi', 'qia', 'qian', 'qiang', 'qiao', 'qie', 'qin', 'qing', 'qiong', 'qiu', 'qu', 'quan', 'que', 'qun',
  'ran', 'rang', 'rao', 're', 'ren', 'reng', 'ri', 'rong', 'rou', 'ru', 'rua', 'ruan', 'rui', 'run', 'ruo',
  'sa', 'sai', 'san', 'sang', 'sao', 'se', 'sen', 'seng', 'sha', 'shai', 'shan', 'shang', 'shao', 'she', 'shei', 'shen', 'sheng', 'shi', 'shou', 'shu', 'shua', 'shuai', 'shuan', 'shuang', 'shui', 'shun', 'shuo', 'si', 'song', 'sou', 'su', 'suan', 'sui', 'sun', 'suo',
  'ta', 'tai', 'tan', 'tang', 'tao', 'te', 'tei', 'teng', 'ti', 'tian', 'tiao', 'tie', 'ting', 'tong', 'tou', 'tu', 'tuan', 'tui', 'tun', 'tuo',
  'wa', 'wai', 'wan', 'wang', 'wei', 'wen', 'weng', 'wo', 'wu',
  'xi', 'xia', 'xian', 'xiang', 'xiao', 'xie', 'xin', 'xing', 'xiong', 'xiu', 'xu', 'xuan', 'xue', 'xun',
  'ya', 'yan', 'yang', 'yao', 'ye', 'yi', 'yin', 'ying', 'yo', 'yong', 'you', 'yu', 'yuan', 'yue', 'yun',
  'za', 'zai', 'zan', 'zang', 'zao', 'ze', 'zei', 'zen', 'zeng', 'zha', 'zhai', 'zhan', 'zhang', 'zhao', 'zhe', 'zhei', 'zhen', 'zheng', 'zhi', 'zhong', 'zhou', 'zhu', 'zhua', 'zhuai', 'zhuan', 'zhuang', 'zhui', 'zhun', 'zhuo', 'zi', 'zong', 'zou', 'zu', 'zuan', 'zui', 'zun', 'zuo',
]);

function stripToAsciiCompare(token: string): string {
  let out = '';
  for (const ch of token.normalize('NFC')) {
    const mapped = TONE_MARK_DECODE[ch];
    if (mapped) {
      out += mapped.plain === 'ü' ? 'v' : mapped.plain;
    } else if (ch === 'ü' || ch === 'Ü' || ch === 'v' || ch === 'V') {
      out += 'v';
    } else {
      out += ch.toLowerCase();
    }
  }
  return out.replace(/u:/g, 'v');
}

/**
 * Splits a concatenated pinyin token (no spaces) into individual syllable strings
 * using DP preferring valid Mandarin syllables and minimal syllable count.
 */
function splitConcatenatedPinyinToken(token: string): string[] {
  const clean = token.trim();
  if (!clean) return [];

  // First split explicitly on tone digits if present (e.g. "zhong1wen2" -> ["zhong1", "wen2"])
  if (/[1-5]/.test(clean)) {
    const parts = clean.match(/[a-zA-ZüÜāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜńňǹḿ:]+[0-5]?/g);
    if (parts && parts.length > 1) {
      return parts.flatMap((p) => {
        if (/[0-5]$/.test(p)) {
          // Check if prefix before digit still holds unmarked syllables (e.g. "pengyou3")
          const body = p.slice(0, -1);
          const digit = p.slice(-1);
          const sub = splitUnnumberedChunk(body);
          if (sub.length > 1) {
            sub[sub.length - 1] = `${sub[sub.length - 1]}${digit}`;
            return sub;
          }
          return [p];
        }
        return splitUnnumberedChunk(p);
      });
    }
  }

  return splitUnnumberedChunk(clean);
}

function splitUnnumberedChunk(chunk: string): string[] {
  // Handle common erhua suffix attached directly to a syllable (e.g. "diǎnr" -> "diǎn" + "r")
  const chars = Array.from(chunk.normalize('NFC'));
  const n = chars.length;
  if (n <= 1) return [chunk];

  const asciiChars = chars.map((ch) => {
    const mapped = TONE_MARK_DECODE[ch];
    if (mapped) return mapped.plain === 'ü' ? 'v' : mapped.plain;
    if (ch === 'ü' || ch === 'Ü' || ch === 'v' || ch === 'V') return 'v';
    return ch.toLowerCase();
  });

  // Quick check: already 1 valid syllable
  const wholeAscii = asciiChars.join('').replace(/u:/g, 'v');
  if (VALID_PINYIN_SYLLABLES.has(wholeAscii)) {
    return [chunk];
  }

  // DP: dp[i] = best split of chars[0..i), minimizing syllable count and preferring longer syllables
  const dp: Array<{ count: number; parts: string[] } | null> = new Array(n + 1).fill(null);
  dp[0] = { count: 0, parts: [] };

  for (let i = 0; i < n; i++) {
    if (!dp[i]) continue;
    for (let j = Math.min(n, i + 6); j > i; j--) {
      const sliceRaw = chars.slice(i, j).join('');
      const sliceAscii = asciiChars.slice(i, j).join('').replace(/u:/g, 'v');
      // Also allow trailing 'r' (erhua) only at the end if base is valid
      const isValid = VALID_PINYIN_SYLLABLES.has(sliceAscii);
      if (!isValid) continue;

      const candCount = dp[i]!.count + 1;
      const existing = dp[j];
      if (!existing || candCount < existing.count) {
        dp[j] = { count: candCount, parts: [...dp[i]!.parts, sliceRaw] };
      }
    }
  }

  if (dp[n]) {
    return dp[n]!.parts;
  }

  // Check erhua: valid split of chars[0..n-1] + trailing 'r'
  if (asciiChars[n - 1] === 'r' && n >= 2 && dp[n - 1]) {
    const parts = dp[n - 1]!.parts.slice();
    parts[parts.length - 1] = `${parts[parts.length - 1]}r`;
    return parts;
  }

  return [chunk];
}

/**
 * Parses a single Mandarin pinyin syllable (either tone-marked or tone-numbered)
 * into a canonical `{ base, tone }` using `ü` consistently.
 */
export function parsePinyinSyllable(rawSyllable: string): ParsedPinyinSyllable {
  let clean = rawSyllable.normalize('NFC').trim();
  if (!clean) return { base: '', tone: 5, raw: rawSyllable };

  let tone: 1 | 2 | 3 | 4 | 5 = 5;

  // Extract trailing tone digit (1-5 or 0)
  const digitMatch = clean.match(/([0-5])$/);
  if (digitMatch) {
    const d = Number(digitMatch[1]);
    tone = d >= 1 && d <= 4 ? (d as 1 | 2 | 3 | 4) : 5;
    clean = clean.slice(0, -1);
  }

  // Convert u: / U: -> ü
  clean = clean.replace(/[uU]:/g, 'ü');

  let base = '';
  for (const ch of clean) {
    const decoded = TONE_MARK_DECODE[ch];
    if (decoded) {
      base += decoded.plain;
      if (tone === 5) {
        tone = decoded.tone;
      }
    } else if (ch === 'ü' || ch === 'Ü' || ch === 'v' || ch === 'V') {
      base += 'ü';
    } else {
      base += ch.toLowerCase();
    }
  }

  // Check if the base looks like valid pinyin (or erhua like dianr)
  const compare = stripToAsciiCompare(base);
  const withoutErhua = compare.endsWith('r') && compare.length > 2 ? compare.slice(0, -1) : compare;
  if (!VALID_PINYIN_SYLLABLES.has(compare) && !VALID_PINYIN_SYLLABLES.has(withoutErhua)) {
    return { base, tone, raw: rawSyllable.trim() };
  }

  return { base, tone };
}

/**
 * Parses an entire Mandarin pinyin reading string into space-normalized syllables.
 */
export function parsePinyinSyllables(reading: string): ParsedPinyinSyllable[] {
  if (!reading || !reading.trim()) return [];
  const rawChunks = reading
    .normalize('NFC')
    .trim()
    .split(/[\s'’·]+/)
    .filter(Boolean);

  const tokens = rawChunks.flatMap(splitConcatenatedPinyinToken);
  return tokens.map(parsePinyinSyllable).filter((s) => Boolean(s.base || s.raw));
}

/**
 * Formats a parsed syllable as tone marks (`zhōng`) or tone numbers (`zhong1`).
 * Always uses `ü` cleanly when the syllable has umlaut (`nǚ` <-> `nü3`).
 */
export function formatPinyinSyllable(
  syl: ParsedPinyinSyllable,
  mode: 'marks' | 'numbers'
): string {
  if (syl.raw) return syl.raw;
  if (!syl.base) return '';

  if (mode === 'numbers') {
    return syl.tone >= 1 && syl.tone <= 4 ? `${syl.base}${syl.tone}` : syl.base;
  }

  if (syl.tone === 5) {
    return syl.base;
  }

  const chars = Array.from(syl.base);
  // Standard Mandarin tone-mark placement rule:
  // 1. 'a' or 'e' always takes the tone mark
  // 2. In 'ou', 'o' takes the tone mark
  // 3. Otherwise the last vowel ('a', 'e', 'i', 'o', 'u', 'ü') takes the tone mark
  // 4. Fallback for syllabic nasal 'ń'/'ň'/'ǹ'/'ḿ'
  let targetIdx = chars.findIndex((c) => c === 'a' || c === 'e');
  if (targetIdx === -1) {
    const ouIdx = syl.base.indexOf('ou');
    if (ouIdx !== -1) {
      targetIdx = ouIdx;
    }
  }
  if (targetIdx === -1) {
    for (let i = chars.length - 1; i >= 0; i--) {
      if ('aeiouü'.includes(chars[i])) {
        targetIdx = i;
        break;
      }
    }
  }
  if (targetIdx === -1) {
    targetIdx = chars.findIndex((c) => c === 'n' || c === 'm');
  }

  if (targetIdx !== -1) {
    const table = TONE_MARK_ENCODE[chars[targetIdx]];
    if (table) {
      chars[targetIdx] = table[syl.tone - 1];
    }
  }
  return chars.join('');
}

/**
 * Formats a full Mandarin reading string according to the active pinyin mode,
 * with consistent space separation between syllables (`zhōng wén` / `zhong1 wen2`).
 */
export function formatPinyinReading(reading: string, mode: ZhPinyinMode): string {
  if (mode === 'off' || !reading || !reading.trim()) return '';
  const syllables = parsePinyinSyllables(reading);
  if (syllables.length === 0) return '';
  const fmtMode = mode === 'numbers' ? 'numbers' : 'marks';
  return syllables.map((s) => formatPinyinSyllable(s, fmtMode)).join(' ');
}

/**
 * Returns the Mandarin tone (1-4, or 5 for neutral) of a single pinyin syllable.
 */
export function getPinyinSyllableTone(syllable: string): 1 | 2 | 3 | 4 | 5 {
  if (!syllable || !syllable.trim()) return 5;
  return parsePinyinSyllable(syllable).tone;
}

/**
 * Standard high-contrast Mandarin tone color classes for light & dark mode.
 */
export function getToneColorClass(tone: 1 | 2 | 3 | 4 | 5): string {
  switch (tone) {
    case 1:
      return 'text-rose-600 dark:text-rose-400';
    case 2:
      return 'text-emerald-600 dark:text-emerald-400';
    case 3:
      return 'text-blue-600 dark:text-blue-400';
    case 4:
      return 'text-purple-600 dark:text-purple-400';
    case 5:
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

/**
 * Deduplicates Mandarin readings case-insensitively and spacing-insensitively
 * (so e.g. "Zhōngwén" and "zhōng wén" or "zhong1 wen2" never appear side by side),
 * normalizing every kept reading to space-separated tone-marked syllables.
 */
export function deduplicateMandarinReadings(readings: string[]): string[] {
  const byKey = new Map<string, string>();
  const order: string[] = [];

  for (const raw of readings) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const syllables = parsePinyinSyllables(trimmed);
    const key =
      syllables.length > 0 && syllables.every((s) => !s.raw)
        ? syllables.map((s) => `${s.base}${s.tone}`).join('|')
        : trimmed.toLowerCase().replace(/\s+/g, '');

    const normalized =
      syllables.length > 0 && syllables.every((s) => !s.raw)
        ? syllables.map((s) => formatPinyinSyllable(s, 'marks')).join(' ')
        : trimmed;

    if (!byKey.has(key)) {
      byKey.set(key, normalized);
      order.push(key);
    }
  }

  return order.map((k) => byKey.get(k)!);
}

/**
 * Separates Mandarin meanings starting with "measure word:" from numbered definitions,
 * normalizing any pinyin inside them to match the active pinyin display mode.
 */
export function splitMandarinMeasureWordMeanings(
  meanings: string[],
  pinyinMode: ZhPinyinMode = 'marks'
): { definitions: string[]; measureWords: string[] } {
  const definitions: string[] = [];
  const measureWords: string[] = [];
  const fmtMode: 'marks' | 'numbers' = pinyinMode === 'numbers' ? 'numbers' : 'marks';

  for (const raw of meanings) {
    const m = String(raw || '').trim();
    if (!m) continue;
    const mwMatch = m.match(/^measure word\s*:\s*(.+)$/i);
    if (mwMatch) {
      let body = mwMatch[1].trim();
      // Normalize CC-CEDICT "Trad|Simp[pin1 yin1]" or "Char[pin1]" or "Char (pīn)"
      body = body.replace(/([^\s,|[\]()]+)\|([^\s,|[\]()]+)/g, '$2');
      body = body.replace(/\[([^\]]+)\]/g, (_all, inner: string) => {
        const formatted = formatPinyinReading(inner, fmtMode);
        return formatted ? ` (${formatted})` : '';
      });
      body = body.replace(/\(([^)]+)\)/g, (all, inner: string) => {
        const syllables = parsePinyinSyllables(inner);
        if (syllables.length > 0 && syllables.every((s) => !s.raw)) {
          return `(${syllables.map((s) => formatPinyinSyllable(s, fmtMode)).join(' ')})`;
        }
        return all;
      });
      body = body.replace(/\s+/g, ' ').trim();
      if (body && !measureWords.includes(body)) {
        measureWords.push(body);
      }
    } else {
      definitions.push(m);
    }
  }

  return { definitions, measureWords };
}

/**
 * Separates Mandarin measure words and long grammar explanations (>80 chars,
 * for Korean & Mandarin) into dedicated popup sections while keeping Japanese
 * and Latin-script languages unchanged.
 */
export function splitMeaningsForDisplay(
  meanings: string[],
  langId: string,
  pinyinMode: ZhPinyinMode = 'marks'
): {
  definitions: string[];
  measureWords: string[];
  grammarExplanations: string[];
} {
  if (langId !== 'zh' && langId !== 'ko') {
    return {
      definitions: meanings,
      measureWords: [],
      grammarExplanations: [],
    };
  }

  const { definitions: afterMw, measureWords } =
    langId === 'zh'
      ? splitMandarinMeasureWordMeanings(meanings, pinyinMode)
      : { definitions: meanings.map((m) => String(m || '').trim()).filter(Boolean), measureWords: [] };

  const definitions: string[] = [];
  const grammarExplanations: string[] = [];
  for (const m of afterMw) {
    if (m.length > 80) {
      grammarExplanations.push(m);
    } else {
      definitions.push(m);
    }
  }

  return { definitions, measureWords, grammarExplanations };
}

