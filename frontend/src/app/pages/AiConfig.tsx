/**
 * AI 配置：AI 引擎设置（调研 / 邮件来源、CLI 适配器与模型）+ 业务模型配置列表。
 * 引擎设置来自 GET /api/ai-engine/settings（routes/ai-engine.ts），保存走 PUT 同接口；
 * 模型配置来自 GET /api/tools/ai-config（routes/tools.ts）。
 * 注意：后端不返回任何密钥明文，本页也不展示、也不要求填写任何密钥。
 */
import { useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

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
}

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
  const q = useQuery("ai-config-engine", () => apiClient<AiEngineResponse>("/api/ai-engine/settings"));
  const modelsQ = useQuery("ai-config-models", () =>
    apiClient<{ config: AiModelConfig | null; configs: AiModelConfig[] }>("/api/tools/ai-config"),
  );
  const settings = q.data?.settings;
  const configs = modelsQ.data?.configs ?? [];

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

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>AI 配置</h1>
          <p>AI 引擎来源与模型配置 · 密钥由后端加密保存，本页不显示任何密钥</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            invalidateQueries("ai-config");
            q.refetch();
            modelsQ.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <Card title="AI 引擎设置" extra={q.data ? <Badge tone={q.data.cliReady ? "green" : "amber"}>{q.data.cliReady ? "CLI 可用" : "CLI 未就绪"}</Badge> : undefined}>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !settings ? (
          <EmptyState title="暂无 AI 引擎设置" hint="后端未返回设置，请稍后再试。" />
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--hatch-widget-muted)" }}>
              当前：调研来源 {SOURCE_LABEL[settings.researchSource || ""] || settings.researchSource || "—"} · 邮件来源{" "}
              {SOURCE_LABEL[settings.emailSource || ""] || settings.emailSource || "—"} · 适配器{" "}
              {settings.cliAdapter || "—"} · 模型 {settings.cliModel || "跟随默认"} · 超时{" "}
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
              <Button onClick={save} disabled={saving || !q.data?.canManage}>
                保存设置
              </Button>
              <Button variant="subtle" onClick={fillFromLoaded}>
                恢复当前值
              </Button>
            </div>
            <div>
              <h4 style={{ margin: "8px 0" }}>执行器（Runner）</h4>
              {(q.data?.runners ?? []).length === 0 ? (
                <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>暂无在线执行器</p>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {q.data!.runners.map((r) => (
                    <li key={r.id}>
                      {r.name || r.id} ·{" "}
                      <Badge tone={r.online ? "green" : "muted"}>{r.online ? "在线" : "离线"}</Badge>{" "}
                      {(r.capabilities || []).join("、") || "无能力标签"}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Card>

      <Card title="业务模型配置">
        {modelsQ.loading ? (
          <Spinner />
        ) : modelsQ.error ? (
          <ErrorState error={modelsQ.error} onRetry={() => modelsQ.refetch()} />
        ) : configs.length === 0 ? (
          <EmptyState title="没有模型配置" hint="模型配置在旧版小工具中维护；密钥不会在这里显示。" />
        ) : (
          <Table<AiModelConfig>
            columns={[
              { key: "name", label: "名称", render: (c) => <span className="cell-primary">{c.name || "—"}</span> },
              { key: "provider", label: "供应商", render: (c) => c.provider || "—" },
              { key: "protocol", label: "协议", render: (c) => c.protocol || "—" },
              { key: "model", label: "模型", render: (c) => c.model || "—" },
              { key: "baseUrl", label: "接口地址", render: (c) => c.baseUrl || "—" },
              {
                key: "isDefault",
                label: "默认",
                render: (c) => (c.isDefault ? <Badge tone="brand">默认</Badge> : "—"),
              },
            ]}
            rows={configs}
          />
        )}
      </Card>
    </div>
  );
}
