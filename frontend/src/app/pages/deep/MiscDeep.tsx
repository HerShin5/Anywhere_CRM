/**
 * 零散深水（大修第2件 C批）：挂在「小工具」页内。
 * 名片识别（批次/图片/识别/人工修正/同步线索）、网站验证（官网登记预览/候选转线索）、
 * 关系图（组织身份档案/别名/关系登记/身份冲突）、商机归档与恢复、关闭商机回查、
 * 客户智能推荐采纳/驳回、商机建议忽略/关联、装箱计算（前端本地计算，后端无此接口，明说）。
 * OCR/AI 未配置时后端明确报错，界面原样显示并保留人工填写路径，不假装识别成功。
 */
import { useRef, useState } from "react";
import { apiClient } from "../../api";
import { safeRandomUUID, useAuth } from "../../store";
import { Button, Card, EmptyState, Input, Select, Spinner , RefreshButton } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge, Unavailable,
  asArr, asObj, errMsg, fileToDataUrl, fmtTime, s, splitList, useLoader, type AnyObj,
} from "./DeepShared";

type Tab = "card" | "website" | "relation" | "deal" | "intel" | "packing";

export function MiscDeep() {
  const { user } = useAuth();
  const isSuper = user?.role === "super_admin";
  // 无权限直接隐藏（大哥口径）：名片同步线索/商机归档/客户智能推荐都是
  // 销售线（后端 role-gate 财务 403），财务只留装箱计算，不露页签不报错。
  const isSalesTeam = ["sales", "manager", "admin", "super_admin"].includes(user?.role ?? "");
  const [tab, setTab] = useState<Tab>(isSalesTeam ? "card" : "packing");
  const activeTab: Tab = isSalesTeam ? tab : "packing";
  return (
    <Card title={isSuper ? "高级小工具：名片 · 网站验证 · 关系图 · 归档 · 智能推荐 · 装箱" : isSalesTeam ? "高级小工具：名片 · 归档 · 智能推荐 · 装箱" : "高级小工具：装箱计算"} sub={isSalesTeam ? "识别类功能未配 AI/OCR 时会明确提示，可人工填写继续" : "按外箱尺寸在浏览器现算体积、箱数与柜数"}>
      <div className="deep-grid">
        <DeepTabs
          tabs={[
            ...(isSalesTeam ? [{ key: "card" as Tab, label: "名片识别" }] : []),
            ...(isSuper ? [{ key: "website" as Tab, label: "网站验证" }, { key: "relation" as Tab, label: "关系图" }] : []),
            ...(isSalesTeam ? [{ key: "deal" as Tab, label: "商机归档" }, { key: "intel" as Tab, label: "客户智能推荐" }] : []),
            { key: "packing", label: "装箱计算" },
          ]}
          value={activeTab}
          onChange={setTab}
        />
        {isSalesTeam && activeTab === "card" && <CardTab />}
        {isSuper && activeTab === "website" && <WebsiteTab />}
        {isSuper && activeTab === "relation" && <RelationTab />}
        {isSalesTeam && activeTab === "deal" && <DealTab />}
        {isSalesTeam && activeTab === "intel" && <IntelTab />}
        {activeTab === "packing" && <PackingTab />}
      </div>
    </Card>
  );
}

/* ================= 名片识别 ================= */

const CARD_FIELDS: Array<[string, string]> = [
  ["company", "公司"], ["contact", "联系人"], ["title", "职位"], ["email", "邮箱"],
  ["whatsapp", "WhatsApp"], ["wechat", "微信"], ["phone", "电话"], ["country", "国家"], ["city", "城市"],
];

