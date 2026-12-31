import { useEffect, useState } from 'react';
import type { BookRecord } from '../types';

const PALETTES = [
  { bg: 'from-[#283954] via-[#1f2d42] to-[#141e2e]', accent: '#d9c5a0' }, // 黛蓝
  { bg: 'from-[#2d3633] via-[#212926] to-[#151b19]', accent: '#c9c2ad' }, // 松烟墨
  { bg: 'from-[#4a372a] via-[#37281e] to-[#231912]', accent: '#dec59c' }, // 赭石棕
  { bg: 'from-[#4a2b2c] via-[#361e20] to-[#211213]', accent: '#e0c3ae' }, // 绛朱暗红
  { bg: 'from-[#2d3e47] via-[#223037] to-[#162025]', accent: '#c8d2ce' }, // 冷灰青
];

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

interface BookCoverProps {
  book: Pick<BookRecord, 'title' | 'author' | 'coverDataUrl'>;
  className?: string;
  hideBrandMark?: boolean;
  compact?: boolean;
}

export function BookCover({ book, className = '', hideBrandMark = false, compact = false }: BookCoverProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [book.coverDataUrl]);

  if (book.coverDataUrl && !imgFailed) {
    return (
      <div
        className={`relative overflow-hidden rounded-[6px] rounded-l-[3px] bg-brand shadow-book transition-transform duration-300 group-hover:-translate-y-0.5 ${className}`}
      >
        <img
          src={book.coverDataUrl}
          alt={book.title}
          className="h-full w-full object-cover"
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
        {/* 左侧精装书脊凹槽高光与阴影 */}
        <div className="pointer-events-none absolute inset-y-0 left-0 w-3 bg-gradient-to-r from-black/40 via-white/15 to-transparent" />
        <div className="pointer-events-none absolute inset-y-0 left-[9px] w-px bg-black/25" />
        {/* 右侧书页微切口 */}
        <div className="pointer-events-none absolute inset-y-0 right-0 w-[2px] bg-gradient-to-l from-[#f5efe2]/45 to-transparent" />
      </div>
    );
  }

  const palette = PALETTES[hashString(book.title) % PALETTES.length];
  const shortTitle = book.title.slice(0, 14);
  const sealChar = book.title.trim().slice(0, 1) || '墨';

  if (compact) {
    return (
      <div
        className={`relative flex items-center justify-center overflow-hidden rounded-[5px] rounded-l-[2px] bg-gradient-to-br ${palette.bg} px-1.5 py-1 text-center text-[#f6f1e6] shadow-book select-none ${className}`}
      >
        <div className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/45 to-transparent" />
        <span className="relative z-10 line-clamp-2 pl-0.5 font-serif text-[10px] font-bold leading-tight tracking-tight">
          {book.title.slice(0, 6)}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`relative flex flex-col justify-between overflow-hidden rounded-[6px] rounded-l-[3px] bg-gradient-to-br ${palette.bg} p-3 text-[#f6f1e6] shadow-book select-none transition-transform duration-300 group-hover:-translate-y-0.5 ${className}`}
    >
      {/* 精装书脊凹槽压线 */}
      <div className="pointer-events-none absolute inset-y-0 left-0 w-3.5 bg-gradient-to-r from-black/45 via-black/15 to-transparent" />
      <div className="pointer-events-none absolute inset-y-0 left-[10px] w-px bg-white/15" />
      <div className="pointer-events-none absolute inset-y-0 left-[11px] w-px bg-black/30" />

      {/* 顶角斜射柔光 */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_80%_10%,rgba(255,255,255,0.12),transparent_55%)]" />

      {/* 右侧微米色书页切口 */}
      <div className="pointer-events-none absolute inset-y-[1px] right-0 w-[2px] bg-gradient-to-l from-[#f5efe2]/55 to-transparent" />

      {/* 纤细装帧内框 */}
      <div
        className="pointer-events-none absolute inset-2.5 left-4 rounded-[2px] border"
        style={{ borderColor: `${palette.accent}33` }}
      />

      {/* 左上朱砂印记 */}
      <div className="relative z-10 flex items-center justify-between pl-2 pt-1">
        <span className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-[3px] bg-seal font-serif text-[10px] font-bold text-[#faf7f1] shadow-sm ring-1 ring-white/15">
          {sealChar}
        </span>
        {!hideBrandMark && (
          <span
            className="text-[9px] tracking-[0.22em] opacity-65"
            style={{ color: palette.accent }}
          >
            墨铸
          </span>
        )}
      </div>

      {/* 居中书名与分隔线 */}
      <div className="relative z-10 my-auto pl-2 pr-0.5 text-center">
        <div className="font-serif text-[13px] font-bold leading-snug tracking-wide line-clamp-3 sm:text-[14px]">
          {shortTitle}
        </div>
        <div className="mx-auto mt-2 flex items-center justify-center gap-1.5">
          <span className="h-px w-3 opacity-45" style={{ backgroundColor: palette.accent }} />
          <span className="h-1 w-1 rotate-45 bg-seal" />
          <span className="h-px w-3 opacity-45" style={{ backgroundColor: palette.accent }} />
        </div>
      </div>

      {/* 底部作者 */}
      <div
        className="relative z-10 truncate pb-1 pl-2 text-center text-[10px] tracking-wider opacity-85"
        style={{ color: palette.accent }}
      >
        {book.author || '佚名'}
      </div>
    </div>
  );
}
