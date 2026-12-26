declare module 'foliate-js/view.js' {
  export interface FoliateTocItem {
    label: string;
    href: string;
    subitems?: FoliateTocItem[];
  }

  export interface FoliateSearchYield {
    progress?: number;
    label?: string;
    cfi?: string;
    excerpt?: { pre: string; match: string; post: string };
    subitems?: Array<{
      cfi: string;
      excerpt: { pre: string; match: string; post: string };
    }>;
  }

  export interface FoliateRenderer extends HTMLElement {
    setStyles?: (css: string) => void;
    setAttribute(name: string, value: string): void;
  }

  export interface FoliateBook {
    metadata?: {
      title?: string | Record<string, string>;
      author?: string | Array<string | { name?: string | Record<string, string> }>;
      language?: string | string[];
    };
    toc?: FoliateTocItem[];
    dir?: string;
    sections?: Array<{ id: string | number; linear?: string }>;
    getCover?: () => Promise<Blob | null>;
  }

  export interface FoliateRelocateDetail {
    fraction?: number;
    cfi?: string;
    range?: Range;
    tocItem?: { label?: string; href?: string };
    location?: { current?: number; next?: number; total?: number };
    index?: number;
  }

  export interface FoliateViewElement extends HTMLElement {
    book: FoliateBook;
    renderer: FoliateRenderer;
    lastLocation?: FoliateRelocateDetail | null;
    open(book: File | Blob | string): Promise<void>;
    close(): void;
    init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
    goTo(target: string | number | { fraction: number }): Promise<unknown>;
    goToFraction(frac: number): Promise<void>;
    goLeft(): Promise<void>;
    goRight(): Promise<void>;
    prev(distance?: number): Promise<void>;
    next(distance?: number): Promise<void>;
    select(target: string): Promise<void>;
    deselect(): void;
    search(opts: { query: string; matchCase?: boolean; wholeWords?: boolean }): AsyncGenerator<FoliateSearchYield | 'done'>;
    clearSearch(): void;
    getSectionFractions(): number[];
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
  }

  export const View: new () => FoliateViewElement;
}
