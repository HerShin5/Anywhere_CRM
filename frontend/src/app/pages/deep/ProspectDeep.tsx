/**
 * 搜客深水（大修第2件 A批）：候选深挖面板 + 外联批次。
 * 挂在原「搜客清单」页内，不另起页面。全部照后端真实接口接：
 * 背调 GET/POST background-research + ai-background-research（pending 轮询 engine job）、
 * 联系人补全 contact-enrichment、网站探测 website-probe(+capability/attempt)、
 * 身份核验 identity-bootstrap(discover/attempt/reconcile)、资格判定 qualification 全套、
 * 触达/回复/跟进/采购上下文、外联批次 prospect-outreach-batches 全套。
 * 外部源未配置时后端会明确报错，界面原样显示，不假装成功。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import { safeRandomUUID } from "../../store";
import { Badge, Button, Card, CurrencyInput, EmptyState, Input, Select, Spinner, RefreshButton } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import { DatePicker } from "../../components/DatePicker";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge,
  Unavailable, asArr, asObj, errMsg, fmtTime, s, type AnyObj,
} from "./DeepShared";

export interface DeepCandidate {
  id: string;
  company: string;
  country?: string;
  website?: string;
  contact?: string;
  contactInfo?: string;
  status?: string;
}

const IDENTITY_PROVIDERS = [
  { id: "gleif", label: "GLEIF（全球法人识别码 LEI）" },
  { id: "companies_house", label: "Companies House（英国公司注册）" },
  { id: "sec_edgar", label: "SEC EDGAR（美国上市公司）" },
  { id: "fr_company_search", label: "法国企业注册查询" },
];

function useLoader<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fnRef.current());
      setError("");
    } catch (e) {
      setError(errMsg(e, "加载失败"));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

/** 运行中自动轮询（5 秒一次，最多约 3 分钟），终态停。 */
function usePoll(active: boolean, tick: () => void) {
  const tickRef = useRef(tick);
  tickRef.current = tick;
  useEffect(() => {
    if (!active) return;
    let n = 0;
    const id = window.setInterval(() => {
      n += 1;
      if (n > 36) { window.clearInterval(id); return; }
      tickRef.current();
    }, 5000);
    return () => window.clearInterval(id);
  }, [active]);
}

type TabKey = "research" | "enrich" | "probe" | "identity" | "qualify" | "touch" | "email";

export function ProspectDeepPanel({ candidate, onChanged }: { candidate: DeepCandidate; onChanged?: () => void }) {
  const [tab, setTab] = useState<TabKey>("research");
  const id = encodeURIComponent(candidate.id);
  return (
    <Card
      title={`深挖：${candidate.company}`}
      sub={`${candidate.country || "国家未知"} · ${candidate.website || "无官网"} · ${candidate.contactInfo || candidate.contact || "无联系方式"}`}
    >
      <div className="deep-grid">
        <DeepTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { key: "research", label: "AI 背调" },
            { key: "enrich", label: "联系人补全" },
            { key: "probe", label: "网站探测" },
            { key: "identity", label: "身份核验" },
            { key: "qualify", label: "资格判定" },
            { key: "touch", label: "触达与跟进" },
            { key: "email", label: "开发信" },
          ]}
        />
        <CandidateBatchBar id={id} onChanged={onChanged} />
        {tab === "research" && <ResearchTab id={id} candidateId={candidate.id} />}
        {tab === "enrich" && <EnrichTab id={id} onChanged={onChanged} />}
        {tab === "probe" && <ProbeTab id={id} onChanged={onChanged} />}
        {tab === "identity" && <IdentityTab id={id} onChanged={onChanged} />}
        {tab === "qualify" && <QualifyTab id={id} candidate={candidate} />}
        {tab === "touch" && <TouchTab id={id} onChanged={onChanged} />}
        {tab === "email" && <DevEmailTab id={id} candidate={candidate} onChanged={onChanged} />}
      </div>
    </Card>
  );
}

function ResearchTab({ id, candidateId }: { id: string; candidateId: string }) {
  const q = useLoader(() => apiClient<AnyObj>(`/api/prospect-list/${id}/background-research`), [id]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [jobId, setJobId] = useState("");
  const research = asObj(q.data?.research);

  usePoll(Boolean(jobId), async () => {
    try {
      const r = await apiClient<AnyObj>(`/api/ai-engine/jobs/${encodeURIComponent(jobId)}`);
      const job = asObj(r.engineJob || r.job || r);
      const status = s(job.status);
      if (status && !/running|queued|pending/i.test(status)) {
        setJobId("");
        setNotice(status === "succeeded" || status === "completed" ? "背调完成，已刷新结果。" : `背调任务已结束（${status}），请看下方记录。`);
        await q.reload();
      }
    } catch (e) {
      setJobId("");
      setError(errMsg(e, "背调任务查询失败"));
    }
  });

  async function run() {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/ai-background-research", {
        method: "POST",
        body: JSON.stringify({ entityType: "prospect", entityId: candidateId }),
      });
      const job = asObj(r.engineJob);
      if (r.pending && s(job.id)) {
        setJobId(s(job.id));
        setNotice("背调已交给 AI 引擎后台跑，页面会自动等结果（约 1 分钟）；也可以稍后回来刷新。");
      } else if (r.research) {
        setNotice("背调完成。");
        await q.reload();
      } else {
        setNotice("背调已提交，请刷新查看记录。");
        await q.reload();
      }
    } catch (e) {
      setError(`${errMsg(e, "背调失败")}（若提示未配置 AI 模型，请先到「AI 配置」启用背调/开发信模型并填密钥）`);
    } finally { setBusy(false); }
  }

  if (q.loading && !q.data) return <Spinner />;
  return (
    <div className="deep-grid">
      <RowActions>
        <Button className="deep-btn" onClick={run} disabled={busy || Boolean(jobId)}>
          {jobId ? "背调进行中…" : busy ? "提交中…" : research && Object.keys(research).length ? "重新背调" : "开始 AI 背调"}
        </Button>
        <RefreshButton small label="刷新记录" onRefresh={async () => { await q.reload(); }} />
        {q.data?.completedAt ? <span className="deep-muted">最近完成：{fmtTime(q.data.completedAt)}{s(q.data.engine) ? ` · 引擎 ${s(q.data.engine)}` : ""}</span> : null}
      </RowActions>
      <Notice text={notice} error={error || q.error} />
      {!research || !Object.keys(research).length ? (
        <Unavailable title="还没有背调记录" hint="点「开始 AI 背调」后，后端会查公开来源并留档；未配置 AI 模型时这里会明确报错，不会编造结果。" />
      ) : (
        <>
          <Kv rows={[
            ["公司", s(research.company || research.companyName)],
            ["结论/摘要", s(research.summary || research.conclusion || research.overview)],
            ["评分", s(research.score ?? research.totalScore)],
            ["主营/产品", s(research.business || research.products || research.mainProducts)],
            ["采购信号", s(research.procurementSignals || research.buyingSignals)],
            ["风险提示", s(research.risks || research.riskNotes)],
            ["下一步建议", s(research.nextAction || research.recommendation)],
          ]} />
          <JsonView title="背调完整结果（原文）" data={research} />
        </>
      )}
    </div>
  );
}

