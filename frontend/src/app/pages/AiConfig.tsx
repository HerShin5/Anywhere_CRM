/**
 * AI 配置：AI 引擎设置（调研 / 邮件来源、CLI 适配器与模型）+ 业务模型配置列表。
 * 引擎设置来自 GET /api/ai-engine/settings（routes/ai-engine.ts），保存走 PUT 同接口；
 * 模型配置来自 GET /api/tools/ai-config（routes/tools.ts）。
 * 注意：后端不返回任何密钥明文，本页也不展示、也不要求填写任何密钥。
 */
import { useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { NotEnabledNotice } from "../components/StatusNotice";
import { statusLabel } from "../labels";
import { AccordionSection } from "../components/Accordion";

interface AiEngineSettings {
  researchSource?: "crm" | "ai" | "cli";
  emailSource?: "template" | "ai" | "cli";
  cliAdapter?: "workbuddy" | "codex";
  cliModel?: string;
  cliEffort?: string;
  codexModel?: string;
  codexEffort?: string;
  cliWorkspace?: string;
  cliTimeoutSeconds?: number;
  runnerId?: string;
  updatedBy?: string;
  updatedAt?: string;
}

interface EngineRunner {
  id: string;
  name?: string;
  online?: boolean;
  capabilities?: string[];
}

interface AiEngineResponse {
  settings: AiEngineSettings;
  canManage: boolean;
  runners: EngineRunner[];
  cliReady: boolean;
  adapterAvailability?: Record<string, boolean>;
  cliModels?: string[];
  codexModels?: string[];
}

interface AiModelConfig {
  id: string;
  provider?: string;
  protocol?: string;
  name?: string;
  baseUrl?: string;
  model?: string;
  isDefault?: boolean;
  enabled?: boolean;
  temperature?: number;
  lastTestStatus?: string;
  lastTestMessage?: string;
}

interface ModelForm {
  name: string;
  provider: string;
  protocol: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  enabled: boolean;
  temperature: string;
}

const EMPTY_MODEL_FORM: ModelForm = {
  name: "",
  provider: "openai",
  protocol: "openai-compatible",
  baseUrl: "",
  model: "",
  apiKey: "",
  enabled: false,
  temperature: "0.1",
};

const SOURCE_LABEL: Record<string, string> = { crm: "CRM 数据", ai: "AI 模型", cli: "本地 CLI", template: "邮件模板" };

export function AiConfig() {
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [researchSource, setResearchSource] = useState("");
  const [emailSource, setEmailSource] = useState("");
  const [cliAdapter, setCliAdapter] = useState("");
  const [cliModel, setCliModel] = useState("");
  const [cliTimeout, setCliTimeout] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<AiModelConfig | null>(null);
  const [modelForm, setModelForm] = useState<ModelForm>(EMPTY_MODEL_FORM);
  const modelFormDirty = useEditDirty(editing?.id ?? null, modelForm);
  const [modelSaving, setModelSaving] = useState(false);
  const [modelError, setModelError] = useState("");
  const [modelMsg, setModelMsg] = useState("");
  const [busyModelId, setBusyModelId] = useState("");
  const q = useQuery("ai-config-engine", () => apiClient<AiEngineResponse>("/api/ai-engine/settings"));
  const exaQ = useQuery("ai-config-exa", () =>
    apiClient<{ configured: boolean; source: "page" | "env" | ""; canManage: boolean }>("/api/system-settings/exa"),
  );
  const [exaKey, setExaKey] = useState("");
  const [exaSaving, setExaSaving] = useState(false);
  const [exaError, setExaError] = useState("");
  const [exaMsg, setExaMsg] = useState("");
  const modelsQ = useQuery("ai-config-models", () =>
    apiClient<{ config: AiModelConfig | null; configs: AiModelConfig[] }>("/api/tools/ai-config"),
  );
  const settings = q.data?.settings;
  const configs = modelsQ.data?.configs ?? [];

  const settingsDirty = Boolean(settings) && (
    (researchSource && researchSource !== (settings?.researchSource || "")) ||
    (emailSource && emailSource !== (settings?.emailSource || "")) ||
    (cliAdapter && cliAdapter !== (settings?.cliAdapter || "")) ||
    (cliModel.trim() && cliModel.trim() !== (settings?.cliModel || "")) ||
    (cliTimeout.trim() && cliTimeout.trim() !== (settings?.cliTimeoutSeconds ? String(settings.cliTimeoutSeconds) : ""))
  );

  function fillFromLoaded() {
    if (!settings) return;
    setResearchSource(settings.researchSource || "");
    setEmailSource(settings.emailSource || "");
    setCliAdapter(settings.cliAdapter || "");
    setCliModel(settings.cliModel || "");
    setCliTimeout(settings.cliTimeoutSeconds ? String(settings.cliTimeoutSeconds) : "");
  }

  async function save() {
    setSaving(true);
    setFormError("");
    setFormMsg("");
    try {
      const body: Record<string, unknown> = {};
      if (researchSource) body.researchSource = researchSource;
      if (emailSource) body.emailSource = emailSource;
      if (cliAdapter) body.cliAdapter = cliAdapter;
      if (cliModel.trim()) body.cliModel = cliModel.trim();
      if (cliTimeout.trim()) body.cliTimeoutSeconds = Number(cliTimeout);
      await apiClient("/api/ai-engine/settings", { method: "PUT", body: JSON.stringify(body) });
      setFormMsg("AI 引擎设置已保存");
      invalidateQueries("ai-config-engine");
      await q.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  function openModelCreate() {
    setModelForm(EMPTY_MODEL_FORM);
    setModelError("");
    setModelMsg("");
    setShowCreate(true);
  }

  function openModelEdit(c: AiModelConfig) {
    setModelForm({
      name: c.name || "",
      provider: c.provider || "openai",
      protocol: c.protocol || "openai-compatible",
      baseUrl: c.baseUrl || "",
      model: c.model || "",
      apiKey: "",
      enabled: c.enabled ?? false,
      temperature: c.temperature !== undefined ? String(c.temperature) : "0.1",
    });
    setModelError("");
    setModelMsg("");
    setEditing(c);
  }

  function closeModelForm() {
    setShowCreate(false);
    setEditing(null);
    setModelForm(EMPTY_MODEL_FORM);
  }

  // 模型配置新建 / 编辑走同一个 POST 接口：带 id 即更新已有配置，不带 id 即新建；
  // apiKey 留空时后端保留原密钥（新建且启用时必须填写，否则后端 400）。
  async function saveModel() {
    if (!modelForm.name.trim()) {
      setModelError("请填写配置名称");
      return;
    }
    if (!modelForm.baseUrl.trim() || !/^https?:\/\//.test(modelForm.baseUrl.trim())) {
      setModelError("请填写有效的接口地址（http(s):// 开头）");
      return;
    }
    if (!modelForm.model.trim()) {
      setModelError("请填写模型名称");
      return;
    }
    if (showCreate && modelForm.enabled && !modelForm.apiKey.trim()) {
      setModelError("启用配置前必须填写 API Key");
      return;
    }
    setModelSaving(true);
    setModelError("");
    setModelMsg("");
    try {
      const body: Record<string, unknown> = {
        name: modelForm.name.trim(),
        provider: modelForm.provider.trim() || "openai",
        protocol: modelForm.protocol,
        baseUrl: modelForm.baseUrl.trim(),
        model: modelForm.model.trim(),
        enabled: modelForm.enabled,
        temperature: Number(modelForm.temperature) || 0.1,
      };
      if (editing) body.id = editing.id;
      if (modelForm.apiKey.trim()) body.apiKey = modelForm.apiKey.trim();
      await apiClient("/api/tools/ai-config", { method: "POST", body: JSON.stringify(body) });
      setModelMsg(editing ? "模型配置已更新" : "模型配置已创建");
      closeModelForm();
      invalidateQueries("ai-config-models");
      await modelsQ.refetch();
    } catch (err) {
      setModelError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setModelSaving(false);
    }
  }

  async function removeModel(c: AiModelConfig) {
    if (!await confirmDialog(`确定删除模型配置「${c.name || c.model || c.id}」吗？删除后使用该配置的功能将回退到默认配置。`, { danger: true })) return;
    setBusyModelId(c.id);
    setModelError("");
    setModelMsg("");
    try {
      await apiClient(`/api/tools/ai-config/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      setModelMsg("模型配置已删除");
      invalidateQueries("ai-config-models");
      await modelsQ.refetch();
    } catch (err) {
      setModelError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyModelId("");
    }
  }

  async function testModel(c: AiModelConfig) {
    setBusyModelId(c.id);
    setModelError("");
    setModelMsg("");
    try {
      const result = await apiClient<{ ok: boolean; message: string }>("/api/tools/ai-config/test", {
        method: "POST",
        body: JSON.stringify({ id: c.id }),
      });
      setModelMsg(result.ok ? `连通测试通过：${result.message}` : `连通测试失败：${result.message}`);
      invalidateQueries("ai-config-models");
      await modelsQ.refetch();
    } catch (err) {
      setModelError(err instanceof Error ? err.message : "测试失败");
    } finally {
      setBusyModelId("");
    }
  }

  async function saveExaKey() {
    if (!exaKey.trim()) { setExaError("请先粘贴 Exa API Key"); return; }
    setExaSaving(true); setExaError(""); setExaMsg("");
    try {
      await apiClient("/api/system-settings/exa", { method: "PUT", body: JSON.stringify({ apiKey: exaKey.trim() }) });
      setExaKey("");
      setExaMsg("Exa Key 已保存，AI 管家联网调研和获客搜索已开通");
      invalidateQueries("ai-config-exa");
      await exaQ.refetch();
    } catch (err) {
      setExaError(err instanceof Error ? err.message : "保存失败");
    } finally { setExaSaving(false); }
  }

  async function clearExaKey() {
    if (!await confirmDialog("确定清除页面里保存的 Exa Key 吗？清除后联网调研和获客搜索会停（服务器环境变量里有的话仍会用那个）。", { danger: true })) return;
    setExaSaving(true); setExaError(""); setExaMsg("");
    try {
      await apiClient("/api/system-settings/exa", { method: "PUT", body: JSON.stringify({ clear: true }) });
      setExaKey("");
      setExaMsg("页面保存的 Exa Key 已清除");
      invalidateQueries("ai-config-exa");
      await exaQ.refetch();
    } catch (err) {
      setExaError(err instanceof Error ? err.message : "清除失败");
    } finally { setExaSaving(false); }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>AI 配置</h1>
          <p>AI 引擎来源与模型配置 · 密钥由后端加密保存，本页不显示任何密钥</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return (await Promise.all([q.refetch(), modelsQ.refetch(), exaQ.refetch()])).every((v) => v !== false); }} />
          <Button magnetic onClick={openModelCreate}>新建模型配置</Button>
        </div>
      </div>

      {modelsQ.data && configs.length === 0 && (
        <NotEnabledNotice title="AI 模型未配置，AI 功能未开通。" badge="未配置">
          还没有可用的模型配置，AI 管家/写信/背调等会明确报错或退回模板，不会假装生成。
          点右上角「新建模型配置」填供应商与密钥（密钥只存服务端）后开通。
        </NotEnabledNotice>
      )}

      {formError && <ErrorState error={new Error(formError)} />}
      {modelError && <ErrorState error={new Error(modelError)} />}
      {modelMsg && (
        <Card>
          <span>{modelMsg}</span>
        </Card>
      )}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <AccordionSection title="AI 引擎设置" summary={q.data ? (q.data.cliReady ? "本地工具可用" : "本地工具未就绪") : "加载中…"} hideCardHead><Card title="AI 引擎设置" extra={q.data ? <Badge tone={q.data.cliReady ? "green" : "amber"} dot>{q.data.cliReady ? "本地工具可用" : "本地工具未就绪"}</Badge> : undefined}>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !settings ? (
          <EmptyState title="暂无 AI 引擎设置" hint="后端未返回设置，请稍后再试。" />
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              当前：调研来源 {SOURCE_LABEL[settings.researchSource || ""] || statusLabel(settings.researchSource, "未设置")} · 邮件来源{" "}
              {SOURCE_LABEL[settings.emailSource || ""] || statusLabel(settings.emailSource, "未设置")} · 适配器{" "}
              {settings.cliAdapter ? "本地命令行工具" : "未设置"} · 模型 {settings.cliModel || "跟随默认"} · 超时{" "}
              {settings.cliTimeoutSeconds ? `${settings.cliTimeoutSeconds} 秒` : "—"}
              {!q.data?.canManage ? "（当前账号没有系统设置权限，只能查看）" : ""}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <label>
                调研来源
                <Select
                  value={researchSource || settings.researchSource || ""}
                  onChange={(e) => setResearchSource(e.target.value)}
                  style={{ width: 160, marginTop: 4 }}
                >
                  <option value="crm">CRM 数据</option>
                  <option value="ai">AI 模型</option>
                  <option value="cli">本地 CLI</option>
                </Select>
              </label>
              <label>
                邮件来源
                <Select
                  value={emailSource || settings.emailSource || ""}
                  onChange={(e) => setEmailSource(e.target.value)}
                  style={{ width: 160, marginTop: 4 }}
                >
                  <option value="template">邮件模板</option>
                  <option value="ai">AI 模型</option>
                  <option value="cli">本地 CLI</option>
                </Select>
              </label>
              <label>
                CLI 适配器
                <Select
                  value={cliAdapter || settings.cliAdapter || ""}
                  onChange={(e) => setCliAdapter(e.target.value)}
                  style={{ width: 160, marginTop: 4 }}
                >
                  <option value="workbuddy">Workbuddy</option>
                  <option value="codex">Codex</option>
                </Select>
              </label>
              <label>
                CLI 模型
                <Input
                  placeholder="留空跟随默认"
                  value={cliModel || settings.cliModel || ""}
                  onChange={(e) => setCliModel(e.target.value)}
                  style={{ width: 200, marginTop: 4 }}
                  list="ai-cli-models"
                />
                <datalist id="ai-cli-models">
                  {(q.data?.cliModels || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </label>
              <label>
                超时（秒）
                <Input
                  value={cliTimeout || (settings.cliTimeoutSeconds ? String(settings.cliTimeoutSeconds) : "")}
                  onChange={(e) => setCliTimeout(e.target.value)}
                  style={{ width: 120, marginTop: 4 }}
                  inputMode="numeric"
                />
              </label>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={save} disabled={saving || !q.data?.canManage || !settingsDirty}>
                保存设置
              </Button>
              <Button variant="subtle" onClick={fillFromLoaded}>
                恢复当前值
              </Button>
            </div>
            <div>
              <h4 style={{ margin: "8px 0" }}>执行器（Runner）</h4>
              {(q.data?.runners ?? []).length === 0 ? (
                <p style={{ color: "var(--muted)", fontSize: 13 }}>暂无在线执行器</p>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {q.data!.runners.map((r) => (
                    <li key={r.id}>
                      {r.name || r.id} ·{" "}
                      <Badge tone={r.online ? "green" : "muted"} dot>{r.online ? "在线" : "离线"}</Badge>{" "}
                      {(r.capabilities || []).join("、") || "无能力标签"}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Card></AccordionSection>

      <AccordionSection title="联网搜索（Exa）" summary={exaQ.data ? (exaQ.data.configured ? "已开通" : "未开通") : "加载中…"} defaultOpen hideCardHead><Card title="联网搜索（Exa）" extra={exaQ.data ? <Badge tone={exaQ.data.configured ? "green" : "amber"} dot>{exaQ.data.configured ? "已开通" : "未开通"}</Badge> : undefined}>
        {exaQ.loading ? (
          <Spinner />
        ) : exaQ.error ? (
          <ErrorState error={exaQ.error} onRetry={() => exaQ.refetch()} />
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              {exaQ.data?.configured
                ? exaQ.data.source === "page"
                  ? "已开通：Key 已在本页保存，AI 管家能联网查国家风险、客户背调，也能语义找潜在客户。密钥加密保存，本页不回显。"
                  : "已开通：正在用服务器环境变量里的 Key。也可以在下面填一个，填了就以页面保存的为准。"
                : "未开通：还没配 Key，AI 管家查不了外部信息、也找不到新客户公司。去 exa.ai 注册拿到 API Key，粘到下面保存即可（每月约 2500 次免费，不用绑卡）。"}
            </p>
            <label style={{ display: "grid", gap: 4, fontSize: 13, maxWidth: 520 }}>
              Exa API Key
              <Input type="password" autoComplete="new-password" value={exaKey} onChange={(e) => setExaKey(e.target.value)} placeholder={exaQ.data?.configured ? "已保存，填新的可替换；不填不改动" : "粘贴 Exa API Key"} />
            </label>
            {exaError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{exaError}</p>}
            {exaMsg && <p style={{ margin: 0, fontSize: 13 }}>{exaMsg}</p>}
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={saveExaKey} disabled={exaSaving || !exaKey.trim()}>{exaSaving ? "保存中…" : "保存 Key"}</Button>
              {exaQ.data?.source === "page" && (
                <Button variant="subtle" onClick={clearExaKey} disabled={exaSaving}>清除已保存的 Key</Button>
              )}
            </div>
          </div>
        )}
      </Card></AccordionSection>

      <AccordionSection title="业务模型配置" summary="各业务场景用的模型" defaultOpen hideCardHead><Card title="业务模型配置">
        {modelsQ.loading ? (
          <Spinner />
        ) : modelsQ.error ? (
          <ErrorState error={modelsQ.error} onRetry={() => modelsQ.refetch()} />
        ) : configs.length === 0 ? (
          <EmptyState title="没有模型配置" hint="点右上角「新建模型配置」添加第一个配置；密钥只保存在服务端，不会在这里显示。" />
        ) : (
          <Table<AiModelConfig>
            columns={[
              { key: "name", label: "名称", render: (c) => <span className="cell-primary">{c.name || "—"}</span> },
              { key: "provider", label: "供应商", render: (c) => c.provider || "—" },
              { key: "protocol", label: "协议", render: (c) => c.protocol || "—" },
              { key: "model", label: "模型", render: (c) => c.model || "—" },
              { key: "baseUrl", label: "接口地址", render: (c) => /example\.(invalid|com)/.test(c.baseUrl || "") ? "未开通（占位地址，需填真实接口）" : c.baseUrl || "未配置" },
              {
                key: "enabled",
                label: "启用",
                render: (c) => <Badge tone={c.enabled ? "green" : "muted"} dot>{c.enabled ? "已启用" : "未启用"}</Badge>,
              },
              {
                key: "lastTestStatus",
                label: "连通测试",
                render: (c) =>
                  !c.lastTestStatus || c.lastTestStatus === "untested"
                    ? "未测试"
                    : c.lastTestStatus === "passed"
                      ? <Badge tone="green" dot>通过</Badge>
                      : <Badge tone="rose" dot>失败</Badge>,
              },
              {
                key: "isDefault",
                label: "默认",
                render: (c) => (c.isDefault ? <Badge tone="muted">默认</Badge> : "—"),
              },
              {
                key: "actions",
                label: "操作",
                render: (c) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" disabled={busyModelId === c.id} onClick={() => testModel(c)}>测试连通</button>
                    <button className="btn btn-ghost" disabled={busyModelId === c.id} onClick={() => openModelEdit(c)}>编辑</button>
                    <button className="btn btn-ghost" disabled={busyModelId === c.id} onClick={() => removeModel(c)}>删除</button>
                  </span>
                ),
              },
            ]}
            rows={configs}
          />
        )}
      </Card></AccordionSection>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建模型配置" : `编辑模型配置：${editing?.name || editing?.model}`} onClose={closeModelForm}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              配置名称 *
              <Input value={modelForm.name} onChange={(e) => setModelForm({ ...modelForm, name: e.target.value })} placeholder="例如：主业务模型" />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                供应商
                <Input value={modelForm.provider} onChange={(e) => setModelForm({ ...modelForm, provider: e.target.value })} style={{ width: 160 }} placeholder="openai" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                协议
                <Select value={modelForm.protocol} onChange={(e) => setModelForm({ ...modelForm, protocol: e.target.value })} style={{ width: 180 }}>
                  <option value="openai-compatible">OpenAI 兼容</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="gemini">Gemini</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              接口地址 *
              <Input value={modelForm.baseUrl} onChange={(e) => setModelForm({ ...modelForm, baseUrl: e.target.value })} placeholder="https://api.example.com/v1" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              模型 *
              <Input value={modelForm.model} onChange={(e) => setModelForm({ ...modelForm, model: e.target.value })} placeholder="例如：gpt-4o-mini" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              API Key {showCreate ? "" : "（留空保留原密钥）"}
              <Input type="password" autoComplete="new-password" value={modelForm.apiKey} onChange={(e) => setModelForm({ ...modelForm, apiKey: e.target.value })} placeholder={showCreate ? "启用配置前必须填写" : "留空则不修改原密钥"} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" checked={modelForm.enabled} onChange={(e) => setModelForm({ ...modelForm, enabled: e.target.checked })} />
                启用该配置
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                温度（0-2）
                <Input value={modelForm.temperature} onChange={(e) => setModelForm({ ...modelForm, temperature: e.target.value })} style={{ width: 100 }} inputMode="decimal" />
              </label>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              接口地址只允许公网 HTTPS 地址；密钥只保存在服务端，本页永不回显。
            </p>
            {modelError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{modelError}</p>}
            <div className="modal-actions">
              <Button onClick={closeModelForm}>取消</Button>
              <Button onClick={saveModel} disabled={modelSaving || !modelFormDirty}>{modelSaving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
