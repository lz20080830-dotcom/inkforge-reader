import rawDefaultRules from '../../rules/default-rules.json';
import rawCommunityRules from '../../rules/community-rules.json';
import rawComicRules from '../../rules/comic-rules.json';
import { expandCompactRule, type CompactCommunityRule } from './legado';
import {
  clearStoredRules,
  deleteStoredRule,
  listStoredRules,
  putStoredRule,
  saveStoredRulesBulk,
} from './storage';
import type { SiteRule } from '../types';

const LEGACY_CUSTOM_RULES_KEY = 'inkforge.customRules.v1';

export const DEFAULT_RULES: SiteRule[] = rawDefaultRules as SiteRule[];
export const COMMUNITY_RULES: SiteRule[] = (
  rawCommunityRules as unknown as (CompactCommunityRule | SiteRule)[]
).map((item) => (Array.isArray(item) ? expandCompactRule(item) : item));
export const COMIC_RULES: SiteRule[] = (rawComicRules as SiteRule[]).map((r) => ({
  ...r,
  kind: 'comic',
}));
export const BUILTIN_RULES: SiteRule[] = [...DEFAULT_RULES, ...COMIC_RULES, ...COMMUNITY_RULES];

const builtinIdSet = new Set(BUILTIN_RULES.map((r) => r.id));

let customRulesMap = new Map<string, SiteRule>();
let allRulesCache: SiteRule[] = [];
let rulesById = new Map<string, SiteRule>();
// O(1) 域名哈希索引（支持完整域名与去 www./m./wap. 裸域）
let hostIndex = new Map<string, SiteRule[]>();
let wildcardRules: SiteRule[] = [];
let initPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function extractLiteralHostKey(pattern: string): string | null {
  // 把转义的 \. 还原后检查是否为纯域名匹配
  const unescaped = pattern.replace(/\\\./g, '.').trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(unescaped) || !unescaped.includes('.')) {
    return null;
  }
  return unescaped.replace(/^(www|m|wap|api)\./i, '');
}

function rebuildIndexes(): void {
  const merged = new Map<string, SiteRule>();
  for (const r of BUILTIN_RULES) merged.set(r.id, r);
  for (const [id, r] of customRulesMap) merged.set(id, r);

  allRulesCache = Array.from(merged.values()).sort((a, b) => {
    const pDiff = (b.priority || 0) - (a.priority || 0);
    if (pDiff !== 0) return pDiff;
    const aCustom = customRulesMap.has(a.id) ? 1 : 0;
    const bCustom = customRulesMap.has(b.id) ? 1 : 0;
    return bCustom - aCustom;
  });

  rulesById = merged;
  hostIndex = new Map();
  wildcardRules = [];

  for (const rule of allRulesCache) {
    if (!rule.enabled) continue;
    let hasWildcard = false;
    for (const pat of rule.hostPatterns || []) {
      const hostKey = extractLiteralHostKey(pat);
      if (hostKey) {
        const list = hostIndex.get(hostKey);
        if (list) list.push(rule);
        else hostIndex.set(hostKey, [rule]);
      } else {
        hasWildcard = true;
      }
    }
    if (hasWildcard) {
      wildcardRules.push(rule);
    }
  }
}

// 初始同步建立内置书源索引，保证首次渲染立即可用
rebuildIndexes();

function emitChange(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // 忽略单个监听异常
    }
  }
}

export function subscribeRulesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function initRulesStore(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const stored = await listStoredRules();
      const nextMap = new Map<string, SiteRule>();
      for (const r of stored) {
        if (r && typeof r.id === 'string' && r.catalog && r.chapter) {
          nextMap.set(r.id, r);
        }
      }

      // 自动迁移旧版 localStorage 自定义规则到 IndexedDB
      try {
        const legacyRaw = localStorage.getItem(LEGACY_CUSTOM_RULES_KEY);
        if (legacyRaw) {
          const parsed = JSON.parse(legacyRaw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const migrated: SiteRule[] = [];
            for (const r of parsed) {
              if (r && typeof r.id === 'string' && r.catalog && r.chapter && !nextMap.has(r.id)) {
                nextMap.set(r.id, r as SiteRule);
                migrated.push(r as SiteRule);
              }
            }
            if (migrated.length > 0) {
              await saveStoredRulesBulk(migrated);
            }
          }
          localStorage.removeItem(LEGACY_CUSTOM_RULES_KEY);
        }
      } catch {
        // 忽略旧存储迁移异常
      }

      customRulesMap = nextMap;
      rebuildIndexes();
      emitChange();
    } catch {
      // IndexedDB 不可用时降级保留内置规则
    }
  })();
  return initPromise;
}

