/**
 * 全局状态：AuthProvider + useQuery 缓存。
 * useQuery 仿 TanStack Query 的最小子集：按 key 缓存、stale-while-revalidate、手动失效。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api } from "./api";
export { safeRandomUUID } from "../modules/shared";
import type { User } from "./api";

/* ===================== Auth ===================== */

interface AuthState {
  user: User | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({ user: null, loading: true, refresh: async () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const { user: me } = await api.auth.me();
      setUser(me);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return <AuthContext.Provider value={{ user, loading, refresh }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  return useContext(AuthContext);
}

/* ===================== useQuery ===================== */

interface CacheEntry<T> {
  data: T | null;
  error: Error | null;
  updatedAt: number;
  promise: Promise<T> | null;
}

const cache = new Map<string, CacheEntry<unknown>>();

export function invalidateQueries(prefix?: string) {
  for (const key of [...cache.keys()]) {
    if (!prefix || key.startsWith(prefix)) cache.delete(key);
  }
  // 删了缓存要通知正在显示的页面重新取数，否则页面一直转圈：
  // 以前只删缓存不通知，组件的 useEffect 只在 key 变化时才取数，
  // 同一页内操作（比如在客户页把客户放回公池）删了缓存却没人触发 refetch，
  // 列表就卡在 loading 上，非得点别的页面再回来才刷新。
  notifyCacheInvalidated();
}

// 缓存失效订阅：正在显示的页面收到通知后，没有数据就重新取。
const cacheListeners = new Set<() => void>();
function notifyCacheInvalidated() {
  cacheListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // 忽略单个监听的错误，不影响其他页面
    }
  });
}

export interface QueryResult<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  refetch: () => Promise<void>;
}

export function useQuery<T>(key: string, fetcher: () => Promise<T>): QueryResult<T> {
  const [, bump] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const getEntry = (): CacheEntry<T> => {
    let entry = cache.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      entry = { data: null, error: null, updatedAt: 0, promise: null };
      cache.set(key, entry as CacheEntry<unknown>);
    }
    return entry;
  };

  const refetch = useCallback(async () => {
    const entry = getEntry();
    if (entry.promise) {
      await entry.promise.catch(() => undefined);
      return;
    }
    // 请求被中途取消（比如登录跳转、路由切换、网络抖动）是暂时的，
    // 自动重取一次，别把 "signal is aborted without reason" 这种原始报错直接甩给用户。
    // 只有取消/超时才重试，其他错（比如 500、权限）不重试。
    for (let attempt = 0; attempt < 2; attempt++) {
      entry.promise = fetcher();
      try {
        entry.data = await entry.promise;
        entry.error = null;
        entry.updatedAt = Date.now();
        break;
      } catch (err) {
        const isAbort =
          !!err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "AbortError";
        const isTimeout =
          !!err && typeof err === "object" && "status" in err && (err as { status?: unknown }).status === 408;
        if ((isAbort || isTimeout) && attempt === 0) {
          entry.promise = null;
          continue;
        }
        entry.error = err instanceof Error ? err : new Error(String(err));
        break;
      } finally {
        entry.promise = null;
        if (mounted.current) bump((n) => n + 1);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const entry = getEntry();
    // 首访必取；已有数据时后台静默刷新（stale-while-revalidate）
    if (!entry.data && !entry.promise) refetch();
    else if (entry.data && Date.now() - entry.updatedAt > 60_000 && !entry.promise) refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // 订阅缓存失效：同一页内增删改后 invalidateQueries 删了缓存，
  // 这里收到通知就重新取数，列表不会一直转圈。
  useEffect(() => {
    const onInvalidated = () => {
      const entry = getEntry();
      if (!entry.data && !entry.promise) void refetch();
    };
    cacheListeners.add(onInvalidated);
    return () => {
      cacheListeners.delete(onInvalidated);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const entry = getEntry();
  return { data: entry.data, error: entry.error, loading: !entry.data && !entry.error, refetch };
}