function CardTab() {
  const q = useLoader(() => apiClient<AnyObj>("/api/tools/ocr/batches/current"), []);
  const jobs = asArr(q.data?.jobs);
  const batchId = s(q.data?.batchId);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await q.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  async function uploadCards(files: FileList) {
    const list = [...files].slice(0, 50);
    await act("upload", async () => {
      for (const f of list) {
        if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) throw new Error(`「${f.name}」不是 PNG/JPG/WEBP 图片。`);
        if (f.size > 2 * 1024 * 1024) throw new Error(`「${f.name}」超过 2 MB，请压缩后重试。`);
      }
      const created = await apiClient<AnyObj>("/api/tools/ocr/batches", {
        method: "POST",
        body: JSON.stringify({ files: list.map((f) => ({ name: f.name, size: f.size, mime: f.type })) }),
      });
      const createdJobs = asArr(created.jobs);
      let recognized = 0;
      const failures: string[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const job = createdJobs[i];
        if (!job) continue;
        try {
          const image = await fileToDataUrl(list[i]);
          await apiClient(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/image`, {
            method: "POST", body: JSON.stringify({ image, mime: list[i].type, fileName: list[i].name }),
          });
          await apiClient(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/recognize-image`, {
            method: "POST", body: "{}",
          });
          recognized += 1;
        } catch (e) {
          failures.push(`${list[i].name}：${errMsg(e, "识别失败")}`);
        }
      }
      if (failures.length) {
        throw new Error(`已建批次，识别成功 ${recognized}/${list.length}。失败：${failures.join("；")}。未识别的可在下方人工填写后同步线索。`);
      }
      return `名片批次完成：${recognized} 张已识别，核对字段后同步到线索。`;
    });
  }

  const jobFields = (job: AnyObj): Record<string, string> => {
    const fields = asObj(job.fields);
    const edited = edits[s(job.id)] || {};
    return Object.fromEntries(CARD_FIELDS.map(([k]) => [k, edited[k] ?? s(fields[k])]));
  };

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || q.error} />
      <RowActions>
        <Button variant="subtle" className="deep-btn" disabled={!!busy} onClick={() => fileRef.current?.click()}>
          {busy === "upload" ? "识别中…" : "上传名片图片识别（可多选，≤2MB/张）"}
        </Button>
        <input
          ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" multiple style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files; e.target.value = ""; if (f?.length) void uploadCards(f); }}
        />
        <RefreshButton small label="刷新当前批次" onRefresh={async () => { await q.reload(); }} />
        {batchId && (
          <SmallButton danger disabled={!!busy} onClick={() => void act("delete-batch", async () => {
            if (!await confirmDialog("删除当前名片批次吗？图片和识别结果都会删掉。", { danger: true })) return "已取消。";
            const r = await apiClient<AnyObj>(`/api/tools/ocr/batches/${encodeURIComponent(batchId)}`, { method: "DELETE" });
            return `已删除 ${s(r.deleted)} 张名片任务。`;
          })}>删除当前批次</SmallButton>
        )}
      </RowActions>
      <p className="deep-notice">识别需要可用的 AI 视觉模型；未配置时后端明确提示，可先人工填写字段再同步线索，不会假装识别成功。</p>
      {q.loading ? <Spinner /> : jobs.length === 0 ? (
        <EmptyState title="暂无名片批次" hint="展会收的名片拍照上传，识别出公司/联系人/邮箱后一键同步成线索。" />
      ) : jobs.map((job) => {
        const fields = jobFields(job);
        const fieldsDirty = CARD_FIELDS.some(([k]) => fields[k] !== s(asObj(job.fields)[k]));
        return (
          <div key={s(job.id)} className="deep-item deep-grid">
            <Kv rows={[
              ["文件", s(job.sourceFileName)],
              ["状态", <StatusBadge key="st" value={s(job.status)} />],
              ["置信度", s(job.confidence) ? `${s(job.confidence)}%` : ""],
              ["错误", s(job.errorMessage)],
            ]} />
            {s(job.imageUrl) && (
              <a href={s(job.imageUrl)} target="_blank" rel="noreferrer">查看名片原图</a>
            )}
            <div className="deep-cols">
              {CARD_FIELDS.map(([k, label]) => (
                <Field key={k} label={label}>
                  <Input
                    value={fields[k]}
                    onChange={(e) => setEdits({ ...edits, [s(job.id)]: { ...fields, [k]: e.target.value } })}
                  />
                </Field>
              ))}
            </div>
            <RowActions>
              <SmallButton disabled={!!busy || !fieldsDirty} onClick={() => void act(`recognize-${s(job.id)}`, async () => {
                await apiClient(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/recognize`, {
                  method: "POST", body: JSON.stringify(fields),
                });
                return "人工修正已保存。";
              })}>保存人工修正</SmallButton>
              <SmallButton disabled={!!busy} onClick={() => void act(`reocr-${s(job.id)}`, async () => {
                await apiClient(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/recognize-image`, {
                  method: "POST", body: "{}",
                });
                setEdits({ ...edits, [s(job.id)]: {} });
                return "已重新识别，字段已刷新。";
              })}>重新识别</SmallButton>
              <SmallButton disabled={!!busy} onClick={() => void act(`sync-${s(job.id)}`, async () => {
                if (!fields.company.trim()) throw new Error("请先确认公司名，再同步到线索。");
                await apiClient(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/recognize`, {
                  method: "POST", body: JSON.stringify(fields),
                });
                const r = await apiClient<AnyObj>(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/sync-lead`, {
                  method: "POST", body: "{}",
                });
                return r.duplicate === true || asObj(r.lead).duplicate === true
                  ? "这张名片已同步过线索，没有重复建。"
                  : `已同步为线索：${fields.company}。`;
              })}>同步到线索</SmallButton>
              <SmallButton danger disabled={!!busy} onClick={() => void act(`delimg-${s(job.id)}`, async () => {
                await apiClient(`/api/tools/ocr/jobs/${encodeURIComponent(s(job.id))}/image`, { method: "DELETE" });
                return "名片图片已删除，识别字段保留。";
              })}>删图片</SmallButton>
            </RowActions>
          </div>
        );
      })}
    </div>
  );
}

