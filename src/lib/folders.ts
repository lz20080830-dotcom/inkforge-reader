import type { BookRecord, BookshelfFolder } from '../types';

export const SHELF_FOLDERS_KEY = 'inkforge.shelfFolders.v1';
export const SHELF_COLLAPSE_KEY = 'inkforge.shelfCollapseFolders.v1';

export type ShelfFilterId = 'all' | 'pinned' | 'novel' | 'comic';
export type ShelfSortBy = 'recent' | 'added' | 'progress' | 'title';

export interface FolderCardSummary {
  folder: BookshelfFolder;
  books: BookRecord[];
  count: number;
  previewBooks: BookRecord[];
  latestActivityAt: number;
}

export interface ShelfDisplayResult {
  mode: 'folder' | 'root' | 'flat';
  folderCards: FolderCardSummary[];
  visibleBooks: BookRecord[];
}

export function normalizeFolderName(name: string): string {
  return name.trim().slice(0, 24);
}

export function loadShelfFolders(): BookshelfFolder[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SHELF_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const list: BookshelfFolder[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const name = normalizeFolderName(String(item.name || ''));
      if (!name || seen.has(name)) continue;
      seen.add(name);
      list.push({
        id: typeof item.id === 'string' && item.id ? item.id : `folder_${name}`,
        name,
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
        pinned: Boolean(item.pinned),
      });
    }
    return list;
  } catch {
    return [];
  }
}

export function saveShelfFolders(folders: BookshelfFolder[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SHELF_FOLDERS_KEY, JSON.stringify(folders));
  } catch {
    // 忽略配额或隐私模式写入异常
  }
}

export function loadCollapseFolders(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(SHELF_COLLAPSE_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function saveCollapseFolders(collapsed: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SHELF_COLLAPSE_KEY, collapsed ? 'true' : 'false');
  } catch {
    // 忽略存储写入异常
  }
}

export function sortShelfBooks(books: BookRecord[], sortBy: ShelfSortBy): BookRecord[] {
  return [...books].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (sortBy === 'added') return (b.createdAt || 0) - (a.createdAt || 0);
    if (sortBy === 'progress') return (b.progress?.fraction ?? 0) - (a.progress?.fraction ?? 0);
    if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh-CN');
    return (b.lastReadAt || b.updatedAt || 0) - (a.lastReadAt || a.updatedAt || 0);
  });
}

