/**
 * 提成对账深水（大修第2件 C批）：挂在「提成」页内，计算单复核/锁定/解锁在上方原表。
 * 这里补：销售记录（同步成交商机/手工新增/编辑留审计/确认）、审计记录查看、
 * 提成产品与规则维护、提成导出（JSON 预览 + 真 .xlsx 下载）。
 * 全部照后端 commission.ts 真实接口；外币未填汇率日期等后端校验原样显示，不假装成功。
 */
import { useState } from "react";
import { apiClient } from "../../api";
import { Button, Card, EmptyState, Input, Select, Spinner } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge,
  asArr, downloadViaApi, errMsg, fmtTime, s, useLoader, type AnyObj,
} from "./DeepShared";

type Tab = "records" | "products" | "export";

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function CommissionDeep() {
  const [tab, setTab] = useState<Tab>("records");
  return (
    <Card title="提成深水：销售记录 · 产品规则 · 导出" sub="计算单的复核/锁定/解锁在上方表格；这里管记录从哪来、按什么规则算、导出对账文件">
      <div className="deep-grid">
        <DeepTabs
          tabs={[
            { key: "records", label: "销售记录与审计" },
            { key: "products", label: "提成产品与规则" },
            { key: "export", label: "提成导出" },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "records" && <RecordsTab />}
        {tab === "products" && <ProductsTab />}
        {tab === "export" && <ExportTab />}
      </div>
    </Card>
  );
}

const RECORD_FIELDS: Array<{ key: string; label: string; type?: string }> = [
  { key: "customerName", label: "客户名称 *" },
  { key: "productName", label: "产品名称 *" },
  { key: "quantity", label: "数量", type: "number" },
  { key: "unitPrice", label: "单价", type: "number" },
  { key: "currency", label: "币种（如 USD/CNY）" },
  { key: "exchangeRate", label: "汇率（兑人民币）", type: "number" },
  { key: "exchangeRateDate", label: "汇率日期", type: "date" },
  { key: "basisDate", label: "计提依据日期", type: "date" },
];

function RecordsTab() {
  const [month, setMonth] = useState(currentMonth());
  const [ownerId, setOwnerId] = useState("");
  const q = useLoader(
    () => apiClient<AnyObj>(`/api/commission/sales-records?month=${encodeURIComponent(month)}${ownerId ? `&ownerId=${encodeURIComponent(ownerId)}` : ""}`),
    [month, ownerId],
  );
  const records = asArr(q.data?.records);
  const owners = asArr(q.data?.owners);
  const ownerName = (id: string) => s(owners.find((o) => s(o.id) === id)?.name) || id;
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [audits, setAudits] = useState<{ record: AnyObj; rows: AnyObj[] } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({ currency: "USD", exchangeRate: "1", quantity: "1" });
  const [editing, setEditing] = useState<AnyObj | null>(null);
  const [editNote, setEditNote] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await q.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  const syncFromDeals = () => act("sync", async () => {
    const r = await apiClient<AnyObj>("/api/commission/sales-records/sync-from-deals", {
      method: "POST", body: JSON.stringify({ month, ownerId }),
    });
    return `同步完成：本月新生成 ${asArr(r.created).length} 条草稿记录（已同步过的成交商机不会重复生成）。确认前请核对汇率与计提日期。`;
  });

  const createRecord = () => act("create", async () => {
    if (!ownerId) throw new Error("请先在上方选择具体业务员，再新增销售记录（后端要求记录必须归属到人）。");
    const body: AnyObj = {
      ownerId, month,
      customerName: form.customerName || "", productName: form.productName || "",
      quantity: Number(form.quantity || 0), unitPrice: Number(form.unitPrice || 0),
      currency: form.currency || "USD", exchangeRate: Number(form.exchangeRate || 1),
      exchangeRateDate: form.exchangeRateDate || "",
      exchangeRateSource: form.currency === "CNY" ? "finance" : "manual",
      basisType: "receipt", basisDate: form.basisDate || "", status: "draft",
    };
    await apiClient("/api/commission/sales-records", { method: "POST", body: JSON.stringify(body) });
    setForm({ currency: "USD", exchangeRate: "1", quantity: "1" });
    return "销售记录已新增（草稿），核对无误后点「确认」。";
  });

  const confirmRecord = (r: AnyObj) => act(`confirm-${s(r.id)}`, async () => {
    await apiClient(`/api/commission/sales-records/${encodeURIComponent(s(r.id))}/confirm`, { method: "POST", body: "{}" });
    return `已确认 ${s(r.customerName)} 的销售记录，重新计算提成后会纳入计算单。`;
  });

  async function showAudits(r: AnyObj) {
    setError("");
    try {
      const res = await apiClient<AnyObj>(`/api/commission/sales-records/${encodeURIComponent(s(r.id))}/audits`);
      setAudits({ record: r, rows: asArr(res.audits) });
    } catch (e) { setError(errMsg(e, "审计记录加载失败")); }
  }

  const saveEdit = () => act("edit", async () => {
    if (!editing) return "";
    if (editNote.trim().length < 2) throw new Error("编辑必须填写修改原因（至少 2 个字），会写入审计记录。");
    const body: AnyObj = { editNote: editNote.trim() };
    for (const f of RECORD_FIELDS) {
      const v = form[f.key];
      if (v !== undefined && v !== s(editing[f.key])) {
        body[f.key] = f.type === "number" ? Number(v || 0) : v;
      }
    }
    if (Object.keys(body).length === 1) throw new Error("没有改动任何字段。");
    await apiClient(`/api/commission/sales-records/${encodeURIComponent(s(editing.id))}`, {
      method: "PATCH", body: JSON.stringify(body),
    });
    setEditing(null); setEditNote("");
    return "已保存修改，每个改动字段都写入了审计记录。";
  });

  function startEdit(r: AnyObj) {
    setEditing(r);
    setEditNote("");
    const next: Record<string, string> = {};
    for (const f of RECORD_FIELDS) next[f.key] = s(r[f.key]);
    setForm(next);
  }

  return (
    <div className="deep-grid">
      <div className="deep-cols">
        <Field label="月份"><Input type="month" value={month} onChange={(e) => setMonth(e.target.value || currentMonth())} /></Field>
        <Field label="业务员（不选=可见范围全部）">
          <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
            <option value="">全部可见人员</option>
            {owners.map((o) => <option key={s(o.id)} value={s(o.id)}>{s(o.name)}</option>)}
          </Select>
        </Field>
      </div>
      <RowActions>
        <Button variant="subtle" className="deep-btn" disabled={busy === "sync"} onClick={() => void syncFromDeals()}>
          {busy === "sync" ? "同步中…" : "从成交商机同步本月记录"}
        </Button>
        <SmallButton onClick={() => void q.reload()}>刷新</SmallButton>
      </RowActions>
      <Notice text={notice} error={error || q.error} />
      {q.loading ? <Spinner /> : records.length === 0 ? (
        <EmptyState title="本月暂无销售记录" hint="成交商机归档后点上方「从成交商机同步」，或在下方手工新增；确认后重新计算提成。" />
      ) : (
        <div className="deep-grid">
          {records.map((r) => (
            <div key={s(r.id)} className="deep-item deep-grid">
              <Kv rows={[
                ["业务员", ownerName(s(r.ownerId))],
                ["客户 / 产品", `${s(r.customerName)} / ${s(r.productName)}`],
                ["金额", `${s(r.salesAmount)} ${s(r.currency)}（结算 ¥${s(r.settlementAmount)}，汇率 ${s(r.exchangeRate)} ${s(r.exchangeRateDate) || "未填汇率日期"}）`],
                ["依据", `${s(r.basisType) === "receipt" ? "回款" : "成交额"} · ${s(r.basisDate) || "未填日期"} · 来源 ${s(r.sourceType)}${r.edited ? " · 已编辑" : ""}`],
                ["状态", <StatusBadge key="st" value={s(r.status)} />],
              ]} />
              <RowActions>
                {s(r.status) !== "confirmed" && s(r.status) !== "locked" && (
                  <SmallButton disabled={busy === `confirm-${s(r.id)}`} onClick={() => void confirmRecord(r)}>确认记录</SmallButton>
                )}
                {s(r.status) !== "locked" && <SmallButton onClick={() => startEdit(r)}>编辑</SmallButton>}
                <SmallButton onClick={() => void showAudits(r)}>审计记录</SmallButton>
              </RowActions>
            </div>
          ))}
        </div>
      )}
      {audits && (
        <div className="deep-item deep-grid">
          <strong>审计记录：{s(audits.record.customerName)} / {s(audits.record.productName)}</strong>
          {audits.rows.length === 0 ? <p className="deep-notice">暂无修改审计（这条记录没被改过）。</p> : audits.rows.map((a) => (
            <Kv key={s(a.id)} rows={[
              ["字段", s(a.fieldName)],
              ["改动", `${s(a.oldValue) || "（空）"} → ${s(a.newValue) || "（空）"}`],
              ["原因 / 操作人 / 时间", `${s(a.reason)} · ${s(a.operatorName)} · ${fmtTime(a.createdAt)}`],
            ]} />
          ))}
          <SmallButton onClick={() => setAudits(null)}>关闭审计</SmallButton>
        </div>
      )}
      <div className="deep-item deep-grid">
        <strong>{editing ? `编辑记录：${s(editing.customerName)}` : "手工新增销售记录（先在上方选业务员）"}</strong>
        <div className="deep-cols">
          {RECORD_FIELDS.map((f) => (
            <Field key={f.key} label={f.label}>
              <Input
                type={f.type || "text"} value={form[f.key] || ""}
                onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
              />
            </Field>
          ))}
          {editing && (
            <Field label="修改原因 *（写入审计）">
              <Input value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="例如：财务核对汇率后修正" />
            </Field>
          )}
        </div>
        <RowActions>
          {editing ? (
            <>
              <Button className="deep-btn" disabled={busy === "edit"} onClick={() => void saveEdit()}>保存修改</Button>
              <SmallButton onClick={() => setEditing(null)}>取消编辑</SmallButton>
            </>
          ) : (
            <Button className="deep-btn" disabled={busy === "create"} onClick={() => void createRecord()}>新增草稿记录</Button>
          )}
        </RowActions>
      </div>
    </div>
  );
}

const RULE_TYPES: Array<[string, string]> = [
  ["rate", "按成交额比例"], ["fixed", "固定金额"], ["tier", "阶梯比例"],
  ["gross_profit", "按毛利比例"], ["none", "不计提成"],
];

function ProductsTab() {
  const q = useLoader(() => apiClient<AnyObj>("/api/commission/products"), []);
  const products = asArr(q.data?.products);
  const rules = asArr(q.data?.rules);
  const canManage = q.data?.canManage === true;
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [productForm, setProductForm] = useState<Record<string, string>>({ currency: "USD" });
  const [ruleProductId, setRuleProductId] = useState("");
  const [ruleForm, setRuleForm] = useState<Record<string, string>>({ ruleType: "rate", rate: "0.03", effectiveFrom: currentMonth() });

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await q.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  const createProduct = () => act("product", async () => {
    await apiClient("/api/commission/products", {
      method: "POST",
      body: JSON.stringify({
        name: productForm.name || "", category: productForm.category || "", model: productForm.model || "",
        currency: productForm.currency || "USD",
        defaultPrice: Number(productForm.defaultPrice || 0), costPrice: Number(productForm.costPrice || 0),
        status: "active", remark: productForm.remark || "",
      }),
    });
    setProductForm({ currency: "USD" });
    return "提成产品已新增，再给它加一条提成规则才会参与计算。";
  });

  const toggleProduct = (p: AnyObj) => act(`toggle-${s(p.id)}`, async () => {
    const next = s(p.status) === "active" ? "disabled" : "active";
    await apiClient(`/api/commission/products/${encodeURIComponent(s(p.id))}`, {
      method: "PATCH", body: JSON.stringify({ status: next }),
    });
    return `产品「${s(p.name)}」已${next === "active" ? "启用" : "停用"}。`;
  });

  const createRule = () => act("rule", async () => {
    if (!ruleProductId) throw new Error("请先选择要加规则的产品。");
    await apiClient(`/api/commission/products/${encodeURIComponent(ruleProductId)}/rules`, {
      method: "POST",
      body: JSON.stringify({
        ruleType: ruleForm.ruleType, rate: Number(ruleForm.rate || 0),
        fixedAmount: Number(ruleForm.fixedAmount || 0),
        tierJson: ruleForm.ruleType === "tier" ? (ruleForm.tierJson || "[]") : "",
        grossProfitRate: Number(ruleForm.grossProfitRate || 0),
        effectiveFrom: ruleForm.effectiveFrom || currentMonth(), effectiveTo: ruleForm.effectiveTo || "",
        enabled: true, remark: ruleForm.remark || "",
      }),
    });
    return "提成规则已新增并启用（同产品旧的启用规则会自动停用）。";
  });

  const toggleRule = (r: AnyObj) => act(`rule-${s(r.id)}`, async () => {
    await apiClient(`/api/commission/rules/${encodeURIComponent(s(r.id))}`, {
      method: "PATCH", body: JSON.stringify({ enabled: r.enabled !== true }),
    });
    return `规则已${r.enabled === true ? "停用" : "启用"}。`;
  });

  if (q.loading) return <Spinner />;
  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || q.error} />
      {!canManage && <p className="deep-notice">当前账号只能查看产品与规则，维护需要财务或管理员权限（后端校验）。</p>}
      {products.length === 0 ? <EmptyState title="暂无提成产品" hint="新增产品并配规则后，销售记录按产品匹配规则计算提成。" /> : products.map((p) => (
        <div key={s(p.id)} className="deep-item deep-grid">
          <Kv rows={[
            ["产品", `${s(p.name)}${s(p.model) ? ` · ${s(p.model)}` : ""}${s(p.category) ? ` · ${s(p.category)}` : ""}`],
            ["价格", `售价 ${s(p.defaultPrice)} ${s(p.currency)} · 成本 ${s(p.costPrice)}`],
            ["状态", <StatusBadge key="st" value={s(p.status)} />],
          ]} />
          {rules.filter((r) => s(r.productId) === s(p.id)).map((r) => (
            <RowActions key={s(r.id)}>
              <span>
                规则：{RULE_TYPES.find(([v]) => v === s(r.ruleType))?.[1] || s(r.ruleType)}
                {s(r.ruleType) === "rate" ? ` ${(Number(r.rate || 0) * 100).toFixed(2)}%` : ""}
                {s(r.ruleType) === "fixed" ? ` ¥${s(r.fixedAmount)}` : ""}
                {s(r.ruleType) === "gross_profit" ? ` ${(Number(r.grossProfitRate || 0) * 100).toFixed(2)}%` : ""}
                {` · ${s(r.effectiveFrom)} 起${s(r.effectiveTo) ? ` 至 ${s(r.effectiveTo)}` : ""} · ${r.enabled === true ? "启用中" : "已停用"}`}
              </span>
              {canManage && (
                <SmallButton disabled={busy === `rule-${s(r.id)}`} onClick={() => void toggleRule(r)}>
                  {r.enabled === true ? "停用规则" : "启用规则"}
                </SmallButton>
              )}
            </RowActions>
          ))}
          {canManage && (
            <RowActions>
              <SmallButton disabled={busy === `toggle-${s(p.id)}`} onClick={() => void toggleProduct(p)}>
                {s(p.status) === "active" ? "停用产品" : "启用产品"}
              </SmallButton>
              <SmallButton onClick={() => setRuleProductId(s(p.id))}>给它加规则</SmallButton>
            </RowActions>
          )}
        </div>
      ))}
      {canManage && (
        <>
          <div className="deep-item deep-grid">
            <strong>新增提成产品</strong>
            <div className="deep-cols">
              {([["name", "产品名称 *"], ["category", "分类"], ["model", "型号"], ["currency", "币种"], ["defaultPrice", "默认售价"], ["costPrice", "成本价"], ["remark", "备注"]] as const).map(([k, label]) => (
                <Field key={k} label={label}>
                  <Input value={productForm[k] || ""} onChange={(e) => setProductForm({ ...productForm, [k]: e.target.value })} />
                </Field>
              ))}
            </div>
            <Button className="deep-btn" disabled={busy === "product"} onClick={() => void createProduct()}>新增产品</Button>
          </div>
          <div className="deep-item deep-grid">
            <strong>新增提成规则</strong>
            <div className="deep-cols">
              <Field label="产品 *">
                <Select value={ruleProductId} onChange={(e) => setRuleProductId(e.target.value)}>
                  <option value="">请选择产品</option>
                  {products.map((p) => <option key={s(p.id)} value={s(p.id)}>{s(p.name)}</option>)}
                </Select>
              </Field>
              <Field label="规则类型">
                <Select value={ruleForm.ruleType} onChange={(e) => setRuleForm({ ...ruleForm, ruleType: e.target.value })}>
                  {RULE_TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </Select>
              </Field>
              <Field label="比例（0.03 = 3%）"><Input type="number" step="0.001" value={ruleForm.rate || ""} onChange={(e) => setRuleForm({ ...ruleForm, rate: e.target.value })} /></Field>
              <Field label="固定金额（元）"><Input type="number" value={ruleForm.fixedAmount || ""} onChange={(e) => setRuleForm({ ...ruleForm, fixedAmount: e.target.value })} /></Field>
              <Field label="毛利比例（0.1 = 10%）"><Input type="number" step="0.001" value={ruleForm.grossProfitRate || ""} onChange={(e) => setRuleForm({ ...ruleForm, grossProfitRate: e.target.value })} /></Field>
              <Field label="生效起始月"><Input type="month" value={ruleForm.effectiveFrom || ""} onChange={(e) => setRuleForm({ ...ruleForm, effectiveFrom: e.target.value })} /></Field>
              <Field label="生效结束月（可空）"><Input type="month" value={ruleForm.effectiveTo || ""} onChange={(e) => setRuleForm({ ...ruleForm, effectiveTo: e.target.value })} /></Field>
              {ruleForm.ruleType === "tier" && (
                <Field label='阶梯 JSON（如 [{"from":0,"to":100000,"rate":0.02},{"from":100000,"rate":0.03}]）'>
                  <Input value={ruleForm.tierJson || ""} onChange={(e) => setRuleForm({ ...ruleForm, tierJson: e.target.value })} />
                </Field>
              )}
            </div>
            <Button className="deep-btn" disabled={busy === "rule"} onClick={() => void createRule()}>新增并启用规则</Button>
          </div>
        </>
      )}
    </div>
  );
}

