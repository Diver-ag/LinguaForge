import React from 'react';
import type { FuriganaSegment } from '../core/languagePack';
import { buildFurigana } from '../packs/japanese/kanaUtils';
import { getPinyinSyllableTone, getToneColorClass } from '../core/pinyinUtils';

export interface FuriganaTextProps {
  segments?: FuriganaSegment[];
  text?: string;
  reading?: string;
  furiganaMode?: 'always' | 'hover' | 'never';
  zhToneColors?: boolean;
  className?: string;
  rtClassName?: string;
}

/**
 * Renders text with native <ruby>base<rt>reading</rt></ruby> elements:
 * 1. No inline-flex or inline-grid stacked wrappers; uses native browser ruby layout
 *    so all base characters stay on the exact same baseline as surrounding text.
 * 2. Letter-spacing is forced to 0 on <ruby> and <rt> so inherited spacing never spreads chars apart.
 * 3. Only annotated runs are placed inside <ruby>. Prefix/suffix text stays outside as plain text.
 * 4. Optional `zhToneColors` applies Mandarin tone colors per syllable without affecting Japanese.
 */
export const FuriganaText: React.FC<FuriganaTextProps> = ({
  segments: propSegments,
  text = '',
  reading,
  furiganaMode = 'always',
  zhToneColors = false,
  className = '',
  rtClassName = '',
}) => {
  const segments: FuriganaSegment[] =
    propSegments && propSegments.length > 0
      ? propSegments
      : text && reading
      ? buildFurigana(text, reading) || [{ text }]
      : [{ text: text || '' }];

  if (furiganaMode === 'never') {
    if (zhToneColors && segments.some((s) => Boolean(s.ruby))) {
      return (
        <span className={className}>
          {segments.map((seg, idx) => {
            if (!seg.ruby) return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            const toneClass = getToneColorClass(getPinyinSyllableTone(seg.ruby));
            return (
              <span key={idx} className={toneClass}>
                {seg.text}
              </span>
            );
          })}
        </span>
      );
    }
    return <span className={className}>{text || segments.map((s) => s.text).join('')}</span>;
  }

  const rtVisibilityClass =
    furiganaMode === 'hover'
      ? 'opacity-0 group-hover:opacity-100 group-hover/token:opacity-100 transition-opacity'
      : 'opacity-100';

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (!seg.ruby) {
          return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
        }

        const toneClass = zhToneColors ? getToneColorClass(getPinyinSyllableTone(seg.ruby)) : '';

        return (
          <ruby key={idx} className={toneClass || undefined} style={{ letterSpacing: 0 }}>
            {seg.text}
            <rt
              className={`${rtVisibilityClass} ${toneClass || rtClassName}`}
              style={{ letterSpacing: 0 }}
            >
              {seg.ruby}
            </rt>
          </ruby>
        );
      })}
    </span>
  );
};