export function createFolderEntry(
  folders: BookshelfFolder[],
  rawName: string
): { folders: BookshelfFolder[]; folder: BookshelfFolder; existed: boolean } {
  const name = normalizeFolderName(rawName);
  const now = Date.now();
  if (!name) {
    throw new Error('文件夹名称不能为空');
  }
  const existing = folders.find((f) => f.name === name);
  if (existing) {
    const updated: BookshelfFolder = { ...existing, updatedAt: now };
    return {
      folders: folders.map((f) => (f.name === name ? updated : f)),
      folder: updated,
      existed: true,
    };
  }
  const folder: BookshelfFolder = {
    id: `folder_${now}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAt: now,
    updatedAt: now,
    pinned: false,
  };
  return {
    folders: [folder, ...folders],
    folder,
    existed: false,
  };
}

export function mergeFoldersWithBooks(
  stored: BookshelfFolder[],
  books: BookRecord[]
): BookshelfFolder[] {
  const byName = new Map<string, BookshelfFolder>();
  const latestByGroup = new Map<string, number>();

  for (const b of books) {
    const g = normalizeFolderName(b.group || '');
    if (!g) continue;
    const ts = b.lastReadAt || b.updatedAt || b.createdAt || 0;
    const prev = latestByGroup.get(g) ?? 0;
    if (ts > prev) latestByGroup.set(g, ts);
  }

  for (const f of stored) {
    const name = normalizeFolderName(f.name || '');
    if (!name || byName.has(name)) continue;
    byName.set(name, { ...f, name });
  }

  for (const b of books) {
    const g = normalizeFolderName(b.group || '');
    if (!g || byName.has(g)) continue;
    const ts = latestByGroup.get(g) || b.updatedAt || b.createdAt || 0;
    byName.set(g, {
      id: `folder_group_${g}`,
      name: g,
      createdAt: ts,
      updatedAt: ts,
      pinned: false,
    });
  }

  return Array.from(byName.values()).sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    const aTs = Math.max(a.updatedAt || 0, latestByGroup.get(a.name) || 0);
    const bTs = Math.max(b.updatedAt || 0, latestByGroup.get(b.name) || 0);
    if (bTs !== aTs) return bTs - aTs;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

export function toggleFolderPin(
  folders: BookshelfFolder[],
  folderName: string
): BookshelfFolder[] {
  const target = normalizeFolderName(folderName);
  const now = Date.now();
  return folders.map((f) =>
    f.name === target ? { ...f, pinned: !f.pinned, updatedAt: now } : f
  );
}

export function renameFolderName(
  folders: BookshelfFolder[],
  books: BookRecord[],
  oldName: string,
  newRawName: string
): { folders: BookshelfFolder[]; changedBooks: BookRecord[]; targetName: string } {
  const from = normalizeFolderName(oldName);
  const targetName = normalizeFolderName(newRawName);
  if (!from || !targetName) {
    return { folders, changedBooks: [], targetName: from };
  }
  if (from === targetName) {
    return { folders, changedBooks: [], targetName };
  }

  const now = Date.now();
  const oldEntry = folders.find((f) => f.name === from);
  const targetEntry = folders.find((f) => f.name === targetName);

  const nextFolders: BookshelfFolder[] = [];
  let mergedInserted = false;
  for (const f of folders) {
    if (f.name === from) continue;
    if (f.name === targetName) {
      nextFolders.push({
        ...f,
        pinned: Boolean(f.pinned || oldEntry?.pinned),
        updatedAt: now,
      });
      mergedInserted = true;
      continue;
    }
    nextFolders.push(f);
  }
  if (!mergedInserted && !targetEntry) {
    nextFolders.unshift({
      id: oldEntry?.id || `folder_${now}_${Math.random().toString(36).slice(2, 7)}`,
      name: targetName,
      createdAt: oldEntry?.createdAt || now,
      updatedAt: now,
      pinned: Boolean(oldEntry?.pinned),
    });
  }

  const changedBooks: BookRecord[] = [];
  for (const b of books) {
    if (normalizeFolderName(b.group || '') === from) {
      changedBooks.push({ ...b, group: targetName, updatedAt: now });
    }
  }

  return { folders: nextFolders, changedBooks, targetName };
}

export function dissolveFolder(
  folders: BookshelfFolder[],
  books: BookRecord[],
  folderName: string
): { folders: BookshelfFolder[]; changedBooks: BookRecord[] } {
  const target = normalizeFolderName(folderName);
  const now = Date.now();
  const nextFolders = folders.filter((f) => normalizeFolderName(f.name) !== target);
  const changedBooks: BookRecord[] = [];
  for (const b of books) {
    if (normalizeFolderName(b.group || '') === target) {
      changedBooks.push({ ...b, group: undefined, updatedAt: now });
    }
  }
  return { folders: nextFolders, changedBooks };
}

function matchesSearchQuery(book: BookRecord, q: string): boolean {
  if (!q) return true;
  return (
    book.title.toLowerCase().includes(q) ||
    (book.author || '').toLowerCase().includes(q) ||
    (book.group || '').toLowerCase().includes(q)
  );
}

function matchesShelfFilter(book: BookRecord, filter: ShelfFilterId): boolean {
  if (filter === 'novel' && book.kind === 'comic') return false;
  if (filter === 'comic' && book.kind !== 'comic') return false;
  if (filter === 'pinned' && !book.pinned) return false;
  return true;
}

export function buildShelfDisplayItems(
  books: BookRecord[],
  folders: BookshelfFolder[],
  opts: {
    openFolderName: string | null;
    activeFilter: ShelfFilterId;
    query: string;
    sortBy: ShelfSortBy;
    collapseFolders: boolean;
  }
): ShelfDisplayResult {
  const q = opts.query.trim().toLowerCase();
  const openName = opts.openFolderName ? normalizeFolderName(opts.openFolderName) : null;

  // 1. 正在浏览某个具体文件夹
  if (openName) {
    const inside = books.filter(
      (b) => normalizeFolderName(b.group || '') === openName && matchesSearchQuery(b, q)
    );
    return {
      mode: 'folder',
      folderCards: [],
      visibleBooks: sortShelfBooks(inside, opts.sortBy),
    };
  }

  // 2. 搜索态、筛选态或用户关闭折叠时，展示全局平铺结果（能搜出文件夹内的书；置顶筛选同时展示置顶文件夹）
  if (q !== '' || opts.activeFilter !== 'all' || !opts.collapseFolders) {
    const matched = books.filter(
      (b) => matchesShelfFilter(b, opts.activeFilter) && matchesSearchQuery(b, q)
    );
    let pinnedFolderCards: FolderCardSummary[] = [];
    if (opts.activeFilter === 'pinned' && q === '' && opts.collapseFolders) {
      const mergedForPin = mergeFoldersWithBooks(folders, books);
      const pinnedFolders = mergedForPin.filter((f) => f.pinned);
      if (pinnedFolders.length > 0) {
        const groupedPinMap = new Map<string, BookRecord[]>();
        for (const b of books) {
          const g = normalizeFolderName(b.group || '');
          if (!g) continue;
          const arr = groupedPinMap.get(g) || [];
          arr.push(b);
          groupedPinMap.set(g, arr);
        }
        pinnedFolderCards = pinnedFolders
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((folder) => {
            const members = sortShelfBooks(groupedPinMap.get(folder.name) || [], 'recent');
            const latestBookTs = members.reduce(
              (max, b) => Math.max(max, b.lastReadAt || b.updatedAt || b.createdAt || 0),
              0
            );
            return {
              folder,
              books: members,
              count: members.length,
              previewBooks: members.slice(0, 4),
              latestActivityAt: Math.max(folder.updatedAt || 0, latestBookTs),
            };
          });
      }
    }
    return {
      mode: 'flat',
      folderCards: pinnedFolderCards,
      visibleBooks: sortShelfBooks(matched, opts.sortBy),
    };
  }

  // 3. 主书架根目录折叠模式：先展示文件夹卡片，再展示未归入文件夹的书籍
  const merged = mergeFoldersWithBooks(folders, books);
  const groupedMap = new Map<string, BookRecord[]>();
  const looseBooks: BookRecord[] = [];

  for (const b of books) {
    const g = normalizeFolderName(b.group || '');
    if (!g) {
      looseBooks.push(b);
      continue;
    }
    const arr = groupedMap.get(g) || [];
    arr.push(b);
    groupedMap.set(g, arr);
  }

  const folderCards: FolderCardSummary[] = merged
    .map((folder) => {
      const folderBooks = sortShelfBooks(groupedMap.get(folder.name) || [], 'recent');
      const latestBookTs = folderBooks.reduce(
        (max, b) => Math.max(max, b.lastReadAt || b.updatedAt || b.createdAt || 0),
        0
      );
      return {
        folder,
        books: folderBooks,
        count: folderBooks.length,
        previewBooks: folderBooks.slice(0, 4),
        latestActivityAt: Math.max(folder.updatedAt || 0, latestBookTs),
      };
    })
    .sort((a, b) => {
      const pinDiff = (b.folder.pinned ? 1 : 0) - (a.folder.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      if (b.latestActivityAt !== a.latestActivityAt) return b.latestActivityAt - a.latestActivityAt;
      return a.folder.name.localeCompare(b.folder.name, 'zh-CN');
    });

  return {
    mode: 'root',
    folderCards,
    visibleBooks: sortShelfBooks(looseBooks, opts.sortBy),
  };
}
