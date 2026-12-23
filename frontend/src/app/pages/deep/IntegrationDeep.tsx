/**
 * 集成中心深水（大修第2件 B批）：挂在原「集成中心」页内。
 * 连接器目录/授权（OAuth 跳转 + API 凭据）、连接暂停/恢复/断开/重新授权、
 * 工具审核（批准/拒绝/测试）、执行审批、Google/Microsoft 邮件与日历、本地运行器配对。
 * 全部照后端 /api/integrations/* 真实接口接（复用 frontend/src/integrations 的类型化客户端）；
 * 集成服务未启用、无权限、外部账号未授权时后端明确报错，界面原样显示，不假装成功。
 * 工具批准只走后端既有审核接口，不在本页放开任何 Agent 写权限。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiClient } from "../../api";
import { Badge, Button, Card, EmptyState, Input, Select, Spinner, RefreshButton } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import { DateTimePicker } from "../../components/DatePicker";
import {
  createIntegrationClient,
  type IntegrationApproval,
  type IntegrationAuthTransaction,
  type IntegrationCatalogItem,
  type IntegrationConnection,
  type IntegrationTool,
  type LocalRunner,
} from "../../../integrations/integration-api";
import {
  CustomerSelect, DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge,
  Unavailable, asObj, errMsg, fmtTime, s, splitList, type AnyObj,
} from "./DeepShared";

const client = createIntegrationClient(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
  const method = (init.method || "GET").toUpperCase();
  const body = init.body ?? (method === "GET" || method === "HEAD" ? undefined : "{}");
  return apiClient<T>(path, { ...init, body });
});

function useLoader<T>(fn: () => Promise<T>, deps: unknown[] = [], auto = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const fnRef = useRef(fn); fnRef.current = fn;
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await fnRef.current()); setError(""); }
    catch (e) { setError(errMsg(e, "加载失败")); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { if (auto) void reload(); }, [reload, auto]);
  return { data, error, loading, reload };
}

type TabKey = "connectors" | "tools" | "workspace" | "runner";

export function IntegrationDeep() {
  const [tab, setTab] = useState<TabKey>("connectors");
  return (
    <Card title="连接器与外部账号（高级）" sub="授权、工具审批、Google/Microsoft、本地运行器">
      <div className="deep-grid">
        <DeepTabs<TabKey>
          tabs={[
            { key: "connectors", label: "连接器与连接" },
            { key: "tools", label: "工具与审批" },
            { key: "workspace", label: "Google / Microsoft" },
            { key: "runner", label: "本地运行器" },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "connectors" ? <ConnectorsTab /> : null}
        {tab === "tools" ? <ToolsTab /> : null}
        {tab === "workspace" ? <WorkspaceTab /> : null}
        {tab === "runner" ? <RunnerTab /> : null}
      </div>
    </Card>
  );
}

const CONN_STATUS: Record<string, string> = {
  draft: "草稿", authorizing: "待授权", pending_confirmation: "待确认账号",
  discovering: "发现工具中", pending_review: "待审核工具", active: "已连接",
  degraded: "异常降级", paused: "已暂停", reauthorization_required: "需重新授权",
  failed: "失败", disconnecting: "断开中", disconnected: "已断开", connected: "已连接", none: "未配置", not_connected: "未连接",
};
const AUTH_LABEL: Record<string, string> = {
  oauth2: "OAuth 授权", api_token: "API 凭据", none: "无需凭据", future: "尚未开放",
};

function ConnectorsTab() {
  const catalogQ = useLoader(() => client.catalog());
  const connsQ = useLoader(() => client.connections());
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [scope, setScope] = useState<"personal" | "team">("personal");
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [tx, setTx] = useState<IntegrationAuthTransaction | null>(null);
  const [reCredsFor, setReCredsFor] = useState("");
  const [reCreds, setReCreds] = useState<Record<string, string>>({});

  const catalog = catalogQ.data ?? [];
  const conns = connsQ.data ?? [];
  const selected = catalog.find((c) => c.id === selectedId) ?? null;
  const connectorName = useCallback(
    (id: string) => catalog.find((c) => c.id === id)?.name || id,
    [catalog],
  );
  const connectorOf = useCallback(
    (conn: IntegrationConnection) => catalog.find((c) => c.id === conn.connectorId) ?? null,
    [catalog],
  );

  async function refreshAll() {
    await Promise.all([catalogQ.reload(), connsQ.reload()]);
  }

  async function act(label: string, fn: () => Promise<unknown>, okText: string) {
    setBusy(label); setError(""); setNotice("");
    try {
      await fn();
      setNotice(okText);
      await connsQ.reload();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  async function startOAuth(connId: string) {
    setBusy(`oauth-${connId}`); setError(""); setNotice("");
    try {
      const t = await client.startAuthorization(connId);
      setTx(t);
      setNotice(t.authorizationUrl
        ? "授权链接已生成，点下方链接去外部平台完成授权，回来后点「刷新授权状态」。"
        : "授权准备中（后台在生成授权链接），稍等几秒点「刷新授权状态」。");
    } catch (e) { setError(errMsg(e, "开始授权失败")); }
    finally { setBusy(""); }
  }

  async function pollTx() {
    if (!tx) return;
    setBusy("poll"); setError("");
    try {
      const t = await client.authTransaction(tx.id);
      setTx(t);
      if (t.status === "completed") setNotice("外部授权已完成，点连接上的「确认账号」完成接入。");
      else if (t.status === "failed" || t.status === "expired") setError(`授权${t.status === "failed" ? "失败" : "已过期"}，请重新开始授权。`);
      await connsQ.reload();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  // 授权事务进行中时自动轮询状态（生成链接/回调完成），不用用户反复点。
  useEffect(() => {
    if (!tx || ["completed", "failed", "expired", "consumed"].includes(tx.status)) return;
    const timer = window.setInterval(() => { void pollTx(); }, 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx?.id, tx?.status]);

  async function createConnection() {
    if (!selected) return;
    const fields = selected.manifest.credentialFields ?? [];
    const credentials: Record<string, string> = {};
    for (const f of fields) {
      const v = (creds[f.key] || "").trim();
      if (!v) { setError(`请填写「${f.label}」`); return; }
      credentials[f.key] = v;
    }
    setBusy("create"); setError(""); setNotice("");
    try {
      const conn = await client.createConnection({
        connectorId: selected.id, scope,
        displayName: displayName.trim() || selected.name,
        credentials: fields.length ? credentials : undefined,
      });
      setCreds({}); setDisplayName("");
      await connsQ.reload();
      if (conn.status === "authorizing") {
        setNotice("连接已建，正在生成外部授权链接…");
        await startOAuth(conn.id);
      } else {
        setNotice(`连接已建（状态：${CONN_STATUS[conn.status] || conn.status}）。工具发现完成后到「工具与审批」审核只读工具。`);
      }
    } catch (e) { setError(errMsg(e, "创建连接失败")); }
    finally { setBusy(""); }
  }

  if (catalogQ.loading || connsQ.loading) return <Spinner />;
  if (catalogQ.error) {
    return (
      <div className="deep-grid">
        <Unavailable
          title="集成服务当前不可用"
          hint={`${catalogQ.error}。若提示未启用：需在服务器配置集成控制面（MySQL + Redis + 集成凭据密钥 + OAuth 回调地址）后重启后端；若提示无权限：当前账号缺少 integration.read 权限，请管理员在角色权限里开通。`}
        />
        <RowActions><SmallButton onClick={() => void refreshAll()}>重试</SmallButton></RowActions>
      </div>
    );
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      {connsQ.error ? <Notice error={`连接列表加载失败：${connsQ.error}`} /> : null}

      <div className="deep-item">
        <div className="deep-item-head"><strong>新建连接</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="连接器">
            <Select value={selectedId} onChange={(e) => { setSelectedId(e.target.value); setCreds({}); }}>
              <option value="">请选择连接器</option>
              {catalog.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}（{AUTH_LABEL[c.manifest.authentication] || c.manifest.authentication}
                  {c.manifest.stage !== "available" ? " · 规划中" : ""}）
                </option>
              ))}
            </Select>
          </Field>
          <Field label="显示名称">
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={selected?.name || "例如：公司 Google 账号"} />
          </Field>
          <Field label="范围" hint="团队连接需要 integration.connect 的团队级权限">
            <Select value={scope} onChange={(e) => setScope(e.target.value as "personal" | "team")}>
              <option value="personal">个人（只有我能用）</option>
              <option value="team">团队（全团队可用）</option>
            </Select>
          </Field>
        </div>
        {selected ? (
          <div className="deep-grid" style={{ marginTop: 8 }}>
            <Kv rows={[
              ["说明", selected.description || "—"],
              ["认证方式", AUTH_LABEL[selected.manifest.authentication] || selected.manifest.authentication],
              ["阶段", selected.manifest.stage === "available" ? "可连接" : `规划中（${selected.manifest.stage}），暂不能连接`],
              ["允许访问的域名", (selected.manifest.approvedHosts ?? []).join("、") || "—"],
            ]} />
            {(selected.manifest.credentialFields ?? []).map((f) => (
              <Field key={f.key} label={f.label} hint={f.help || undefined}>
                <Input
                  type="password" autoComplete="off"
                  value={creds[f.key] || ""}
                  onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
                  placeholder={`填写${f.label}（加密保存，不回显）`}
                />
              </Field>
            ))}
            {selected.manifest.authentication === "oauth2" ? (
              <p className="deep-muted" style={{ margin: 0 }}>
                点「创建并授权」后会生成外部平台授权链接，用要接入的账号在新标签页完成授权，再回来确认账号。
                若服务器未配置 OAuth 回调地址或连接器缺少客户端标识，这里会明确报错，不会假装连上。
              </p>
            ) : null}
            <RowActions>
              <Button
                className="deep-btn"
                disabled={busy === "create" || selected.manifest.stage !== "available"}
                onClick={() => void createConnection()}
              >
                {selected.manifest.authentication === "oauth2" ? "创建并授权" : "创建连接"}
              </Button>
            </RowActions>
          </div>
        ) : <p className="deep-muted">先选一个连接器。目录里标「规划中」的还没开放连接。</p>}
      </div>

      {tx ? (
        <div className="deep-item">
          <div className="deep-item-head">
            <strong>外部授权进度</strong>
            <StatusBadge value={tx.status} />
          </div>
          <Kv rows={[
            ["授权域名", tx.authorizationHost || "—"],
            ["申请权限", (tx.requestedScopes ?? []).join("、") || "—"],
            ["过期时间", fmtTime(tx.expiresAt)],
          ]} />
          <RowActions>
            {tx.authorizationUrl ? (
              <a href={tx.authorizationUrl} target="_blank" rel="noreferrer">打开外部平台授权页 ↗</a>
            ) : <span className="deep-muted">授权链接生成中…</span>}
            <RefreshButton small label="刷新授权状态" disabled={busy === "poll"} onRefresh={async () => { await pollTx(); }} />
          </RowActions>
        </div>
      ) : null}

      <div className="deep-list">
        <div className="deep-item-head">
          <strong>已有连接（{conns.length}）</strong>
          <RefreshButton small onRefresh={async () => { await refreshAll(); }} />
        </div>
        {conns.length === 0 ? (
          <EmptyState title="还没有连接" hint="在上方选连接器创建第一个连接。" />
        ) : conns.map((conn) => {
          const connector = connectorOf(conn);
          const fields = connector?.manifest.credentialFields ?? [];
          return (
            <div key={conn.id} className="deep-item">
              <div className="deep-item-head">
                <strong>{conn.displayName || connectorName(conn.connectorId)}</strong>
                <Badge tone={conn.status === "active" ? "green" : conn.status === "paused" ? "amber" : "muted"} dot>
                  {CONN_STATUS[conn.status] || conn.status}
                </Badge>
              </div>
              <Kv rows={[
                ["连接器", connectorName(conn.connectorId)],
                ["范围", conn.scope === "team" ? "团队" : conn.scope === "platform" ? "平台" : "个人"],
                ["最近健康检查", conn.lastHealthAt ? `${fmtTime(conn.lastHealthAt)}（${conn.lastHealthLatencyMs}ms）` : ""],
                ["最近错误", conn.lastErrorMessage || ""],
                ["更新时间", fmtTime(conn.updatedAt)],
              ]} />
              <RowActions>
                {conn.status === "authorizing" ? (
                  <SmallButton disabled={busy === `oauth-${conn.id}`} onClick={() => void startOAuth(conn.id)}>开始 / 继续授权</SmallButton>
                ) : null}
                {conn.status === "pending_confirmation" ? (
                  <SmallButton onClick={() => void act(`confirm-${conn.id}`, () => client.confirmAuthorization(conn.id, tx?.connectionId === conn.id ? tx.id : ""), "账号已确认，正在发现工具；完成后到「工具与审批」审核。")}>确认账号</SmallButton>
                ) : null}
                {["reauthorization_required", "failed"].includes(conn.status) && connector?.manifest.authentication !== "api_token" ? (
                  <SmallButton onClick={() => void act(`reauth-${conn.id}`, async () => { const t = await client.reauthorizeConnection(conn.id); setTx(t); }, "已重新开始授权，见上方授权进度。")}>重新授权</SmallButton>
                ) : null}
                {conn.status === "reauthorization_required" && connector?.manifest.authentication === "api_token" ? (
                  <SmallButton onClick={() => { setReCredsFor(reCredsFor === conn.id ? "" : conn.id); setReCreds({}); }}>更新 API 凭据</SmallButton>
                ) : null}
                {["active", "pending_review"].includes(conn.status) ? (
                  <SmallButton onClick={() => void act(`pause-${conn.id}`, () => client.pauseConnection(conn.id), "连接已暂停，待审批的调用已取消。")}>暂停</SmallButton>
                ) : null}
                {conn.status === "paused" ? (
                  <SmallButton onClick={() => void act(`resume-${conn.id}`, () => client.resumeConnection(conn.id), "连接已恢复。")}>恢复</SmallButton>
                ) : null}
                {["active", "degraded", "pending_review"].includes(conn.status) ? (
                  <SmallButton onClick={() => void act(`refresh-${conn.id}`, () => client.refreshTools(conn.id), "已排队重新发现工具，稍后到「工具与审批」查看。")}>重新发现工具</SmallButton>
                ) : null}
                {conn.status !== "disconnected" && conn.status !== "disconnecting" ? (
                  <SmallButton
                    danger
                    onClick={async () => {
                      if (!await confirmDialog(`断开「${conn.displayName}」？外部凭据会被撤销清理，之后要重新授权才能再连。`, { danger: true })) return;
                      await act(`disc-${conn.id}`, () => client.disconnectConnection(conn.id), "已发起断开。");
                    }}
                  >断开</SmallButton>
                ) : null}
              </RowActions>
              {reCredsFor === conn.id ? (
                <div className="deep-grid" style={{ marginTop: 8 }}>
                  {fields.map((f) => (
                    <Field key={f.key} label={f.label} hint={f.help || undefined}>
                      <Input type="password" autoComplete="off" value={reCreds[f.key] || ""}
                        onChange={(e) => setReCreds({ ...reCreds, [f.key]: e.target.value })} placeholder={`新的${f.label}`} />
                    </Field>
                  ))}
                  <RowActions>
                    <SmallButton disabled={fields.every((f) => !(reCreds[f.key] || "").trim())} onClick={() => void act(`recred-${conn.id}`, async () => {
                      await client.replaceApiCredentials(conn.id, reCreds);
                      setReCredsFor(""); setReCreds({});
                    }, "凭据已更新，正在重新发现工具。")}>保存新凭据</SmallButton>
                  </RowActions>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ToolsTab() {
  const toolsQ = useLoader(() => client.tools());
  const approvalsQ = useLoader(() => client.approvals());
  const connsQ = useLoader(() => client.connections());
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [reviewFor, setReviewFor] = useState("");
  const [form, setForm] = useState({
    stableAlias: "", riskLevel: 1, permissionCode: "integration.execute",
    fieldAllowlist: "", dailyCallLimit: 100, approvalPolicy: "risk_based" as "risk_based" | "always",
    dataClasses: ["public", "business", "personal"] as string[],
  });
  const [testResult, setTestResult] = useState<AnyObj | null>(null);

  const tools = toolsQ.data ?? [];
  const approvals = approvalsQ.data ?? [];
  const connName = (id: string) => (connsQ.data ?? []).find((c) => c.id === id)?.displayName || id;

  async function refreshAll() {
    await Promise.all([toolsQ.reload(), approvalsQ.reload(), connsQ.reload()]);
  }
  async function act(label: string, fn: () => Promise<unknown>, okText: string) {
    setBusy(label); setError(""); setNotice("");
    try { await fn(); setNotice(okText); await refreshAll(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  function openReview(tool: IntegrationTool) {
    setReviewFor(tool.id);
    setForm({
      stableAlias: tool.stableAlias || tool.remoteName.toLowerCase().replace(/[^a-z0-9._:-]+/g, "-").replace(/^[^a-z]+/, "tool-"),
      riskLevel: tool.riskLevel ?? 1,
      permissionCode: tool.permissionCode || "integration.execute",
      fieldAllowlist: "", dailyCallLimit: 100, approvalPolicy: "risk_based",
      dataClasses: ["public", "business", "personal"],
    });
  }

  async function approveTool(tool: IntegrationTool) {
    if (!await confirmDialog(
      `批准工具「${tool.displayName || tool.remoteName}」？批准后 Agent 才能按你填的风险等级、字段白名单和每日上限调用它；这不会放开其他写权限。`,
    )) return;
    await act(`approve-${tool.id}`, () => client.approveTool(tool.id, {
      stableAlias: form.stableAlias.trim(),
      riskLevel: form.riskLevel,
      permissionCode: form.permissionCode.trim(),
      fieldAllowlist: splitList(form.fieldAllowlist),
      dailyCallLimit: form.dailyCallLimit,
      allowedDataClasses: form.dataClasses as Array<"public" | "business" | "personal" | "sensitive">,
      approvalPolicy: form.approvalPolicy,
      completionEvidence: [],
    }), "工具已批准。连接恢复/启用后即可被调用。");
    setReviewFor("");
  }

  if (toolsQ.loading) return <Spinner />;
  if (toolsQ.error) {
    return (
      <div className="deep-grid">
        <Unavailable title="工具列表不可用" hint={`${toolsQ.error}。先在「连接器与连接」把连接建好并完成授权，工具发现后会出现在这里。`} />
        <RowActions><SmallButton onClick={() => void refreshAll()}>重试</SmallButton></RowActions>
      </div>
    );
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <p className="deep-muted" style={{ margin: 0 }}>
        工具必须人工审核批准后 Agent 才能调用。风险等级 R0–R5 越高越严；字段白名单留空表示不限制字段（高风险工具建议填）。
        执行审批是单次调用的人工放行，批准只对那一次调用生效。
      </p>

      <div className="deep-list">
        <div className="deep-item-head"><strong>工具（{tools.length}）</strong><RefreshButton small onRefresh={async () => { await refreshAll(); }} /></div>
        {tools.length === 0 ? (
          <EmptyState title="还没有发现工具" hint="连接完成授权并发现工具后，这里会出现待审核工具。" />
        ) : tools.map((tool) => (
          <div key={tool.id} className="deep-item">
            <div className="deep-item-head">
              <strong>{tool.displayName || tool.remoteName}</strong>
              <StatusBadge value={tool.status} />
            </div>
            <Kv rows={[
              ["连接", connName(tool.connectionId)],
              ["远程名 / 别名", `${tool.remoteName}${tool.stableAlias ? ` / ${tool.stableAlias}` : ""}`],
              ["说明", tool.description || ""],
              ["风险等级", `R${tool.riskLevel ?? "?"}`],
              ["权限码", tool.permissionCode || ""],
              ["更新时间", fmtTime(tool.updatedAt)],
            ]} />
            <RowActions>
              {tool.status !== "approved" && tool.status !== "active" ? (
                <SmallButton onClick={() => openReview(tool)}>审核批准…</SmallButton>
              ) : null}
              {tool.status !== "rejected" ? (
                <SmallButton danger onClick={async () => {
                  if (!await confirmDialog(`拒绝工具「${tool.displayName || tool.remoteName}」？Agent 将不能调用它。`, { danger: true })) return;
                  await act(`reject-${tool.id}`, () => client.rejectTool(tool.id, "人工审核拒绝"), "工具已拒绝。");
                }}>拒绝</SmallButton>
              ) : null}
              <SmallButton disabled={busy === `test-${tool.id}`} onClick={async () => {
                setBusy(`test-${tool.id}`); setError(""); setNotice(""); setTestResult(null);
                try {
                  const call = await client.testTool(tool.id);
                  setTestResult(call as unknown as AnyObj);
                  setNotice("测试调用已发起，结果见下方（异步执行时状态可能还在进行中，刷新可看最新）。");
                  await toolsQ.reload();
                } catch (e) { setError(errMsg(e, "测试失败")); }
                finally { setBusy(""); }
              }}>测试</SmallButton>
            </RowActions>
            {reviewFor === tool.id ? (
              <div className="deep-grid" style={{ marginTop: 8 }}>
                <div className="deep-cols">
                  <Field label="稳定别名" hint="小写字母开头，可含 . _ : -">
                    <Input value={form.stableAlias} onChange={(e) => setForm({ ...form, stableAlias: e.target.value })} />
                  </Field>
                  <Field label="风险等级 R0–R5">
                    <Select value={form.riskLevel} onChange={(e) => setForm({ ...form, riskLevel: Number(e.target.value) })}>
                      {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>R{n}</option>)}
                    </Select>
                  </Field>
                  <Field label="权限码">
                    <Input value={form.permissionCode} onChange={(e) => setForm({ ...form, permissionCode: e.target.value })} />
                  </Field>
                  <Field label="每日调用上限">
                    <Input type="number" min={1} max={10000} value={form.dailyCallLimit}
                      onChange={(e) => setForm({ ...form, dailyCallLimit: Number(e.target.value) || 100 })} />
                  </Field>
                  <Field label="字段白名单" hint="逗号分隔；留空不限制">
                    <Input value={form.fieldAllowlist} onChange={(e) => setForm({ ...form, fieldAllowlist: e.target.value })} placeholder="例如：id, name, email" />
                  </Field>
                  <Field label="审批策略">
                    <Select value={form.approvalPolicy} onChange={(e) => setForm({ ...form, approvalPolicy: e.target.value as "risk_based" | "always" })}>
                      <option value="risk_based">按风险（高风险才需人工批）</option>
                      <option value="always">每次调用都要人工批</option>
                    </Select>
                  </Field>
                </div>
                <div className="deep-actions">
                  <span className="deep-muted">允许的数据类别：</span>
                  {(["public", "business", "personal", "sensitive"] as const).map((dc) => (
                    <label key={dc} className="deep-check">
                      <input type="checkbox" checked={form.dataClasses.includes(dc)}
                        onChange={(e) => setForm({
                          ...form,
                          dataClasses: e.target.checked ? [...form.dataClasses, dc] : form.dataClasses.filter((x) => x !== dc),
                        })} />
                      {{ public: "公开", business: "业务", personal: "个人", sensitive: "敏感" }[dc]}
                    </label>
                  ))}
                </div>
                <RowActions>
                  <Button className="deep-btn" disabled={!form.stableAlias.trim() || !form.permissionCode.trim() || form.dataClasses.length === 0}
                    onClick={() => void approveTool(tool)}>批准该工具</Button>
                  <SmallButton onClick={() => setReviewFor("")}>取消</SmallButton>
                </RowActions>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {testResult ? <JsonView title="测试调用结果（原文）" data={testResult} /> : null}

      <div className="deep-list">
        <div className="deep-item-head"><strong>执行审批（{approvals.length}）</strong></div>
        {approvalsQ.error ? <Notice error={`审批列表加载失败：${approvalsQ.error}`} /> : null}
        {approvals.length === 0 ? (
          <EmptyState title="没有待审批的调用" hint="高风险工具被调用时会先停在这里等人工放行。" />
        ) : approvals.map((ap: IntegrationApproval) => (
          <div key={ap.id} className="deep-item">
            <div className="deep-item-head">
              <strong>{ap.tool?.displayName || ap.tool?.remoteName || "工具调用"}</strong>
              <StatusBadge value={ap.status} />
            </div>
            <Kv rows={[
              ["连接", ap.connectionName || connName(ap.connectionId)],
              ["风险等级", `R${ap.riskLevel}`],
              ["发起人", ap.requestedBy],
              ["过期时间", fmtTime(ap.expiresAt)],
              ["创建时间", fmtTime(ap.createdAt)],
            ]} />
            <JsonView title="冻结的调用参数（原文，批准后按此执行）" data={ap.frozenInput ?? ap.inputSummary} />
            {ap.status === "pending" ? (
              <RowActions>
                <SmallButton onClick={async () => {
                  if (!await confirmDialog("批准这一次调用？将按上方冻结参数真实执行外部操作。")) return;
                  await act(`ap-ok-${ap.id}`, () => client.approveExecution(ap.id), "已批准并排队执行。");
                }}>批准执行</SmallButton>
                <SmallButton danger onClick={async () => {
                  if (!await confirmDialog("拒绝这一次调用？", { danger: true })) return;
                  await act(`ap-no-${ap.id}`, () => client.rejectExecution(ap.id, "人工拒绝"), "已拒绝。");
                }}>拒绝</SmallButton>
              </RowActions>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function WorkspaceTab() {
  const [provider, setProvider] = useState<"google" | "microsoft">("google");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [keyword, setKeyword] = useState("");
  const [messages, setMessages] = useState<AnyObj[]>([]);
  const [messageDetail, setMessageDetail] = useState<AnyObj | null>(null);
  const [sendForm, setSendForm] = useState({ customerId: "", to: "", subject: "", body: "" });
  const [calForm, setCalForm] = useState({ start: "", end: "", customerId: "", subject: "", attendees: "", location: "" });
  const [calResult, setCalResult] = useState<AnyObj | null>(null);
  const [availResult, setAvailResult] = useState<AnyObj | null>(null);
  const label = provider === "google" ? "Google" : "Microsoft";
  const connsQ = useLoader(() => client.connections());
  const connected = (connsQ.data ?? []).some((c) => c.status === "active" && c.connectorId.toLowerCase().includes(provider));
  const unavailable = !connsQ.loading && !connected;

  async function run(label2: string, fn: () => Promise<void>) {
    setBusy(label2); setError(""); setNotice("");
    try { await fn(); }
    catch (e) {
      setError(`${errMsg(e)}（若提示未连接/未授权：先到「连接器与连接」把 ${label} 账号授权连上；发信/建日程还要求关联客户）`);
    } finally { setBusy(""); }
  }

  const searchMail = () => run("search", async () => {
    const res = provider === "google"
      ? await client.searchGoogleMail({ query: keyword.trim() || undefined, pageSize: 25 })
      : await client.searchMicrosoftMail({ query: keyword.trim() || undefined, pageSize: 25 });
    setMessages((res.messages ?? []) as unknown as AnyObj[]);
    setNotice(`已从 ${label} 邮箱拉到 ${res.messages?.length ?? 0} 封（状态 ${res.status}）。`);
  });

  const openMessage = (id: string) => run(`msg-${id}`, async () => {
    const detail = provider === "google" ? await client.googleMessage(id) : await client.microsoftMessage(id);
    setMessageDetail(detail as AnyObj);
  });

  const sendMail = () => run("send", async () => {
    if (!await confirmDialog(`用 ${label} 邮箱发送这封邮件给 ${sendForm.to}？这是真实对外发送。`)) return;
    const input = {
      customerId: sendForm.customerId.trim(),
      to: splitList(sendForm.to),
      subject: sendForm.subject.trim(),
      body: sendForm.body,
    };
    const res = provider === "google" ? await client.sendGoogleMail(input) : await client.sendMicrosoftMail(input);
    setNotice(res.approvalRequired
      ? "已提交，等待人工审批后才会真正发送（到「工具与审批」批准）。"
      : `发送已受理（调用 ${res.call?.id || ""}，状态 ${res.call?.status || ""}）。`);
  });

  const calRange = () => {
    const start = calForm.start ? new Date(calForm.start) : new Date();
    const end = calForm.end ? new Date(calForm.end) : new Date(start.getTime() + 7 * 86_400_000);
    return { startUtc: start.toISOString(), endUtc: end.toISOString(), timeZone: "Asia/Shanghai" };
  };

  const listEvents = () => run("events", async () => {
    const res = provider === "google"
      ? await client.googleCalendarEvents({ ...calRange(), pageSize: 25 })
      : await client.microsoftCalendarEvents({ ...calRange(), pageSize: 25 });
    setCalResult(res as AnyObj);
    setNotice(`已拉取 ${label} 日历日程，见下方原文。`);
  });

  const checkAvailability = () => run("avail", async () => {
    const schedules = splitList(calForm.attendees);
    if (!schedules.length) { setError("先在「参会人邮箱」填要查忙闲的邮箱"); return; }
    const res = provider === "google"
      ? await client.googleAvailability({ schedules, ...calRange(), intervalMinutes: 30 })
      : await client.microsoftAvailability({ schedules, ...calRange(), intervalMinutes: 30 });
    setAvailResult(res as AnyObj);
    setNotice("忙闲查询完成，见下方原文。");
  });

  const createEvent = () => run("create-event", async () => {
    if (!calForm.start || !calForm.end) { setError("建日程要填开始和结束时间"); return; }
    if (!await confirmDialog(`在 ${label} 日历创建日程「${calForm.subject}」并邀请 ${calForm.attendees || "（无参会人）"}？`)) return;
    const input = {
      customerId: calForm.customerId.trim(),
      subject: calForm.subject.trim(),
      startUtc: new Date(calForm.start).toISOString(),
      endUtc: new Date(calForm.end).toISOString(),
      timeZone: "Asia/Shanghai",
      attendees: splitList(calForm.attendees),
      location: calForm.location.trim() || undefined,
    };
    const res = provider === "google" ? await client.createGoogleEvent(input) : await client.createMicrosoftEvent(input);
    setNotice(res.approvalRequired
      ? "已提交，等待人工审批后才会真正创建（到「工具与审批」批准）。"
      : `创建已受理（调用 ${res.call?.id || ""}，状态 ${res.call?.status || ""}）。`);
  });

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <DeepTabs<"google" | "microsoft">
        tabs={[{ key: "google", label: "Google 邮箱/日历" }, { key: "microsoft", label: "Microsoft 邮箱/日历" }]}
        value={provider}
        onChange={(k) => { setProvider(k); setMessages([]); setMessageDetail(null); setCalResult(null); setAvailResult(null); }}
      />
      <p className="deep-muted" style={{ margin: 0 }}>
        {unavailable
          ? `${label} 账号还没连接，下面的邮件/日历表单已禁用；先去「连接器与连接」授权连上，回来这里自动可用。`
          : `这里用的是已授权连接的 ${label} 账号。发信和建日程必须关联一个 CRM 客户（从下拉里选），高风险调用会先进人工审批。`}
      </p>

      <div className="deep-item">
        <div className="deep-item-head"><strong>{label} 邮件</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="搜索关键词">
            <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="主题/发件人关键词，留空看收件箱" />
          </Field>
        </div>
        <RowActions>
          <SmallButton disabled={busy === "search" || unavailable} onClick={() => void searchMail()}>拉取邮件</SmallButton>
        </RowActions>
        <div className="deep-list" style={{ marginTop: 8 }}>
          {messages.map((m) => {
            const from = asObj(asObj(m.from ?? m.sender).emailAddress);
            const match = asObj(m.crmMatch);
            return (
              <div key={s(m.id)} className="deep-item">
                <div className="deep-item-head">
                  <strong>{s(m.subject) || "（无主题）"}</strong>
                  <span className="deep-muted">{fmtTime(m.receivedAt)}</span>
                </div>
                <Kv rows={[
                  ["发件人", `${s(from.name)} ${s(from.address)}`.trim()],
                  ["摘要", s(m.bodyPreview)],
                  ["CRM 匹配", s(match.status) || ""],
                  ["未读", m.isRead === false ? "是" : ""],
                ]} />
                <RowActions>
                  <SmallButton disabled={busy === `msg-${s(m.id)}`} onClick={() => void openMessage(s(m.id))}>看全文</SmallButton>
                </RowActions>
              </div>
            );
          })}
        </div>
        {messageDetail ? <JsonView title="邮件全文（原文）" data={messageDetail} /> : null}

        <div className="deep-cols" style={{ marginTop: 12 }}>
          <Field label="关联客户 *" hint="发信必须关联客户，防乱发">
            <CustomerSelect value={sendForm.customerId} onChange={(id) => setSendForm({ ...sendForm, customerId: id })} />
          </Field>
          <Field label="收件人 *">
            <Input value={sendForm.to} onChange={(e) => setSendForm({ ...sendForm, to: e.target.value })} placeholder="邮箱，多个逗号分隔" />
          </Field>
          <Field label="主题 *">
            <Input value={sendForm.subject} onChange={(e) => setSendForm({ ...sendForm, subject: e.target.value })} />
          </Field>
        </div>
        <Field label="正文 *">
          <textarea className="input" rows={4} style={{ width: "100%" }} value={sendForm.body}
            onChange={(e) => setSendForm({ ...sendForm, body: e.target.value })} />
        </Field>
        <RowActions>
          <Button className="deep-btn" disabled={unavailable || busy === "send" || !sendForm.customerId.trim() || !sendForm.to.trim() || !sendForm.subject.trim() || !sendForm.body.trim()}
            onClick={() => void sendMail()}>用 {label} 邮箱发送</Button>
        </RowActions>
      </div>

      <div className="deep-item">
        <div className="deep-item-head"><strong>{label} 日历</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="开始时间">
            <DateTimePicker value={calForm.start} onChange={(v) => setCalForm({ ...calForm, start: v })} />
          </Field>
          <Field label="结束时间">
            <DateTimePicker value={calForm.end} onChange={(v) => setCalForm({ ...calForm, end: v })} />
          </Field>
          <Field label="参会人邮箱" hint="查忙闲/建日程用，逗号分隔">
            <Input value={calForm.attendees} onChange={(e) => setCalForm({ ...calForm, attendees: e.target.value })} placeholder="a@example.com, b@example.com" />
          </Field>
          <Field label="关联客户" hint="建日程必填">
            <CustomerSelect value={calForm.customerId} onChange={(id) => setCalForm({ ...calForm, customerId: id })} />
          </Field>
          <Field label="日程标题">
            <Input value={calForm.subject} onChange={(e) => setCalForm({ ...calForm, subject: e.target.value })} placeholder="例如：与客户视频会议" />
          </Field>
          <Field label="地点">
            <Input value={calForm.location} onChange={(e) => setCalForm({ ...calForm, location: e.target.value })} />
          </Field>
        </div>
        <RowActions>
          <SmallButton disabled={busy === "events" || unavailable} onClick={() => void listEvents()}>查看日程</SmallButton>
          <SmallButton disabled={busy === "avail" || unavailable} onClick={() => void checkAvailability()}>查忙闲</SmallButton>
          <Button className="deep-btn" disabled={unavailable || busy === "create-event" || !calForm.customerId.trim() || !calForm.subject.trim()}
            onClick={() => void createEvent()}>创建日程</Button>
        </RowActions>
        {calResult ? <JsonView title="日程列表（原文）" data={calResult} /> : null}
        {availResult ? <JsonView title="忙闲结果（原文）" data={availResult} /> : null}
      </div>
    </div>
  );
}

function RunnerTab() {
  const runnersQ = useLoader(() => client.localRunners());
  const tasksQ = useLoader(() => client.localRunnerTasks());
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [deviceName, setDeviceName] = useState("我的电脑");
  const [pairing, setPairing] = useState<{ pairingCode: string; expiresAt: string; command: string } | null>(null);
  const [taskForm, setTaskForm] = useState({ runnerId: "", prompt: "", workspace: "", mode: "read_only" as "read_only" | "workspace_write", adapter: "codex" as "codex" | "workbuddy" });
  const [taskDetail, setTaskDetail] = useState<AnyObj | null>(null);

  const runners = runnersQ.data ?? [];
  const tasks = tasksQ.data ?? [];
  const activeRunners = useMemo(() => runners.filter((r) => r.status === "active"), [runners]);

  async function refreshAll() {
    await Promise.all([runnersQ.reload(), tasksQ.reload()]);
  }

  async function createPairing() {
    setBusy("pair"); setError(""); setNotice("");
    try {
      const p = await client.createLocalRunnerPairing(deviceName.trim() || "我的电脑");
      setPairing(p);
      setNotice("配对码已生成（短时有效）。在要接入的电脑上运行下方命令完成配对，配对码不要发给别人。");
    } catch (e) { setError(errMsg(e, "生成配对码失败")); }
    finally { setBusy(""); }
  }

  async function createTask() {
    if (taskForm.mode === "workspace_write"
      && !await confirmDialog("这个任务允许运行器改你电脑上的工作区文件。确认下发？", { danger: true })) return;
    setBusy("task"); setError(""); setNotice("");
    try {
      const task = await client.createLocalRunnerTask({
        runnerId: taskForm.runnerId,
        adapter: taskForm.adapter,
        prompt: taskForm.prompt.trim(),
        workspace: taskForm.workspace.trim(),
        executionMode: taskForm.mode,
        timeoutSeconds: 1800,
      });
      setNotice(`任务已下发（${task.id}，状态 ${task.status}），运行器在线时会领取执行。`);
      setTaskForm({ ...taskForm, prompt: "" });
      await tasksQ.reload();
    } catch (e) { setError(errMsg(e, "下发任务失败")); }
    finally { setBusy(""); }
  }

  if (runnersQ.loading) return <Spinner />;
  if (runnersQ.error) {
    return (
      <div className="deep-grid">
        <Unavailable title="本地运行器服务不可用" hint={`${runnersQ.error}。运行器需要 MySQL 持久化；若提示无权限，当前账号缺少 integration.read 权限。`} />
        <RowActions><SmallButton onClick={() => void refreshAll()}>重试</SmallButton></RowActions>
      </div>
    );
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <p className="deep-muted" style={{ margin: 0 }}>
        本地运行器装在你自己的电脑上，配对后 CRM 可以把任务下发到那台电脑执行（默认只读，改文件要单独选并确认）。
      </p>

      <div className="deep-item">
        <div className="deep-item-head"><strong>配对新电脑</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="设备名称">
            <Input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} placeholder="例如：办公室台式机" />
          </Field>
        </div>
        <RowActions>
          <Button className="deep-btn" disabled={busy === "pair"} onClick={() => void createPairing()}>生成配对码</Button>
        </RowActions>
        {pairing ? (
          <div className="deep-grid" style={{ marginTop: 8 }}>
            <Kv rows={[
              ["配对码", pairing.pairingCode],
              ["过期时间", fmtTime(pairing.expiresAt)],
            ]} />
            <Field label="在那台电脑上运行（把工作区路径换成真实路径）">
              <textarea className="input" rows={2} readOnly style={{ width: "100%" }} value={pairing.command} />
            </Field>
            <RowActions>
              <RefreshButton small label="我配对好了，刷新列表" onRefresh={async () => { await refreshAll(); }} />
              <SmallButton onClick={() => setPairing(null)}>关闭（配对码不再显示）</SmallButton>
            </RowActions>
          </div>
        ) : null}
      </div>

      <div className="deep-list">
        <div className="deep-item-head"><strong>已配对运行器（{runners.length}）</strong><RefreshButton small onRefresh={async () => { await refreshAll(); }} /></div>
        {runners.length === 0 ? (
          <EmptyState title="还没有配对的电脑" hint="在上方生成配对码，到那台电脑上运行配对命令。" />
        ) : runners.map((r: LocalRunner) => (
          <div key={r.id} className="deep-item">
            <div className="deep-item-head">
              <strong>{r.displayName}</strong>
              <Badge tone={r.status !== "active" ? "muted" : r.online ? "green" : "amber"} dot>
                {r.status !== "active" ? "已撤销" : r.online ? "在线" : "离线"}
              </Badge>
            </div>
            <Kv rows={[
              ["主机 / 平台", `${r.hostname || "—"} / ${r.platform || "—"}`],
              ["运行器版本", r.runnerVersion || ""],
              ["能力", (r.capabilities ?? []).join("、")],
              ["工作区", (r.workspaces ?? []).join("、")],
              ["最近在线", fmtTime(r.lastSeenAt)],
              ["最近错误", r.lastError || ""],
            ]} />
            {r.status === "active" ? (
              <RowActions>
                <SmallButton danger onClick={async () => {
                  if (!await confirmDialog(`撤销运行器「${r.displayName}」？那台电脑将不能再领取任务，要重新配对才能恢复。`, { danger: true })) return;
                  setBusy(`revoke-${r.id}`); setError("");
                  try { await client.revokeLocalRunner(r.id); setNotice("运行器已撤销。"); await refreshAll(); }
                  catch (e) { setError(errMsg(e)); }
                  finally { setBusy(""); }
                }}>撤销配对</SmallButton>
              </RowActions>
            ) : null}
          </div>
        ))}
      </div>

      <div className="deep-item">
        <div className="deep-item-head"><strong>下发任务到运行器</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="运行器">
            <Select value={taskForm.runnerId} onChange={(e) => setTaskForm({ ...taskForm, runnerId: e.target.value })}>
              <option value="">请选择</option>
              {activeRunners.map((r) => (
                <option key={r.id} value={r.id}>{r.displayName}（{r.online ? "在线" : "离线"}）</option>
              ))}
            </Select>
          </Field>
          <Field label="执行器">
            <Select value={taskForm.adapter} onChange={(e) => setTaskForm({ ...taskForm, adapter: e.target.value as "codex" | "workbuddy" })}>
              <option value="codex">Codex</option>
              <option value="workbuddy">WorkBuddy</option>
            </Select>
          </Field>
          <Field label="工作区路径" hint="必须是配对时登记过的工作区">
            <Input value={taskForm.workspace} onChange={(e) => setTaskForm({ ...taskForm, workspace: e.target.value })} placeholder="/path/to/workspace" />
          </Field>
          <Field label="权限">
            <Select value={taskForm.mode} onChange={(e) => setTaskForm({ ...taskForm, mode: e.target.value as "read_only" | "workspace_write" })}>
              <option value="read_only">只读（推荐）</option>
              <option value="workspace_write">可改工作区文件</option>
            </Select>
          </Field>
        </div>
        <Field label="任务说明">
          <textarea className="input" rows={3} style={{ width: "100%" }} value={taskForm.prompt}
            onChange={(e) => setTaskForm({ ...taskForm, prompt: e.target.value })} placeholder="要让那台电脑做什么…" />
        </Field>
        <RowActions>
          <Button className="deep-btn" disabled={busy === "task" || !taskForm.runnerId || !taskForm.prompt.trim() || !taskForm.workspace.trim()}
            onClick={() => void createTask()}>下发任务</Button>
        </RowActions>
      </div>

      <div className="deep-list">
        <div className="deep-item-head"><strong>运行器任务（{tasks.length}）</strong></div>
        {tasksQ.error ? <Notice error={`任务列表加载失败：${tasksQ.error}`} /> : null}
        {tasks.length === 0 ? (
          <EmptyState title="还没有运行器任务" hint="在上方下发第一个任务。" />
        ) : tasks.map((t) => (
          <div key={t.id} className="deep-item">
            <div className="deep-item-head">
              <strong>{t.prompt.length > 60 ? `${t.prompt.slice(0, 60)}…` : t.prompt}</strong>
              <StatusBadge value={t.status} />
            </div>
            <Kv rows={[
              ["执行器 / 权限", `${t.adapter} / ${t.executionMode === "workspace_write" ? "可写" : "只读"}`],
              ["工作区", t.workspace],
              ["创建时间", fmtTime(t.createdAt)],
              ["错误", t.errorMessage || ""],
              ["结果", t.resultText ? (t.resultText.length > 300 ? `${t.resultText.slice(0, 300)}…` : t.resultText) : ""],
            ]} />
            <RowActions>
              <SmallButton onClick={async () => {
                setError("");
                try { setTaskDetail(await client.localRunnerTask(t.id) as unknown as AnyObj); }
                catch (e) { setError(errMsg(e)); }
              }}>看详情与日志</SmallButton>
              {["queued", "running"].includes(t.status) ? (
                <SmallButton danger onClick={async () => {
                  if (!await confirmDialog("取消这个运行器任务？", { danger: true })) return;
                  try { await client.cancelLocalRunnerTask(t.id); setNotice("已请求取消。"); await tasksQ.reload(); }
                  catch (e) { setError(errMsg(e)); }
                }}>取消任务</SmallButton>
              ) : null}
            </RowActions>
          </div>
        ))}
        {taskDetail ? <JsonView title="任务详情与事件（原文）" data={taskDetail} /> : null}
      </div>
    </div>
  );
}