function EnrichTab({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const q = useLoader(() => apiClient<AnyObj>(`/api/prospect-list/${id}/contact-enrichment`), [id]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const attempt = asObj(q.data?.attempt);
  const contacts = asArr(q.data?.contacts);
  const running = /queued|running/i.test(s(attempt.status));
  usePoll(running, () => { void q.reload(); });

  async function start(force: boolean) {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-list/${id}/contact-enrichment`, {
        method: "POST", body: JSON.stringify({ force }),
      });
      setNotice(r.replayed ? "已有补全任务在跑，已接上进度。" : "联系人补全已启动，后台查找中，页面会自动刷新。");
      await q.reload();
      onChanged?.();
    } catch (e) { setError(errMsg(e, "启动补全失败")); } finally { setBusy(false); }
  }

  if (q.loading && !q.data) return <Spinner />;
  return (
    <div className="deep-grid">
      <RowActions>
        <Button className="deep-btn" onClick={() => start(false)} disabled={busy || running}>{running ? "补全进行中…" : "查找联系人"}</Button>
        <SmallButton onClick={() => start(true)} disabled={busy}>强制重查</SmallButton>
        <RefreshButton small onRefresh={async () => { await q.reload(); }} />
      </RowActions>
      <Notice text={notice} error={error || q.error} />
      {attempt && Object.keys(attempt).length ? (
        <Kv rows={[
          ["任务状态", <StatusBadge key="st" value={attempt.status} />],
          ["开始", fmtTime(attempt.startedAt || attempt.createdAt)],
          ["结束", fmtTime(attempt.finishedAt || attempt.endedAt)],
          ["结果说明", s(attempt.message || attempt.errorMessage || attempt.error || attempt.summary)],
        ]} />
      ) : <Unavailable title="还没有补全记录" hint="点「查找联系人」后，后端会从官网等公开来源找邮箱/电话/联系人；找不到会明确显示，不会编造。" />}
      {contacts.length ? (
        <div className="deep-list">
          {contacts.map((c, i) => (
            <div key={i} className="deep-item">
              <div className="deep-item-head">
                <strong>{s(c.name || c.contact || c.email || c.value || `联系人 ${i + 1}`)}</strong>
                {s(c.confidence) ? <Badge tone="muted">可信度 {s(c.confidence)}</Badge> : null}
              </div>
              <Kv rows={[
                ["邮箱", s(c.email)], ["电话", s(c.phone)], ["职位", s(c.title || c.role)],
                ["来源", s(c.source || c.sourceUrl || c.evidence)],
              ]} />
            </div>
          ))}
        </div>
      ) : null}
      <JsonView data={q.data} />
    </div>
  );
}

function ProbeTab({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const cap = useLoader(() => apiClient<AnyObj>("/api/prospect-list/website-probe/capability"), []);
  const [attempt, setAttempt] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const att = asObj(attempt?.attempt || attempt);
  const running = Boolean(s(att.id)) && !/completed|failed|succeeded|ended|terminal/i.test(s(att.status || att.outcome)) && attempt?.terminal !== true;

  const refreshAttempt = useCallback(async (attemptId: string) => {
    const r = await apiClient<AnyObj>(`/api/prospect-list/${id}/website-probe/${encodeURIComponent(attemptId)}`);
    setAttempt(r);
    return r;
  }, [id]);
  usePoll(running, () => { if (s(att.id)) void refreshAttempt(s(att.id)).catch(() => undefined); });

  async function start() {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-list/${id}/website-probe`, { method: "POST", body: JSON.stringify({}) });
      setAttempt(r);
      setNotice(r.replayed ? "已有探测结果/任务，已接上（24 小时内复用缓存）。" : "网站探测已启动：查官网是否真实可达、抽公开联系方式，页面会自动刷新。");
      onChanged?.();
    } catch (e) { setError(errMsg(e, "启动探测失败")); } finally { setBusy(false); }
  }

  const events = asArr(att.events);
  return (
    <div className="deep-grid">
      {cap.data ? (
        <Kv rows={[
          ["探测开关", cap.data.enabled ? "已启用" : "未启用（后端已关闭，启动会明确报错）"],
          ["适用范围", "仅境外候选（中国大陆/港澳台不探测）"],
          ["缓存", `${s(cap.data.cacheHours) || "24"} 小时`],
        ]} />
      ) : cap.error ? <Notice error={`探测能力查询失败：${cap.error}`} /> : null}
      <RowActions>
        <Button className="deep-btn" onClick={start} disabled={busy || running}>{running ? "探测进行中…" : "开始网站探测"}</Button>
        {s(att.id) ? <RefreshButton small label="刷新进度" onRefresh={async () => { await refreshAttempt(s(att.id)); }} /> : null}
      </RowActions>
      <Notice text={notice} error={error} />
      {!attempt ? (
        <Unavailable title="还没有探测结果" hint="探测会访问候选官网（遵守 robots、限大小与跳转），验证真实性并抽公开邮箱/电话；官网打不开会明确显示失败原因。" />
      ) : (
        <>
          <Kv rows={[
            ["状态", <StatusBadge key="st" value={att.status || att.outcome} />],
            ["结论", s(att.outcome || att.result || att.summary)],
            ["官网", s(att.website || att.url || att.finalUrl)],
            ["说明", s(att.message || att.errorMessage || att.error)],
            ["开始", fmtTime(att.startedAt || att.createdAt)],
            ["结束", fmtTime(att.finishedAt || att.endedAt)],
          ]} />
          {events.length ? (
            <div className="deep-list">
              {events.map((ev, i) => (
                <div key={i} className="deep-item">
                  <div className="deep-item-head">
                    <span>{s(ev.label || ev.stage || `步骤 ${i + 1}`)}</span>
                    <StatusBadge value={ev.status} />
                  </div>
                  {s(ev.detail) ? <div className="deep-muted">{s(ev.detail)}</div> : null}
                  <div className="deep-muted">{fmtTime(ev.createdAt)}</div>
                </div>
              ))}
            </div>
          ) : null}
          <JsonView data={attempt} />
        </>
      )}
    </div>
  );
}

