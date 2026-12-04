import type { LanguagePack } from '../core/languagePack';
import { JapaneseLanguagePack } from './japanese';
import {
  FREQUENCY_LEVEL_SYSTEM,
  HSK_LEVEL_SYSTEM,
  createMultilingualLanguagePack,
} from './multilingualPack';

const GermanLanguagePack = createMultilingualLanguagePack({
  id: 'de',
  name: 'German',
  nativeName: 'Deutsch',
  flagEmoji: '🇩🇪',
  description:
    'German language pack with frequency levels, inflection stemming, and offline starter lexicon.',
  ocrCode: 'deu',
  sttCode: 'de-DE',
  ttsCode: 'de-DE',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: 'Guten Morgen! Wie geht es Ihnen heute?',
  packSizeBytes: 5452595,
  packSizeFormatted: '5.2 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (de) + Inflection Stemmer',
  packSourceLabel: 'FreeDict / Wiktionary DE-EN + Frequency Index',
  assetsManifest: [],
});

const FrenchLanguagePack = createMultilingualLanguagePack({
  id: 'fr',
  name: 'French',
  nativeName: 'Français',
  flagEmoji: '🇫🇷',
  description:
    "French language pack with apostrophe elision splitting (l'arbre), verb lemmatization, and frequency levels.",
  ocrCode: 'fra',
  sttCode: 'fr-FR',
  ttsCode: 'fr-FR',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: "Bonjour ! Comment allez-vous aujourd'hui ?",
  packSizeBytes: 5138022,
  packSizeFormatted: '4.9 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (fr) + Elision Splitter',
  packSourceLabel: 'FreeDict / Wiktionary FR-EN + Frequency Index',
  assetsManifest: [],
});

const ItalianLanguagePack = createMultilingualLanguagePack({
  id: 'it',
  name: 'Italian',
  nativeName: 'Italiano',
  flagEmoji: '🇮🇹',
  description:
    "Italian language pack with elision splitting (dell'acqua), verb conjugation lookup, and frequency levels.",
  ocrCode: 'ita',
  sttCode: 'it-IT',
  ttsCode: 'it-IT',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: 'Buongiorno! Come sta oggi?',
  packSizeBytes: 4718592,
  packSizeFormatted: '4.5 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (it) + Elision Splitter',
  packSourceLabel: 'FreeDict / Wiktionary IT-EN + Frequency Index',
  assetsManifest: [],
});

const PortugueseLanguagePack = createMultilingualLanguagePack({
  id: 'pt',
  name: 'Portuguese',
  nativeName: 'Português',
  flagEmoji: '🇧🇷',
  description:
    'Portuguese language pack (pt-BR) with plural/verb stemming, IPA readings, and frequency levels.',
  ocrCode: 'por',
  sttCode: 'pt-BR',
  ttsCode: 'pt-BR',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: 'Bom dia! Como você está hoje?',
  packSizeBytes: 4823449,
  packSizeFormatted: '4.6 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (pt) + Inflection Stemmer',
  packSourceLabel: 'FreeDict / Wiktionary PT-EN + Frequency Index',
  assetsManifest: [],
});

const TurkishLanguagePack = createMultilingualLanguagePack({
  id: 'tr',
  name: 'Turkish',
  nativeName: 'Türkçe',
  flagEmoji: '🇹🇷',
  description:
    'Turkish language pack with agglutinative vowel-harmony suffix stripping, consonant mutation lookup, and frequency levels.',
  ocrCode: 'tur',
  sttCode: 'tr-TR',
  ttsCode: 'tr-TR',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: 'Günaydın! Bugün nasılsınız?',
  packSizeBytes: 4508876,
  packSizeFormatted: '4.3 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (tr) + Agglutinative Stemmer',
  packSourceLabel: 'FreeDict / Wiktionary TR-EN + Frequency Index',
  assetsManifest: [],
});