export async function reloadRulesStore(): Promise<void> {
  initPromise = null;
  await initRulesStore();
}

export function loadCustomRules(): SiteRule[] {
  return Array.from(customRulesMap.values());
}

export function isCustomRule(id: string): boolean {
  return customRulesMap.has(id);
}

export function isBuiltinRule(id: string): boolean {
  return builtinIdSet.has(id);
}

export function getAllRules(): SiteRule[] {
  return allRulesCache;
}

export function getRuleCount(): {
  total: number;
  builtin: number;
  custom: number;
  core: number;
  community: number;
  comic: number;
} {
  let comic = 0;
  for (const r of allRulesCache) {
    if (r.kind === 'comic') comic++;
  }
  return {
    total: allRulesCache.length,
    builtin: BUILTIN_RULES.length,
    core: DEFAULT_RULES.length,
    community: COMMUNITY_RULES.length,
    comic,
    custom: customRulesMap.size,
  };
}

export function getDefaultComicRule(): SiteRule {
  return (
    DEFAULT_RULES.find((r) => r.id === 'auto-comic') ||
    COMIC_RULES[0] ||
    DEFAULT_RULES[DEFAULT_RULES.length - 1]
  );
}

export async function upsertCustomRule(rule: SiteRule): Promise<void> {
  customRulesMap.set(rule.id, rule);
  rebuildIndexes();
  emitChange();
  await putStoredRule(rule);
}

export async function importRulesBulk(rules: SiteRule[]): Promise<number> {
  if (rules.length === 0) return 0;
  for (const r of rules) {
    customRulesMap.set(r.id, r);
  }
  rebuildIndexes();
  emitChange();
  await saveStoredRulesBulk(rules);
  return rules.length;
}

export async function deleteCustomRule(id: string): Promise<void> {
  customRulesMap.delete(id);
  rebuildIndexes();
  emitChange();
  await deleteStoredRule(id);
}

export async function resetAllCustomRules(): Promise<void> {
  customRulesMap.clear();
  rebuildIndexes();
  emitChange();
  await clearStoredRules();
}

export function matchRule(url: string, preferredRuleId?: string): SiteRule {
  if (preferredRuleId && preferredRuleId !== 'auto') {
    const chosen = rulesById.get(preferredRuleId);
    if (chosen) return chosen;
  }

  let hostname = '';
  let hostAndPath = url;
  try {
    const u = new URL(url);
    hostname = u.hostname.toLowerCase();
    hostAndPath = `${hostname}${u.pathname}`;
  } catch {
    // 保持原始字符串匹配
  }

  // 1. 优先 O(1) 域名哈希索引命中（精确主机 → 剥离前缀 → 父域逐级回退）
  if (hostname) {
    const candidates: string[] = [hostname, hostname.replace(/^(www|m|wap|api)\./i, '')];
    const parts = hostname.split('.');
    for (let i = 1; i <= parts.length - 2; i++) {
      candidates.push(parts.slice(i).join('.'));
    }
    const seen = new Set<string>();
    let best: SiteRule | null = null;
    for (const key of candidates) {
      if (seen.has(key)) continue;
      seen.add(key);
      const bucket = hostIndex.get(key);
      if (bucket && bucket.length > 0) {
        if (!best || (bucket[0].priority || 0) > (best.priority || 0)) {
          best = bucket[0];
        }
      }
    }
    if (best) return best;
  }

  // 2. 通配正则规则兜底（仅遍历少量含正则元字符的规则）
  for (const rule of wildcardRules) {
    for (const pattern of rule.hostPatterns) {
      try {
        if (new RegExp(pattern, 'i').test(hostAndPath)) {
          return rule;
        }
      } catch {
        if (hostAndPath.toLowerCase().includes(pattern.toLowerCase())) {
          return rule;
        }
      }
    }
  }

  return (
    DEFAULT_RULES.find((r) => r.id === 'auto-smart') ||
    DEFAULT_RULES[0]
  );
}
