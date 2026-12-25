/**
 * 全局状态：AuthProvider + useQuery 缓存。
 * useQuery 仿 TanStack Query 的最小子集：按 key 缓存、stale-while-revalidate、手动失效。
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api, baseRoleCode } from "./api";
export { safeRandomUUID } from "./modules/shared";
import type { User } from "./api";
import { clearQueryCache, getCacheEntry, setCacheIdentity, subscribeCacheInvalidated } from "./query-cache";
import type { CacheEntry } from "./query-cache";

export { invalidateQueries, invalidateRelated, subscribeCacheInvalidated } from "./query-cache";

/* ===================== Auth ===================== */

interface AuthState {
  user: User | null;
  loading: boolean;
  refresh: () => Promise<User | null>;
}

const AuthContext = createContext<AuthState>({ user: null, loading: true, refresh: async () => null });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  // 上一次确认到的用户 id。缓存 key 不含用户，一旦发现换了人（或从未登录
  // 状态登录进来、缓存来源不明），先整表清缓存再放行新用户，避免同标签页
  // 换账号时先闪出上一账号的客户/线索。同用户 refresh（如改完资料）不清。
  const lastUserIdRef = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const { user: rawMe } = await api.auth.me();
      // 角色归一到基础码再进全局：后端/IAM 若回 legacy_finance、finance_rep
      // 这类代码，各页 `role === "finance"` / 白名单 includes 会全部判否，
      // 财务就会被当销售线发线索/商机请求吃 403、小工具露商机归档。
      // 在会话入口统一归一，路由/仪表盘/小工具/客户等所有判定同口径。
      const me = { ...rawMe, role: baseRoleCode(rawMe.role) || rawMe.role };
      if (lastUserIdRef.current !== me.id) clearQueryCache();
      // 先定缓存身份再放行页面：key 按 id:role 隔离，切账号/改角色不串数。
      setCacheIdentity(`${me.id}:${me.role}`);
      lastUserIdRef.current = me.id;
      setUser(me);
      return me;
    } catch {
      setCacheIdentity(null);
      lastUserIdRef.current = null;
      setUser(null);
      return null;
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
// 缓存本体在 ./query-cache（api.ts 的 401/登录成功也要清它，避免循环引用）。

export interface QueryResult<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  /** 有旧缓存但已被失效/超过 60 秒：首帧不能拿旧数冒充现数时用它挡一下。 */
  stale: boolean;
  refetch: () => Promise<boolean>;
  setData: (updater: (prev: T | null) => T | null) => void;
}

