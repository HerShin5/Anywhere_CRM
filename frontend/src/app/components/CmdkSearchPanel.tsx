/**
 * 全局搜索命令面板内核（cmdk 1.1.1 锁版本）：分组/键盘上下/回车/Esc/无结果
 * 交给 cmdk 的 Command 原语，搜索请求与权限过滤仍走后端 /api/global-search。
 * 只被 GlobalSearch 打开面板时以 React.lazy 引入，不进主包。
 * shouldFilter=false：结果已是后端按关键词+权限筛好的，cmdk 不再二次过滤。
 */
import { Command } from "cmdk";
import type { GlobalSearchItem, GlobalSearchResult } from "../api";
import { ICONS } from "./icons";

const GROUPS: { key: keyof Omit<GlobalSearchResult, "q">; label: string; icon: string }[] = [
  { key: "customers", label: "客户", icon: "customers" },
  { key: "leads", label: "线索", icon: "leads" },
  { key: "deals", label: "商机", icon: "trending" },
  { key: "orders", label: "订单", icon: "package" },
  { key: "files", label: "文件", icon: "files" },
];

export function CmdkSearchPanel({
  keyword,
  onKeyword,
  result,
  loading,
  error,
  debounced,
  onGo,
  onClose,
}: {
  keyword: string;
  onKeyword: (v: string) => void;
  result: GlobalSearchResult | null;
  loading: boolean;
  error: string | null;
  debounced: string;
  onGo: (item: GlobalSearchItem) => void;
  onClose: () => void;
}) {
  const SearchIcon = ICONS.search;
  const flatCount = result ? GROUPS.reduce((n, g) => n + (result[g.key]?.length ?? 0), 0) : 0;
  return (
    <Command
      className="gs-command"
      label="全局搜索"
      shouldFilter={false}
      loop
      onKeyDownCapture={(e) => {
        // 输入法组词中回车是选词、Esc 是取消组词，都不操作搜索结果。
        if (e.nativeEvent.isComposing && (e.key === "Enter" || e.key === "Escape")) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="gs-input-row">
        {SearchIcon ? <SearchIcon size={17} /> : null}
        <Command.Input
          className="gs-input"
          value={keyword}
          onValueChange={onKeyword}
          placeholder="搜索客户、线索、商机、订单、文件…"
          aria-label="搜索关键词"
          autoFocus
        />
        <kbd className="global-search-kbd">Esc</kbd>
      </div>
      <Command.List className="gs-results" aria-label="搜索结果">
        {!keyword.trim() && (
          <p className="gs-hint">输入关键词开始搜索，只显示你有权限看到的内容。↑↓ 选择，回车打开。</p>
        )}
        {keyword.trim() && loading && <Command.Loading><p className="gs-hint">搜索中…</p></Command.Loading>}
        {keyword.trim() && !loading && error && <p className="gs-hint is-error">搜索失败：{error}</p>}
        {keyword.trim() && !loading && !error && result && flatCount === 0 && (
          <Command.Empty>
            <p className="gs-hint">没有找到「{debounced}」相关的客户、线索、商机、订单或文件。</p>
          </Command.Empty>
        )}
        {result && GROUPS.map((g) => {
          const items = result[g.key] ?? [];
          if (items.length === 0) return null;
          const GroupIcon = ICONS[g.icon];
          return (
            <Command.Group key={g.key} heading={g.label} className="gs-group">
              {items.map((item) => (
                <Command.Item
                  key={`${g.key}-${item.id}`}
                  value={`${g.key}-${item.id}`}
                  className="gs-item"
                  onSelect={() => onGo(item)}
                >
                  <span className="gs-item-icon" aria-hidden="true">{GroupIcon ? <GroupIcon size={15} /> : null}</span>
                  <span className="gs-item-main">
                    <span className="gs-item-title">{item.title}</span>
                    {item.subtitle && <span className="gs-item-sub">{item.subtitle}</span>}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          );
        })}
      </Command.List>
    </Command>
  );
}
