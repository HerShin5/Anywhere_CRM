/**
 * 全局搜索（优化第二批，学 Twenty / Attio 的 Ctrl+K 命令面板）。
 * 顶栏入口 + Ctrl/Cmd+K 打开；分组结果（客户/线索/商机/订单/文件），
 * 键盘上下 + 回车跳转、Esc 关闭、防抖 300ms。权限由后端 /api/global-search 过滤，
 * 客户结果深链 /customers?id=，其余跳对应列表页。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiClient } from "../api";
import type { GlobalSearchItem, GlobalSearchResult } from "../api";
import { navigate } from "../router";
import { isImeComposing, isPlainEnter, useDebouncedValue } from "./ui";
import { ICONS } from "./icons";

const GROUPS: { key: keyof Omit<GlobalSearchResult, "q">; label: string; icon: string }[] = [
  { key: "customers", label: "客户", icon: "customers" },
  { key: "leads", label: "线索", icon: "leads" },
  { key: "deals", label: "商机", icon: "trending" },
  { key: "orders", label: "订单", icon: "package" },
  { key: "files", label: "文件", icon: "files" },
];

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const debounced = useDebouncedValue(keyword.trim(), 300);
  const [result, setResult] = useState<GlobalSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const entryRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(0);

  // 关闭后不把焦点留回入口按钮：否则入口出现焦点框，且紧接着按回车会把面板复开。
  // 输入框卸载后浏览器可能异步把焦点还给入口，故立即 + 下一帧各 blur 一次。
  const closeSearch = () => {
    setOpen(false);
    entryRef.current?.blur();
    requestAnimationFrame(() => entryRef.current?.blur());
  };

  // Ctrl/Cmd+K 全局唤起（输入框里也生效，命令面板惯例）；再按一次关闭。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) closeSearch();
        else setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setKeyword("");
    setResult(null);
    setError(null);
    setActive(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!debounced) {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    apiClient<GlobalSearchResult>(`/api/global-search?q=${encodeURIComponent(debounced)}`)
      .then((r) => {
        if (seqRef.current !== seq) return;
        setResult(r);
        setActive(0);
      })
      .catch((err) => {
        if (seqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : "搜索失败");
        setResult(null);
      })
      .finally(() => {
        if (seqRef.current === seq) setLoading(false);
      });
  }, [open, debounced]);

  const flat = useMemo(() => {
    if (!result) return [] as { group: string; icon: string; item: GlobalSearchItem }[];
    return GROUPS.flatMap((g) => (result[g.key] ?? []).map((item) => ({ group: g.label, icon: g.icon, item })));
  }, [result]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-gs-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (item: GlobalSearchItem) => {
    closeSearch();
    // 客户 path 后端已带 ?id= 深链；其余列表页补 ?id= 让目标页高亮该行/卡片。
    navigate(item.path.includes("?") ? item.path : `${item.path}?id=${encodeURIComponent(item.id)}`);
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    // 输入法组词中：回车是选词、上下是选候选、Esc 是取消组词，都不操作搜索结果。
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      closeSearch();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((v) => (flat.length ? (v + 1) % flat.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((v) => (flat.length ? (v - 1 + flat.length) % flat.length : 0));
    } else if (isPlainEnter(e)) {
      e.preventDefault();
      const hit = flat[active];
      if (hit) go(hit.item);
    }
  };

  const SearchIcon = ICONS.search;
  let runningIndex = -1;

  return (
    <>
      <button
        ref={entryRef}
        type="button"
        className="global-search-entry"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(true)}
        aria-label="全局搜索（Ctrl+K）"
        title="全局搜索（Ctrl+K）"
      >
        {SearchIcon ? <SearchIcon size={15} /> : null}
        <span className="global-search-entry-text">搜索客户、线索、商机…</span>
        <kbd className="global-search-kbd">Ctrl K</kbd>
      </button>

      {/* Portal 到 body：入口在顶栏内，顶栏 backdrop-filter 会让 fixed 遮罩只盖顶栏一块（大哥截图分割灰），必须脱离顶栏才能全屏虚化 */}
      {open && createPortal(
        <div className="gs-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeSearch(); }}>
          <div className="gs-panel" role="dialog" aria-modal="true" aria-label="全局搜索">
            <div className="gs-input-row">
              {SearchIcon ? <SearchIcon size={17} /> : null}
              <input
                ref={inputRef}
                className="gs-input"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                onKeyDown={onInputKey}
                placeholder="搜索客户、线索、商机、订单、文件…"
                aria-label="搜索关键词"
              />
              <kbd className="global-search-kbd">Esc</kbd>
            </div>
            <div className="gs-results" ref={listRef} role="listbox" aria-label="搜索结果">
              {!keyword.trim() && (
                <p className="gs-hint">输入关键词开始搜索，只显示你有权限看到的内容。↑↓ 选择，回车打开。</p>
              )}
              {keyword.trim() && loading && <p className="gs-hint">搜索中…</p>}
              {keyword.trim() && !loading && error && <p className="gs-hint is-error">搜索失败：{error}</p>}
              {keyword.trim() && !loading && !error && result && flat.length === 0 && (
                <p className="gs-hint">没有找到「{debounced}」相关的客户、线索、商机、订单或文件。</p>
              )}
              {result && GROUPS.map((g) => {
                const items = result[g.key] ?? [];
                if (items.length === 0) return null;
                const GroupIcon = ICONS[g.icon];
                return (
                  <div key={g.key} className="gs-group">
                    <div className="gs-group-label">{g.label}</div>
                    {items.map((item) => {
                      runningIndex += 1;
                      const idx = runningIndex;
                      return (
                        <button
                          key={`${g.key}-${item.id}`}
                          type="button"
                          role="option"
                          aria-selected={idx === active}
                          data-gs-index={idx}
                          className={`gs-item${idx === active ? " on" : ""}`}
                          onMouseEnter={() => setActive(idx)}
                          onClick={() => go(item)}
                        >
                          <span className="gs-item-icon" aria-hidden="true">{GroupIcon ? <GroupIcon size={15} /> : null}</span>
                          <span className="gs-item-main">
                            <span className="gs-item-title">{item.title}</span>
                            {item.subtitle && <span className="gs-item-sub">{item.subtitle}</span>}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
