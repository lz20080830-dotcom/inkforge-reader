import JSZip from 'jszip';
import { getComicImagesByKeys } from './storage';
import type { BookRecord, ExportFormat } from '../types';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function makeFallbackCoverSvg(book: BookRecord): string {
  const safeTitle = escapeXml(book.title.slice(0, 14));
  const safeAuthor = escapeXml((book.author || '佚名').slice(0, 18));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 840" width="600" height="840">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#222630"/>
      <stop offset="100%" stop-color="#14171d"/>
    </linearGradient>
  </defs>
  <rect width="600" height="840" fill="url(#bg)"/>
  <rect x="44" y="44" width="512" height="752" fill="none" stroke="#c8b798" stroke-opacity="0.45" stroke-width="2"/>
  <rect x="58" y="58" width="484" height="724" fill="none" stroke="#c8b798" stroke-opacity="0.2" stroke-width="1"/>
  <rect x="260" y="130" width="80" height="80" rx="10" fill="#b84233"/>
  <text x="300" y="183" text-anchor="middle" fill="#faf7f2" font-size="44" font-family="serif" font-weight="bold">墨</text>
  <text x="300" y="360" text-anchor="middle" fill="#f5f0e6" font-size="48" font-family="serif" font-weight="bold">${safeTitle}</text>
  <line x1="210" y1="415" x2="390" y2="415" stroke="#b84233" stroke-width="3"/>
  <text x="300" y="472" text-anchor="middle" fill="#c8b798" font-size="26" font-family="sans-serif">${safeAuthor} 著</text>
  <text x="300" y="715" text-anchor="middle" fill="#8f96a3" font-size="20" font-family="sans-serif">墨铸阅读 InkForge Reader 排版制作</text>
</svg>`;
}

function parseDataUrl(dataUrl: string): { mime: string; ext: string; base64: string } | null {
  const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!m) return null;
  const mime = m[1];
  const extMap: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
  };
  return { mime, ext: extMap[mime] || 'jpg', base64: m[2] };
}

function comicExtFromMime(mime?: string, name?: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('avif')) return 'avif';
  if (m.includes('bmp')) return 'bmp';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  const extMatch = (name || '').match(/\.([a-z0-9]+)$/i);
  if (extMatch) return extMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : extMatch[1].toLowerCase();
  return 'jpg';
}

function sanitizeZipSegment(raw: string): string {
  return raw.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 60) || 'chapter';
}

function collectAllComicKeys(book: BookRecord): string[] {
  const keys: string[] = [];
  for (const ch of book.chapters) {
    for (const img of ch.images || []) {
      if (img.key) keys.push(img.key);
    }
  }
  return keys;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

export async function generateCbz(book: BookRecord): Promise<Blob> {
  const zip = new JSZip();
  const keys = collectAllComicKeys(book);
  const blobMap = await getComicImagesByKeys(keys);
  const multiChapter = book.chapters.length > 1;
  let totalPages = 0;

  book.chapters.forEach((ch, chIdx) => {
    const folder = multiChapter
      ? `${String(chIdx + 1).padStart(3, '0')}_${sanitizeZipSegment(ch.title)}/`
      : '';
    (ch.images || []).forEach((img, imgIdx) => {
      const blob = blobMap.get(img.key);
      if (!blob) return;
      const ext = comicExtFromMime(img.mime || blob.type, img.name);
      const fname = `${String(imgIdx + 1).padStart(3, '0')}.${ext}`;
      zip.file(`${folder}${fname}`, blob, { compression: 'STORE' });
      totalPages++;
    });
  });

  zip.file(
    'ComicInfo.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo>
  <Title>${escapeXml(book.title)}</Title>
  <Series>${escapeXml(book.title)}</Series>
  <Writer>${escapeXml(book.author || '佚名')}</Writer>
  <Summary>${escapeXml(book.description || '')}</Summary>
  <PageCount>${totalPages}</PageCount>
  <LanguageISO>zh</LanguageISO>
  <Notes>Packed by InkForge Reader</Notes>
</ComicInfo>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.comicbook+zip',
    compression: 'STORE',
  });
}

export async function generateComicEpub(book: BookRecord): Promise<Blob> {
  const zip = new JSZip();
  const keys = collectAllComicKeys(book);
  const blobMap = await getComicImagesByKeys(keys);
  const bookUuid = `urn:uuid:${book.id.replace(/[^a-zA-Z0-9-]/g, '-')}`;
  const modifiedIso = new Date(book.updatedAt || Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');

  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );
  zip.file(
    'OEBPS/styles.css',
    `body { margin: 0; padding: 0; background: #14161a; color: #f2f2f2; text-align: center; }
.comic-img { display: block; width: 100%; max-width: 100%; height: auto; margin: 0 auto; }
h1.ch-title { font-size: 1.1em; padding: 0.8em; margin: 0; }`
  );

  let coverFileName = 'cover.svg';
  let coverMime = 'image/svg+xml';
  const parsedCover = book.coverDataUrl ? parseDataUrl(book.coverDataUrl) : null;
  if (parsedCover) {
    coverFileName = `cover.${parsedCover.ext}`;
    coverMime = parsedCover.mime;
    zip.file(`OEBPS/${coverFileName}`, parsedCover.base64, { base64: true, compression: 'STORE' });
  } else {
    zip.file(`OEBPS/${coverFileName}`, makeFallbackCoverSvg(book));
  }
  zip.file(
    'OEBPS/cover.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="UTF-8"/><title>封面</title><link rel="stylesheet" href="styles.css"/></head>
<body><img class="comic-img" src="${coverFileName}" alt="${escapeXml(book.title)}"/></body>
</html>`
  );

  const manifestItems: string[] = [
    `<item id="styles" href="styles.css" media-type="text/css"/>`,
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="cover-image" href="${coverFileName}" media-type="${coverMime}" properties="cover-image"/>`,
    `<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
  ];
  const spineItems: string[] = [`<itemref idref="cover"/>`];
  const navLis: string[] = [];
  const ncxPoints: string[] = [];

  for (let chIdx = 0; chIdx < book.chapters.length; chIdx++) {
    const ch = book.chapters[chIdx];
    const fileId = `ch-${String(chIdx + 1).padStart(4, '0')}`;
    const fileName = `${fileId}.xhtml`;
    const imgTags: string[] = [];
    const imgs = ch.images || [];
    for (let i = 0; i < imgs.length; i++) {
      const ref = imgs[i];
      const blob = blobMap.get(ref.key);
      if (!blob) continue;
      const mime = ref.mime || blob.type || 'image/jpeg';
      const ext = comicExtFromMime(mime, ref.name);
      const imgId = `img-${String(chIdx + 1).padStart(4, '0')}-${String(i + 1).padStart(4, '0')}`;
      const imgPath = `images/${imgId}.${ext}`;
      zip.file(`OEBPS/${imgPath}`, blob, { compression: 'STORE' });
      manifestItems.push(`<item id="${imgId}" href="${imgPath}" media-type="${mime}"/>`);
      imgTags.push(`<img class="comic-img" src="${imgPath}" alt="p${i + 1}"/>`);
    }
    zip.file(
      `OEBPS/${fileName}`,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="UTF-8"/><title>${escapeXml(ch.title)}</title><link rel="stylesheet" href="styles.css"/></head>
<body><h1 class="ch-title">${escapeXml(ch.title)}</h1>${imgTags.join('\n')}</body>
</html>`
    );
    manifestItems.push(`<item id="${fileId}" href="${fileName}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${fileId}"/>`);
    navLis.push(`<li><a href="${fileName}">${escapeXml(ch.title)}</a></li>`);
    ncxPoints.push(
      `<navPoint id="np-${chIdx + 1}" playOrder="${chIdx + 1}"><navLabel><text>${escapeXml(ch.title)}</text></navLabel><content src="${fileName}"/></navPoint>`
    );
  }

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="UTF-8"/><title>目录</title></head>
<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>${navLis.join('')}</ol></nav></body>
</html>`
  );
  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(bookUuid)}"/><meta name="dtb:depth" content="1"/></head>
  <docTitle><text>${escapeXml(book.title)}</text></docTitle>
  <navMap>${ncxPoints.join('')}</navMap>
</ncx>`
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(bookUuid)}</dc:identifier>
    <dc:title>${escapeXml(book.title)}</dc:title>
    <dc:creator>${escapeXml(book.author || '佚名')}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:publisher>墨铸阅读 InkForge Reader</dc:publisher>
    <meta property="dcterms:modified">${modifiedIso}</meta>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>${manifestItems.join('\n    ')}</manifest>
  <spine toc="ncx">${spineItems.join('\n    ')}</spine>
</package>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });
}

export async function generateComicHtml(book: BookRecord): Promise<Blob> {
  const keys = collectAllComicKeys(book);
  const blobMap = await getComicImagesByKeys(keys);
  const nav = book.chapters
    .map((ch, i) => `<li><a href="#ch-${i + 1}">${escapeHtml(ch.title)}</a></li>`)
    .join('\n');

  const sections: string[] = [];
  for (let i = 0; i < book.chapters.length; i++) {
    const ch = book.chapters[i];
    const imgsHtml: string[] = [];
    for (const ref of ch.images || []) {
      const blob = blobMap.get(ref.key);
      if (!blob) continue;
      const durl = await blobToDataUrl(blob);
      imgsHtml.push(`<img src="${durl}" alt="${escapeHtml(ch.title)}" loading="lazy" />`);
    }
    sections.push(`<section id="ch-${i + 1}" class="chapter"><h2>${escapeHtml(ch.title)}</h2>${imgsHtml.join('')}</section>`);
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(book.title)} - 墨铸阅读离线漫画</title>
<style>
  :root { --bg:#14161a; --panel:#1d2129; --text:#eceef2; --muted:#8f96a3; --line:#2c323d; --accent:#d66d5e; }
  [data-theme="paper"] { --bg:#f7f3eb; --panel:#efe9dd; --text:#1e2229; --muted:#68707d; --line:#ddd5c6; --accent:#b84233; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font-family:system-ui,sans-serif; display:flex; min-height:100vh; }
  aside { width:260px; background:var(--panel); border-right:1px solid var(--line); height:100vh; position:sticky; top:0; overflow:auto; padding:18px 14px; }
  aside h1 { font-size:17px; margin:0 0 6px; }
  aside .meta { font-size:12px; color:var(--muted); margin-bottom:14px; }
  aside ul { list-style:none; padding:0; margin:0; }
  aside li a { display:block; padding:6px 8px; border-radius:6px; color:var(--text); text-decoration:none; font-size:13px; }
  aside li a:hover { background:rgba(214,109,94,0.12); color:var(--accent); }
  main { flex:1; max-width:900px; margin:0 auto; padding:16px 0 64px; }
  .toolbar { position:sticky; top:10px; display:flex; justify-content:flex-end; padding:0 12px; margin-bottom:12px; }
  .toolbar button { background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:6px 12px; cursor:pointer; font-size:12px; }
  .chapter { margin-bottom:36px; }
  .chapter h2 { font-size:16px; padding:8px 16px; margin:0 0 8px; color:var(--muted); }
  .chapter img { display:block; width:100%; height:auto; margin:0; }
  @media (max-width:820px) { body { flex-direction:column; } aside { width:100%; height:auto; position:static; max-height:200px; border-right:none; border-bottom:1px solid var(--line); } }
</style>
</head>
<body>
<aside>
  <h1>${escapeHtml(book.title)}</h1>
  <div class="meta">${escapeHtml(book.author || '佚名')} · ${book.chapters.length} 话</div>
  <ul>${nav}</ul>
</aside>
<main>
  <div class="toolbar"><button onclick="toggleTheme()">切换背景</button></div>
  ${sections.join('\n')}
</main>
<script>function toggleTheme(){ document.body.dataset.theme = document.body.dataset.theme === 'paper' ? '' : 'paper'; }</script>
</body>
</html>`;
  return new Blob([html], { type: 'text/html;charset=utf-8' });
}