const DutchLanguagePack = createMultilingualLanguagePack({
  id: 'nl',
  name: 'Dutch',
  nativeName: 'Nederlands',
  flagEmoji: '🇳🇱',
  description:
    'Dutch language pack with verb/noun inflection lookup and frequency levels.',
  ocrCode: 'nld',
  sttCode: 'nl-NL',
  ttsCode: 'nl-NL',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: 'Goedemorgen! Hoe gaat het vandaag?',
  packSizeBytes: 4613734,
  packSizeFormatted: '4.4 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (nl) + Inflection Stemmer',
  packSourceLabel: 'FreeDict / Wiktionary NL-EN + Frequency Index',
  assetsManifest: [],
});

const KoreanLanguagePack = createMultilingualLanguagePack({
  id: 'ko',
  name: 'Korean',
  nativeName: '한국어',
  flagEmoji: '🇰🇷',
  description:
    'Korean language pack with particle/ending stripping, romanization readings, and frequency levels.',
  ocrCode: 'kor',
  sttCode: 'ko-KR',
  ttsCode: 'ko-KR',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: '안녕하세요. 오늘 날씨가 정말 좋네요.',
  packSizeBytes: 6081740,
  packSizeFormatted: '5.8 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (ko) + Particle & Ending Stemmer',
  packSourceLabel: 'Wiktionary KO-EN + Frequency Index',
  assetsManifest: [],
});

const MandarinLanguagePack = createMultilingualLanguagePack({
  id: 'zh',
  name: 'Mandarin Chinese',
  nativeName: '中文',
  flagEmoji: '🇨🇳',
  description:
    'Mandarin Chinese pack with word segmentation, per-character tone-marked Pinyin ruby annotations, and HSK 1-6 levels.',
  ocrCode: 'chi_sim',
  sttCode: 'zh-CN',
  ttsCode: 'zh-CN',
  levelSystem: HSK_LEVEL_SYSTEM,
  supportsRubyAnnotations: true,
  sampleTestPhrase: '你好，今天的天气非常好。',
  packSizeBytes: 7549747,
  packSizeFormatted: '7.2 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (zh) + pinyin-pro Ruby Engine',
  packSourceLabel: 'CC-CEDICT Starter + HSK 1-6 Index',
  assetsManifest: [],
});

const SpanishLanguagePack = createMultilingualLanguagePack({
  id: 'es',
  name: 'Spanish',
  nativeName: 'Español',
  flagEmoji: '🇪🇸',
  description:
    'Spanish language pack with frequency levels, verb/plural stemming, and offline starter lexicon.',
  ocrCode: 'spa',
  sttCode: 'es-ES',
  ttsCode: 'es-ES',
  levelSystem: FREQUENCY_LEVEL_SYSTEM,
  supportsRubyAnnotations: false,
  sampleTestPhrase: '¡Buenos días! ¿Cómo estás hoy?',
  packSizeBytes: 5033164,
  packSizeFormatted: '4.8 MB',
  packVersion: '1.0.0',
  packTokenizerLabel: 'Intl.Segmenter (es) + Inflection Stemmer',
  packSourceLabel: 'FreeDict / Wiktionary ES-EN + Frequency Index',
  assetsManifest: [],
});

const registry = new Map<string, LanguagePack>();

registry.set(JapaneseLanguagePack.id, JapaneseLanguagePack);
registry.set(GermanLanguagePack.id, GermanLanguagePack);
registry.set(FrenchLanguagePack.id, FrenchLanguagePack);
registry.set(ItalianLanguagePack.id, ItalianLanguagePack);
registry.set(PortugueseLanguagePack.id, PortugueseLanguagePack);
registry.set(TurkishLanguagePack.id, TurkishLanguagePack);
registry.set(DutchLanguagePack.id, DutchLanguagePack);
registry.set(KoreanLanguagePack.id, KoreanLanguagePack);
registry.set(MandarinLanguagePack.id, MandarinLanguagePack);
registry.set(SpanishLanguagePack.id, SpanishLanguagePack);

export function getLanguagePack(id: string): LanguagePack {
  const pack = registry.get(id);
  if (!pack) {
    return JapaneseLanguagePack;
  }
  return pack;
}

export function getAllLanguagePacks(): LanguagePack[] {
  return Array.from(registry.values());
}

export function registerLanguagePack(pack: LanguagePack): void {
  registry.set(pack.id, pack);
}