export function useQuery<T>(key: string, fetcher: () => Promise<T>, options?: { refetchOnMount?: boolean }): QueryResult<T> {
  const [, bump] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const getEntry = (): CacheEntry<T> => getCacheEntry<T>(key);

  // seq 必须按 key 分开记：新建客户/订单时先 invalidate 触发旧 key 重取，
  // 紧接着 reloadNonce 换新 key 又重取；共用一个 seq 会让旧请求先被判过期丢弃，
  // joinInFlight 见旧条目仍过期再补取旧 key，反过来把新 key 的结果也判过期，
  // 新条目永远写不进、界面停在 keepPrev 旧列表（手动刷新才出现）。
  const seqByKeyRef = useRef(new Map<string, number>());
  const currentKeyRef = useRef(key); currentKeyRef.current = key;
  const fetcherRef = useRef(fetcher); fetcherRef.current = fetcher;
  const refetch = useCallback(async (): Promise<boolean> => {
    const entry = getEntry();
    // 烁说AI细节2：连续点击以最后一次为准，过期请求结果丢弃。
    const seq = (seqByKeyRef.current.get(key) || 0) + 1;
    seqByKeyRef.current.set(key, seq);
    if (entry.promise && seq === 1) {
      // 首访加入同 key 在途请求，避免重复打接口；但必须跟到底：
      // 在途请求若是失效前发起的，它回来时会因 generation 变化
      // 派生一轮重取（entry.promise 换新），只等第一轮就返回的话，
      // 新数据写回缓存时没人 bump 本组件，界面停在旧列表上
      // （新建 Skill 后列表不自动刷新、手动刷新才出现的真因）。
      let joined: Promise<T> | null = entry.promise;
      while (joined) {
        await joined.catch(() => undefined);
        joined = entry.promise && entry.promise !== joined ? entry.promise : null;
      }
      if (mounted.current) bump((n) => n + 1);
      // 加入的请求失败、或失效后没人派生重取（updatedAt 仍为 0）：
      // 不能把旧数当新数返回，落到下面真取一轮。
      if (entry.data && entry.updatedAt !== 0) return true;
      if (entry.error && entry.updatedAt !== 0) return false;
    }
    const generation = entry.generation || 0;
    // 请求被中途取消（比如登录跳转、路由切换、网络抖动）是暂时的，
    // 自动重取一次，别把 "signal is aborted without reason" 这种原始报错直接甩给用户。
    // 只有取消/超时才重试，其他错（比如 500、权限）不重试。
    for (let attempt = 0; attempt < 2; attempt++) {
      const promise = fetcherRef.current();
      entry.promise = promise;
      try {
        const data = await promise;
        if (seq !== seqByKeyRef.current.get(key)) return true; // 过期请求丢弃，不覆盖新结果
        if ((entry.generation || 0) !== generation) {
          // 请求在途时数据又变了：这份结果可能已旧，留作占位并立刻重取。
          entry.data = data;
          entry.error = null;
          entry.updatedAt = 0;
          return refetch();
        }
        entry.data = data;
        entry.error = null;
        entry.updatedAt = Date.now();
        break;
      } catch (err) {
        const isAbort =
          !!err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "AbortError";
        const isTimeout =
          !!err && typeof err === "object" && "status" in err && (err as { status?: unknown }).status === 408;
        if ((isAbort || isTimeout) && attempt === 0) {
          if (entry.promise === promise) entry.promise = null;
          continue;
        }
        if (seq !== seqByKeyRef.current.get(key)) return true;
        // 失败保留原数据（entry.data 不清），只记错误供重试提示
        entry.error = err instanceof Error ? err : new Error(String(err));
        if (mounted.current) bump((n) => n + 1);
        return false;
      } finally {
        // 过期请求收尾不能清掉新请求的 promise 标记。
        if (entry.promise === promise) entry.promise = null;
        if (mounted.current) bump((n) => n + 1);
      }
    }
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // 同 key 已有在途请求时加入等待：发起方 bump 只重渲染它自己，
  // 加入方若不自己 bump，数据回来后界面会一直停在加载态。
  const joinInFlight = (): boolean => {
    const entry = getEntry();
    if (!entry.promise) return false;
    const join = (promise: Promise<T>) => {
      const done = () => {
        // 发起方可能因失效/取消立刻重取（entry.promise 已换新），
        // 继续加入新请求，否则加入方停在占位旧数上。
        if (entry.promise && entry.promise !== promise) {
          join(entry.promise);
        } else if (entry.updatedAt === 0 && key === currentKeyRef.current) {
          // 加入的请求是失效前发起的且没派生重取（如它失败了）：
          // 缓存仍标过期，自己补取一轮，别停在旧列表等手动刷新。
          void refetch();
        }
        if (mounted.current) bump((n) => n + 1);
      };
      void promise.then(done, done);
    };
    join(entry.promise);
    return true;
  };

  useEffect(() => {
    const entry = getEntry();
    // 同 key 请求已在途（别的组件先发起）：加入等待并在回来时重渲染。
    if (joinInFlight()) return;
    // 首访必取；已有数据时后台静默刷新（stale-while-revalidate）。
    // refetchOnMount 的页面（订单）进页必重取：客户改名后 60 秒内切回来，
    // 缓存里的旧 customerName 不能冒充现名，旧数只作占位、新数回来即换。
    if (!entry.data) refetch();
    else if (options?.refetchOnMount || Date.now() - entry.updatedAt > 60_000) refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const onVisible = () => { const e = getEntry(); if (document.visibilityState === "visible" && e.data && Date.now() - e.updatedAt > 15_000) void refetch(); };
    document.addEventListener("visibilitychange", onVisible); window.addEventListener("focus", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", onVisible); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // 订阅缓存失效：同一页内增删改后 invalidateQueries 删了缓存，
  // 这里收到通知就重新取数，列表不会一直转圈。
  useEffect(() => {
    const onInvalidated = (prefix?: string | string[]) => {
      if (key !== currentKeyRef.current) return;
      const prefixes = prefix === undefined ? undefined : Array.isArray(prefix) ? prefix : [prefix];
      if (prefixes && !prefixes.some((item) => key.startsWith(item))) return;
      const entry = getEntry();
      if (joinInFlight()) return;
      if (!entry.data || entry.updatedAt === 0) void refetch();
    };
    return subscribeCacheInvalidated(onInvalidated);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const entry = getEntry();
  const prevRef = useRef<{key:string;data:T|null}>({key,data:null});
  if (entry.data) prevRef.current={key,data:entry.data};
  const keepPrev = !entry.data && prevRef.current.data && prevRef.current.key!==key ? prevRef.current.data : null;
  return {
    data: entry.data ?? keepPrev,
    error: entry.error,
    loading: !entry.data && !keepPrev && !entry.error,
    stale: Boolean(keepPrev) || (Boolean(entry.data) && (entry.updatedAt === 0 || Date.now() - entry.updatedAt > 60_000)),
    refetch,
    setData: (updater) => { entry.data = updater(entry.data); entry.updatedAt = Date.now(); if (mounted.current) bump((n) => n + 1); },
  };
}