/* ================= 网站验证 ================= */

function WebsiteTab() {
  const opportunitiesQ = useLoader(() => apiClient<AnyObj>("/api/tools/website-opportunities"), []);
  const opportunities = asArr(opportunitiesQ.data?.opportunities);
  const [urls, setUrls] = useState("");
  const [useAi, setUseAi] = useState(false);
  const [preview, setPreview] = useState<AnyObj[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await opportunitiesQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  const rows = preview.length ? preview : opportunities;

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || opportunitiesQ.error} />
      <Field label="官网链接（每行一个，最多 12 个）">
        <textarea
          className="deep-textarea" rows={4} value={urls} onChange={(e) => setUrls(e.target.value)}
          placeholder={"https://example.com\nhttps://another.example.org"}
        />
      </Field>
      <RowActions>
        <label className="deep-check">
          <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />
          用 AI 解析公开资料（未配 AI 时只登记链接并明说待核实）
        </label>
        <Button variant="subtle" className="deep-btn" disabled={!!busy} onClick={() => void act("preview", async () => {
          const list = splitList(urls).slice(0, 12);
          if (!list.length) throw new Error("请先填写官网链接。");
          const r = await apiClient<AnyObj>("/api/tools/website-scrape/preview", {
            method: "POST", body: JSON.stringify({ urls: list, useAi }),
          });
          const found = asArr(r.opportunities ?? r.results ?? r.items);
          setPreview(found);
          setSelected(new Set(found.map((o) => s(o.id))));
          return s(r.message) || `验证完成：${found.length} 个候选，勾选后可转线索。`;
        })}>验证网站并预览候选</Button>
      </RowActions>
      {rows.length === 0 ? (
        <EmptyState title="暂无网站候选" hint="贴客户官网链接验证，登记为候选后可转线索跟进。" />
      ) : rows.map((o) => (
        <div key={s(o.id)} className="deep-item deep-grid">
          <RowActions>
            <label className="deep-check">
              <input
                type="checkbox" checked={selected.has(s(o.id))}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(s(o.id)); else next.delete(s(o.id));
                  setSelected(next);
                }}
              />
              <span>{s(o.company) || s(o.website)}</span>
            </label>
            <StatusBadge value={s(o.status)} />
          </RowActions>
          <Kv rows={[
            ["网站", s(o.website)],
            ["业务 / 国家", `${s(o.business)} · ${s(o.country)}`],
            ["联系人", `${s(o.contact)} ${s(o.contactInfo)}`],
            ["说明", s(o.description)],
            ["来源", s(o.sourceLabel) || s(o.source)],
          ]} />
        </div>
      ))}
      <RowActions>
        <Button className="deep-btn" disabled={!!busy || selected.size === 0} onClick={() => void act("sync", async () => {
          const chosen = rows.filter((o) => selected.has(s(o.id)));
          if (!chosen.length) throw new Error("请先勾选要转线索的候选。");
          if (!await confirmDialog(`把勾选的 ${chosen.length} 个网站候选转成线索吗？`)) return "已取消。";
          const r = await apiClient<AnyObj>("/api/tools/website-scrape/sync-opportunities", {
            method: "POST",
            body: JSON.stringify({
              requestId: safeRandomUUID(),
              opportunities: chosen.map((o) => ({
                id: s(o.id), company: s(o.company) || s(o.website), business: s(o.business) || "待维护",
                country: s(o.country) || "未知", website: s(o.website), contact: s(o.contact) || "待维护",
                contactInfo: s(o.contactInfo), description: s(o.description),
                source: s(o.source), sourceLabel: s(o.sourceLabel),
              })),
            }),
          });
          setPreview([]);
          setSelected(new Set());
          return `已转线索 ${asArr(r.created).length || chosen.length} 条，去线索页跟进。`;
        })}>勾选候选转线索</Button>
      </RowActions>
    </div>
  );
}