export async function generateEpub(book: BookRecord): Promise<Blob> {
  if (book.kind === 'comic') {
    return generateComicEpub(book);
  }
  const zip = new JSZip();
  const bookUuid = `urn:uuid:${book.id.replace(/[^a-zA-Z0-9-]/g, '-')}`;
  const modifiedIso = new Date(book.updatedAt || Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');

  // 1. EPUB 规范要求 mimetype 必须为 zip 的第一个条目且采用 STORE 无压缩方式
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  // 2. META-INF/container.xml
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  // 3. 统一样式表
  zip.file(
    'OEBPS/styles.css',
    `@charset "UTF-8";
body {
  font-family: "Noto Serif SC", "Songti SC", "STSong", Georgia, serif;
  line-height: 1.85;
  margin: 0;
  padding: 0;
  text-align: justify;
  word-break: break-word;
}
h1.chapter-title {
  font-size: 1.45em;
  font-weight: 700;
  margin: 0.6em 0 0.8em;
  padding-bottom: 0.45em;
  border-bottom: 1px solid rgba(128, 128, 128, 0.25);
  line-height: 1.4;
}
p {
  margin: 0.65em 0;
  text-indent: 2em;
}
.cover-page {
  text-align: center;
  padding-top: 2em;
}
.cover-page img {
  max-width: 90%;
  max-height: 80vh;
  border-radius: 6px;
}
.intro-meta {
  font-size: 0.92em;
  opacity: 0.78;
  margin: 0.4em 0;
  text-indent: 0;
}
nav ol {
  padding-left: 1.2em;
}
nav li {
  margin: 0.45em 0;
}
`
  );

  // 4. 封面资源
  let coverFileName = 'cover.svg';
  let coverMime = 'image/svg+xml';
  const parsedCover = book.coverDataUrl ? parseDataUrl(book.coverDataUrl) : null;
  if (parsedCover) {
    coverFileName = `cover.${parsedCover.ext}`;
    coverMime = parsedCover.mime;
    zip.file(`OEBPS/${coverFileName}`, parsedCover.base64, { base64: true });
  } else {
    zip.file(`OEBPS/${coverFileName}`, makeFallbackCoverSvg(book));
  }

  zip.file(
    'OEBPS/cover.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>封面</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body class="cover-page">
  <div><img src="${coverFileName}" alt="${escapeXml(book.title)}"/></div>
  <h1>${escapeXml(book.title)}</h1>
  <p class="intro-meta">作者：${escapeXml(book.author || '佚名')}</p>
  ${book.description ? `<p class="intro-meta">${escapeXml(book.description)}</p>` : ''}
</body>
</html>`
  );

  // 5. 章节 XHTML
  const manifestItems: string[] = [
    `<item id="styles" href="styles.css" media-type="text/css"/>`,
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="cover-image" href="${coverFileName}" media-type="${coverMime}" properties="cover-image"/>`,
    `<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
  ];
  const spineItems: string[] = [`<itemref idref="cover"/>`];
  const navLis: string[] = [];
  const ncxPoints: string[] = [];

  book.chapters.forEach((chapter, idx) => {
    const fileId = `ch-${String(idx + 1).padStart(4, '0')}`;
    const fileName = `${fileId}.xhtml`;
    const bodyHtml = chapter.paragraphs.map((p) => `<p>${escapeXml(p)}</p>`).join('\n');

    zip.file(
      `OEBPS/${fileName}`,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(chapter.title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <h1 class="chapter-title">${escapeXml(chapter.title)}</h1>
  ${bodyHtml}
</body>
</html>`
    );

    manifestItems.push(`<item id="${fileId}" href="${fileName}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${fileId}"/>`);
    navLis.push(`<li><a href="${fileName}">${escapeXml(chapter.title)}</a></li>`);
    ncxPoints.push(
      `<navPoint id="np-${idx + 1}" playOrder="${idx + 1}">
        <navLabel><text>${escapeXml(chapter.title)}</text></navLabel>
        <content src="${fileName}"/>
      </navPoint>`
    );
  });

  // 6. nav.xhtml (EPUB 3)
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>目录</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
      ${navLis.join('\n      ')}
    </ol>
  </nav>
  <nav epub:type="landmarks" hidden="hidden">
    <ol>
      <li><a epub:type="cover" href="cover.xhtml">封面</a></li>
      ${book.chapters.length > 0 ? '<li><a epub:type="bodymatter" href="ch-0001.xhtml">正文</a></li>' : ''}
    </ol>
  </nav>
