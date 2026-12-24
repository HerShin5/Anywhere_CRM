/**
 * useQuery 的模块级内存缓存（从 store.tsx 抽出，避免 api.ts ↔ store.tsx 循环引用）。
 *
 * 缓存 key 不含用户标识，所以换账号前必须整表清掉，否则同标签页里
 * 会话过期（401）后换个账号登录，会先看到上一账号的客户/线索。
 * 清理点：api.ts 的 401 与登录成功、store.tsx AuthProvider 发现用户变化。
 * 主动登出走整页 reload，不需要在这里处理。
 */

export interface CacheEntry<T> {
  data: T | null;
  error: Error | null;
  updatedAt: number;
  promise: Promise<T> | null;
  generation?: number;
}

const cache = new Map<string, CacheEntry<unknown>>();

export function getCacheEntry<T>(key: string): CacheEntry<T> {
  let entry = cache.get(key) as CacheEntry<T> | undefined;
  if (!entry) {
    entry = { data: null, error: null, updatedAt: 0, promise: null };
    cache.set(key, entry as CacheEntry<unknown>);
  }
  return entry;
}

/** 只读查看某 key 的缓存数据（不建条目）；供测试与排查用。 */
export function peekQueryCache<T>(key: string): T | null {
  return (cache.get(key)?.data as T | null | undefined) ?? null;
}

const RELATED: Record<string, string[]> = {
  deals: ["deals", "dashboard-", "reports", "customers-", "orders", "shipments-orders"],
  leads: ["leads", "dashboard-", "reports", "customers-"],
  orders: ["orders", "dashboard-", "reports", "shipments-orders", "customers-"],
  products: ["products", "dashboard-", "deals"],
  shipments: ["shipments", "orders", "dashboard-", "reports"],
  pool: ["pool", "customers-", "dashboard-"],
  customers: ["customers-", "customer-detail-", "dashboard-", "deals", "reports", "pool", "shipments-customers", "orders"],
  memos: ["memos", "dashboard-"],
  exams: ["exams", "exam-questions", "exam-detail-", "exam-results-"],
  todos: ["todos", "dashboard-"],
};
export function invalidateRelated(entity: string) {
  // 一次批量失效、只通知一轮：逐个 prefix 通知会让同一列表反复重取，
  // generation 连变还会把刚回来的新列表判旧，表现为保存后延迟刷新。
  invalidateQueries(RELATED[entity] || [entity]);
}
export function invalidateQueries(prefix?: string | string[]) {
  const prefixes = prefix === undefined ? undefined : Array.isArray(prefix) ? prefix : [prefix];
  for (const [key, entry] of cache.entries()) {
    if (!prefixes || prefixes.some((item) => key.startsWith(item))) {
      // 只标过期、不删数据：刷新期间旧数先留着，新数回来再换。
      // 以前直接删条目，报表客户总数等辅助数字会先变「—」，
      // 且在途请求写回已脱离 Map 的旧条目，新条目永远等不到数据。
      entry.updatedAt = 0;
      entry.generation = (entry.generation || 0) + 1;
    }
  }
  notifyCacheInvalidated(prefix);
}

/**
 * 整表清掉内存缓存（401 / 登录成功 / 换用户时调用）。
 * 在途请求持有的是旧条目引用，清表后它们写回的是已脱离 Map 的旧条目，
 * 不会把上一账号的数据写进新账号的缓存。
 */
export function clearQueryCache(notifyListeners = true) {
  if (cache.size === 0) return;
  cache.clear();
  // 401/登录成功时页面马上切到登录页或新账号首页，不通知：
  // 通知会让还挂着的旧页面立刻重新取数，白打一轮注定 401 的请求。
  if (notifyListeners) notifyCacheInvalidated();
}

// 缓存失效订阅：正在显示的页面收到通知后，没有数据就重新取。
const cacheListeners = new Set<(prefix?: string | string[]) => void>();
function notifyCacheInvalidated(prefix?: string | string[]) {
  cacheListeners.forEach((fn) => {
    try {
      fn(prefix);
    } catch {
      // 忽略单个监听的错误，不影响其他页面
    }
  });
}

export function subscribeCacheInvalidated(fn: (prefix?: string | string[]) => void): () => void {
  cacheListeners.add(fn);
  return () => {
    cacheListeners.delete(fn);
  };
}
