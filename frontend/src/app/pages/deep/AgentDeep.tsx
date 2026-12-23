/**
 * AI 智能体深水（大修第2件 B批）：挂在原「AI 智能体」页内。
 * 任务检查点与恢复（含暂停/继续/取消/转向）、记忆管理、触发器、
 * 外联序列控制、治理指标与评估——全部照后端 /api/agent/* 真实接口接。
 * 恢复检查点、立即运行触发器、跑评估都会真实影响任务/模型调用，一律先确认；
 * 不在本页放开任何 Agent 写权限，写操作仍走后端既有审批。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import { Badge, Button, Card, EmptyState, Input, Select, Spinner, RefreshButton } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge,
  Unavailable, asArr, asObj, errMsg, fmtTime, s, type AnyObj,
} from "./DeepShared";
import { statusLabel } from "../../labels";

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

type TabKey = "missions" | "memories" | "triggers" | "sequences" | "governance";

export function AgentDeep() {
  const [tab, setTab] = useState<TabKey>("missions");
  return (
    <Card title="任务深水与治理" sub="检查点恢复、记忆、触发器、外联序列、治理与评估">
      <div className="deep-grid">
        <DeepTabs<TabKey>
          tabs={[
            { key: "missions", label: "任务与检查点" },
            { key: "memories", label: "记忆管理" },
            { key: "triggers", label: "触发器" },
            { key: "sequences", label: "外联序列" },
            { key: "governance", label: "治理与评估" },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "missions" ? <MissionsTab /> : null}
        {tab === "memories" ? <MemoriesTab /> : null}
        {tab === "triggers" ? <TriggersTab /> : null}
        {tab === "sequences" ? <SequencesTab /> : null}
        {tab === "governance" ? <GovernanceTab /> : null}
      </div>
    </Card>
  );
}

function MissionsTab() {
  const runsQ = useLoader(() => apiClient<AnyObj>("/api/agent/runs?limit=30"));
  const [runId, setRunId] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [steer, setSteer] = useState("");
  const runs = asArr(runsQ.data?.runs);
  const selectedRun = runs.find((r) => s(r.id) === runId) ?? null;

  const checkpointsQ = useLoader(
    () => runId
      ? apiClient<AnyObj>(`/api/agent/missions/${encodeURIComponent(runId)}/checkpoints?limit=30`)
      : Promise.resolve({ checkpoints: [] } as AnyObj),
    [runId],
  );
  const checkpoints = asArr(checkpointsQ.data?.checkpoints);

  async function act(label: string, fn: () => Promise<unknown>, okText: string) {
    setBusy(label); setError(""); setNotice("");
    try {
      await fn();
      setNotice(okText);
      await Promise.all([runsQ.reload(), checkpointsQ.reload()]);
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  if (runsQ.loading) return <Spinner />;
  if (runsQ.error) return <Unavailable title="任务列表不可用" hint={runsQ.error} />;

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <Field label="选择任务">
        <Select value={runId} onChange={(e) => setRunId(e.target.value)}>
          <option value="">请选择一个任务运行</option>
          {runs.map((r) => (
            <option key={s(r.id)} value={s(r.id)}>
              {(s(r.goal) || s(r.id)).slice(0, 50)}（{statusLabel(s(r.status))} · {fmtTime(r.createdAt)}）
            </option>
          ))}
        </Select>
      </Field>
      {runs.length === 0 ? (
        <EmptyState title="还没有任务运行" hint="在上方「下发任务」跑第一个任务，检查点会在执行过程中自动生成。" />
      ) : null}

      {selectedRun ? (
        <div className="deep-item">
          <div className="deep-item-head">
            <strong>{s(selectedRun.goal) || s(selectedRun.id)}</strong>
            <StatusBadge value={selectedRun.status} />
          </div>
          <Kv rows={[
            ["进度", `${s(selectedRun.progress)}%${s(selectedRun.currentAction) ? ` · ${s(selectedRun.currentAction)}` : ""}`],
            ["摘要", s(selectedRun.summary)],
            ["创建时间", fmtTime(selectedRun.createdAt)],
          ]} />
          <RowActions>
            <SmallButton disabled={busy === "pause"} onClick={() => void act("pause",
              () => apiClient(`/api/agent/missions/${encodeURIComponent(runId)}/pause`, { method: "POST", body: "{}" }),
              "任务已暂停。")}>暂停</SmallButton>
            <SmallButton disabled={busy === "resume"} onClick={() => void act("resume",
              () => apiClient(`/api/agent/missions/${encodeURIComponent(runId)}/resume`, { method: "POST", body: JSON.stringify({ message: "继续执行，保持原目标和完成标准" }) }),
              "任务已继续执行。")}>继续执行</SmallButton>
            <SmallButton danger disabled={busy === "cancel"} onClick={async () => {
              if (!await confirmDialog("取消这个任务？已执行的步骤不会自动回滚。", { danger: true })) return;
              await act("cancel",
                () => apiClient(`/api/agent/missions/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: "{}" }),
                "任务已取消。");
            }}>取消任务</SmallButton>
          </RowActions>
          <div className="deep-cols" style={{ marginTop: 8 }}>
            <Field label="给任务转向（一句话纠正方向）">
              <Input value={steer} onChange={(e) => setSteer(e.target.value)} placeholder="例如：先只处理 A 级客户，暂停发邮件" />
            </Field>
          </div>
          <RowActions>
            <SmallButton disabled={busy === "steer" || steer.trim().length < 2} onClick={() => void act("steer", async () => {
              await apiClient(`/api/agent/missions/${encodeURIComponent(runId)}/steer`, {
                method: "POST", body: JSON.stringify({ message: steer.trim() }),
              });
              setSteer("");
            }, "转向指令已下发。")}>下发转向</SmallButton>
          </RowActions>
        </div>
      ) : null}

      {runId ? (
        <div className="deep-list">
          <div className="deep-item-head">
            <strong>检查点（{checkpoints.length}）</strong>
            <RefreshButton small onRefresh={async () => { await checkpointsQ.reload(); }} />
          </div>
          {checkpointsQ.loading ? <Spinner /> : null}
          {checkpointsQ.error ? <Notice error={checkpointsQ.error} /> : null}
          {!checkpointsQ.loading && checkpoints.length === 0 ? (
            <EmptyState title="这个任务还没有检查点" hint="任务执行到关键节点时会自动存检查点；刚下发或已结束的任务可能没有。" />
          ) : checkpoints.map((cp) => (
            <div key={s(cp.id)} className="deep-item">
              <div className="deep-item-head">
                <strong>第 {s(cp.iteration)} 轮 · {s(cp.stepCount)} 个步骤</strong>
                <StatusBadge value={cp.status} />
              </div>
              <Kv rows={[
                ["生成原因", s(cp.reason)],
                ["状态指纹", s(cp.stateHash).slice(0, 16)],
                ["生成时间", fmtTime(cp.createdAt)],
              ]} />
              <RowActions>
                <SmallButton disabled={busy === `restore-${s(cp.id)}`} onClick={async () => {
                  if (!await confirmDialog(
                    "恢复到这个检查点？任务会回到当时状态继续跑；检查点之后已对外执行的操作不会被撤销，后端若检测到冲突会拒绝恢复。",
                  )) return;
                  await act(`restore-${s(cp.id)}`,
                    () => apiClient(
                      `/api/agent/missions/${encodeURIComponent(runId)}/checkpoints/${encodeURIComponent(s(cp.id))}/restore`,
                      { method: "POST", body: "{}" },
                    ),
                    "已恢复到该检查点，任务继续执行。");
                }}>恢复到这里</SmallButton>
              </RowActions>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const MEMORY_TYPE: Record<string, string> = {
  user_preference: "个人偏好", company_knowledge: "公司知识",
  customer_memory: "客户记忆", team_playbook: "团队打法",
};
const MEMORY_SCOPE: Record<string, string> = {
  personal: "个人", team: "团队", customer: "客户", company: "公司",
};
const MEMORY_STATUS: Record<string, string> = {
  proposed: "待确认", active: "生效中", archived: "已归档",
};

function MemoriesTab() {
  const [status, setStatus] = useState("all");
  const [keyword, setKeyword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({ type: "user_preference", scope: "personal", subjectId: "", title: "", content: "", confidence: 70 });
  const [editFor, setEditFor] = useState("");
  const [editForm, setEditForm] = useState({ title: "", content: "" });

  const listQ = useLoader(
    () => apiClient<AnyObj>(`/api/agent/memories?status=${status}${keyword.trim() ? `&query=${encodeURIComponent(keyword.trim())}` : ""}`),
    [status],
  );
  const memories = asArr(listQ.data?.memories);

  async function act(label: string, fn: () => Promise<unknown>, okText: string) {
    setBusy(label); setError(""); setNotice("");
    try { await fn(); setNotice(okText); await listQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <p className="deep-muted" style={{ margin: 0 }}>
        记忆是 Agent 长期记住的偏好/知识/打法。新记忆先是「待确认」，点「启用」后才会被 Agent 使用；
        团队/公司记忆需要主管或管理员维护，客户记忆要关联可见客户。
      </p>
      <div className="deep-item">
        <div className="deep-item-head"><strong>新建记忆（待确认）</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="类型">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {Object.entries(MEMORY_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="范围">
            <Select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
              {Object.entries(MEMORY_SCOPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          {form.scope === "customer" ? (
            <Field label="客户 ID *">
              <Input value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })} placeholder="关联客户 ID" />
            </Field>
          ) : null}
          <Field label="标题 *">
            <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：报价默认含运费" />
          </Field>
          <Field label="可信度 0–100">
            <Input type="number" min={0} max={100} value={form.confidence}
              onChange={(e) => setForm({ ...form, confidence: Number(e.target.value) || 70 })} />
          </Field>
        </div>
        <Field label="内容 *">
          <textarea className="input" rows={3} style={{ width: "100%" }} value={form.content}
            onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder="要让 Agent 记住什么…" />
        </Field>
        <RowActions>
          <Button className="deep-btn" disabled={busy === "create" || form.title.trim().length < 2 || form.content.trim().length < 2}
            onClick={() => void act("create", async () => {
              await apiClient("/api/agent/memories", {
                method: "POST",
                body: JSON.stringify({
                  type: form.type, scope: form.scope, subjectId: form.subjectId.trim(),
                  title: form.title.trim(), content: form.content.trim(),
                  sourceType: "manual", confidence: form.confidence,
                }),
              });
              setForm({ ...form, title: "", content: "", subjectId: "" });
            }, "记忆已创建（待确认），在下方点「启用」后生效。")}>创建记忆</Button>
        </RowActions>
      </div>

      <div className="deep-cols">
        <Field label="状态筛选">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">全部</option>
            {Object.entries(MEMORY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="搜索">
          <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="标题/内容关键词" />
        </Field>
      </div>
      <RowActions><SmallButton onClick={() => void listQ.reload()}>查询</SmallButton></RowActions>

      {listQ.loading ? <Spinner /> : listQ.error ? <Notice error={listQ.error} /> : (
        <div className="deep-list">
          <div className="deep-item-head"><strong>记忆（{memories.length}）</strong></div>
          {memories.length === 0 ? (
            <EmptyState title="没有符合条件的记忆" hint="在上方新建一条，或换个筛选条件。" />
          ) : memories.map((m) => (
            <div key={s(m.id)} className="deep-item">
              <div className="deep-item-head">
                <strong>{s(m.title)}</strong>
                <Badge tone={s(m.status) === "active" ? "green" : s(m.status) === "proposed" ? "amber" : "muted"} dot>
                  {MEMORY_STATUS[s(m.status)] || "其他"}
                </Badge>
              </div>
              <Kv rows={[
                ["类型 / 范围", `${MEMORY_TYPE[s(m.type)] || "其他"} / ${MEMORY_SCOPE[s(m.scope)] || "其他"}`],
                ["内容", s(m.content)],
                ["可信度", s(m.confidence)],
                ["关联对象", s(m.subjectId)],
                ["更新时间", fmtTime(m.updatedAt)],
              ]} />
              <RowActions>
                {s(m.status) !== "active" ? (
                  <SmallButton onClick={() => void act(`act-${s(m.id)}`,
                    () => apiClient(`/api/agent/memories/${encodeURIComponent(s(m.id))}/activate`, { method: "POST", body: "{}" }),
                    "记忆已启用，Agent 之后会参考它。")}>启用</SmallButton>
                ) : null}
                {s(m.status) !== "archived" ? (
                  <SmallButton onClick={() => void act(`arc-${s(m.id)}`,
                    () => apiClient(`/api/agent/memories/${encodeURIComponent(s(m.id))}/archive`, { method: "POST", body: "{}" }),
                    "记忆已归档，Agent 不再使用。")}>归档</SmallButton>
                ) : null}
                <SmallButton onClick={() => { setEditFor(s(m.id)); setEditForm({ title: s(m.title), content: s(m.content) }); }}>编辑</SmallButton>
                <SmallButton danger onClick={async () => {
                  if (!await confirmDialog(`删除记忆「${s(m.title)}」？删了不能恢复。`, { danger: true })) return;
                  await act(`del-${s(m.id)}`,
                    () => apiClient(`/api/agent/memories/${encodeURIComponent(s(m.id))}`, { method: "DELETE" }),
                    "记忆已删除。");
                }}>删除</SmallButton>
              </RowActions>
              {editFor === s(m.id) ? (
                <div className="deep-grid" style={{ marginTop: 8 }}>
                  <Field label="标题">
                    <Input value={editForm.title} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} />
                  </Field>
                  <Field label="内容">
                    <textarea className="input" rows={3} style={{ width: "100%" }} value={editForm.content}
                      onChange={(e) => setEditForm({ ...editForm, content: e.target.value })} />
                  </Field>
                  <RowActions>
                    <SmallButton disabled={editForm.title.trim() === s(m.title) && editForm.content.trim() === s(m.content)} onClick={() => void act(`edit-${s(m.id)}`, async () => {
                      await apiClient(`/api/agent/memories/${encodeURIComponent(s(m.id))}`, {
                        method: "PATCH",
                        body: JSON.stringify({ title: editForm.title.trim(), content: editForm.content.trim() }),
                      });
                      setEditFor("");
                    }, "记忆已更新。")}>保存</SmallButton>
                    <SmallButton onClick={() => setEditFor("")}>取消</SmallButton>
                  </RowActions>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const TRIGGER_EVENT: Record<string, string> = {
  lead_overdue: "线索超期未跟进", customer_reply: "客户回复消息",
  stalled_deal: "商机停滞", next_action_due: "下一动作到期",
  health_decline: "客户健康度下降", communication_unread: "沟通未读消息",
  prospect_completed: "搜客任务完成",
};
const TRIGGER_MODE: Record<string, string> = {
  notify: "只通知", internal: "内部动作", approval: "需审批才执行",
};

function TriggersTab() {
  const listQ = useLoader(() => apiClient<AnyObj>("/api/agent/triggers?limit=50"));
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({
    name: "", eventType: "lead_overdue", mode: "notify",
    intervalMinutes: 60, thresholdDays: 3, healthBelow: 60, maxPerScan: 5,
  });
  const rules = asArr(listQ.data?.rules);
  const events = asArr(listQ.data?.events);

  async function act(label: string, fn: () => Promise<unknown>, okText: string) {
    setBusy(label); setError(""); setNotice("");
    try { await fn(); setNotice(okText); await listQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  if (listQ.loading) return <Spinner />;
  if (listQ.error) return <Unavailable title="触发器列表不可用" hint={listQ.error} />;

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <p className="deep-muted" style={{ margin: 0 }}>
        触发器定时扫描你的客户/线索/商机，命中条件就按模式处理：只通知、做内部动作，或生成待审批任务。
        「立即运行」会马上扫一遍并可能创建任务。
      </p>
      <div className="deep-item">
        <div className="deep-item-head"><strong>新建触发器</strong></div>
        <div className="deep-cols" style={{ marginTop: 8 }}>
          <Field label="名称 *">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：线索 3 天没跟进提醒" />
          </Field>
          <Field label="事件">
            <Select value={form.eventType} onChange={(e) => setForm({ ...form, eventType: e.target.value })}>
              {Object.entries(TRIGGER_EVENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="模式">
            <Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
              {Object.entries(TRIGGER_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="扫描间隔（分钟，5–10080）">
            <Input type="number" min={5} max={10080} value={form.intervalMinutes}
              onChange={(e) => setForm({ ...form, intervalMinutes: Number(e.target.value) || 60 })} />
          </Field>
          <Field label="超期天数阈值（1–180 天）">
            <Input type="number" min={1} max={180} value={form.thresholdDays}
              onChange={(e) => setForm({ ...form, thresholdDays: Number(e.target.value) || 3 })} />
          </Field>
          <Field label="健康度低于（0–100，0 表示不按健康度）">
            <Input type="number" min={0} max={100} value={form.healthBelow}
              onChange={(e) => setForm({ ...form, healthBelow: e.target.value === "" ? 0 : Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
          </Field>
          <Field label="每轮最多处理（1–20）">
            <Input type="number" min={1} max={20} value={form.maxPerScan}
              onChange={(e) => setForm({ ...form, maxPerScan: Number(e.target.value) || 5 })} />
          </Field>
        </div>
        <RowActions>
          <Button className="deep-btn" disabled={busy === "create" || form.name.trim().length < 2}
            onClick={() => void act("create", async () => {
              await apiClient("/api/agent/triggers", { method: "POST", body: JSON.stringify({ ...form, name: form.name.trim() }) });
              setForm({ ...form, name: "" });
            }, "触发器已创建并启用。")}>创建触发器</Button>
        </RowActions>
      </div>

      <div className="deep-list">
        <div className="deep-item-head"><strong>触发器（{rules.length}）</strong><RefreshButton small onRefresh={async () => { await listQ.reload(); }} /></div>
        {rules.length === 0 ? (
          <EmptyState title="还没有触发器" hint="在上方创建第一个自动扫描规则。" />
        ) : rules.map((r) => (
          <div key={s(r.id)} className="deep-item">
            <div className="deep-item-head">
              <strong>{s(r.name)}</strong>
              <Badge tone={s(r.status) === "active" ? "green" : "amber"} dot>
                {s(r.status) === "active" ? "启用中" : s(r.status) === "paused" ? "已暂停" : s(r.status)}
              </Badge>
            </div>
            <Kv rows={[
              ["事件 / 模式", `${TRIGGER_EVENT[s(r.eventType)] || "其他"} / ${TRIGGER_MODE[s(r.mode)] || "其他"}`],
              ["扫描间隔", `${s(r.intervalMinutes)} 分钟`],
              ["阈值", `超期 ${s(r.thresholdDays)} 天 · 健康度 < ${s(r.healthBelow)} · 每轮最多 ${s(r.maxPerScan)}`],
              ["上次扫描", fmtTime(r.lastScanAt)],
              ["上次触发", fmtTime(r.lastTriggeredAt)],
              ["下次扫描", fmtTime(r.nextScanAt)],
            ]} />
            <RowActions>
              <SmallButton disabled={busy === `run-${s(r.id)}`} onClick={async () => {
                if (!await confirmDialog(`立即运行触发器「${s(r.name)}」？会马上扫描并按模式处理命中的对象，可能创建任务。`)) return;
                await act(`run-${s(r.id)}`,
                  () => apiClient(`/api/agent/triggers/${encodeURIComponent(s(r.id))}/run`, { method: "POST", body: "{}" }),
                  "已运行一轮，结果见下方触发记录。");
              }}>立即运行</SmallButton>
              {s(r.status) === "active" ? (
                <SmallButton onClick={() => void act(`pause-${s(r.id)}`,
                  () => apiClient(`/api/agent/triggers/${encodeURIComponent(s(r.id))}/pause`, { method: "POST", body: "{}" }),
                  "触发器已暂停。")}>暂停</SmallButton>
              ) : (
                <SmallButton onClick={() => void act(`resume-${s(r.id)}`,
                  () => apiClient(`/api/agent/triggers/${encodeURIComponent(s(r.id))}/resume`, { method: "POST", body: "{}" }),
                  "触发器已恢复。")}>恢复</SmallButton>
              )}
              <SmallButton danger onClick={async () => {
                if (!await confirmDialog(`删除触发器「${s(r.name)}」？`, { danger: true })) return;
                await act(`del-${s(r.id)}`,
                  () => apiClient(`/api/agent/triggers/${encodeURIComponent(s(r.id))}`, { method: "DELETE" }),
                  "触发器已删除。");
              }}>删除</SmallButton>
            </RowActions>
          </div>
        ))}
      </div>

      <div className="deep-list">
        <div className="deep-item-head"><strong>最近触发记录（{events.length}）</strong></div>
        {events.length === 0 ? (
          <EmptyState title="还没有触发记录" hint="触发器命中条件后会在这里留记录。" />
        ) : events.map((ev) => (
          <div key={s(ev.id)} className="deep-item">
            <div className="deep-item-head">
              <strong>{s(ev.title) || s(ev.entityType)}</strong>
              <StatusBadge value={ev.status} />
            </div>
            <Kv rows={[
              ["说明", s(ev.message)],
              ["关联任务", s(ev.missionRunId)],
              ["时间", fmtTime(ev.createdAt)],
            ]} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SequencesTab() {
  const listQ = useLoader(() => apiClient<AnyObj>("/api/agent/outreach-sequences?limit=50"));
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const sequences = asArr(listQ.data?.sequences);

  async function control(id: string, action: "pause" | "resume" | "cancel", label: string) {
    setError(""); setNotice("");
    try {
      await apiClient(`/api/agent/outreach-sequences/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" });
      setNotice(`序列已${label}。`);
      await listQ.reload();
    } catch (e) { setError(errMsg(e)); }
  }

  if (listQ.loading) return <Spinner />;
  if (listQ.error) return <Unavailable title="外联序列不可用" hint={listQ.error} />;

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <p className="deep-muted" style={{ margin: 0 }}>
        外联序列是审批通过后按步骤定时发送的跟进邮件/消息。这里可以暂停、继续或取消；
        取消后剩余步骤不再发送，已发出的撤不回。
      </p>
      <div className="deep-list">
        <div className="deep-item-head"><strong>外联序列（{sequences.length}）</strong><RefreshButton small onRefresh={async () => { await listQ.reload(); }} /></div>
        {sequences.length === 0 ? (
          <EmptyState title="还没有外联序列" hint="Agent 任务里审批通过的外联计划会生成序列出现在这里。" />
        ) : sequences.map((seq) => {
          const steps = asArr(seq.steps);
          const sent = steps.filter((st) => s(st.status) === "sent").length;
          return (
            <div key={s(seq.id)} className="deep-item">
              <div className="deep-item-head">
                <strong>{s(seq.entityName) || s(seq.recipient) || s(seq.id)}</strong>
                <StatusBadge value={seq.status} />
              </div>
              <Kv rows={[
                ["收件人", s(seq.recipient)],
                ["渠道", s(seq.channel)],
                ["进度", `已发 ${sent} / 共 ${steps.length} 步（上限 ${s(seq.maxSends)}）`],
                ["下次发送", fmtTime(seq.nextExecutionAt)],
                ["上次发送", fmtTime(seq.lastSentAt)],
                ["停止原因", s(seq.stopReason)],
                ["创建时间", fmtTime(seq.createdAt)],
              ]} />
              <JsonView title="每一步内容与状态（原文）" data={steps} />
              <RowActions>
                {s(seq.status) === "active" ? (
                  <SmallButton onClick={() => void control(s(seq.id), "pause", "暂停")}>暂停</SmallButton>
                ) : null}
                {s(seq.status) === "paused" ? (
                  <SmallButton onClick={() => void control(s(seq.id), "resume", "继续")}>继续</SmallButton>
                ) : null}
                {["active", "paused"].includes(s(seq.status)) ? (
                  <SmallButton danger onClick={async () => {
                    if (!await confirmDialog("取消这个外联序列？剩余步骤将不再发送。", { danger: true })) return;
                    await control(s(seq.id), "cancel", "取消");
                  }}>取消序列</SmallButton>
                ) : null}
              </RowActions>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GovernanceTab() {
  const govQ = useLoader(() => apiClient<AnyObj>("/api/agent/governance"));
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [evalResult, setEvalResult] = useState<AnyObj | null>(null);

  if (govQ.loading) return <Spinner />;
  if (govQ.error) return <Unavailable title="治理指标不可用" hint={govQ.error} />;

  const last24 = asObj(govQ.data?.last24Hours);
  const budgets = asObj(govQ.data?.budgets);
  const routes = asObj(govQ.data?.routes);
  const evaluations = asArr(govQ.data?.evaluations);
  const recentCalls = asArr(govQ.data?.recentCalls);

  async function runEvaluation() {
    if (!await confirmDialog("运行一轮 Agent 评估？会真实调用模型跑基准用例，产生模型费用并占用几分钟内的时间。")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await apiClient<AnyObj>("/api/agent/evaluations/run", { method: "POST", body: "{}" });
      setEvalResult(asObj(res.evaluation));
      setNotice("评估完成，结果见下方。");
      await govQ.reload();
    } catch (e) { setError(errMsg(e, "评估失败（模型未配置时会在这里明确报错）")); }
    finally { setBusy(false); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <div className="deep-item">
        <div className="deep-item-head">
          <strong>近 24 小时模型调用</strong>
          <RefreshButton small onRefresh={async () => { await govQ.reload(); }} />
        </div>
        <Kv rows={[
          ["调用次数", `${s(last24.calls)}（成功 ${s(last24.successes)} / 失败 ${s(last24.failures)}）`],
          ["成功率", `${s(last24.successRate)}%`],
          ["平均延迟", `${s(last24.averageLatencyMs)} ms`],
          ["Token 用量", s(last24.totalTokens)],
          ["估算费用", `$${s(last24.estimatedCostUsd)}`],
          ["走备用模型次数", s(last24.fallbackCalls)],
          ["预算上限", `每日 $${s(budgets.dailyUsd)} · 单任务 $${s(budgets.missionUsd)}（服务器环境变量配置）`],
          ["模型路由", `规划：${s(routes.planning)} · 评估：${s(routes.evaluation)} · 备用${routes.fallbackEnabled ? "已启用" : "未启用"}`],
        ]} />
        <RowActions>
          <Button className="deep-btn" disabled={busy} onClick={() => void runEvaluation()}>
            {busy ? "评估运行中…" : "运行评估套件"}
          </Button>
        </RowActions>
        <p className="deep-muted" style={{ margin: "8px 0 0" }}>
          评估会跑意图语料 + 规划基准，真实调用模型；模型没配好时明确报错，不会假装通过。
        </p>
      </div>

      {evalResult ? (
        <div className="deep-item">
          <div className="deep-item-head">
            <strong>本次评估：{s(evalResult.passed)} / {s(evalResult.total)} 通过</strong>
            <span className="deep-muted">{fmtTime(evalResult.createdAt)}</span>
          </div>
          <div className="deep-list" style={{ marginTop: 8 }}>
            {asArr(evalResult.results).map((r) => (
              <div key={s(r.id)} className="deep-item">
                <div className="deep-item-head">
                  <strong>{s(r.name)}</strong>
                  <Badge tone={r.passed ? "green" : "rose"} dot>{r.passed ? "通过" : "未通过"}</Badge>
                </div>
                <Kv rows={[["详情", s(r.detail)]]} />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="deep-list">
        <div className="deep-item-head"><strong>历史评估（{evaluations.length}）</strong></div>
        {evaluations.length === 0 ? (
          <EmptyState title="还没有评估记录" hint="点上方「运行评估套件」跑第一轮。" />
        ) : evaluations.map((ev) => (
          <div key={s(ev.id)} className="deep-item">
            <div className="deep-item-head">
              <strong>{s(ev.passed)} / {s(ev.total)} 通过</strong>
              <span className="deep-muted">{fmtTime(ev.createdAt)}</span>
            </div>
            <Kv rows={[["版本", s(ev.version)]]} />
            <JsonView title="各项结果（原文）" data={ev.results} />
          </div>
        ))}
      </div>

      <div className="deep-list">
        <div className="deep-item-head"><strong>最近模型调用（{recentCalls.length}）</strong></div>
        {recentCalls.length === 0 ? (
          <EmptyState title="近 24 小时没有模型调用" hint="Agent 跑任务后调用记录会出现在这里。" />
        ) : recentCalls.slice(0, 15).map((c, i) => (
          <div key={s(c.id) || i} className="deep-item">
            <div className="deep-item-head">
              <strong>{s(c.model) || s(c.purpose) || "模型调用"}</strong>
              <Badge tone={c.success ? "green" : "rose"} dot>{c.success ? "成功" : "失败"}</Badge>
            </div>
            <Kv rows={[
              ["用途", s(c.purpose)],
              ["延迟", `${s(c.latencyMs)} ms`],
              ["Token", `${s(c.inputTokens)} 入 / ${s(c.outputTokens)} 出`],
              ["估算费用", `$${s(c.estimatedCostUsd)}`],
              ["错误", s(c.errorMessage) || s(c.error)],
              ["时间", fmtTime(c.createdAt)],
            ]} />
          </div>
        ))}
      </div>
    </div>
  );
}