</body>
</html>`
  );

  // 7. toc.ncx (兼容旧版阅读器)
  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookUuid)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(book.title)}</text></docTitle>
  <navMap>
    ${ncxPoints.join('\n    ')}
  </navMap>
</ncx>`
  );

  // 8. content.opf
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(bookUuid)}</dc:identifier>
    <dc:title>${escapeXml(book.title)}</dc:title>
    <dc:creator>${escapeXml(book.author || '佚名')}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:publisher>墨铸阅读 InkForge Reader</dc:publisher>
    ${book.description ? `<dc:description>${escapeXml(book.description)}</dc:description>` : ''}
    <meta property="dcterms:modified">${modifiedIso}</meta>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join('\n    ')}
  </spine>
</package>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

export function generateTxt(book: BookRecord): Blob {
  const header = [
    `《${book.title}》`,
    `作者：${book.author || '佚名'}`,
    book.sourceUrl ? `来源：${book.sourceUrl}` : '',
    book.description ? `简介：${book.description}` : '',
    `章节数：${book.chapters.length}  总字数：${book.totalWords.toLocaleString()}`,
    `排版导出：墨铸阅读 InkForge Reader`,
    '========================================',
    '',
  ]
    .filter(Boolean)
    .join('\r\n');

  const body = book.chapters
    .map((ch) => `${ch.title}\r\n\r\n${ch.paragraphs.map((p) => `　　${p}`).join('\r\n\r\n')}`)
    .join('\r\n\r\n----------------------------------------\r\n\r\n');

  return new Blob([`${header}\r\n${body}\r\n`], { type: 'text/plain;charset=utf-8' });
}

