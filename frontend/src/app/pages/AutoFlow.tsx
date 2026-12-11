/**
 * 自动流获客：定时自动搜客规则（触发间隔 / 搜索源 / 自动同步进 CRM）。
 * 旧版：frontend/src/modules/auto-flow.ts（获客→背调→写信→发送→回信监控的
 * 流水线，状态存在浏览器 localStorage，本页只移植其中后端有接口的部分：
 * 自动搜客规则 + 手动触发；背调 / 写信 / 发送仍在旧版）。
 * 后端：GET/POST/PATCH /api/auto-search/configs、POST /api/auto-search/configs/:id/run、
 *       DELETE /api/auto-search/configs/:id、GET /api/auto-search/stats。
 * 缺口：后端没有启用 / 停用接口（PATCH 只接受创建时的字段，status 不在其中，
 * 且列表只返回 active 的配置），停用即删除配置；intervalHours 定时调度
 * 尚未实现，当前为手动触发（见 backend/src/routes/auto-search.ts 注释）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { NotEnabledNotice } from "../components/StatusNotice";
import { statusLabel } from "../labels";

interface AutoSearchConfig {
  id: string;
  name: string;
  industry: string;
  regions: string[];
  keywords: string[];
  companySize?: "small" | "medium" | "large";
  sources: string[];
  limitPerRun: number;
  intervalHours: number;
  autoSyncToCrm: boolean;
  status: string;
  createdAt: string;
}

interface AutoSearchStats {
  totalRuns?: number;
  totalCandidates?: number;
  totalSynced?: number;
  [key: string]: unknown;
}

const SOURCE_LABEL: Record<string, string> = {
  google_maps: "Google 地图",
  linkedin: "LinkedIn",
  industry_sites: "行业网站",
  ai_web_search: "AI 网页搜索",
};

const SIZE_LABEL: Record<string, string> = {
  small: "小",
  medium: "中",
  large: "大",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

const emptyForm = {
  name: "",
  industry: "",
  regions: "",
  keywords: "",
  companySize: "",
  sources: ["google_maps"] as string[],
  limitPerRun: "20",
  intervalHours: "24",
  autoSync: true,
};

export function AutoFlow() {
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<AutoSearchConfig | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  const q = useQuery("auto-search-configs", () =>
    apiClient<{ ok: boolean; configs: AutoSearchConfig[] }>("/api/auto-search/configs"),
  );
  const statsQ = useQuery("auto-search-stats", () =>
    apiClient<{ ok: boolean; stats: AutoSearchStats }>("/api/auto-search/stats"),
  );
  const configs = q.data?.configs ?? [];
  const stats = statsQ.data?.stats;

  const statsText = useMemo(() => {
    if (!stats) return "";
    const parts: string[] = [];
    if (typeof stats.totalRuns === "number") parts.push(`累计运行 ${stats.totalRuns} 次`);
    if (typeof stats.totalCandidates === "number") parts.push(`累计候选 ${stats.totalCandidates} 条`);
    if (typeof stats.totalSynced === "number") parts.push(`已同步线索 ${stats.totalSynced} 条`);
    return parts.join(" · ");
  }, [stats]);

  async function refresh() {
    invalidateQueries("auto-search-configs");
    await q.refetch();
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(c: AutoSearchConfig) {
    setEditing(c);
    setForm({
      name: c.name,
      industry: c.industry,
      regions: (c.regions || []).join("、"),
      keywords: (c.keywords || []).join("、"),
      companySize: c.companySize || "",
      sources: c.sources || ["google_maps"],
      limitPerRun: String(c.limitPerRun ?? 20),
      intervalHours: String(c.intervalHours ?? 24),
      autoSync: c.autoSyncToCrm,
    });
    setFormError("");
    setShowCreate(false);
  }

  function toggleSource(id: string) {
    setForm((f) => ({
      ...f,
      sources: f.sources.includes(id) ? f.sources.filter((s) => s !== id) : [...f.sources, id],
    }));
  }

  async function save() {
    const regionList = form.regions.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    const keywordList = form.keywords.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    if (!form.name.trim() || !form.industry.trim() || !regionList.length || !keywordList.length || !form.sources.length) {
      setFormError("请填写名称、行业、地区、关键词，并至少选一个搜索源");
      return;
    }
    setFormError("");
    setSaving(true);
    const payload = {
      name: form.name.trim(),
      industry: form.industry.trim(),
      regions: regionList,
      keywords: keywordList,
      companySize: form.companySize || undefined,
      sources: form.sources,
      limitPerRun: Math.max(1, Math.min(100, Number(form.limitPerRun) || 20)),
      intervalHours: Math.max(1, Math.min(168, Number(form.intervalHours) || 24)),
      autoSyncToCrm: form.autoSync,
    };
    try {
      if (editing) {
        await apiClient(`/api/auto-search/configs/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setNotice("规则已更新。");
      } else {
        await apiClient("/api/auto-search/configs", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setNotice("规则已创建。定时调度尚未实现，请手动点“立即运行”。");
      }
      closeModal();
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function runNow(id: string) {
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      const res = await apiClient<{ ok: boolean; message?: string }>(`/api/auto-search/configs/${encodeURIComponent(id)}/run`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice(res.message || "搜索任务已启动，后台执行中，可在候选里查看结果。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "启动失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(c: AutoSearchConfig) {
    if (!await confirmDialog(`停用并删除自动搜客规则「${c.name}」？已跑出的候选不受影响。`, { danger: true })) return;
    setBusyId(c.id);
    setFormError("");
    try {
      await apiClient(`/api/auto-search/configs/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      setNotice("规则已删除。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>自动流获客</h1>
          <p>
            {q.data ? `${configs.length} 条自动搜客规则` : "加载中"}
            {statsText ? ` · ${statsText}` : ""} · 定时自动跑尚未开通，当前手动触发
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建规则</Button>
        </div>
      </div>

      <NotEnabledNotice title="定时自动获客未开通（建设中）。" badge="建设中">
        规则可以先建好、手动点「立即运行」搜客；「每 N 小时自动跑」的定时调度后端还没接通，
        间隔设置暂时不生效。停用即删除规则（后端没有单独的停用开关），不影响已跑出的候选和线索。
      </NotEnabledNotice>

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && <ErrorState error={new Error(formError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : configs.length === 0 ? (
          <EmptyState title="没有自动搜客规则" hint="点右上角“新建规则”建好条件，手动点「立即运行」搜客；定时自动跑建设中。" />
        ) : (
          <Table<AutoSearchConfig>
            columns={[
              {
                key: "name",
                label: "规则",
                render: (c) => (
                  <span className="cell-primary">
                    {c.name}
                    <span style={{ display: "block", fontWeight: 400, color: "var(--muted)" }}>
                      {c.industry}
                      {c.companySize ? ` · ${SIZE_LABEL[c.companySize] || "不限规模"}企业` : ""} · 计划每 {c.intervalHours} 小时（定时未开通）
                    </span>
                  </span>
                ),
              },
              { key: "regions", label: "地区", render: (c) => c.regions.join("、") || "—" },
              { key: "keywords", label: "关键词", render: (c) => c.keywords.join("、") || "—" },
              {
                key: "sources",
                label: "搜索源",
                render: (c) => (
                  <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {c.sources.map((s) => (
                      <span key={s} className="chip">
                        {SOURCE_LABEL[s] || s}
                      </span>
                    ))}
                  </span>
                ),
              },
              {
                key: "autoSyncToCrm",
                label: "同步目标",
                render: (c) => <Badge tone={c.autoSyncToCrm ? "green" : "muted"} dot>{c.autoSyncToCrm ? "自动同步为线索" : "仅留候选"}</Badge>,
              },
              {
                key: "status",
                label: "状态",
                render: (c) => <Badge tone={c.status === "active" ? "green" : "muted"} dot>{statusLabel(c.status)}</Badge>,
              },
              { key: "createdAt", label: "创建时间", render: (c) => fmt(c.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (c) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" disabled={busyId === c.id} onClick={() => runNow(c.id)}>
                      立即运行
                    </Button>
                    <Button variant="subtle" disabled={busyId === c.id} onClick={() => openEdit(c)}>
                      编辑
                    </Button>
                    <Button variant="danger" disabled={busyId === c.id} onClick={() => remove(c)}>
                      停用
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={configs}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建自动搜客规则" : `编辑规则：${editing?.name}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                规则名称 *
                <Input
                  placeholder="例如：美国越野配件经销商"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  style={{ width: "100%" }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                行业 *
                <Input
                  placeholder="例如：汽车配件"
                  value={form.industry}
                  onChange={(e) => setForm({ ...form, industry: e.target.value })}
                  style={{ width: "100%" }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                企业规模
                <Select value={form.companySize} onChange={(e) => setForm({ ...form, companySize: e.target.value })} style={{ width: 140 }}>
                  <option value="">不限</option>
                  <option value="small">小</option>
                  <option value="medium">中</option>
                  <option value="large">大</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              地区（逗号分隔）*
              <Input
                placeholder="例如：美国、德国"
                value={form.regions}
                onChange={(e) => setForm({ ...form, regions: e.target.value })}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              关键词（逗号分隔）*
              <Input
                placeholder="例如：off-road accessories, 4x4 parts"
                value={form.keywords}
                onChange={(e) => setForm({ ...form, keywords: e.target.value })}
              />
            </label>
            <div style={{ fontSize: 13 }}>
              <div style={{ marginBottom: 6 }}>搜索源</div>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                {Object.entries(SOURCE_LABEL).map(([id, label]) => (
                  <label key={id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="checkbox" checked={form.sources.includes(id)} onChange={() => toggleSource(id)} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                每次最多条数
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={form.limitPerRun}
                  onChange={(e) => setForm({ ...form, limitPerRun: e.target.value })}
                  style={{ width: 160 }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                间隔（小时）
                <Input
                  type="number"
                  min={1}
                  max={168}
                  value={form.intervalHours}
                  onChange={(e) => setForm({ ...form, intervalHours: e.target.value })}
                  style={{ width: 160 }}
                />
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 22, fontSize: 13 }}>
                <input type="checkbox" checked={form.autoSync} onChange={(e) => setForm({ ...form, autoSync: e.target.checked })} />
                自动同步为线索
              </label>
            </div>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving || !form.name.trim()}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
