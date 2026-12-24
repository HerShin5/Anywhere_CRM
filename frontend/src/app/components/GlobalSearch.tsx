/**
 * 全局搜索（Ctrl+K 命令面板，内核 cmdk 1.1.1 懒加载）。
 * 顶栏入口 + Ctrl/Cmd+K 打开；分组结果（客户/线索/商机/订单/文件），
 * 键盘上下 + 回车跳转、Esc 关闭、防抖 300ms。权限由后端 /api/global-search 过滤，
 * 客户结果深链 /customers?id=，其余跳对应列表页。
 */
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiClient } from "../api";
import type { GlobalSearchItem, GlobalSearchResult } from "../api";
import { navigate } from "../router";
import { clearRadixOverlayResidue, useDebouncedValue } from "./ui";
import { ICONS } from "./icons";

const CmdkSearchPanel = lazy(() => import("./CmdkSearchPanel").then((m) => ({ default: m.CmdkSearchPanel })));

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const debounced = useDebouncedValue(keyword.trim(), 300);
  const [result, setResult] = useState<GlobalSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entryRef = useRef<HTMLButtonElement | null>(null);
  const seqRef = useRef(0);

  // 关闭后不把焦点留回入口按钮：否则入口出现焦点框，且紧接着按回车会把面板复开。
  // 输入框卸载后浏览器可能异步把焦点还给入口，故立即 + 下一帧各 blur 一次。
  const closeSearch = () => {
    setOpen(false);
    clearRadixOverlayResidue();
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

  const go = (item: GlobalSearchItem) => {
    closeSearch();
    // 客户 path 后端已带 ?id= 深链；其余列表页补 ?id= 让目标页高亮该行/卡片。
    navigate(item.path.includes("?") ? item.path : `${item.path}?id=${encodeURIComponent(item.id)}`);
  };

  const SearchIcon = ICONS.search;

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
            <Suspense fallback={<p className="gs-hint">搜索面板加载中…</p>}>
              <CmdkSearchPanel
                keyword={keyword}
                onKeyword={setKeyword}
                result={result}
                loading={loading}
                error={error}
                debounced={debounced}
                onGo={go}
                onClose={closeSearch}
              />
            </Suspense>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
