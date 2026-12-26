import type { BookRecord, ChapterContent, ReplaceRule } from '../types';

const STORAGE_KEY = 'inkforge.replaceRules.v1';

interface StoredReplaceRulesState {
  rules: ReplaceRule[];
  deletedBuiltinIds: string[];
}

export interface PurifyContext {
  bookTitle?: string;
  sourceUrl?: string;
}

export interface PurifyRuleHit {
  id: string;
  name: string;
  hits: number;
}

export interface PurifyTextResult {
  text: string;
  matchedRules: PurifyRuleHit[];
  removedChars: number;
}

export interface PurifyChapterResult {
  chapter: ChapterContent;
  changed: boolean;
  removedChars: number;
}

export interface PurifyBookResult {
  book: BookRecord;
  changed: boolean;
  removedChars: number;
}

export const DEFAULT_REPLACE_RULES: ReplaceRule[] = [
  // ============ 1. 错乱与乱码（10 条） ============
  {
    id: 'builtin-invisible-chars',
    name: '清除零宽与不可见控制符',
    group: '错乱与乱码',
    pattern: '[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF\\u00AD]+',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: true,
    scopeContent: true,
    builtin: true,
    order: 10,
  },
  {
    id: 'builtin-garbled-pua',
    name: '清除替换乱码与私用区防盗字',
    group: '错乱与乱码',
    pattern: '[\\uFFFD\\uE000-\\uF8FF\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]+',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: true,
    scopeContent: true,
    builtin: true,
    order: 20,
  },
  {
    id: 'builtin-html-entities',
    name: '清除残留 HTML 实体与标签',
    group: '错乱与乱码',
    pattern: '(?:&nbsp;|&emsp;|&ensp;|&thinsp;|&#160;|&#xA0;|&amp;nbsp;|<\\/?(?:p|br|div|span|font|script|style|a)\\b[^>]*>)',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: true,
    scopeContent: true,
    builtin: true,
    order: 30,
  },
  {
    id: 'builtin-garbled-symbol-runs',
    name: '清除异常乱码装饰符号串',
    group: '错乱与乱码',
    pattern: '[★☆■□◆◇●○▲△▼▽※¤§]{2,}|[~`^_|\\\\/#@*+=<>]{4,}',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 40,
  },
  {
    id: 'builtin-biquge-garbled-marks',
    name: '清除异体防盗乱码符（开源精选）',
    group: '错乱与乱码',
    pattern: '[巘戅厺厽][^\\n]{1,36}[巘戅厺厽]|ன|ணิ|இ|⚑',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 45,
  },
  {
    id: 'builtin-empty-brackets',
    name: '清除空括号与空引号（开源精选）',
    group: '错乱与乱码',
    pattern: '(?:《》|【】|［］|「」|（）|\\(\\)|<>|“”|‘’)',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 48,
  },
  {
    id: 'builtin-dup-punct',
    name: '修复异常连续重复标点',
    group: '错乱与乱码',
    pattern: '([，。！？；：、])\\1{2,}',
    replacement: '$1',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 50,
  },
  {
    id: 'builtin-midword-pipes',
    name: '清除汉字间防盗竖线/干扰符（整合包精选）',
    group: '错乱与乱码',
    pattern: '(?<=[\\u4e00-\\u9fa5])[|｜•\\\\/＊*丨](?=[\\u4e00-\\u9fa5])',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 52,
  },
  {
    id: 'builtin-extra-repeat-words',
    name: '精简异常三连及以上重复词组（整合包精选）',
    group: '错乱与乱码',
    pattern: '([\\u4e00-\\u9fa5]{2,5})\\1{2,}',
    replacement: '$1$1',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 54,
  },
  {
    id: 'builtin-null-line',
    name: '清除孤立 null / 空换行标签行',
    group: '错乱与乱码',
    pattern: '^\\s*(?:null|undefined|<br\\s*\\/?>)\\s*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 56,
  },

  // ============ 2. 导航与分页（9 条） ============
  {
    id: 'builtin-nav-bar-lines',
    name: '清除网页导航栏残渣行',
    group: '导航与分页',
    pattern:
      '^[^\\n]{0,20}(?:上一[章页回节]|下一[章页回节]|章节目录|返回目录|保存书签|加入书签|加入书架|投推荐票|直达底部|报错|催更)[^\\n]{0,24}(?:上一[章页回节]|下一[章页回节]|目录|书签|书架|推荐票|首页)[^\\n]{0,16}$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 60,
  },
  {
    id: 'builtin-next-page-prompt',
    name: '清除本章未完/下一页提示',
    group: '导航与分页',
    pattern:
      '(?:本章未完|未完待续|请点击下一页|点击下一页继续阅读|继续阅读下一[页章]|手机用户请浏览|（?本章完）?|【?本章完】?|PS[：:]\\s*求.{0,12}(?:推荐|月票|订阅|打赏|收藏)).*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 70,
  },
  {
    id: 'builtin-section-nav-noise',
    name: '清除分节阅读与改址提示（开源精选）',
    group: '导航与分页',
    pattern:
      '(?:本章尚未结束|分节阅读\\s*\\d+|已改网址[^\\n]{0,20}|教你如何设置阅读页面[^\\n]*|报错章\\.?求书找书[^\\n]*).*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 75,
  },
  {
    id: 'builtin-page-marker-line',
    name: '清除括号内分页标记（第N页）',
    group: '导航与分页',
    pattern:
      '[（(\\[【]\\s*(?:第\\s*\\d+\\s*页|\\d+\\s*[/／]\\s*\\d+|第\\s*\\d+\\s*页\\s*[/／]\\s*共\\s*\\d+\\s*页)\\s*[）)\\]】]',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 80,
  },
  {
    id: 'builtin-xiaozhang-next',
    name: '清除「本小章还未完/小主」分页引导（整合包精选）',
    group: '导航与分页',
    pattern:
      '(?:本小章还未完|小主[，,]这个章节后面还有哦|这章没有结束)[，,。！!]?\\s*(?:请点击下一页继续阅读[，,]?(?:后面更精彩|后面精彩内容)?[！!]?)?',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 82,
  },
  {
    id: 'builtin-next-chapter-hint',
    name: '清除转码/换浏览器提示整行（整合包精选）',
    group: '导航与分页',
    pattern:
      '^[^\\n]*(?:检测到你的浏览器|如果被转码[，,]?请|退出阅读模式即可|请更换浏览器即可|点击下一页继续阅读|请点击下一页继续阅读)[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 84,
  },
  {
    id: 'builtin-bookmark-hint',
    name: '清除括号内书签与感谢支持短句（整合包精选）',
    group: '导航与分页',
    pattern:
      '[（(【\\[]\\s*(?:谢谢支持[，,]?\\s*(?:求支持|谢谢)[。！!]?|加入书签[，,]?方便阅读|书友推荐|点击收藏)\\s*[）)】\\]]',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 86,
  },
  {
    id: 'builtin-star-divider',
    name: '清除异常星号/符号分隔行（整合包精选）',
    group: '导航与分页',
    pattern: '^[※＊*=\\-~—─━]{5,}\\s*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 87,
  },
  {
    id: 'builtin-refresh-retry',
    name: '清除「手打中/请刷新」防盗占位行（整合包精选）',
    group: '导航与分页',
    pattern:
      '^[^\\n]*(?:努力加载中[，,]?请稍后|章节内容正在手打中|请稍等片刻[，,]?内容更新后|刷新页面即可)[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 88,
  },

  // ============ 3. 广告与水印（10 条） ============
  {
    id: 'builtin-site-ad-lines',
    name: '清除小说站首发与推广整行广告',
    group: '广告与水印',
    pattern:
      '^[^\\n]*(?:请记住本书首发域名|天才一秒记住|手机版阅读网址|手机端阅读|无弹窗小说网|最快更新[^\\n]{0,12}最新章节|最新章节请访问|笔趣阁[^\\n]{0,16}(?:域名|网址|手机|无弹窗|首发)|顶点小说[^\\n]{0,12}(?:更新|网址)|八一中文网|免费阅读全文|阅读完整内容请|喜欢本书请收藏|新书推荐[：:])[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 90,
  },
  {
    id: 'builtin-community-site-ads',
    name: '清除社区高频站点与录入组广告（开源精选）',
    group: '广告与水印',
    pattern:
      '^[^\\n]*(?:本书作者[^\\n]{0,16}提醒您|全网首发无弹窗|免费最快更新无防盗|大家记得收藏网址|牢记网址|和书友聊书|乐文小说网|百合小说网|千千小说网|晋江文学城首发|轻之国度录入组|仅供个人学习交流使用|下载后请在24小时内)[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 95,
  },
  {
    id: 'builtin-author-thanks-lines',
    name: '清除作者有话说与打赏感谢行（开源精选）',
    group: '广告与水印',
    pattern:
      '^[^\\n]*(?:感谢(?:灌溉|投出|扔了|在|为)[^\\n]{0,20}(?:营养液|地雷|手榴弹|火箭炮|小天使|打赏)|作者有话要说[：:]?|※※※※※)[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 98,
  },
  {
    id: 'builtin-inline-urls',
    name: '清除正文中夹杂的网址域名',
    group: '广告与水印',
    pattern: '(?:https?:\\/\\/|www\\.|m\\.)[a-z0-9-]+(?:\\.[a-z0-9-]+)+(?:\\/[^\\s，。！？、；："\'）)】]*)?',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 100,
  },
  {
    id: 'builtin-ask-votes',
    name: '清除括号求票/求收藏/打赏提示',
    group: '广告与水印',
    pattern:
      '[（(\\[【][^（）()\\[\\]【】\\n]{0,24}(?:求推荐|求月票|求订阅|求收藏|求打赏|求追读|求书评|点击收藏|新书求|感谢.{0,8}打赏)[^（）()\\[\\]【】\\n]{0,24}[）)\\]】]',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 110,
  },
  {
    id: 'builtin-bracket-site-watermark',
    name: '清除括号网站名水印',
    group: '广告与水印',
    pattern:
      '[（(\\[【]\\s*(?:笔趣阁|起点中文|纵横中文|顶点小说|飘天文学|无弹窗|全本免费|免费阅读|手机看书|wap\\.[\\w.-]+)\\s*[）)\\]】]',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 120,
  },
  {
    id: 'builtin-83-qudushu-ads',
    name: '清除高频镜像站最新地址水印（整合包精选）',
    group: '广告与水印',
    pattern:
      '(?:83中文网最新地址|去读书\\s*www\\.qudushu\\.info|尘.?缘.?文.?学.?网|【(?:笔趣阁|书趣阁|飘天文学|顶点小说)\\s*】)',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 120.5,
  },
  {
    id: 'builtin-author-ps-block',
    name: '清除行首作者求票/作话尾注（整合包精选）',
    group: '广告与水印',
    pattern:
      '^(?:[（【]?\\s*(?:PS\\d?|作者有话说|作者的话|题外话)\\s*[：:]|——(?:题外|作者的)话——)[^\\n]*(?:求(?:推荐|月票|订阅|收藏|追读|打赏|评论)|非常感谢大家|营养液|地雷)[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 121,
  },
  {
    id: 'builtin-app-download-ads',
    name: '清除听书/APP 推广广告整行（整合包精选）',
    group: '广告与水印',
    pattern:
      '^[^\\n]*(?:下载最新.{0,8}APP|阅读APP无广告|全网最快更新无防盗|讲真[，,]最近一直用|推荐下[，,]?.{0,10}追书)[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 121.2,
  },
  {
    id: 'builtin-thanks-end-line',
    name: '清除文末感谢支持套话行（整合包精选）',
    group: '广告与水印',
    pattern: '^[^\\n]*非常感谢大家对我的支持[，,]我会继续努力的[！!]?[^\\n]*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 121.5,
  },

  // ============ 4. 排版与标题（11 条） ============
  {
    id: 'builtin-cn-comma',
    name: '中文半角逗号转全角（, → ，）',
    group: '排版与标题',
    pattern: '(?<=[\\u4e00-\\u9fa5”’）》】]),',
    replacement: '，',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 122,
  },
  {
    id: 'builtin-cn-qmark',
    name: '中文半角问号转全角（? → ？）',
    group: '排版与标题',
    pattern: '(?<=[\\u4e00-\\u9fa5”’）》】])\\?',
    replacement: '？',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 124,
  },
  {
    id: 'builtin-cn-exclaim',
    name: '中文半角感叹号转全角（! → ！）',
    group: '排版与标题',
    pattern: '(?<=[\\u4e00-\\u9fa5”’）》】])!',
    replacement: '！',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 125,
  },
  {
    id: 'builtin-cn-colon',
    name: '中文半角冒号转全角（: → ：）',
    group: '排版与标题',
    pattern: '(?<=[\\u4e00-\\u9fa5”’）》】]):(?=["“\'‘「『\\u4e00-\\u9fa5])',
    replacement: '：',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 126,
  },
  {
    id: 'builtin-ellipsis-norm',
    name: '规范省略号（……）（开源精选）',
    group: '排版与标题',
    pattern: '[…⋯]{2,}|(?<=[\\u4e00-\\u9fa5])\\.{3,}',
    replacement: '……',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 128,
  },
  {
    id: 'builtin-cn-dots-ellipsis',
    name: '连续中圆点规范为省略号（······ → ……）',
    group: '排版与标题',
    pattern: '[·•]{4,}',
    replacement: '……',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 128.3,
  },
  {
    id: 'builtin-dash-norm',
    name: '规范连续短横为破折号（——）（整合包精选）',
    group: '排版与标题',
    pattern: '(?<!\\d)(?:[－–━─]{2,}|-{3,})(?!\\d)',
    replacement: '——',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 128.6,
  },
  {
    id: 'builtin-comma-before-quote',
    name: '【按需】句末引号前逗号改句号（，” → 。”）',
    group: '排版与标题',
    pattern: '(?<=[\\u4e00-\\u9fa5])，(?=[”」』])',
    replacement: '。',
    isEnabled: false,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 128.8,
  },
  {
    id: 'builtin-corner-quotes',
    name: '【按需】直角引号转双引号（「」→“”）',
    group: '排版与标题',
    pattern: '「([^「」\\n]{1,120})」',
    replacement: '“$1”',
    isEnabled: false,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 129,
  },
  {
    id: 'builtin-multi-spaces',
    name: '合并多余连续空格与全角空白',
    group: '排版与标题',
    pattern: '[\\t\\u00A0\\u3000 ]{2,}',
    replacement: ' ',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 130,
  },
  {
    id: 'builtin-title-page-suffix',
    name: '净化章节标题分页与求票后缀',
    group: '排版与标题',
    pattern:
      '\\s*[（(\\[【]\\s*(?:第\\s*\\d+\\s*页|\\d+\\s*[/／]\\s*\\d+|求订阅|求月票|求推荐|求收藏|新|精|补更|加更)\\s*[）)\\]】]\\s*$',
    replacement: '',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: true,
    scopeContent: false,
    builtin: true,
    order: 140,
  },

  // ============ 5. 错字与反义词还原（6 条默认开启 + 7 条按需双向互换） ============
  {
    id: 'builtin-antonym-huai-hao',
    name: '高频反义词：坏→好（坏看/坏似/坏吃等）',
    group: '错字与反义词还原',
    pattern: '坏(看|似|像|吃|喝|玩|听|久|多|些|极了|容易|奇|感|意)',
    replacement: '好$1',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 150,
  },
  {
    id: 'builtin-antonym-cooked-huai',
    name: '高频反义词：烤坏了→烤好了（烹饪搭配）',
    group: '错字与反义词还原',
    pattern: '(烤|做|煮|炖|炒|准备|收拾|整理|安排)坏了',
    replacement: '$1好了',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 152,
  },
  {
    id: 'builtin-antonym-mei-you',
    name: '高频反义词：没些→有些',
    group: '错字与反义词还原',
    pattern: '没些',
    replacement: '有些',
    isEnabled: true,
    isRegex: false,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 155,
  },
  {
    id: 'builtin-antonym-you-mei',
    name: '高频反义词：有没→没有（句末搭配）',
    group: '错字与反义词还原',
    pattern: '有没(?=[。，！？、；”\\s]|$)',
    replacement: '没有',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 156,
  },
  {
    id: 'builtin-antonym-you-shenme',
    name: '高频反义词：而言有什么→没什么',
    group: '错字与反义词还原',
    pattern: '(?<=而言[，,]\\s*|来说[，,]\\s*|不过[，,]\\s*|实在[，,]\\s*)有什么(?=[。！？”]|$)',
    replacement: '没什么',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 157,
  },
  {
    id: 'builtin-antonym-shi-bu',
    name: '高频反义词：是→不（是知道/是用在意/是同/是由）',
    group: '错字与反义词还原',
    pattern:
      '(也|都|却|还|竟|就|能|可能|绝|实在|根本|完全|真|是)是(知道|用在意|用|会太|会|能|敢|想|愿|肯|算|够|太|同|由|过|得|仅|配|行|对|错|懂|怕|信|管|再|要|必|曾|禁|堪|断)',
    replacement: '$1不$2',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 160,
  },
  {
    id: 'builtin-antonym-phrases',
    name: '高频错乱词：缓忙→急忙',
    group: '错字与反义词还原',
    pattern: '缓忙',
    replacement: '急忙',
    isEnabled: true,
    isRegex: false,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 165,
  },
  {
    id: 'builtin-antonym-shenxia',
    name: '高频反义词：在身下→在身上（动作搭配）',
    group: '错字与反义词还原',
    pattern: '(砍|落|披|穿|贴|挂|绑|背|压|打|抽|拍|砸|刺|划|伤|涂|滴|溅|流)在身下',
    replacement: '$1在身上',
    isEnabled: true,
    isRegex: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 166,
  },
  {
    id: 'builtin-antonym-dawenti',
    name: '高频反义词：只是大问题→只是小问题',
    group: '错字与反义词还原',
    pattern: '只是大问题',
    replacement: '只是小问题',
    isEnabled: true,
    isRegex: false,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 167,
  },
  {
    id: 'builtin-swap-hands',
    name: '高频互换：大大的手↔小小的手',
    group: '错字与反义词还原',
    pattern: '大大的手=小小的手',
    replacement: '',
    isEnabled: true,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 170,
  },
  // ---- 按需/单书双向互换规则（默认关闭，可在编辑中填入书名 scope 精准开启） ----
  {
    id: 'builtin-swap-big-small',
    name: '【按需】大小双向互换（大↔小）',
    group: '错字与反义词还原',
    pattern: '大=小',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 180,
  },
  {
    id: 'builtin-swap-good-bad',
    name: '【按需】好坏双向互换（好↔坏）',
    group: '错字与反义词还原',
    pattern: '好=坏',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 182,
  },
  {
    id: 'builtin-swap-up-down',
    name: '【按需】上下双向互换（上↔下）',
    group: '错字与反义词还原',
    pattern: '上=下',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 184,
  },
  {
    id: 'builtin-swap-have-not',
    name: '【按需】有无双向互换（有↔没）',
    group: '错字与反义词还原',
    pattern: '有=没',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 186,
  },
  {
    id: 'builtin-swap-me-him',
    name: '【按需】我他双向互换（我↔他）',
    group: '错字与反义词还原',
    pattern: '我=他',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 188,
  },
  {
    id: 'builtin-swap-this-that',
    name: '【按需】这那双向互换（这↔那）',
    group: '错字与反义词还原',
    pattern: '这=那',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 190,
  },
  {
    id: 'builtin-swap-antonym-pack',
    name: '【按需】反义词全套一键互换包',
    group: '错字与反义词还原',
    pattern: '好=坏\n大=小\n上=下\n有=没\n多=少\n高=低\n长=短\n早=晚\n快=慢\n轻=重\n缓=急',
    replacement: '',
    isEnabled: false,
    isRegex: false,
    isSwap: true,
    scope: '',
    scopeTitle: false,
    scopeContent: true,
    builtin: true,
    order: 195,
  },
];

