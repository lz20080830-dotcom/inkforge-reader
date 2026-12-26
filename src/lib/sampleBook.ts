import { generateEpub } from './exporters';
import type { BookRecord, ChapterContent } from '../types';

const SAMPLE_CHAPTERS: Array<{ title: string; paragraphs: string[] }> = [
  {
    title: '第一章 青灯古肆',
    paragraphs: [
      '秋雨刚过，青石巷陌间仍弥漫着潮润的苔藓气与旧纸微香。檐角滴落的水珠敲在石阶上，节奏舒缓，像是替这座沉静的小城缓缓翻开新的一页。',
      '巷尾有一间不大的书肆，木匾上的字迹已被岁月磨得温润。推门而入，一盏青灯悬于梁下，暖黄的微光恰好照亮长案上整齐码放的线装卷册，也映出窗外摇曳的疏朗竹影。',
      '店主正在研磨松墨，见有客来，只微笑着抬手示意：“外面风凉，先饮半盏热茶。架上新收了几册旧游记，若合眼缘，尽管取来慢慢翻阅。”',
      '来人谢过，指尖掠过粗糙而柔软的宣纸书脊，仿佛触摸到百年前抄书人留下的呼吸。翻开扉页，蝇头小楷工整有力，眉批处偶见几行朱砂小字，字句灵动，宛如隔世好友的低声交谈。',
      '窗外雨声渐歇，巷子深处传来几声清越的钟响。书肆内只余翻页时的沙沙轻响，时光在此处慢了下来，连人心底最细微的浮躁也被一点点熨平。',
    ],
  },
  {
    title: '第二章 竹影松涛',
    paragraphs: [
      '翌晨云开雾散，远山露出清俊的轮廓。顺着后山蜿蜒的石径拾级而上，两侧修竹掩映，晨光透过竹叶缝隙碎落一地，斑驳的光影随微风轻轻流动。',
      '行至半山凉亭，山风挟着松针清气迎面扑来，极目远眺，江面宛如一条素白绸带，绕过青翠的洲头缓缓向东流去，偶有几叶小舟点缀其间，静谧得如同宋人水墨小品。',
      '随行带着昨夜借来的旧卷，靠在石栏边翻至中篇。书中记述古人在此间结庐读书，清晨听鸟鸣校勘文字，午后烹雪水煮茶论道，暮色四合便点起青灯记下所思所感。',
      '合卷片刻，耳畔松涛阵阵，仿佛跨越百年仍能听见当年琅琅书声。所谓读书之乐，大抵便在于此——既能于方寸纸页间神游万里，又能随时抬眼望见眼前这一片真实的山川烟云。',
    ],
  },
  {
    title: '第三章 墨海新章',
    paragraphs: [
      '归来时已近黄昏，晚霞染红了半边天际，将小巷的粉墙黛瓦映成柔和的暖金色。街角铺子陆续点亮灯笼，炊烟袅袅升起，整座城池渐渐沉浸在安稳温柔的暮色之中。',
      '回到书肆归还旧卷，案头又多了一叠裁切整齐的新纸。店主笑言：“好文字总要找个稳妥的去处。无论刻于木版、印于宣纸，还是收进随身掌中的电子书匣，只要有人愿读，它便始终鲜活。”',
      '说罢取来一方朱砂小印，蘸少许印泥轻轻落在扉页右下角。红印方正，与深墨字迹相映成趣，恰似一盏长明的信号灯，引着每一位喜爱阅读的旅人继续向前。',
      '夜幕低垂，远方星河初显。合上这一册《青灯墨韵录》，愿你在每一次翻页之间，都能遇见澄明、从容与久违的惊喜。',
    ],
  },
];

export async function createSampleBook(): Promise<BookRecord> {
  const now = Date.now();
  const chapters: ChapterContent[] = SAMPLE_CHAPTERS.map((ch, idx) => ({
    index: idx,
    title: ch.title,
    paragraphs: ch.paragraphs,
    wordCount: ch.paragraphs.reduce((acc, p) => acc + p.replace(/\s+/g, '').length, 0),
  }));

  const draft: BookRecord = {
    id: `sample-qingdeng-${now}`,
    title: '青灯墨韵录',
    author: '墨铸示例',
    description:
      '内置典雅中文体验样书（3 章 · 真实 EPUB 3 打包），零网络即可完整体验 foliate-js 翻页排版、四色主题切换、目录检索与书签功能。',
    origin: 'imported-epub',
    chapters,
    totalWords: chapters.reduce((acc, c) => acc + c.wordCount, 0),
    createdAt: now,
    updatedAt: now,
    lastReadAt: now,
    bookmarks: [],
  };

  const epubBlob = await generateEpub(draft);
  return { ...draft, epubBlob };
}
