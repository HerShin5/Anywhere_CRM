/**
 * 保存视图（优化第二批，学 Twenty / Attio 的命名视图切换）。
 * 后端 /api/saved-views 按用户隔离：只能看/删自己的，同名 409、每范围上限 20。
 * 本组件只负责切换/保存/删除，筛选状态本身由页面持有，应用视图时把 filters 交回页面恢复。
 */
import { useState } from "react";
import { apiClient, ApiError } from "../api";
import type { SavedView, SavedViewFilters } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "./Toast";
import { Button, Input, Modal, ModalCancelButton, isPlainEnter } from "./ui";
import { confirmDialog } from "./Confirm";

export function SavedViewsBar({
  scope,
  currentFilters,
  onApply,
}: {
  scope: "customers" | "leads";
  currentFilters: SavedViewFilters;
  /** 应用视图：filters 为空对象 = 默认视图（页面恢复默认筛选）。 */
  onApply: (filters: SavedViewFilters) => void;
}) {
  const toast = useToast();
  const q = useQuery(`saved-views-${scope}`, () =>
    apiClient<{ views: SavedView[] }>(`/api/saved-views?scope=${scope}`),
  );
  const views = q.data?.views ?? [];
  const [activeId, setActiveId] = useState<string>("default");
  const [showSave, setShowSave] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // 无权限（如财务看线索视图）后端 403：整条不显示，不泄露也不报错刷屏。
  if (q.error instanceof ApiError && q.error.status === 403) return null;

  const apply = (view: SavedView | null) => {
    setActiveId(view ? view.id : "default");
    onApply(view ? view.filters : {});
  };

  const save = async () => {
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setSaveError("先给视图起个名字。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const r = await apiClient<{ view: SavedView }>("/api/saved-views", {
        method: "POST",
        body: JSON.stringify({ name: trimmed, scope, filters: currentFilters }),
      });
      invalidateQueries(`saved-views-${scope}`);
      await q.refetch();
      setActiveId(r.view.id);
      setShowSave(false);
      setName("");
      toast.success(`视图「${trimmed}」已保存，下次点它就能恢复这组筛选。`);
    } catch (err) {
      // 同名 409 / 超上限 409 原样明示，不假装保存成功。
      setSaveError(err instanceof Error ? err.message : "保存视图失败");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (view: SavedView) => {
    if (!await confirmDialog(`删除保存视图「${view.name}」吗？只删视图，不删任何客户/线索数据。`, { danger: true })) return;
    try {
      await apiClient(`/api/saved-views/${encodeURIComponent(view.id)}`, { method: "DELETE" });
      invalidateQueries(`saved-views-${scope}`);
      await q.refetch();
      // 删掉正在用的视图只取消选中，当前筛选/范围保持不动（不能 apply 默认视图把「全部客户」重置回「我的客户」）。
      if (activeId === view.id) setActiveId("default");
      toast.success(`视图「${view.name}」已删除。`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除视图失败");
    }
  };

  return (
    <div className="saved-views" aria-label="保存视图">
      <span className="saved-views-label">视图</span>
      <button
        type="button"
        className={`saved-view-chip${activeId === "default" ? " on" : ""}`}
        aria-pressed={activeId === "default"}
        onClick={() => apply(null)}
      >
        默认视图
      </button>
      {views.map((v) => (
        <span key={v.id} className={`saved-view-chip-wrap${activeId === v.id ? " on" : ""}`}>
          <button
            type="button"
            className="saved-view-chip-main"
            aria-pressed={activeId === v.id}
            title={`应用视图「${v.name}」`}
            onClick={() => apply(v)}
          >
            {v.name}
          </button>
          <button
            type="button"
            className="saved-view-chip-del"
            aria-label={`删除视图 ${v.name}`}
            title="删除视图"
            onClick={() => remove(v)}
          >
            ×
          </button>
        </span>
      ))}
      {q.loading && <span className="saved-views-hint">加载视图…</span>}
      {q.error && !(q.error instanceof ApiError && q.error.status === 403) && (
        <span className="saved-views-hint is-error">视图加载失败：{q.error.message}</span>
      )}
      <Button variant="subtle" className="saved-views-save" onClick={() => { setSaveError(null); setShowSave(true); }}>
        保存当前筛选
      </Button>

      {showSave && (
        <Modal title="保存当前筛选为视图" onClose={() => setShowSave(false)} dirty={Boolean(name.trim())} busy={saving}>
          <div className="field">
            <label>视图名字 *</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (isPlainEnter(e)) void save(); }}
              placeholder="例如：我的待联系客户"
              maxLength={40}
              autoFocus
            />
          </div>
          <p style={{ fontSize: 13, color: "var(--muted)", margin: "4px 0 0" }}>
            只保存筛选条件（范围/签页/关键词等），不复制数据；视图只你自己能看到，最多 20 个。
          </p>
          {saveError && <p style={{ color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
          <div className="modal-actions" style={{ marginTop: 16 }}>
            <ModalCancelButton disabled={saving} />
            <Button onClick={save} disabled={saving || !name.trim()}>{saving ? "保存中…" : "保存视图"}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