const regexCache = new Map<string, RegExp | null>();
const swapCache = new Map<string, { map: Map<string, string>; regex: RegExp } | null>();
const listeners = new Set<() => void>();
let cachedRules: ReplaceRule[] | null = null;
let cachedDeletedBuiltins: Set<string> = new Set();
let rulesVersionCounter = 1;

function emitRulesChange(): void {
  rulesVersionCounter++;
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
}

export function subscribeReplaceRulesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getReplaceRulesSignature(): string {
  loadState();
  return `${rulesVersionCounter}`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseSwapPairs(pattern: string): Map<string, string> {
  const map = new Map<string, string>();
  const entries = pattern
    .split(/[\r\n,;，；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const parts = entry.split(/\s*(?:<->|↔|⇄|=)\s*/);
    if (parts.length !== 2) continue;
    const [a, b] = parts;
    if (!a || !b || a === b) continue;
    map.set(a, b);
    map.set(b, a);
  }
  return map;
}

function compileSwapMatcher(pattern: string): { map: Map<string, string>; regex: RegExp } | null {
  if (!pattern) return null;
  if (swapCache.has(pattern)) {
    return swapCache.get(pattern) ?? null;
  }
  const map = parseSwapPairs(pattern);
  if (map.size === 0) {
    swapCache.set(pattern, null);
    return null;
  }
  const keys = Array.from(map.keys()).sort((a, b) => b.length - a.length);
  const compiled = {
    map,
    regex: new RegExp(keys.map(escapeRegExp).join('|'), 'g'),
  };
  if (swapCache.size > 200) swapCache.clear();
  swapCache.set(pattern, compiled);
  return compiled;
}

function normalizeJavaRegexSource(pattern: string): { src: string; flags: string } {
  let src = pattern;
  const flagSet = new Set<string>(['g']);
  // 兼容 Java / Legado 内联标志前缀 (?m) (?i) (?s) (?ims) 以及 (?-i) 等
  while (true) {
    const prefixMatch = src.match(/^\(\?([imsu]+)(?:-[imsu]+)?\)/i);
    if (prefixMatch) {
      for (const ch of prefixMatch[1].toLowerCase()) {
        if (ch === 'i' || ch === 'm' || ch === 's' || ch === 'u') flagSet.add(ch);
      }
      src = src.slice(prefixMatch[0].length);
      continue;
    }
    const negMatch = src.match(/^\(\?-[imsu]+\)/i);
    if (negMatch) {
      src = src.slice(negMatch[0].length);
      continue;
    }
    break;
  }
  // 移除正则体内残留的不支持内联开关 (?-x)
  src = src.replace(/\(\?-[imsu]+\)/gi, '');
  // 将 Java 水平空白 \h 转为 JS 兼容集合
  src = src.replace(/\\h/g, '[ \\t\\u00A0\\u3000]');
  if (src.includes('^') || src.includes('$')) {
    flagSet.add('m');
  }
  return { src, flags: Array.from(flagSet).join('') };
}

export function compileReplaceRegex(pattern: string, isRegex: boolean): RegExp | null {
  if (!pattern) return null;
  const cacheKey = `${isRegex ? 'R' : 'T'}:${pattern}`;
  if (regexCache.has(cacheKey)) {
    return regexCache.get(cacheKey) ?? null;
  }
  let compiled: RegExp | null = null;
  try {
    if (!isRegex) {
      compiled = new RegExp(escapeRegExp(pattern), 'g');
    } else {
      const { src, flags } = normalizeJavaRegexSource(pattern);
      compiled = new RegExp(src, flags);
    }
  } catch {
    compiled = null;
  }
  if (regexCache.size > 600) {
    regexCache.clear();
  }
  regexCache.set(cacheKey, compiled);
  return compiled;
}

export function validateReplacePattern(pattern: string, isRegex: boolean, isSwap = false): string | null {
  if (!pattern || !pattern.trim()) return '匹配内容不能为空';
  if (isSwap) {
    const map = parseSwapPairs(pattern);
    if (map.size === 0) return '双向互换需至少填写一对有效词组（如：大=小 或 好↔坏）';
    return null;
  }
  if (!isRegex) return null;
  const { src, flags } = normalizeJavaRegexSource(pattern);
  try {
    new RegExp(src, flags);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : '正则表达式语法错误';
  }
}

function loadState(): { rules: ReplaceRule[]; deletedBuiltinIds: Set<string> } {
  if (cachedRules) {
    return { rules: cachedRules, deletedBuiltinIds: cachedDeletedBuiltins };
  }
  let storedRules: ReplaceRule[] = [];
  let deletedIds: string[] = [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredReplaceRulesState> | ReplaceRule[];
      if (Array.isArray(parsed)) {
        storedRules = parsed;
      } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.rules)) storedRules = parsed.rules;
        if (Array.isArray(parsed.deletedBuiltinIds)) deletedIds = parsed.deletedBuiltinIds;
      }
    }
  } catch {
    storedRules = [];
    deletedIds = [];
  }

  const deletedSet = new Set(deletedIds);
  const storedById = new Map<string, ReplaceRule>();
  for (const r of storedRules) {
    if (r && typeof r.id === 'string' && typeof r.pattern === 'string') {
      storedById.set(r.id, r);
    }
  }

  const merged: ReplaceRule[] = [];
  const seenIds = new Set<string>();

  for (const def of DEFAULT_REPLACE_RULES) {
    if (deletedSet.has(def.id)) continue;
    const override = storedById.get(def.id);
    if (override) {
      merged.push({ ...def, ...override, builtin: true, isSwap: override.isSwap ?? def.isSwap });
    } else {
      merged.push({ ...def });
    }
    seenIds.add(def.id);
  }

  for (const r of storedRules) {
    if (!r || typeof r.id !== 'string' || seenIds.has(r.id)) continue;
    if (typeof r.pattern !== 'string' || !r.pattern) continue;
    merged.push({
      id: r.id,
      name: r.name || '未命名净化规则',
      group: r.group || '自定义',
      pattern: r.pattern,
      replacement: typeof r.replacement === 'string' ? r.replacement : '',
      isEnabled: r.isEnabled !== false,
      isRegex: Boolean(r.isRegex),
      isSwap: Boolean(r.isSwap),
      scope: typeof r.scope === 'string' ? r.scope : '',
      excludeScope: typeof r.excludeScope === 'string' ? r.excludeScope : undefined,
      scopeTitle: Boolean(r.scopeTitle),
      scopeContent: r.scopeContent !== false,
      builtin: false,
      order: typeof r.order === 'number' ? r.order : 1000,
    });
    seenIds.add(r.id);
  }

  merged.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000));
  cachedRules = merged;
  cachedDeletedBuiltins = deletedSet;
  return { rules: cachedRules, deletedBuiltinIds: cachedDeletedBuiltins };
}