function IdentityTab({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const q = useLoader(() => apiClient<AnyObj>(`/api/prospect-list/${id}/identity-bootstrap`), [id]);
  const [providerId, setProviderId] = useState("gleif");
  const [regNo, setRegNo] = useState("");
  const [discovered, setDiscovered] = useState<AnyObj[]>([]);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const providers = asArr(q.data?.providers);
  const attempts = asArr(q.data?.attempts);
  const runningAttempt = attempts.find((a) => s(a.taskStatus) === "running");

  const refreshAttempt = useCallback(async (attemptId: string) => {
    await apiClient(`/api/prospect-list/${id}/identity-bootstrap/${encodeURIComponent(attemptId)}`);
    await q.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  usePoll(Boolean(runningAttempt), () => {
    if (runningAttempt) void refreshAttempt(s(runningAttempt.id)).catch(() => undefined);
  });

  async function discover() {
    setBusy("discover"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-list/${id}/identity-bootstrap/discover`, {
        method: "POST", body: JSON.stringify({ providerId }),
      });
      const list = asArr(r.candidates);
      setDiscovered(list);
      setNotice(list.length ? `在 ${s(r.provider)} 找到 ${list.length} 个疑似注册记录，点一条填入注册号再核验。` : `在 ${s(r.provider)} 没找到匹配注册记录，可换数据源或手工填注册号。`);
    } catch (e) {
      setError(`${errMsg(e, "查找注册记录失败")}（数据源未配置/未启用时后端会明确拦截，请先到搜客页「搜索源」配置密钥）`);
    } finally { setBusy(""); }
  }

  async function verify() {
    if (!regNo.trim()) { setError("请先填注册号（或点上方「查找注册记录」选一条）"); return; }
    setBusy("verify"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-list/${id}/identity-bootstrap`, {
        method: "POST",
        body: JSON.stringify({ providerId, registrationNumber: regNo.trim(), requestId: safeRandomUUID() }),
      });
      const att = asObj(r.attempt);
      setNotice(s(att.taskStatus) === "ended"
        ? `核验已结束：${s(att.outcome) || "见下方记录"}${s(att.errorMessage) ? `（${s(att.errorMessage)}）` : ""}`
        : "身份核验已启动，后台去权威数据源核对，页面会自动刷新。");
      await q.reload();
      onChanged?.();
    } catch (e) {
      setError(`${errMsg(e, "启动核验失败")}（数据源未配密钥时请先到搜客页「搜索源」配置）`);
    } finally { setBusy(""); }
  }

  async function reconcile(attemptId: string) {
    setBusy(attemptId); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-list/${id}/identity-bootstrap/${encodeURIComponent(attemptId)}/reconcile`, {
        method: "POST", body: JSON.stringify({}),
      });
      setNotice(r.changed ? "已对账并更新候选身份。" : "已对账，暂无变化（任务可能还在跑）。");
      await q.reload();
      onChanged?.();
    } catch (e) { setError(errMsg(e, "对账失败")); } finally { setBusy(""); }
  }

  if (q.loading && !q.data) return <Spinner />;
  return (
    <div className="deep-grid">
      <Kv rows={[
        ["正式身份", q.data?.formallyResolved ? "已核验落档（有正式企业身份）" : "尚未核验落档"],
      ]} />
      {providers.length ? (
        <div className="deep-list">
          {providers.map((p) => {
            const runtime = asObj(p.runtime);
            const ready = runtime.ready === true && runtime.enabled !== false;
            return (
              <div key={s(p.id)} className="deep-item">
                <div className="deep-item-head">
                  <strong>{s(p.name || p.id)}</strong>
                  <Badge tone={ready ? "green" : "amber"} dot>
                    {ready ? "可用" : runtime.requiresKey && !runtime.hasApiKey ? "未配密钥" : "未启用/不可用"}
                  </Badge>
                </div>
                <div className="deep-muted">
                  {s(p.identifierLabel || p.description || p.market)}
                  {s(p.docsUrl) ? <> · <a href={s(p.docsUrl)} target="_blank" rel="noreferrer">官方说明</a></> : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      <div className="deep-cols">
        <Field label="权威数据源">
          <Select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {IDENTITY_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="注册号 / LEI / CIK" hint="不知道注册号可先点「查找注册记录」">
          <Input value={regNo} onChange={(e) => setRegNo(e.target.value)} placeholder="例如 LEI 20 位码" />
        </Field>
      </div>
      <RowActions>
        <SmallButton onClick={discover} disabled={Boolean(busy)}>{busy === "discover" ? "查找中…" : "查找注册记录"}</SmallButton>
        <Button className="deep-btn" onClick={verify} disabled={Boolean(busy)}>{busy === "verify" ? "提交中…" : "开始身份核验"}</Button>
        <RefreshButton small onRefresh={async () => { await q.reload(); }} />
      </RowActions>
      <Notice text={notice} error={error || q.error} />
      {discovered.length ? (
        <div className="deep-list">
          {discovered.map((c, i) => (
            <div key={i} className="deep-item">
              <div className="deep-item-head">
                <strong>{s(c.company) || "（无公司名）"}</strong>
                <SmallButton onClick={() => setRegNo(s(c.registrationNumber))}>填入注册号</SmallButton>
              </div>
              <Kv rows={[["国家", s(c.country)], ["注册号", s(c.registrationNumber)], ["证据", s(c.evidenceSummary)], ["来源", s(c.sourceUrl)]]} />
            </div>
          ))}
        </div>
      ) : null}
      {attempts.length ? (
        <div className="deep-list">
          {attempts.map((a) => (
            <div key={s(a.id)} className="deep-item">
              <div className="deep-item-head">
                <span>{s(a.providerId)} · {s(a.registrationNumber)}</span>
                <RowActions>
                  <StatusBadge value={a.outcome || a.taskStatus} />
                  <SmallButton onClick={() => reconcile(s(a.id))} disabled={busy === s(a.id)}>对账</SmallButton>
                </RowActions>
              </div>
              <Kv rows={[
                ["任务", s(a.taskStatus)], ["结果", s(a.outcome)],
                ["错误", s(a.errorMessage)], ["更新", fmtTime(a.updatedAt)],
              ]} />
              {asArr(a.events).length ? (
                <div className="deep-muted">
                  {asArr(a.events).map((ev) => `${s(ev.label)}${s(ev.detail) ? `：${s(ev.detail)}` : ""}`).join(" → ")}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : <Unavailable title="还没有核验记录" hint="选数据源、填注册号后开始核验；数据源未配密钥时后端会明确拦截并说明去哪配。" />}
      <JsonView data={q.data} />
    </div>
  );
}

function QualifyTab({ id, candidate }: { id: string; candidate: DeepCandidate }) {
  const q = useLoader(() => apiClient<AnyObj>(`/api/prospect-list/${id}/qualification`), [id]);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  // 公司核验表单
  const [company, setCompany] = useState({ providerCode: "gleif", registrationNumber: "", operatingStatus: "active", jurisdiction: "", sourceRef: "", authorityCode: "", officialDomain: candidate.website || "" });
  // ICP 表单（单条产品匹配证据 + 七维分）
  const [icp, setIcp] = useState({ product: "20", customerType: "10", market: "7", authenticity: "10", purchasing: "10", contactability: "7", freshness: "3", evidence: "", sourceRef: "", providerCode: "crm_manual" });
  // 渠道表单
  const [channel, setChannel] = useState({ contactType: "company_public", name: "", department: "", title: "", identityStatus: "human_confirmed", channelType: "email", value: candidate.contactInfo || "", sourceRef: "", excerpt: "" });
  const [suppressReason, setSuppressReason] = useState("");

  const qual = asObj(q.data?.qualification);
  const blockers = Array.isArray(qual.blockers) ? qual.blockers.map(s) : [];
  const inner = asObj(qual.qualification);
  const assessments = asArr(inner.icpAssessments || inner.assessments);
  const decisions = asArr(inner.contactabilityDecisions || inner.decisions);
  const channels = asArr(inner.channels || inner.contactChannels);

  async function act(key: string, path: string, body: AnyObj, okText: string) {
    setBusy(key); setError(""); setNotice("");
    try {
      await apiClient(path, { method: "POST", body: JSON.stringify(body) });
      setNotice(okText);
      await q.reload();
    } catch (e) { setError(errMsg(e, "提交失败")); } finally { setBusy(""); }
  }
  const nowIso = () => new Date().toISOString();
  const laterIso = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

  if (q.loading && !q.data) return <Spinner />;
  return (
    <div className="deep-grid">
      <RowActions>
        <RefreshButton small label="刷新判定" onRefresh={async () => { await q.reload(); }} />
        <SmallButton disabled={Boolean(busy)} onClick={() => act("eval", `/api/prospect-list/${id}/qualification/contactability/evaluate`, { requestId: safeRandomUUID() }, "可联系性已重新评估。")}>
          评估可联系性
        </SmallButton>
      </RowActions>
      <Notice text={notice} error={error || q.error} />
      {blockers.length ? (
        <Unavailable title="当前判定有卡点" hint={blockers.join("、") + "。常见原因：还没做身份核验落档、或候选不在获客项目里。先去「身份核验」补齐再判定。"} />
      ) : null}
      <Kv rows={[
        ["正式候选ID", s(qual.prospectId)], ["企业ID", s(qual.organizationId)],
        ["已批准渠道", s(asObj(qual.approvedChannel).value)],
        ["评分卡", s(asObj(qual.scorecard).total ?? asObj(qual.scorecard).score)],
      ]} />
      {assessments.length ? (
        <div className="deep-list">
          {assessments.map((a, i) => (
            <div key={s(a.id) || i} className="deep-item">
              <div className="deep-item-head">
                <span>ICP 评估 {s(a.totalScore ?? a.score) ? `· ${s(a.totalScore ?? a.score)} 分` : ""}</span>
                <RowActions>
                  <StatusBadge value={a.status || a.decision} />
                  {s(a.id) ? <SmallButton disabled={Boolean(busy)} onClick={() => act(`icp-${s(a.id)}`, `/api/prospect-list/${id}/qualification/icp/${encodeURIComponent(s(a.id))}/approve`, { requestId: safeRandomUUID() }, "ICP 评估已批准。")}>批准</SmallButton> : null}
                </RowActions>
              </div>
              <div className="deep-muted">{fmtTime(a.createdAt)}</div>
            </div>
          ))}
        </div>
      ) : null}
      {decisions.length ? (
        <div className="deep-list">
          {decisions.map((d, i) => (
            <div key={s(d.id) || i} className="deep-item">
              <div className="deep-item-head">
                <span>可联系性判定</span>
                <RowActions>
                  <StatusBadge value={d.status || d.decision || d.outcome} />
                  {s(d.id) ? <SmallButton disabled={Boolean(busy)} onClick={() => act(`dec-${s(d.id)}`, `/api/prospect-list/${id}/qualification/contactability/${encodeURIComponent(s(d.id))}/approve`, { requestId: safeRandomUUID() }, "可联系性判定已批准。")}>批准</SmallButton> : null}
                </RowActions>
              </div>
              <Kv rows={[["渠道", s(d.channelId)], ["原因", s(d.reason || d.reasonCode)], ["时间", fmtTime(d.createdAt)]]} />
            </div>
          ))}
        </div>
      ) : null}
      {channels.length ? <JsonView title="已登记联系渠道（原文）" data={channels} /> : null}

      <details className="deep-json">
        <summary>登记公司核验（权威数据源证据）</summary>
        <div className="deep-grid" style={{ marginTop: 8 }}>
          <div className="deep-cols">
            <Field label="数据源"><Select value={company.providerCode} onChange={(e) => setCompany({ ...company, providerCode: e.target.value })}>{IDENTITY_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select></Field>
            <Field label="注册号 *"><Input value={company.registrationNumber} onChange={(e) => setCompany({ ...company, registrationNumber: e.target.value })} /></Field>
            <Field label="经营状态"><Select value={company.operatingStatus} onChange={(e) => setCompany({ ...company, operatingStatus: e.target.value })}><option value="active">在营 active</option><option value="registered">已注册</option><option value="operating">运营中</option><option value="inactive">不活跃</option><option value="dissolved">已解散</option><option value="closed">已关闭</option></Select></Field>
            <Field label="管辖地 *"><Input value={company.jurisdiction} onChange={(e) => setCompany({ ...company, jurisdiction: e.target.value })} placeholder="例如 DE / GB / US-DE" /></Field>
            <Field label="证据链接（HTTPS）*"><Input value={company.sourceRef} onChange={(e) => setCompany({ ...company, sourceRef: e.target.value })} placeholder="https://…" /></Field>
            <Field label="权威机构代码 *"><Input value={company.authorityCode} onChange={(e) => setCompany({ ...company, authorityCode: e.target.value })} placeholder="例如 gleif" /></Field>
            <Field label="官网域名"><Input value={company.officialDomain} onChange={(e) => setCompany({ ...company, officialDomain: e.target.value })} /></Field>
          </div>
          <div><SmallButton disabled={Boolean(busy)} onClick={() => act("company", `/api/prospect-list/${id}/qualification/company`, {
            requestId: safeRandomUUID(), ...company,
            // 后端 officialDomain 是 URL 校验，空串会被拒：为空时不传该字段。
            officialDomain: company.officialDomain.trim()
              ? (company.officialDomain.startsWith("http") ? company.officialDomain : `https://${company.officialDomain}`)
              : undefined,
            observedAt: nowIso(), validUntil: laterIso(180),
          }, "公司核验已登记。")}>提交公司核验</SmallButton></div>
        </div>
      </details>

      <details className="deep-json">
        <summary>提交 ICP 评估（七维打分 + 产品匹配证据）</summary>
        <div className="deep-grid" style={{ marginTop: 8 }}>
          <div className="deep-cols">
            {([
              ["product", "产品匹配 /30"], ["customerType", "客户类型 /15"], ["market", "市场国家 /10"],
              ["authenticity", "企业真实性 /15"], ["purchasing", "采购能力 /15"], ["contactability", "可联系性 /10"], ["freshness", "新鲜度 /5"],
            ] as const).map(([k, label]) => (
              <Field key={k} label={label}><Input type="number" value={icp[k]} onChange={(e) => setIcp({ ...icp, [k]: e.target.value })} /></Field>
            ))}
            <Field label="证据来源代码"><Input value={icp.providerCode} onChange={(e) => setIcp({ ...icp, providerCode: e.target.value })} /></Field>
            <Field label="证据出处 *"><Input value={icp.sourceRef} onChange={(e) => setIcp({ ...icp, sourceRef: e.target.value })} placeholder="官网链接或目录出处" /></Field>
          </div>
          <Field label="产品匹配证据 *"><Input value={icp.evidence} onChange={(e) => setIcp({ ...icp, evidence: e.target.value })} placeholder="例如：官网在售同类产品，面向经销商" /></Field>
          <div><SmallButton disabled={Boolean(busy)} onClick={() => act("icp", `/api/prospect-list/${id}/qualification/icp`, {
            requestId: safeRandomUUID(),
            dimensionScores: {
              productApplicationMatch: Number(icp.product) || 0, customerType: Number(icp.customerType) || 0,
              marketCountry: Number(icp.market) || 0, companyAuthenticity: Number(icp.authenticity) || 0,
              purchasingChannelCapability: Number(icp.purchasing) || 0, contactability: Number(icp.contactability) || 0,
              freshness: Number(icp.freshness) || 0,
            },
            evidence: [{ field: "product_match", value: icp.evidence, sourceType: "crm_manual", providerCode: icp.providerCode, sourceRef: icp.sourceRef, excerpt: "", observedAt: nowIso(), expiresAt: laterIso(180) }],
            hardGateReasonCodes: [],
          }, "ICP 评估已提交，可在上方批准。")}>提交 ICP 评估</SmallButton></div>
        </div>
      </details>

      <details className="deep-json">
        <summary>登记联系渠道（人工核验过的邮箱/电话）</summary>
        <div className="deep-grid" style={{ marginTop: 8 }}>
          <div className="deep-cols">
            <Field label="联系人类型"><Select value={channel.contactType} onChange={(e) => setChannel({ ...channel, contactType: e.target.value })}><option value="company_public">公司公开联系方式</option><option value="named_person">具名联系人</option><option value="department">部门</option></Select></Field>
            <Field label="姓名（具名必填）"><Input value={channel.name} onChange={(e) => setChannel({ ...channel, name: e.target.value })} /></Field>
            <Field label="部门（部门必填）"><Input value={channel.department} onChange={(e) => setChannel({ ...channel, department: e.target.value })} /></Field>
            <Field label="职位"><Input value={channel.title} onChange={(e) => setChannel({ ...channel, title: e.target.value })} /></Field>
            <Field label="渠道"><Select value={channel.channelType} onChange={(e) => setChannel({ ...channel, channelType: e.target.value })}><option value="email">邮箱</option><option value="phone">电话</option><option value="whatsapp">WhatsApp</option><option value="website_form">网站表单</option></Select></Field>
            <Field label="联系方式 *"><Input value={channel.value} onChange={(e) => setChannel({ ...channel, value: e.target.value })} /></Field>
            <Field label="出处链接 *"><Input value={channel.sourceRef} onChange={(e) => setChannel({ ...channel, sourceRef: e.target.value })} placeholder="官网联系页链接" /></Field>
            <Field label="摘录"><Input value={channel.excerpt} onChange={(e) => setChannel({ ...channel, excerpt: e.target.value })} /></Field>
          </div>
          <div><SmallButton disabled={Boolean(busy)} onClick={() => act("channel", `/api/prospect-list/${id}/qualification/channel`, {
            requestId: safeRandomUUID(), contactType: channel.contactType, name: channel.name, department: channel.department,
            title: channel.title, identityStatus: "human_confirmed", channelType: channel.channelType, value: channel.value,
            sourceType: "official_website", sourceProviderCode: "official_website", sourceRef: channel.sourceRef,
            excerpt: channel.excerpt, acquiredAt: nowIso(), verificationBasis: "official_source_manual",
            verificationProviderCode: "official_website", verificationReasonCode: "manual_official_check",
            verifiedAt: nowIso(), expiresAt: laterIso(180), humanConfirmed: true,
          }, "联系渠道已登记。")}>登记渠道</SmallButton></div>
        </div>
      </details>

      <details className="deep-json">
        <summary>抑制 / 禁止联系（合规）</summary>
        <div className="deep-grid" style={{ marginTop: 8 }}>
          <Field label="原因说明"><Input value={suppressReason} onChange={(e) => setSuppressReason(e.target.value)} placeholder="例如：对方明确拒绝联系" /></Field>
          <RowActions>
            <SmallButton danger disabled={Boolean(busy)} onClick={async () => {
              if (!await confirmDialog("确定把这家公司设为永久禁止联系吗？之后外联会被拦截。", { danger: true })) return;
              void act("suppress", `/api/prospect-list/${id}/qualification/suppress`, {
                requestId: safeRandomUUID(), scope: "organization_all", action: "imposed",
                reasonCode: "manual_do_not_contact", reasonNote: suppressReason, effectiveAt: nowIso(), doNotContact: true,
              }, "已设为禁止联系。");
            }}>设为禁止联系</SmallButton>
            <SmallButton disabled={Boolean(busy)} onClick={() => act("unsuppress", `/api/prospect-list/${id}/qualification/suppress`, {
              requestId: safeRandomUUID(), scope: "organization_all", action: "revoked",
              reasonCode: "manual_revoke", reasonNote: suppressReason, effectiveAt: nowIso(), doNotContact: false,
            }, "已解除抑制。")}>解除抑制</SmallButton>
          </RowActions>
        </div>
      </details>
      <JsonView data={q.data} />
    </div>
  );
}