/* ================= 关系图 ================= */

function RelationTab() {
  const conflictsQ = useLoader(() => apiClient<AnyObj>("/api/organization-identity-conflicts"), []);
  const conflicts = asArr(conflictsQ.data?.conflicts);
  const [form, setForm] = useState<Record<string, string>>({ relationType: "affiliate", aliasType: "trading_name" });
  const [profile, setProfile] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await conflictsQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }
  const evidence = () => {
    if ((form.sourceLabel?.trim().length || 0) < 2 || (form.evidenceSummary?.trim().length || 0) < 2) {
      throw new Error("来源名称和证据摘要必填（关系登记必须有出处，留审计）。");
    }
    return {
      sourceLabel: form.sourceLabel.trim(), sourceReference: form.sourceReference || "",
      evidenceSummary: form.evidenceSummary.trim(), verificationStatus: form.verificationStatus || "reported",
    };
  };

  const profileObj = asObj(profile?.profile ?? profile);
  const relations = asArr(profileObj.relations);
  const aliases = asArr(profileObj.aliases);

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || conflictsQ.error} />
      <div className="deep-cols">
        <Field label="组织 ID（查身份档案/加别名）">
          <Input value={form.organizationId || ""} onChange={(e) => setForm({ ...form, organizationId: e.target.value })} placeholder="客户/候选的组织 ID" />
        </Field>
      </div>
      <RowActions>
        <SmallButton disabled={!!busy} onClick={() => void act("profile", async () => {
          if (!form.organizationId?.trim()) throw new Error("请填写组织 ID。");
          const r = await apiClient<AnyObj>(`/api/organizations/${encodeURIComponent(form.organizationId.trim())}/identity-profile`);
          setProfile(r);
          return "组织身份档案已加载，关系图见下方。";
        })}>查关系图</SmallButton>
      </RowActions>
      {profile && (
        <div className="deep-item deep-grid">
          <strong>{s(profileObj.name) || s(profileObj.company) || form.organizationId}</strong>
          {relations.length === 0 && aliases.length === 0 ? (
            <p className="deep-notice">暂无已登记关系/别名，在下方登记第一条。</p>
          ) : (
            <>
              {relations.map((r, i) => (
                <div key={s(r.id) || i} className="deep-graph">
                  <span className="deep-graph-node">{s(r.sourceName) || s(r.sourceOrganizationId)}</span>
                  <span className="deep-graph-arrow">— {s(r.relationType)} →</span>
                  <span className="deep-graph-node">{s(r.targetName) || s(r.targetOrganizationId)}</span>
                  <span className="deep-muted">{s(r.verificationStatus)}</span>
                </div>
              ))}
              {aliases.map((a, i) => (
                <RowActions key={s(a.id) || i}>
                  <span>别名：{s(a.aliasName)}（{s(a.aliasType)}）</span>
                </RowActions>
              ))}
            </>
          )}
          <JsonView title="身份档案（原文）" data={profile} />
        </div>
      )}
      <div className="deep-item deep-grid">
        <strong>登记关系 / 别名（必须带证据出处）</strong>
        <div className="deep-cols">
          <Field label="来源组织 ID"><Input value={form.sourceOrganizationId || ""} onChange={(e) => setForm({ ...form, sourceOrganizationId: e.target.value })} /></Field>
          <Field label="目标组织 ID"><Input value={form.targetOrganizationId || ""} onChange={(e) => setForm({ ...form, targetOrganizationId: e.target.value })} /></Field>
          <Field label="关系类型">
            <Select value={form.relationType} onChange={(e) => setForm({ ...form, relationType: e.target.value })}>
              <option value="direct_parent">直接母公司</option>
              <option value="ultimate_parent">最终母公司</option>
              <option value="branch_of">分支机构</option>
              <option value="brand_of">品牌归属</option>
              <option value="affiliate">关联公司</option>
            </Select>
          </Field>
          <Field label="别名（给上方组织加别名时填）"><Input value={form.aliasName || ""} onChange={(e) => setForm({ ...form, aliasName: e.target.value })} /></Field>
          <Field label="别名类型">
            <Select value={form.aliasType} onChange={(e) => setForm({ ...form, aliasType: e.target.value })}>
              <option value="legal_name">法定名称</option>
              <option value="trading_name">商号</option>
              <option value="brand">品牌名</option>
              <option value="previous_name">曾用名</option>
              <option value="localized_name">本地化名称</option>
            </Select>
          </Field>
          <Field label="来源名称 *"><Input value={form.sourceLabel || ""} onChange={(e) => setForm({ ...form, sourceLabel: e.target.value })} placeholder="例如：官网 About 页" /></Field>
          <Field label="来源链接/出处"><Input value={form.sourceReference || ""} onChange={(e) => setForm({ ...form, sourceReference: e.target.value })} /></Field>
          <Field label="证据摘要 *"><Input value={form.evidenceSummary || ""} onChange={(e) => setForm({ ...form, evidenceSummary: e.target.value })} placeholder="例如：官网声明为 X 集团子公司" /></Field>
          <Field label="核实状态">
            <Select value={form.verificationStatus || "reported"} onChange={(e) => setForm({ ...form, verificationStatus: e.target.value })}>
              <option value="reported">据报（未核实）</option>
              <option value="verified">已核实</option>
            </Select>
          </Field>
        </div>
        <RowActions>
          <SmallButton disabled={!!busy} onClick={() => void act("relation", async () => {
            if (!form.sourceOrganizationId?.trim() || !form.targetOrganizationId?.trim()) throw new Error("来源和目标组织 ID 都要填。");
            await apiClient("/api/organization-relations", {
              method: "POST",
              body: JSON.stringify({
                sourceOrganizationId: form.sourceOrganizationId.trim(),
                targetOrganizationId: form.targetOrganizationId.trim(),
                relationType: form.relationType, ...evidence(),
              }),
            });
            return "关系已登记，查关系图可见。";
          })}>登记关系</SmallButton>
          <SmallButton disabled={!!busy} onClick={() => void act("alias", async () => {
            if (!form.organizationId?.trim() || !form.aliasName?.trim()) throw new Error("组织 ID 和别名都要填。");
            await apiClient(`/api/organizations/${encodeURIComponent(form.organizationId.trim())}/aliases`, {
              method: "POST",
              body: JSON.stringify({ aliasType: form.aliasType, aliasName: form.aliasName.trim(), ...evidence() }),
            });
            return "别名已登记。";
          })}>登记别名</SmallButton>
        </RowActions>
      </div>
      <strong>组织身份冲突（{conflicts.length}）</strong>
      {conflictsQ.loading ? <Spinner /> : conflicts.length === 0 ? (
        <EmptyState title="暂无身份冲突" hint="同一公司被识别成两个组织时会出现在这里，人工裁决合并或保留。" />
      ) : conflicts.map((c) => (
        <div key={s(c.id)} className="deep-item deep-grid">
          <Kv rows={[
            ["冲突", s(c.summary) || s(c.reason) || s(c.id)],
            ["状态", <StatusBadge key="st" value={s(c.status)} />],
            ["时间", fmtTime(c.createdAt)],
          ]} />
          <JsonView title="冲突详情（原文）" data={c} />
          <p className="deep-notice">裁决需要带版本校验（If-Match）防并发覆盖，请在冲突详情核对后由管理员处理；页面不盲目提交裁决，避免合并错公司。</p>
        </div>
      ))}
    </div>
  );
}

