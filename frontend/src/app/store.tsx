/**
 * 全局状态：AuthProvider + useQuery 缓存。
 * useQuery 仿 TanStack Query 的最小子集：按 key 缓存、stale-while-revalidate、手动失效。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api } from "./api";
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
    entry.promise = fetcher();
    try {
      entry.data = await entry.promise;
      entry.error = null;
      entry.updatedAt = Date.now();
    } catch (err) {
      entry.error = err instanceof Error ? err : new Error(String(err));
    } finally {
      entry.promise = null;
      if (mounted.current) bump((n) => n + 1);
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

  const entry = getEntry();
  return { data: entry.data, error: entry.error, loading: !entry.data && !entry.error, refetch };
}