function TouchTab({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const q = useLoader(() => apiClient<AnyObj>(`/api/prospect-list/${id}/touchpoints`), [id]);
  const proc = useLoader(() => apiClient<AnyObj>(`/api/prospect-list/${id}/procurement-context`), [id]);
  const [form, setForm] = useState({ channel: "email", contactValue: "", subject: "", content: "", nextFollowAt: "" });
  const [reply, setReply] = useState({ channel: "email", classification: "interested_nurture", subject: "", content: "", product: "", quantity: "", targetPrice: "", currency: "USD", nextAction: "" });
  const [follow, setFollow] = useState({ channel: "email", dueAt: "", priority: "medium" });
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const points = asArr(q.data?.touchpoints);

  async function act(key: string, path: string, body: AnyObj, okText: string) {
    setBusy(key); setError(""); setNotice("");
    try {
      await apiClient(path, { method: "POST", body: JSON.stringify(body) });
      setNotice(okText);
      await q.reload(); await proc.reload(); onChanged?.();
    } catch (e) { setError(errMsg(e, "提交失败")); } finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || q.error} />
      {points.length ? (
        <div className="deep-list">
          {points.map((t, i) => (
            <div key={s(t.id) || i} className="deep-item">
              <div className="deep-item-head">
                <span>{s(t.direction) === "inbound" ? "对方回复" : "我方触达"} · {s(t.channel)}{s(t.subject) ? ` · ${s(t.subject)}` : ""}</span>
                <span className="deep-muted">{fmtTime(t.occurredAt)}</span>
              </div>
              {s(t.content) ? <div style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>{s(t.content)}</div> : null}
              <Kv rows={[["联系方式", s(t.contactValue)], ["分类", s(t.replyClassification)], ["下次跟进", fmtTime(t.nextFollowAt)]]} />
            </div>
          ))}
        </div>
      ) : <Unavailable title="还没有触达记录" hint="在下方补录历史触达或对方回复，记录会进候选时间线。" />}
      {proc.data && Object.keys(asObj(proc.data.procurement || proc.data.signal || proc.data.context)).length ? (
        <JsonView title="采购上下文（原文）" data={proc.data} />
      ) : proc.error ? <Notice error={`采购上下文加载失败：${proc.error}`} /> : null}

      <details className="deep-json">
        <summary>补录历史触达（已联系过、补记一笔）</summary>
        <div className="deep-grid" style={{ marginTop: 8 }}>
          <div className="deep-cols">
            <Field label="渠道"><Select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}><option value="email">邮件</option><option value="whatsapp">WhatsApp</option><option value="call">电话</option></Select></Field>
            <Field label="联系方式"><Input value={form.contactValue} onChange={(e) => setForm({ ...form, contactValue: e.target.value })} /></Field>
            <Field label="主题"><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
            <Field label="下次跟进（日期）"><DatePicker value={form.nextFollowAt} onChange={(v) => setForm({ ...form, nextFollowAt: v })} /></Field>
          </div>
          <Field label="内容"><textarea className="input" rows={3} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
          <div><SmallButton disabled={Boolean(busy)} onClick={() => act("touch", `/api/prospect-list/${id}/touchpoints`, {
            recordMode: "historical", channel: form.channel, contactValue: form.contactValue, subject: form.subject,
            content: form.content, nextFollowAt: form.nextFollowAt || undefined, requestId: safeRandomUUID(),
          }, "触达已记录。")}>记录触达</SmallButton></div>
        </div>
      </details>

      <details className="deep-json">
        <summary>记录对方回复（明确需求会生成采购信号）</summary>
        <div className="deep-grid" style={{ marginTop: 8 }}>
          <div className="deep-cols">
            <Field label="渠道"><Select value={reply.channel} onChange={(e) => setReply({ ...reply, channel: e.target.value })}><option value="email">邮件</option><option value="whatsapp">WhatsApp</option><option value="call">电话</option></Select></Field>
            <Field label="回复分类"><Select value={reply.classification} onChange={(e) => setReply({ ...reply, classification: e.target.value })}>
              <option value="clear_demand">明确需求</option><option value="interested_nurture">感兴趣待培育</option>
              <option value="referral">转介绍</option><option value="no_current_demand">暂无需求</option>
              <option value="rejected">拒绝</option><option value="unsubscribed">退订</option>
              <option value="bounced">退信</option><option value="auto_unknown">自动回复/未知</option>
            </Select></Field>
            <Field label="主题"><Input value={reply.subject} onChange={(e) => setReply({ ...reply, subject: e.target.value })} /></Field>
            <Field label="产品（明确需求时填）"><Input value={reply.product} onChange={(e) => setReply({ ...reply, product: e.target.value })} /></Field>
            <Field label="数量"><Input type="number" value={reply.quantity} onChange={(e) => setReply({ ...reply, quantity: e.target.value })} /></Field>
            <Field label="目标价"><Input type="number" value={reply.targetPrice} onChange={(e) => setReply({ ...reply, targetPrice: e.target.value })} /></Field>
            <Field label="币种"><CurrencyInput value={reply.currency} onChange={(e) => setReply({ ...reply, currency: e.target.value })} /></Field>
            <Field label="下一步"><Input value={reply.nextAction} onChange={(e) => setReply({ ...reply, nextAction: e.target.value })} /></Field>
          </div>
          <Field label="回复内容"><textarea className="input" rows={3} value={reply.content} onChange={(e) => setReply({ ...reply, content: e.target.value })} /></Field>
          <div><SmallButton disabled={Boolean(busy)} onClick={() => act("reply", `/api/prospect-list/${id}/replies`, {
            channel: reply.channel, classification: reply.classification, subject: reply.subject, content: reply.content,
            requestId: safeRandomUUID(),
            procurement: reply.classification === "clear_demand" ? {
              evidenceSummary: reply.content.slice(0, 500), evidenceTypes: ["manual_confirmation"],
              product: reply.product, quantity: Number(reply.quantity) || 0, quantityType: "unknown",
              targetPrice: Number(reply.targetPrice) || 0, currency: reply.currency || "USD",
              nextAction: reply.nextAction, confidence: 85,
            } : undefined,
          }, "回复已记录。")}>记录回复</SmallButton></div>
        </div>
      </details>

      <div className="deep-cols">
        <Field label="跟进渠道"><Select value={follow.channel} onChange={(e) => setFollow({ ...follow, channel: e.target.value })}><option value="email">邮件</option><option value="whatsapp">WhatsApp</option><option value="call">电话</option></Select></Field>
        <Field label="跟进日期"><DatePicker value={follow.dueAt} onChange={(v) => setFollow({ ...follow, dueAt: v })} /></Field>
        <Field label="优先级"><Select value={follow.priority} onChange={(e) => setFollow({ ...follow, priority: e.target.value })}><option value="high">高</option><option value="medium">中</option><option value="normal">普通</option></Select></Field>
      </div>
      <div><SmallButton disabled={Boolean(busy)} onClick={() => act("follow", `/api/prospect-list/${id}/follow-up`, {
        channel: follow.channel, dueAt: follow.dueAt, priority: follow.priority,
      }, "跟进待办已安排（待办页可见）。")}>安排跟进待办</SmallButton></div>
    </div>
  );
}