/* ================= 商机归档 ================= */

function DealTab() {
  const dealsQ = useLoader(() => apiClient<AnyObj>("/api/deals"), []);
  const closedQ = useLoader(() => apiClient<AnyObj>("/api/deals/closed?status=all&pageSize=20"), []);
  const deals = asArr(dealsQ.data?.deals);
  const closed = asArr(closedQ.data?.deals ?? closedQ.data?.items);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [recommendationId, setRecommendationId] = useState("");
  const [linkDealId, setLinkDealId] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await Promise.all([dealsQ.reload(), closedQ.reload()]); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || dealsQ.error || closedQ.error} />
      <strong>可归档商机（只有成交商机能归档）</strong>
      {dealsQ.loading ? <Spinner /> : deals.length === 0 ? <EmptyState title="暂无商机" /> : deals.map((d) => (
        <RowActions key={s(d.id)}>
          <span>{s(d.title)} · {s(d.stage)} · {s(d.amount)} {s(d.currency)}{d.archivedAt ? ` · 已归档 ${fmtTime(d.archivedAt)}` : ""}</span>
          {!d.archivedAt && (
            <SmallButton disabled={!!busy} onClick={() => void act(`archive-${s(d.id)}`, async () => {
              if (!await confirmDialog(`归档商机「${s(d.title)}」吗？只有成交商机可以归档，归档后可在下方恢复。`)) return "已取消。";
              await apiClient(`/api/deals/${encodeURIComponent(s(d.id))}/archive`, { method: "POST", body: "{}" });
              return "商机已归档。";
            })}>归档</SmallButton>
          )}
          {Boolean(d.archivedAt) && (
            <SmallButton disabled={!!busy} onClick={() => void act(`restore-${s(d.id)}`, async () => {
              await apiClient(`/api/deals/${encodeURIComponent(s(d.id))}/restore`, { method: "POST", body: "{}" });
              return "商机已恢复。";
            })}>恢复</SmallButton>
          )}
        </RowActions>
      ))}
      <strong>关闭/归档商机回查</strong>
      {closedQ.loading ? <Spinner /> : closed.length === 0 ? <EmptyState title="暂无关闭商机" /> : closed.map((d) => (
        <RowActions key={s(d.id)}>
          <span>{s(d.title)} · {s(d.stage)} · {s(d.amount)} {s(d.currency)}</span>
          <SmallButton disabled={!!busy} onClick={() => void act(`restore-closed-${s(d.id)}`, async () => {
            await apiClient(`/api/deals/${encodeURIComponent(s(d.id))}/restore`, { method: "POST", body: "{}" });
            return "商机已恢复。";
          })}>恢复</SmallButton>
        </RowActions>
      ))}
      <div className="deep-item deep-grid">
        <strong>商机建议处理（忽略 / 关联已有商机）</strong>
        <p className="deep-notice">建议 ID 来自搜客候选的采购上下文；采纳建商机走商机页新建并带建议 ID，这里处理忽略与关联。</p>
        <div className="deep-cols">
          <Field label="建议 ID"><Input value={recommendationId} onChange={(e) => setRecommendationId(e.target.value)} /></Field>
          <Field label="关联商机 ID（关联时填）"><Input value={linkDealId} onChange={(e) => setLinkDealId(e.target.value)} /></Field>
        </div>
        <RowActions>
          <SmallButton disabled={!!busy} onClick={() => void act("dismiss", async () => {
            if (!recommendationId.trim()) throw new Error("请填写建议 ID。");
            await apiClient(`/api/deal-recommendations/${encodeURIComponent(recommendationId.trim())}/dismiss`, {
              method: "POST", body: JSON.stringify({ reason: "人工判断不跟进" }),
            });
            return "商机建议已忽略。";
          })}>忽略建议</SmallButton>
          <SmallButton disabled={!!busy} onClick={() => void act("link", async () => {
            if (!recommendationId.trim() || !linkDealId.trim()) throw new Error("建议 ID 和商机 ID 都要填。");
            await apiClient(`/api/deal-recommendations/${encodeURIComponent(recommendationId.trim())}/link-deal`, {
              method: "POST", body: JSON.stringify({ dealId: linkDealId.trim() }),
            });
            return "建议已关联到商机。";
          })}>关联商机</SmallButton>
        </RowActions>
      </div>
    </div>
  );
}