export function generateMarkdown(book: BookRecord): Blob {
  const frontmatter = [
    '---',
    `title: "${book.title.replace(/"/g, '\\"')}"`,
    `author: "${(book.author || '佚名').replace(/"/g, '\\"')}"`,
    `chapters: ${book.chapters.length}`,
    `words: ${book.totalWords}`,
    book.sourceUrl ? `source: "${book.sourceUrl}"` : '',
    'generator: "InkForge Reader"',
    '---',
    '',
  ]
    .filter(Boolean)
    .join('\n');

  const toc = book.chapters.map((ch, idx) => `- [${ch.title}](#ch-${idx + 1})`).join('\n');
  const sections = book.chapters
    .map((ch, idx) => `<a id="ch-${idx + 1}"></a>\n\n## ${ch.title}\n\n${ch.paragraphs.join('\n\n')}`)
    .join('\n\n---\n\n');

  const md = `${frontmatter}# ${book.title}\n\n> 作者：${book.author || '佚名'}${book.description ? `\n>\n> ${book.description}` : ''}\n\n## 目录\n\n${toc}\n\n---\n\n${sections}\n`;
  return new Blob([md], { type: 'text/markdown;charset=utf-8' });
}

export function generateHtml(book: BookRecord): Blob {
  const nav = book.chapters
    .map((ch, i) => `<li><a href="#ch-${i + 1}">${escapeHtml(ch.title)}</a></li>`)
    .join('\n');
  const content = book.chapters
    .map(
      (ch, i) =>
        `<article id="ch-${i + 1}" class="chapter"><h2>${escapeHtml(ch.title)}</h2>${ch.paragraphs
          .map((p) => `<p>${escapeHtml(p)}</p>`)
          .join('\n')}</article>`
    )
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(book.title)} - 墨铸阅读离线版</title>
<style>
  :root { --bg:#faf7f2; --panel:#f3eee5; --text:#1e2229; --muted:#68707d; --line:#e4ddd0; --accent:#b84233; --size:18px; }
  [data-theme="night"] { --bg:#16191f; --panel:#1d2129; --text:#d6dbe4; --muted:#8c96a6; --line:#2c323d; --accent:#d66d5e; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font-family:"Noto Serif SC","Songti SC",serif; line-height:1.9; display:flex; min-height:100vh; }
  aside { width:280px; background:var(--panel); border-right:1px solid var(--line); height:100vh; position:sticky; top:0; overflow:auto; padding:20px 16px; }
  aside h1 { font-size:18px; margin:0 0 6px; }
  aside .meta { font-size:13px; color:var(--muted); margin-bottom:16px; font-family:system-ui,sans-serif; }
  aside ul { list-style:none; padding:0; margin:0; }
  aside li a { display:block; padding:6px 8px; border-radius:6px; color:var(--text); text-decoration:none; font-size:14px; font-family:system-ui,sans-serif; }
  aside li a:hover { background:rgba(184,66,51,0.1); color:var(--accent); }
  main { flex:1; max-width:800px; margin:0 auto; padding:32px 24px 80px; font-size:var(--size); }
  .toolbar { position:sticky; top:12px; display:flex; gap:8px; justify-content:flex-end; margin-bottom:18px; }
  .toolbar button { background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:6px 12px; cursor:pointer; font-family:system-ui,sans-serif; font-size:13px; }
  .chapter { margin-bottom:56px; }
  .chapter h2 { font-size:1.45em; border-bottom:1px solid var(--line); padding-bottom:10px; margin-bottom:20px; }
  .chapter p { text-indent:2em; margin:0.75em 0; text-align:justify; }
  @media (max-width:820px) { body { flex-direction:column; } aside { width:100%; height:auto; position:static; max-height:240px; border-right:none; border-bottom:1px solid var(--line); } }
</style>
</head>
<body>
<aside>
  <h1>${escapeHtml(book.title)}</h1>
  <div class="meta">${escapeHtml(book.author || '佚名')} · ${book.chapters.length} 章</div>
  <ul>${nav}</ul>
</aside>
<main>
  <div class="toolbar">
    <button onclick="resize(-1)">A-</button>
    <button onclick="resize(1)">A+</button>
    <button onclick="toggleTheme()">日夜切换</button>
  </div>
  ${content}
</main>
<script>
  let size = 18;
  function resize(d){ size = Math.max(14, Math.min(28, size + d)); document.documentElement.style.setProperty('--size', size + 'px'); }
  function toggleTheme(){ document.body.dataset.theme = document.body.dataset.theme === 'night' ? '' : 'night'; }
</script>
</body>
</html>`;

  return new Blob([html], { type: 'text/html;charset=utf-8' });
}

export async function exportBookBlob(book: BookRecord, format: ExportFormat): Promise<{ blob: Blob; filename: string }> {
  const safeBase = book.title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'inkforge-book';
  switch (format) {
    case 'cbz':
      return { blob: await generateCbz(book), filename: `${safeBase}.cbz` };
    case 'epub':
      return { blob: book.epubBlob || (await generateEpub(book)), filename: `${safeBase}.epub` };
    case 'txt':
      return { blob: generateTxt(book), filename: `${safeBase}.txt` };
    case 'md':
      return { blob: generateMarkdown(book), filename: `${safeBase}.md` };
    case 'html':
      return {
        blob: book.kind === 'comic' ? await generateComicHtml(book) : generateHtml(book),
        filename: `${safeBase}.html`,
      };
  }
}