function ExportTab() {
  const [month, setMonth] = useState(currentMonth());
  const [scopeType, setScopeType] = useState("self");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<AnyObj | null>(null);

  async function previewExport() {
    setBusy("preview"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/commission/export", {
        method: "POST", body: JSON.stringify({ month, scopeType, fileType: "xlsx", download: false }),
      });
      setPreview(r);
      setNotice(`预览：明细 ${asArr(r.rows).length} 行、汇总 ${asArr(r.summaryRows).length} 行。确认无误后下载 Excel。`);
    } catch (e) { setError(errMsg(e, "导出预览失败")); }
    finally { setBusy(""); }
  }

  async function downloadExport() {
    if (!await confirmDialog(`导出 ${month} 提成对账 Excel（范围：${scopeType === "all" ? "全部人员" : scopeType === "team" ? "团队" : "本人"}）吗？导出会留一条导出记录。`)) return;
    setBusy("download"); setError(""); setNotice("");
    try {
      const { name } = await downloadViaApi("/api/commission/export", {
        method: "POST", body: JSON.stringify({ month, scopeType, fileType: "xlsx", download: true }),
      }, `提成对账-${month}.xlsx`);
      setNotice(`已下载 ${name}（含提成明细、汇总两个表）。`);
    } catch (e) { setError(errMsg(e, "导出下载失败")); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <div className="deep-cols">
        <Field label="月份"><Input type="month" value={month} onChange={(e) => setMonth(e.target.value || currentMonth())} /></Field>
        <Field label="导出范围（全部/团队需管理员权限，后端校验）">
          <Select value={scopeType} onChange={(e) => setScopeType(e.target.value)}>
            <option value="self">本人</option>
            <option value="team">团队</option>
            <option value="all">全部人员</option>
          </Select>
        </Field>
      </div>
      <RowActions>
        <Button variant="subtle" className="deep-btn" disabled={busy === "preview"} onClick={() => void previewExport()}>先预览行数</Button>
        <Button className="deep-btn" disabled={busy === "download"} onClick={() => void downloadExport()}>下载提成对账 Excel</Button>
      </RowActions>
      <Notice text={notice} error={error} />
      {preview && <JsonView title="导出预览（明细与汇总原文）" data={{ rows: preview.rows, summaryRows: preview.summaryRows }} />}
      <p className="deep-notice">说明：CSV 格式后端只返回数据不生成文件，这里统一导真 .xlsx，避免下到假文件。</p>
    </div>
  );
}