function persistState(rules: ReplaceRule[], deletedBuiltins: Set<string>): void {
  cachedRules = rules.slice();
  cachedDeletedBuiltins = new Set(deletedBuiltins);
  try {
    const payload: StoredReplaceRulesState = {
      rules: cachedRules,
      deletedBuiltinIds: Array.from(cachedDeletedBuiltins),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 忽略存储空间配额异常
  }
  emitRulesChange();
}

export function loadReplaceRules(): ReplaceRule[] {
  return loadState().rules.slice();
}

export function saveReplaceRules(rules: ReplaceRule[]): void {
  const { deletedBuiltinIds } = loadState();
  persistState(rules, deletedBuiltinIds);
}

export function upsertReplaceRule(rule: ReplaceRule): void {
  const { rules, deletedBuiltinIds } = loadState();
  const nextDeleted = new Set(deletedBuiltinIds);
  nextDeleted.delete(rule.id);
  const idx = rules.findIndex((r) => r.id === rule.id);
  const next = rules.slice();
  if (idx >= 0) {
    next[idx] = { ...next[idx], ...rule };
  } else {
    next.push({
      ...rule,
      order: rule.order ?? Math.max(0, ...rules.map((r) => r.order ?? 0)) + 10,
    });
  }
  persistState(next, nextDeleted);
}

export function toggleReplaceRule(id: string, enabled: boolean): void {
  const { rules, deletedBuiltinIds } = loadState();
  const next = rules.map((r) => (r.id === id ? { ...r, isEnabled: enabled } : r));
  persistState(next, deletedBuiltinIds);
}

export function setReplaceRulesEnabledBatch(ids: string[], enabled: boolean): void {
  if (ids.length === 0) return;
  const idSet = new Set(ids);
  const { rules, deletedBuiltinIds } = loadState();
  const next = rules.map((r) => (idSet.has(r.id) ? { ...r, isEnabled: enabled } : r));
  persistState(next, deletedBuiltinIds);
}

export function deleteReplaceRule(id: string): void {
  const { rules, deletedBuiltinIds } = loadState();
  const nextDeleted = new Set(deletedBuiltinIds);
  if (DEFAULT_REPLACE_RULES.some((d) => d.id === id)) {
    nextDeleted.add(id);
  }
  const next = rules.filter((r) => r.id !== id);
  persistState(next, nextDeleted);
}

export function importReplaceRulesBulk(incoming: ReplaceRule[]): { added: number; updated: number } {
  const { rules, deletedBuiltinIds } = loadState();
  const nextDeleted = new Set(deletedBuiltinIds);
  const next = rules.slice();
  let added = 0;
  let updated = 0;
  let maxOrder = Math.max(200, ...next.map((r) => r.order ?? 0));

  for (const r of incoming) {
    const existingIdx = next.findIndex(
      (item) =>
        item.id === r.id ||
        (item.pattern === r.pattern &&
          item.isRegex === r.isRegex &&
          Boolean(item.isSwap) === Boolean(r.isSwap) &&
          item.scope === r.scope)
    );
    if (existingIdx >= 0) {
      next[existingIdx] = {
        ...next[existingIdx],
        name: r.name || next[existingIdx].name,
        group: r.group || next[existingIdx].group,
        replacement: r.replacement,
        isSwap: Boolean(r.isSwap),
        isEnabled: r.isEnabled,
        scopeTitle: r.scopeTitle,
        scopeContent: r.scopeContent,
        excludeScope: r.excludeScope,
      };
      nextDeleted.delete(next[existingIdx].id);
      updated++;
    } else {
      maxOrder += 10;
      next.push({
        ...r,
        id: r.id || `replace-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        order: maxOrder,
      });
      nextDeleted.delete(r.id);
      added++;
    }
  }
  persistState(next, nextDeleted);
  return { added, updated };
}

export function resetReplaceRules(): void {
  const defaults = DEFAULT_REPLACE_RULES.map((r) => ({ ...r }));
  persistState(defaults, new Set());
}

export function matchesScope(scopeStr: string | undefined, ctx: PurifyContext): boolean {
  if (!scopeStr || !scopeStr.trim()) return true;
  const targets: string[] = [];
  if (ctx.bookTitle) targets.push(ctx.bookTitle);
  if (ctx.sourceUrl) {
    targets.push(ctx.sourceUrl);
    try {
      targets.push(new URL(ctx.sourceUrl).hostname);
    } catch {
      // 忽略非法 URL
    }
  }
  if (targets.length === 0) return false;

  const tokens = scopeStr
    .split(/[,;，；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) return true;

  for (const token of tokens) {
    const lowerToken = token.toLowerCase();
    for (const target of targets) {
      if (target.toLowerCase().includes(lowerToken)) return true;
    }
    if (/[.*+?^${}()|[\]\\]/.test(token)) {
      try {
        const re = new RegExp(token, 'i');
        if (targets.some((t) => re.test(t))) return true;
      } catch {
        // 忽略非法正则作用域
      }
    }
  }
  return false;
}

export function purifyTextWithStats(
  text: string,
  rules: ReplaceRule[],
  ctx: PurifyContext,
  target: 'content' | 'title'
): PurifyTextResult {
  if (!text) {
    return { text: '', matchedRules: [], removedChars: 0 };
  }
  const origLen = text.length;
  let current = text;
  const matchedRules: PurifyRuleHit[] = [];

  for (const rule of rules) {
    if (!rule.isEnabled || !rule.pattern) continue;
    if (target === 'content' && !rule.scopeContent) continue;
    if (target === 'title' && !rule.scopeTitle) continue;
    if (rule.scope && rule.scope.trim() && !matchesScope(rule.scope, ctx)) continue;
    if (rule.excludeScope && rule.excludeScope.trim() && matchesScope(rule.excludeScope, ctx)) continue;

    if (rule.isSwap) {
      const matcher = compileSwapMatcher(rule.pattern);
      if (!matcher) continue;
      matcher.regex.lastIndex = 0;
      let hits = 0;
      const next = current.replace(matcher.regex, (matched) => {
        hits++;
        return matcher.map.get(matched) ?? matched;
      });
      if (hits > 0) {
        matchedRules.push({ id: rule.id, name: rule.name, hits });
        current = next;
      }
      continue;
    }

    const re = compileReplaceRegex(rule.pattern, rule.isRegex);
    if (!re) continue;
    re.lastIndex = 0;

    let hits = 0;
    const replacement = rule.replacement ?? '';
    const next = current.replace(re, (...args) => {
      hits++;
      if (!rule.isRegex) return replacement;
      return replacement.replace(/\$([1-9])/g, (_, n) => {
        const groupVal = args[Number(n)];
        return typeof groupVal === 'string' ? groupVal : '';
      });
    });

    if (hits > 0) {
      matchedRules.push({ id: rule.id, name: rule.name, hits });
      current = next;
    }
  }

  return {
    text: current,
    matchedRules,
    removedChars: Math.max(0, origLen - current.length),
  };
}

export function normalizeTitleForDedup(raw: string): string {
  const cnMap: Record<string, string> = {
    零: '0',
    〇: '0',
    一: '1',
    二: '2',
    两: '2',
    三: '3',
    四: '4',
    五: '5',
    六: '6',
    七: '7',
    八: '8',
    九: '9',
    十: '10',
  };
  return raw
    .replace(/[（(\[【]\s*第\s*\d+\s*页\s*[）)\]】]/g, '')
    .replace(/[（(\[【]\s*\d+\s*[/／]\s*\d+\s*[）)\]】]/g, '')
    .replace(/[（()）\[\]【】《》:：\-—_\s.,，。!！?？]/g, '')
    .replace(/[零〇一二两三四五六七八九十]/g, (c) => cnMap[c] || c)
    .toLowerCase();
}

export function isDuplicateTitleParagraph(
  rawPara: string,
  cleanedPara: string,
  normTitles: Set<string>
): boolean {
  if (normTitles.size === 0) return false;
  const normRaw = normalizeTitleForDedup(rawPara);
  const normLine = normalizeTitleForDedup(cleanedPara);
  const hasPageHint = /(?:第\s*\d+\s*页|[（(]\s*\d+\s*[/／]\s*\d+\s*[）)])/.test(rawPara);
  return (
    normTitles.has(normLine) ||
    normTitles.has(normRaw) ||
    (hasPageHint && Array.from(normTitles).some((nt) => nt.length >= 2 && normRaw.startsWith(nt)))
  );
}

export function purifyChapter(
  chapter: ChapterContent,
  ctx: PurifyContext = {},
  rules?: ReplaceRule[]
): PurifyChapterResult {
  const activeRules = rules ?? loadReplaceRules();
  const titleRes = purifyTextWithStats(chapter.title, activeRules, ctx, 'title');
  const nextTitle = titleRes.text.trim() || chapter.title;
  let removedChars = titleRes.removedChars;
  let changed = nextTitle !== chapter.title;

  const normTitles = new Set<string>();
  const origNorm = normalizeTitleForDedup(chapter.title);
  const nextNorm = normalizeTitleForDedup(nextTitle);
  if (origNorm) normTitles.add(origNorm);
  if (nextNorm) normTitles.add(nextNorm);

  const rawParagraphs = chapter.paragraphs || [];
  const cleanedParagraphs: string[] = [];

  for (let idx = 0; idx < rawParagraphs.length; idx++) {
    const rawPara = rawParagraphs[idx];
    const pRes = purifyTextWithStats(rawPara, activeRules, ctx, 'content');
    const trimmed = pRes.text.trim();
    removedChars += pRes.removedChars;

    if (!trimmed) {
      if (rawPara.length > 0) changed = true;
      continue;
    }

    if (idx < 3 && isDuplicateTitleParagraph(rawPara, trimmed, normTitles)) {
      removedChars += trimmed.length;
      changed = true;
      continue;
    }

    if (trimmed !== rawPara) changed = true;
    cleanedParagraphs.push(trimmed);
  }

  // 防误删兜底：若原章有正文但净化后全部清空，回退原正文避免白屏
  const finalParagraphs =
    rawParagraphs.length > 0 && cleanedParagraphs.length === 0 ? rawParagraphs : cleanedParagraphs;
  if (finalParagraphs === rawParagraphs && nextTitle === chapter.title) {
    changed = false;
    removedChars = 0;
  }

  const wordCount = finalParagraphs.reduce((sum, p) => sum + p.replace(/\s+/g, '').length, 0);
  if (!changed) {
    return { chapter, changed: false, removedChars: 0 };
  }

  return {
    chapter: {
      ...chapter,
      title: nextTitle,
      paragraphs: finalParagraphs,
      wordCount,
    },
    changed: true,
    removedChars,
  };
}

export function purifyBook(book: BookRecord, rules?: ReplaceRule[]): PurifyBookResult {
  if (book.kind === 'comic') {
    return { book, changed: false, removedChars: 0 };
  }
  const activeRules = rules ?? loadReplaceRules();
  const ctx: PurifyContext = { bookTitle: book.title, sourceUrl: book.sourceUrl };
  let anyChanged = false;
  let totalRemoved = 0;
  const nextChapters: ChapterContent[] = [];

  for (const ch of book.chapters) {
    const res = purifyChapter(ch, ctx, activeRules);
    nextChapters.push(res.chapter);
    if (res.changed) {
      anyChanged = true;
      totalRemoved += res.removedChars;
    }
  }

  if (!anyChanged) {
    return { book, changed: false, removedChars: 0 };
  }

  const totalWords = nextChapters.reduce((sum, ch) => sum + ch.wordCount, 0);
  return {
    book: {
      ...book,
      chapters: nextChapters,
      totalWords,
    },
    changed: true,
    removedChars: totalRemoved,
  };
}

const SKIPPED_GROUP_RE = /(?:和谐|敏感|星号|18禁|成人|色情|nsfw)/i;

export function parseImportedReplaceRules(raw: unknown): { rules: ReplaceRule[]; skipped: number } {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const rules: ReplaceRule[] = [];
  let skipped = 0;
  const seen = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      skipped++;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const groupRaw = String(obj.group ?? '导入规则').trim() || '导入规则';
    if (SKIPPED_GROUP_RE.test(groupRaw)) {
      skipped++;
      continue;
    }
    const replacement = typeof obj.replacement === 'string' ? obj.replacement : String(obj.replacement ?? '');
    if (/^@js:/i.test(replacement.trim())) {
      skipped++;
      continue;
    }

    const pattern = String(obj.pattern ?? obj.regex ?? '').trim();
    if (!pattern) {
      skipped++;
      continue;
    }

    const isSwap = Boolean(obj.isSwap);
    const isRegex = isSwap
      ? false
      : typeof obj.isRegex === 'boolean'
        ? obj.isRegex
        : typeof obj.regex === 'string' && obj.pattern === undefined
          ? true
          : true;

    if (validateReplacePattern(pattern, isRegex, isSwap) !== null) {
      skipped++;
      continue;
    }

    const scopeRaw = obj.scope ?? obj.useTo ?? '';
    const scope = typeof scopeRaw === 'string' ? scopeRaw.trim() : '';
    const dedupKey = `${isSwap ? 'S' : isRegex ? 'R' : 'T'}:${pattern}::${scope}`;
    if (seen.has(dedupKey)) {
      skipped++;
      continue;
    }
    seen.add(dedupKey);

    const isEnabled =
      typeof obj.isEnabled === 'boolean'
        ? obj.isEnabled
        : typeof obj.enable === 'boolean'
          ? obj.enable
          : true;

    const idRaw = typeof obj.id === 'string' || typeof obj.id === 'number' ? String(obj.id).trim() : '';
    const safeId = idRaw
      ? idRaw.startsWith('builtin-')
        ? `legado-${idRaw}`
        : idRaw
      : `legado-${Date.now().toString(36)}-${rules.length}-${Math.random().toString(36).slice(2, 6)}`;

    rules.push({
      id: safeId,
      name: String(obj.name ?? obj.replaceSummary ?? '导入规则').trim() || '导入规则',
      group: groupRaw,
      pattern,
      replacement,
      isEnabled,
      isRegex,
      ...(isSwap ? { isSwap: true } : {}),
      scope,
      excludeScope: typeof obj.excludeScope === 'string' ? obj.excludeScope.trim() || undefined : undefined,
      scopeTitle: Boolean(obj.scopeTitle),
      scopeContent: obj.scopeContent !== false,
      builtin: false,
      order: typeof obj.order === 'number' ? obj.order : undefined,
    });
  }

  return { rules, skipped };
}

export function exportReplaceRulesToLegadoJson(rules: ReplaceRule[]): string {
  const payload = rules.map((r, idx) => ({
    id: r.id,
    name: r.name,
    group: r.group,
    pattern: r.pattern,
    replacement: r.replacement,
    scope: r.scope || '',
    excludeScope: r.excludeScope || '',
    scopeTitle: Boolean(r.scopeTitle),
    scopeContent: r.scopeContent !== false,
    isEnabled: Boolean(r.isEnabled),
    isRegex: Boolean(r.isRegex),
    ...(r.isSwap ? { isSwap: true } : {}),
    order: r.order ?? idx * 10,
  }));
  return JSON.stringify(payload, null, 2);
}

export const PURIFY_SAMPLE_TITLE = '第78章 有人会在乎（第1页）';
export const PURIFY_SAMPLE_TEXT = [
  '第78章 有人会在乎（第1页）',
  '上一章章节目录保存书签下一章',
  '请记住本书首发域名：www.sdbwx.net。手机版阅读网址：m.sdbwx.net',
  '“因为对于鬼而言,只是大问题,所以,就不能是用在意吗?”',
  '一双粉紫色的坏看眸子盯着叔叔\u200B,隐约中竟坏似没些生气。香奈乎也是知道为什么会这样,缓忙解释:“一会熊掌烤坏了,可能是会太坏吃,毕竟什么调料都有没。”',
  '“叔叔,刀砍在身下,疼吗?”“对于鬼而言,有什么。”香奈乎却是由伸出手,大大的手抓住了鬼小小的手。（求推荐票，求收藏）',
  '本章未完，请点击下一页继续阅读！',
].join('\n');