/* ================= 客户智能推荐 ================= */

const INTEL_FIELDS: Array<[string, string]> = [
  ["company", "公司名称"], ["country", "国家"], ["contact", "联系人"], ["documentContact", "单据联系人"],
];

function IntelTab() {
  const customersQ = useLoader(() => apiClient<AnyObj>("/api/customers?pageSize=50"), []);
  const customers = asArr(customersQ.data?.customers ?? customersQ.data?.items);
  const [customerId, setCustomerId] = useState("");
  const intelQ = useLoader(
    () => customerId
      ? apiClient<AnyObj>(`/api/customers/${encodeURIComponent(customerId)}/intelligence`)
      : Promise.resolve({ suggestions: [] }),
    [customerId],
    Boolean(customerId),
  );
  const suggestions = asArr(intelQ.data?.suggestions);
  const [selectedFields, setSelectedFields] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await intelQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || customersQ.error || intelQ.error} />
      <Field label="选择客户看智能推荐">
        <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
          <option value="">请选择客户</option>
          {customers.map((c) => <option key={s(c.id)} value={s(c.id)}>{s(c.company)} · {s(c.country)}</option>)}
        </Select>
      </Field>
      {!customerId ? (
        <EmptyState title="先选客户" hint="系统从搜客/网站核实里发现的客户信息更新建议会出现在这里，采纳才写回客户档案。" />
      ) : intelQ.loading ? <Spinner /> : suggestions.length === 0 ? (
        <EmptyState title="该客户暂无智能推荐" hint="有新情报（公司名/国家/联系人变化）时会出现在这里。" />
      ) : suggestions.map((sg) => {
        const fields = asArr(sg.suggestedFields);
        const chosen = selectedFields[s(sg.id)] || new Set(fields.map((f) => s(f.key || f.field)).filter(Boolean));
        return (
          <div key={s(sg.id)} className="deep-item deep-grid">
            <Kv rows={[
              ["来源", `${s(sg.sourceLabel)} ${s(sg.sourceUrl)}`],
              ["证据", s(sg.evidenceSummary)],
              ["网站/业务", `${s(sg.website)} · ${s(sg.business)}`],
              ["状态", <StatusBadge key="st" value={s(sg.status)} />],
            ]} />
            {fields.map((f, i) => {
              const key = s(f.key || f.field);
              return (
                <label key={key || i} className="deep-check">
                  <input
                    type="checkbox" checked={chosen.has(key)}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(key); else next.delete(key);
                      setSelectedFields({ ...selectedFields, [s(sg.id)]: next });
                    }}
                  />
                  <span>
                    {INTEL_FIELDS.find(([k]) => k === key)?.[1] || key}：
                    {s(f.currentValue) || "（空）"} → {s(f.suggestedValue || f.value)}
                  </span>
                </label>
              );
            })}
            {fields.length === 0 && <JsonView title="推荐详情（原文）" data={sg} />}
            <RowActions>
              <SmallButton disabled={!!busy} onClick={() => void act(`accept-${s(sg.id)}`, async () => {
                if (!await confirmDialog("采纳勾选字段并写回客户档案吗？")) return "已取消。";
                await apiClient(`/api/customer-intelligence/${encodeURIComponent(s(sg.id))}/accept`, {
                  method: "POST", body: JSON.stringify({ selectedFields: [...chosen] }),
                });
                return "已采纳，客户档案已更新。";
              })}>采纳勾选字段</SmallButton>
              <SmallButton danger disabled={!!busy} onClick={() => void act(`reject-${s(sg.id)}`, async () => {
                await apiClient(`/api/customer-intelligence/${encodeURIComponent(s(sg.id))}/reject`, {
                  method: "POST", body: JSON.stringify({ reason: "人工核对不采纳" }),
                });
                return "推荐已驳回，客户档案不变。";
              })}>驳回推荐</SmallButton>
            </RowActions>
          </div>
        );
      })}
    </div>
  );
}

