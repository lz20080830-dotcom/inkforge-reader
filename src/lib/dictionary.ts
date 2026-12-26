import { load as cheerioLoad } from 'cheerio';
import { fetchHtml } from './fetcher';

export interface DictionarySource {
  id: string;
  name: string;
  urlTemplate: string;
  desc: string;
  selectors: string[];
}

export interface DictionaryLookupResult {
  source: DictionarySource;
  query: string;
  url: string;
  summary: string;
  error?: string;
}

// 精选自《替换净化规则.7z / 字典大全1.0.json》的 6 个常用中文词典与百科源
export const DICTIONARY_SOURCES: DictionarySource[] = [
  {
    id: 'zdic',
    name: '汉典',
    urlTemplate: 'https://www.zdic.net/hans/{{key}}',
    desc: '权威汉字拼音、部首与古汉语释义',
    selectors: ['.content.definitions', '.nr-box .content', '.definitions', '.tab-page'],
  },
  {
    id: 'baidu-hanyu',
    name: '百度汉语',
    urlTemplate: 'https://dict.baidu.com/s?wd={{key}}',
    desc: '现代汉语字词、成语与近反义词',
    selectors: ['#basicmean-wrapper .tab-content', '#term-header', '.en-content', '.tab-content'],
  },
  {
    id: 'youdao',
    name: '有道词典',
    urlTemplate: 'https://www.youdao.com/m/result?word={{key}}&lang=en',
    desc: '中英双语翻译与音标释义',
    selectors: ['.trans-container ul', '.ec .word-exp', '.basic .word-exp', 'main'],
  },
  {
    id: 'bing',
    name: '必应词典',
    urlTemplate: 'https://cn.bing.com/dict/search?q={{key}}&qs=ds&form=CM',
    desc: '英汉双解与实用例句',
    selectors: ['.qdef ul', '.se_li', '.lf_area .qdef'],
  },
  {
    id: 'baidu-baike',
    name: '百度百科',
    urlTemplate: 'https://baike.baidu.com/item/{{key}}',
    desc: '人物、典故与专有名词解释',
    selectors: ['meta[name="description"]', '.lemma-summary', '[class*="lemmaSummary"]'],
  },
  {
    id: 'moegirl',
    name: '萌娘百科',
    urlTemplate: 'https://mzh.moegirl.org.cn/{{key}}',
    desc: 'ACGN 与轻小说/动漫设定百科',
    selectors: ['#mw-content-text .mw-parser-output > p', 'meta[name="description"]'],
  },
];

export function buildDictionaryUrl(sourceId: string, word: string): string {
  const src = DICTIONARY_SOURCES.find((s) => s.id === sourceId) || DICTIONARY_SOURCES[0];
  return src.urlTemplate.replace(/\{\{\s*key\s*\}\}/g, encodeURIComponent(word.trim()));
}

export async function lookupDictionary(word: string, sourceId = 'zdic'): Promise<DictionaryLookupResult> {
  const query = word.trim();
  const source = DICTIONARY_SOURCES.find((s) => s.id === sourceId) || DICTIONARY_SOURCES[0];
  const url = buildDictionaryUrl(source.id, query);
  if (!query) {
    return { source, query, url, summary: '', error: '请输入要查询的字词' };
  }

  try {
    const res = await fetchHtml(url, { timeoutMs: 10000, retries: 1 });
    const $ = cheerioLoad(res.html);
    $('script, style, noscript, nav, header, footer, iframe').remove();

    let extracted = '';
    for (const sel of source.selectors) {
      if (sel.startsWith('meta[')) {
        const content = $(sel).attr('content')?.trim() || '';
        if (content.length >= 10) {
          extracted = content;
          break;
        }
        continue;
      }
      const el = $(sel).first();
      if (el.length > 0) {
        const text = el
          .text()
          .replace(/\s+/g, ' ')
          .replace(/展开全部|收起/g, '')
          .trim();
        if (text.length >= 8) {
          extracted = text.slice(0, 800);
          break;
        }
      }
    }

    if (!extracted) {
      return {
        source,
        query,
        url,
        summary: '',
        error: '页面暂未直接提取到释义摘要，可点击下方按钮在浏览器中打开查看',
      };
    }

    return { source, query, url, summary: extracted };
  } catch (err) {
    return {
      source,
      query,
      url,
      summary: '',
      error: `查询失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
