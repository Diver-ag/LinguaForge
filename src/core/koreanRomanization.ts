/**
 * Revised Romanization of Korean (South Korea's official system), word level.
 * Pure function, no dependencies. Handles the standard sound changes:
 * liaison (한국어 -> hangugeo), final-consonant neutralisation (학교 -> hakgyo),
 * nasalisation (갑니다 -> gamnida), liquid rules (신라 -> silla, 종로 -> jongno),
 * silent ㅎ (좋아요 -> joayo), aspiration with ㅎ (좋다 -> jota),
 * palatalisation before 이 (같이 -> gachi).
 * Like the official system, it does NOT write tensification (먹다 -> meokda).
 * Characters that are not Hangul syllables pass through unchanged.
 * Sound changes are only applied inside a run of Hangul syllables (never across spaces).
 */

interface Syl { i: number; m: number; f: number } // initial, medial, final indices of a Hangul syllable block

const INITIAL = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const MEDIAL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];

// Initial indices: 0 ㄱ 1 ㄲ 2 ㄴ 3 ㄷ 4 ㄸ 5 ㄹ 6 ㅁ 7 ㅂ 8 ㅃ 9 ㅅ 10 ㅆ 11 ㅇ 12 ㅈ 13 ㅉ 14 ㅊ 15 ㅋ 16 ㅌ 17 ㅍ 18 ㅎ
// Final indices: 0 none 1 ㄱ 2 ㄲ 3 ㄳ 4 ㄴ 5 ㄵ 6 ㄶ 7 ㄷ 8 ㄹ 9 ㄺ 10 ㄻ 11 ㄼ 12 ㄽ 13 ㄾ 14 ㄿ 15 ㅀ 16 ㅁ 17 ㅂ 18 ㅄ 19 ㅅ 20 ㅆ 21 ㅇ 22 ㅈ 23 ㅊ 24 ㅋ 25 ㅌ 26 ㅍ 27 ㅎ

// Single final -> initial it becomes when a vowel-initial syllable follows (liaison). 27 (ㅎ) is silent.
const FINAL_TO_INITIAL: Record<number, number> = { 1: 0, 2: 1, 4: 2, 7: 3, 8: 5, 16: 6, 17: 7, 19: 9, 20: 10, 22: 12, 23: 14, 24: 15, 25: 16, 26: 17 };
// Double finals: [consonant that stays, initial that moves on (-1 = silent ㅎ)]
const DOUBLE_FINAL: Record<number, [number, number]> = {
  3: [1, 9], 5: [4, 12], 6: [4, -1], 9: [8, 0], 10: [8, 6], 11: [8, 7], 12: [8, 9], 13: [8, 16], 14: [8, 17], 15: [8, -1], 18: [17, 9],
};
// Final -> its sound in front of a consonant / at the end of a word (1 ㄱ, 4 ㄴ, 7 ㄷ, 8 ㄹ, 16 ㅁ, 17 ㅂ, 21 ㅇ)
const NEUTRAL: Record<number, number> = {
  1: 1, 2: 1, 3: 1, 4: 4, 5: 4, 6: 4, 7: 7, 8: 8, 9: 1, 10: 16, 11: 8, 12: 8, 13: 8, 14: 17, 15: 8,
  16: 16, 17: 17, 18: 17, 19: 7, 20: 7, 21: 21, 22: 7, 23: 7, 24: 1, 25: 7, 26: 17, 27: 7,
};
const FINAL_ROMAN: Record<number, string> = { 0: '', 1: 'k', 4: 'n', 7: 't', 8: 'l', 16: 'm', 17: 'p', 21: 'ng' };

const ASPIRATE: Record<number, number> = { 0: 15, 3: 16, 12: 14 }; // ㄱ->ㅋ, ㄷ->ㅌ, ㅈ->ㅊ after ㅎ

function romanizeRun(run: Syl[]): string {
  const s = run.map((x) => ({ ...x }));
  for (let k = 0; k < s.length - 1; k++) {
    const a = s[k];
    const b = s[k + 1];
    if (a.f === 0) continue;

    if (b.i === 11) {
      // Next syllable starts with silent ㅇ: the final moves over (liaison).
      if (a.f === 21) continue; // ㅇ (ng) stays: 강아지 -> gangaji
      const isI = b.m === 20; // the syllable 이
      if (a.f === 27) { a.f = 0; continue; } // ㅎ is silent: 좋아요 -> joayo
      if (DOUBLE_FINAL[a.f]) {
        const [stay, move] = DOUBLE_FINAL[a.f];
        a.f = stay;
        if (move >= 0) b.i = move;
        continue;
      }
      if (isI && a.f === 7) { b.i = 12; a.f = 0; continue; }  // 굳이 -> guji
      if (isI && a.f === 25) { b.i = 14; a.f = 0; continue; } // 같이 -> gachi
      const target = FINAL_TO_INITIAL[a.f];
      if (target !== undefined) { b.i = target; a.f = 0; }
      continue;
    }

    // Next syllable starts with a consonant.
    if (a.f === 27 || a.f === 6 || a.f === 15) {
      // ㅎ-final (also ㄶ, ㅀ) before ㄱ/ㄷ/ㅈ gives an aspirated sound: 좋다 -> jota, 많다 -> manta
      const asp = ASPIRATE[b.i];
      if (asp !== undefined) {
        b.i = asp;
        a.f = a.f === 6 ? 4 : a.f === 15 ? 8 : 0;
        continue;
      }
    }
    if (b.i === 18 && a.f === 7) { b.i = 14; a.f = 0; continue; } // ㄷ + ㅎ -> ㅊ (닫히다 -> dachida)

    let rep = NEUTRAL[a.f];
    if (b.i === 2 || b.i === 6) {
      // nasalisation: ㄱ/ㄷ/ㅂ before ㄴ/ㅁ
      if (rep === 1) rep = 21;
      else if (rep === 7) rep = 4;
      else if (rep === 17) rep = 16;
      else if (rep === 8 && b.i === 2) b.i = 5; // 설날 -> seollal
    } else if (b.i === 5) {
      if (rep === 16 || rep === 21) b.i = 2;                // 심리 -> simni, 종로 -> jongno
      else if (rep === 1) { b.i = 2; rep = 21; }            // 독립 -> dongnip
      else if (rep === 17) { b.i = 2; rep = 16; }           // 섭리 -> seomni
      else if (rep === 7) { b.i = 2; rep = 4; }             // 몇 리 -> myeonni
      else if (rep === 4) rep = 8;                          // 신라 -> silla
    }
    a.f = rep;
  }

  let out = '';
  let prevFinal = 0;
  for (const x of s) {
    let ini = INITIAL[x.i];
    if (x.i === 5 && prevFinal === 8) ini = 'l'; // ㄹㄹ -> ll
    const fin = x.f === 0 ? '' : FINAL_ROMAN[NEUTRAL[x.f]] ?? '';
    out += ini + MEDIAL[x.m] + fin;
    prevFinal = x.f === 0 ? 0 : NEUTRAL[x.f];
  }
  return out;
}

/** Romanize any text; Hangul syllable runs are converted, everything else is kept as it is. */
export function romanizeKorean(text: string): string {
  let out = '';
  let run: Syl[] = [];
  const flush = () => { if (run.length) { out += romanizeRun(run); run = []; } };
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    if (c >= 0xac00 && c <= 0xd7a3) {
      const idx = c - 0xac00;
      run.push({ i: Math.floor(idx / 588), m: Math.floor((idx % 588) / 28), f: idx % 28 });
    } else {
      flush();
      out += ch;
    }
  }
  flush();
  return out;
}