function DevEmailTab({ id, candidate, onChanged }: { id: string; candidate: DeepCandidate; onChanged?: () => void }) {
  const emailGuess = (candidate.contactInfo || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
  const [form, setForm] = useState({ to: emailGuess, subject: "", body: "" });
  const [draftOpts, setDraftOpts] = useState({ tone: "professional", scenario: "first_touch", goal: "", useAi: true });
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draftMeta, setDraftMeta] = useState<AnyObj | null>(null);

  async function genDraft() {
    setBusy("draft"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/development-email/draft", {
        method: "POST",
        body: JSON.stringify({
          entityType: "prospect", entityId: candidate.id, tone: draftOpts.tone,
          scenario: draftOpts.scenario, goal: draftOpts.goal, requireAi: false,
          useResearch: true, useAi: draftOpts.useAi,
        }),
      });
      const draft = asObj(r.draft);
      setDraftMeta(r);
      setForm((f) => ({ ...f, subject: s(draft.subject) || f.subject, body: s(draft.body) || f.body, to: s(draft.to) || f.to }));
      const readiness = asObj(r.readiness);
      setNotice(`草稿已生成（${s(draft.engine) || "模板"}）${readiness.aiReady === false ? "；AI 未配置，本次用基础模板" : ""}。检查无误再发送。`);
    } catch (e) { setError(errMsg(e, "生成草稿失败")); } finally { setBusy(""); }
  }

  async function send() {
    if (!await confirmDialog(`确定把开发信发到 ${form.to} 吗？发送后不可撤回。`)) return;
    setBusy("send"); setError(""); setNotice("");
    try {
      await apiClient(`/api/prospect-list/${id}/send-development-email`, {
        method: "POST",
        body: JSON.stringify({ to: form.to.trim(), subject: form.subject.trim(), body: form.body, requestId: safeRandomUUID() }),
      });
      setNotice("开发信已发送，触达记录与回流追踪已落档（邮件中心「回流追踪」可看打开/回复）。");
      onChanged?.();
    } catch (e) {
      setError(`${errMsg(e, "发送失败")}（发件邮箱未配置时请先到邮件中心「账号与签名」绑定）`);
    } finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <div className="deep-cols">
        <Field label="语气"><Select value={draftOpts.tone} onChange={(e) => setDraftOpts({ ...draftOpts, tone: e.target.value })}><option value="professional">专业</option><option value="concise">简洁</option><option value="warm">亲切</option></Select></Field>
        <Field label="场景"><Select value={draftOpts.scenario} onChange={(e) => setDraftOpts({ ...draftOpts, scenario: e.target.value })}>
          <option value="first_touch">首次触达</option><option value="daily_contact">日常跟进</option>
          <option value="holiday_greeting">节日问候</option><option value="new_product">新品介绍</option><option value="custom_goal">自定义目标</option>
        </Select></Field>
        <Field label="本次目标（选填）"><Input value={draftOpts.goal} onChange={(e) => setDraftOpts({ ...draftOpts, goal: e.target.value })} /></Field>
        <label className="deep-check"><input type="checkbox" checked={draftOpts.useAi} onChange={(e) => setDraftOpts({ ...draftOpts, useAi: e.target.checked })} /> 用 AI 写（未配置自动退回模板并明示）</label>
      </div>
      <RowActions>
        <SmallButton onClick={genDraft} disabled={Boolean(busy)}>{busy === "draft" ? "生成中…" : "生成开发信草稿"}</SmallButton>
      </RowActions>
      <div className="deep-cols">
        <Field label="收件邮箱 *"><Input value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} placeholder="name@company.com" /></Field>
        <Field label="主题 *"><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
      </div>
      <Field label="正文 *（至少 10 字）"><textarea className="input" rows={10} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
      <Notice text={notice} error={error} />
      <div>
        <Button className="deep-btn" onClick={send} disabled={Boolean(busy) || !form.to.trim() || !form.subject.trim() || form.body.trim().length < 10}>
          {busy === "send" ? "发送中…" : "发送开发信"}
        </Button>
      </div>
      {draftMeta ? <JsonView title="草稿依据/就绪状态（原文）" data={draftMeta} /> : null}
    </div>
  );
}