/* ================= 装箱计算（本地） ================= */

function PackingTab() {
  const [form, setForm] = useState<Record<string, string>>({
    cartonL: "60", cartonW: "40", cartonH: "40", qtyPerCarton: "100", totalQty: "1000",
    grossPerCarton: "12", container: "20GP",
  });
  const num = (k: string) => Number(form[k] || 0);
  const cartons = num("qtyPerCarton") > 0 ? Math.ceil(num("totalQty") / num("qtyPerCarton")) : 0;
  const cartonCbm = (num("cartonL") * num("cartonW") * num("cartonH")) / 1_000_000;
  const totalCbm = cartons * cartonCbm;
  const totalGross = cartons * num("grossPerCarton");
  const containerCbm: Record<string, number> = { "20GP": 28, "40GP": 58, "40HQ": 68 };
  const capacity = containerCbm[form.container] || 28;
  const containers = totalCbm > 0 ? Math.ceil(totalCbm / capacity) : 0;
  const fillRate = containers > 0 ? Math.min(100, (totalCbm / (containers * capacity)) * 100) : 0;
  const volumetricWeight = totalCbm * 167;

  return (
    <div className="deep-grid">
      <Unavailable
        title="本地计算，不存服务器"
        hint="后端没有装箱计算接口，这里按外箱尺寸在浏览器现算体积/箱数/柜数；结果请结合货代实际装柜复核，异形货和托盘会占更多空间。"
      />
      <div className="deep-cols">
        {([["cartonL", "外箱长 cm"], ["cartonW", "外箱宽 cm"], ["cartonH", "外箱高 cm"],
          ["qtyPerCarton", "每箱数量"], ["totalQty", "总数量"], ["grossPerCarton", "每箱毛重 kg"]] as const).map(([k, label]) => (
          <Field key={k} label={label}>
            <Input type="number" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
          </Field>
        ))}
        <Field label="柜型（可用体积估算）">
          <Select value={form.container} onChange={(e) => setForm({ ...form, container: e.target.value })}>
            <option value="20GP">20GP（约 28 CBM）</option>
            <option value="40GP">40GP（约 58 CBM）</option>
            <option value="40HQ">40HQ（约 68 CBM）</option>
          </Select>
        </Field>
      </div>
      <Kv rows={[
        ["总箱数", `${cartons} 箱`],
        ["单箱体积", `${cartonCbm.toFixed(4)} CBM`],
        ["总体积", `${totalCbm.toFixed(3)} CBM`],
        ["总毛重", `${totalGross.toFixed(1)} kg`],
        ["体积重（空运 167kg/CBM）", `${volumetricWeight.toFixed(1)} kg`],
        ["需要柜数", `${containers} × ${form.container}（装载率约 ${fillRate.toFixed(1)}%）`],
      ]} />
    </div>
  );
}