/** 外联批次：从搜客清单勾选候选建批次，草稿可改、批准冻结后按窗口发送。 */
export function OutreachBatches({ candidates }: { candidates: DeepCandidate[] }) {
  const q = useLoader(() => apiClient<AnyObj>("/api/prospect-outreach-batches?limit=30"), []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [policy, setPolicy] = useState({ dailyLimit: "20", stepIntervalHours: "72", sendWindowStartHour: "9", sendWindowEndHour: "11", stopOnReply: true, autoResearch: true });
  const [detailId, setDetailId] = useState("");
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  // 候选千条时复选框只渲染前 50 家，搜索/只看已选过滤后再加载更多；已选 Set 独立保存不丢。
  const [candKeyword, setCandKeyword] = useState("");
  const [candVisible, setCandVisible] = useState(50);
  const [candSelectedOnly, setCandSelectedOnly] = useState(false);
  const [detailVisible, setDetailVisible] = useState(20);
  const batches = asArr(q.data?.batches);
  const summary = asObj(q.data?.summary);

  async function loadDetail(batchId: string) {
    setDetailId(batchId);
    setDetailVisible(20);
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-outreach-batches/${encodeURIComponent(batchId)}`);
      setDetail(asObj(r.batch));
    } catch (e) { setError(errMsg(e, "批次详情加载失败")); }
  }

  async function create() {
    if (!selected.size) { setError("先在下方勾选要进批次的候选（需有可用邮箱，不合格的后端会标跳过并写明原因）"); return; }
    setBusy("create"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/prospect-outreach-batches", {
        method: "POST",
        body: JSON.stringify({
          candidateIds: [...selected], targetType: "candidate",
          policy: {
            dailyLimit: Number(policy.dailyLimit) || 20, stepIntervalHours: Number(policy.stepIntervalHours) || 72,
            sendWindowStartHour: Number(policy.sendWindowStartHour) || 9, sendWindowEndHour: Number(policy.sendWindowEndHour) || 11,
            stopOnReply: policy.stopOnReply, autoResearch: policy.autoResearch,
          },
        }),
      });
      const batch = asObj(r.batch);
      setNotice("批次草稿已创建。检查每条正文后点「批准放行」，冻结后按发送窗口自动发。");
      setSelected(new Set());
      await q.reload();
      if (s(batch.id)) await loadDetail(s(batch.id));
    } catch (e) { setError(errMsg(e, "创建批次失败")); } finally { setBusy(""); }
  }

  async function batchAct(batchId: string, action: "approve" | "pause" | "resume" | "cancel" | "delete") {
    const label = { approve: "批准放行（冻结后不可再改）", pause: "暂停", resume: "恢复", cancel: "取消", delete: "删除" }[action];
    if (!await confirmDialog(`确定${label}这个批次吗？`, { danger: action === "delete" || action === "cancel" })) return;
    setBusy(batchId + action); setError(""); setNotice("");
    try {
      if (action === "delete") {
        await apiClient(`/api/prospect-outreach-batches/${encodeURIComponent(batchId)}`, { method: "DELETE" });
        setDetail(null); setDetailId("");
      } else {
        await apiClient(`/api/prospect-outreach-batches/${encodeURIComponent(batchId)}/${action}`, { method: "POST", body: JSON.stringify({}) });
        await loadDetail(batchId);
      }
      setNotice(`批次已${label}。`);
      await q.reload();
    } catch (e) { setError(errMsg(e, "批次操作失败")); } finally { setBusy(""); }
  }

  async function itemAct(item: AnyObj, action: "remove" | "restore" | "edit" | "stage", extra: AnyObj = {}) {
    if (!detail) return;
    setBusy(s(item.id) + action); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-outreach-batches/${encodeURIComponent(s(detail.id))}/items/${encodeURIComponent(s(item.id))}`, {
        method: "POST", body: JSON.stringify({ action, ...extra }),
      });
      setDetail(asObj(r.batch));
      setNotice("批次条目已更新。");
      await q.reload();
    } catch (e) { setError(errMsg(e, "条目操作失败（仅草稿批次可改）")); } finally { setBusy(""); }
  }

  const detailItems = detail ? asArr(detail.items) : [];
  const candKw = candKeyword.trim().toLowerCase();
  const filteredCandidates = candidates.filter((c) => {
    if (candSelectedOnly && !selected.has(c.id)) return false;
    if (!candKw) return true;
    return [c.company, c.country, c.website, c.contact, c.contactInfo].some((v) => (v || "").toLowerCase().includes(candKw));
  });
  return (
    <Card title="外联批次" sub="勾选候选建批次 → 检查正文 → 批准冻结 → 按窗口自动发送；打开/回复在邮件中心回流追踪看">
      <div className="deep-grid">
        <Notice text={notice} error={error || q.error} />
        {Object.keys(summary).length ? (
          <Kv rows={[["累计已发", s(summary.sent)], ["打开", `${s(summary.opened)}（${s(summary.openRate)}%）`], ["点击", s(summary.clicked)], ["回复", s(summary.replied)], ["退信", s(summary.bounced)]]} />
        ) : null}
        <div className="deep-cols">
          <Field label="每日上限"><Input type="number" value={policy.dailyLimit} onChange={(e) => setPolicy({ ...policy, dailyLimit: e.target.value })} /></Field>
          <Field label="步骤间隔（小时）"><Input type="number" value={policy.stepIntervalHours} onChange={(e) => setPolicy({ ...policy, stepIntervalHours: e.target.value })} /></Field>
          <Field label="发送窗口开始（时）"><Input type="number" value={policy.sendWindowStartHour} onChange={(e) => setPolicy({ ...policy, sendWindowStartHour: e.target.value })} /></Field>
          <Field label="发送窗口结束（时）"><Input type="number" value={policy.sendWindowEndHour} onChange={(e) => setPolicy({ ...policy, sendWindowEndHour: e.target.value })} /></Field>
          <label className="deep-check"><input type="checkbox" checked={policy.stopOnReply} onChange={(e) => setPolicy({ ...policy, stopOnReply: e.target.checked })} /> 对方回复后停止后续步骤</label>
          <label className="deep-check"><input type="checkbox" checked={policy.autoResearch} onChange={(e) => setPolicy({ ...policy, autoResearch: e.target.checked })} /> 缺背调时后台自动补背调重写</label>
        </div>
        {candidates.length ? (
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <Input placeholder="搜索候选公司、国家、联系方式…" value={candKeyword} onChange={(e) => { setCandKeyword(e.target.value); setCandVisible(50); }} style={{ width: 260 }} />
              <label className="deep-check">
                <input type="checkbox" checked={candSelectedOnly} onChange={(e) => { setCandSelectedOnly(e.target.checked); setCandVisible(50); }} />
                只看已选
              </label>
              <span className="deep-muted" style={{ fontSize: 13 }}>匹配 {filteredCandidates.length} 家，已显示 {Math.min(candVisible, filteredCandidates.length)} 家（清单筛选后共 {candidates.length} 家，已勾选 {selected.size} 家）</span>
            </div>
            {filteredCandidates.length === 0 ? (
              <p className="deep-muted" style={{ margin: 0, fontSize: 13 }}>{candSelectedOnly && !candKw ? "还没有勾选候选，取消「只看已选」后勾选。" : "没有匹配的候选，换个关键词试试（已勾选的不会丢）。"}</p>
            ) : (
              <div className="deep-list" style={{ maxHeight: 240, overflow: "auto" }}>
                {filteredCandidates.slice(0, candVisible).map((c) => (
                  <label key={c.id} className="deep-item deep-check" style={{ justifyContent: "flex-start" }}>
                    <input
                      type="checkbox"
                      checked={selected.has(c.id)}
                      onChange={(e) => setSelected((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(c.id); else next.delete(c.id);
                        return next;
                      })}
                    />
                    <span>{c.company} <span className="deep-muted">{c.country || ""} · {c.contactInfo || c.contact || "无联系方式"}</span></span>
                  </label>
                ))}
              </div>
            )}
            {filteredCandidates.length > candVisible && (
              <button type="button" className="kanban-col-more" onClick={() => setCandVisible((v) => v + 50)}>加载更多（已显示 {Math.min(candVisible, filteredCandidates.length)} / 共 {filteredCandidates.length} 家，还剩 {filteredCandidates.length - candVisible} 家）</button>
            )}
          </div>
        ) : <Unavailable title="清单里暂无候选可选" hint="先去「搜客」搜索沉淀候选，再回来建批次。" />}
        <RowActions>
          <Button className="deep-btn" onClick={create} disabled={busy === "create" || !selected.size}>
            {busy === "create" ? "创建中…" : `用勾选的 ${selected.size} 家建批次草稿`}
          </Button>
          <RefreshButton small label="刷新批次" onRefresh={async () => { await q.reload(); }} />
        </RowActions>

        {q.loading && !q.data ? <Spinner /> : batches.length === 0 ? (
          <EmptyState title="还没有外联批次" hint="勾选上方候选，建第一个批次草稿。" />
        ) : (
          <div className="deep-list">
            {batches.map((b) => {
              const counts = asObj(b.counts);
              const eng = asObj(b.engagement);
              const progress = asObj(b.letterProgress);
              return (
                <div key={s(b.id)} className="deep-item">
                  <div className="deep-item-head">
                    <span>{fmtTime(b.createdAt)} · 共 {s(counts.total)} 条（冻结 {s(counts.frozen)} / 跳过 {s(counts.skipped)}）</span>
                    <RowActions>
                      <StatusBadge value={b.status} />
                      <SmallButton onClick={() => loadDetail(s(b.id))}>查看条目</SmallButton>
                      {s(b.status) === "draft" ? <SmallButton onClick={() => batchAct(s(b.id), "approve")} disabled={Boolean(busy)}>批准放行</SmallButton> : null}
                      {s(b.status) === "approved" || s(b.status) === "sending" ? <SmallButton onClick={() => batchAct(s(b.id), "pause")} disabled={Boolean(busy)}>暂停</SmallButton> : null}
                      {s(b.status) === "paused" ? <SmallButton onClick={() => batchAct(s(b.id), "resume")} disabled={Boolean(busy)}>恢复</SmallButton> : null}
                      {!["cancelled", "completed"].includes(s(b.status)) ? <SmallButton danger onClick={() => batchAct(s(b.id), "cancel")} disabled={Boolean(busy)}>取消</SmallButton> : null}
                      {["draft", "cancelled"].includes(s(b.status)) ? <SmallButton danger onClick={() => batchAct(s(b.id), "delete")} disabled={Boolean(busy)}>删除</SmallButton> : null}
                    </RowActions>
                  </div>
                  <Kv rows={[
                    ["正文进度", progress.total !== undefined ? `就绪 ${s(progress.ready)} / 待补写 ${s(progress.pending)} / 失败 ${s(progress.failed)}（含背调 ${s(progress.withResearch)}）` : ""],
                    ["效果", eng.sent !== undefined ? `已发 ${s(eng.sent)} · 打开 ${s(eng.opened)}（${s(eng.openRate)}%）· 点击 ${s(eng.clicked)} · 回复 ${s(eng.replied)} · 退信 ${s(eng.bounced)}` : ""],
                    ["下次发送", fmtTime(b.nextSendAt)],
                    ["暂停原因", s(b.pauseReason)],
                  ]} />
                </div>
              );
            })}
          </div>
        )}

        {detail && detailId ? (
          <div className="deep-grid">
            <strong>批次条目（{detailItems.length}）{s(detail.status) !== "draft" ? "· 已冻结，只读" : "· 草稿可改"}</strong>
            <div className="deep-list">
              {detailItems.slice(0, detailVisible).map((item) => (
                <BatchItem key={s(item.id)} item={item} editable={s(detail.status) === "draft"} busy={Boolean(busy)} onAct={itemAct} />
              ))}
            </div>
            {detailItems.length > detailVisible && (
              <button type="button" className="kanban-col-more" onClick={() => setDetailVisible((v) => v + 20)}>加载更多条目（已显示 {Math.min(detailVisible, detailItems.length)} / 共 {detailItems.length} 条，还剩 {detailItems.length - detailVisible} 条）</button>
            )}
            <JsonView title="批次完整原文" data={detail} />
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function BatchItem({ item, editable, busy, onAct }: {
  item: AnyObj; editable: boolean; busy: boolean;
  onAct: (item: AnyObj, action: "remove" | "restore" | "edit" | "stage", extra?: AnyObj) => void;
}) {
  const steps = asArr(item.steps);
  const [stepIndex, setStepIndex] = useState(0);
  const step = steps[stepIndex] || {};
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [stageKey, setStageKey] = useState(s(item.stageKey));
  useEffect(() => { setSubject(s(step.subject)); setBody(s(step.body)); }, [stepIndex, item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="deep-item">
      <div className="deep-item-head">
        <span><strong>{s(item.company) || "（无公司名）"}</strong> · {s(item.recipient) || "无收件邮箱"}</span>
        <RowActions>
          <StatusBadge value={item.status} />
          {s(item.stageLabel) ? <Badge tone="muted">{s(item.stageLabel)}</Badge> : null}
          {s(item.letterStatus) ? <Badge tone={s(item.letterStatus) === "ready" ? "green" : "amber"}>正文{s(item.letterStatus) === "ready" ? "就绪" : s(item.letterStatus)}</Badge> : null}
        </RowActions>
      </div>
      <Kv rows={[["跳过原因", s(item.skipReason)], ["成稿依据", s(item.letterBasis)], ["成稿说明", s(item.letterNote)], ["已发时间", fmtTime(item.sentAt)]]} />
      {steps.length ? (
        <div className="deep-grid">
          <RowActions>
            {steps.map((st, i) => (
              <SmallButton key={i} onClick={() => setStepIndex(i)}>{`第 ${i + 1} 封${s(st.status) ? `（${s(st.status)}）` : ""}`}</SmallButton>
            ))}
          </RowActions>
          {editable ? (
            <>
              <Field label="主题"><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
              <Field label="正文"><textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
              <RowActions>
                <SmallButton disabled={busy || (subject === s(step.subject) && body === s(step.body))} onClick={() => onAct(item, "edit", { stepIndex, subject, body })}>保存这封</SmallButton>
                <Input value={stageKey} onChange={(e) => setStageKey(e.target.value)} placeholder="阶段 key（留空自动推导）" style={{ width: 200 }} />
                <SmallButton disabled={busy} onClick={() => onAct(item, "stage", { stageKey })}>按阶段重写</SmallButton>
                {s(item.status) === "ready"
                  ? <SmallButton danger disabled={busy} onClick={() => onAct(item, "remove")}>移出批次</SmallButton>
                  : <SmallButton disabled={busy} onClick={() => onAct(item, "restore")}>恢复进批次</SmallButton>}
              </RowActions>
            </>
          ) : (
            <>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{s(step.subject)}</div>
              <div style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>{s(step.body)}</div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function CandidateBatchBar({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const assigneesQ = useLoader(() => apiClient<AnyObj>("/api/prospect-list/assignees"), []);
  const [ownerId, setOwnerId] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const assignees = asArr(assigneesQ.data?.assignees);
  async function act(action: string, okText: string) {
    setBusy(action); setError(""); setNotice("");
    try {
      await apiClient("/api/prospect-list/batch", {
        method: "PATCH",
        body: JSON.stringify({
          ids: [decodeURIComponent(id)], action,
          ownerId: action === "assign" ? ownerId : undefined,
          reason: "", requestId: safeRandomUUID(), effectiveAt: new Date().toISOString(),
        }),
      });
      setNotice(okText);
      onChanged?.();
    } catch (e) { setError(errMsg(e, "操作失败")); } finally { setBusy(""); }
  }
  return (
    <div className="deep-grid">
      <RowActions>
        <SmallButton disabled={Boolean(busy)} onClick={() => act("shortlist", "已加入短名单。")}>加入短名单</SmallButton>
        <SmallButton disabled={Boolean(busy)} onClick={() => act("mark-contactable", "已标记为可联系。")}>标记可联系</SmallButton>
        {assignees.length ? (
          <>
            <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} style={{ width: 180 }}>
              <option value="">选择业务员…</option>
              {assignees.map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}（{s(a.role)}）</option>)}
            </Select>
            <SmallButton disabled={Boolean(busy) || !ownerId} onClick={() => act("assign", "已分配。")}>分配</SmallButton>
          </>
        ) : <span className="deep-muted">分配需主管/管理员权限（当前账号无可分配名单）</span>}
      </RowActions>
      <Notice text={notice} error={error} />
    </div>
  );
}
