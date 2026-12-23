/**
 * 系统类深水（大修第2件 C批）：
 * - 在线更新（挂数据库维护页）：检查/进度/镜像源/应用。应用更新是高危动作：
 *   页面二次确认 + 必须手打确认词；后端要求平台发布权限，无权限明确显示。
 * - 数据库导入（挂数据库维护页）：.sql/.sql.gz 浏览器端解析分批写入。
 *   需要服务器导入令牌（页面输入、不保存）；覆盖模式强确认。源文件不上传服务器。
 * - 客户导入导出（挂客户页）：CSV/粘贴行导入、导出 JSON/CSV、导入导出任务记录。
 * - 站内通知收件箱（挂设置页）：只收不发，收件/未读/全部已读，手机号打码。
 * - 发站内信（挂维护中心，系统管理区）：仅超级管理员可见可用，后端同口径 403。
 * - 系统设置（挂设置页）：单据 Excel 审批开关、单据 OCR 服务配置、公司资料。
 * 个人邮箱绑定与域名验证 B批已在邮件中心「邮箱账号」接通，这里不重复。
 */
import { useRef, useState } from "react";
import { apiClient, getCsrfToken } from "../../api";
import { Button, Card, EmptyState, Input, ProgressBar, Select, Spinner, RefreshButton } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge, Unavailable,
  asArr, asObj, errMsg, fmtSize, fmtTime, s, useLoader, type AnyObj,
} from "./DeepShared";
import { parseMysqlDump, readMysqlDumpFile, sha256File, type MysqlDumpBatch, type MysqlDumpPlan } from "./mysqlDump";
import { rowsToCsv } from "../../../utils/csv-escape";
import { invalidateQueries, useAuth } from "../../store";
import { maskPhoneNumbers } from "../../notifications";

export type SystemSection = "updates" | "db-import" | "customer-io" | "inbox" | "send" | "settings";

export function SystemDeep({ section }: { section: SystemSection }) {
  if (section === "updates") return <UpdatesSection />;
  if (section === "db-import") return <DbImportSection />;
  if (section === "customer-io") return <CustomerIoSection />;
  if (section === "inbox") return <InboxSection />;
  if (section === "send") return <SendMessageSection />;
  return <SettingsSection />;
}

/* ================= 在线更新 ================= */

function UpdatesSection() {
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [check, setCheck] = useState<AnyObj | null>(null);
  const [progress, setProgress] = useState<AnyObj | null>(null);
  const [mirrorUrl, setMirrorUrl] = useState("");
  const [loadedMirrorUrl, setLoadedMirrorUrl] = useState("");
  const [confirmWord, setConfirmWord] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <Card title="系统在线更新" sub="检查与镜像源可直接操作；应用更新会重启服务，属高危动作">
      <div className="deep-grid">
        <Unavailable
          title="应用更新前必读"
          hint="应用更新会下载新版本并重启服务，期间系统不可用；请先确认已备份数据库、避开业务高峰。需要平台发布管理权限，普通管理员账号会被后端拒绝并显示原因。本页面不会自动触发更新。"
        />
        <Notice text={notice} error={error} />
        <RowActions>
          <SmallButton disabled={!!busy} onClick={() => void act("check", async () => {
            const r = await apiClient<AnyObj>("/api/admin/updates/check");
            setCheck(r);
            if (s(r.error)) throw new Error(`检查更新失败：${s(r.error)}（无法确认是否已是最新版本）`);
            return "检查完成，结果见下方。";
          })}>检查更新</SmallButton>
          <SmallButton disabled={!!busy} onClick={() => void act("progress", async () => {
            const r = await apiClient<AnyObj>("/api/admin/updates/progress");
            setProgress(r);
            const cfg = asObj(r.config);
            if (s(cfg.mirrorUrl)) { setMirrorUrl(s(cfg.mirrorUrl)); setLoadedMirrorUrl(s(cfg.mirrorUrl)); }
            return "更新进度与镜像源配置已加载。";
          })}>看进度与镜像源</SmallButton>
        </RowActions>
        {check && (
          <Kv rows={[
            ["当前版本", s(check.currentVersion) || s(check.version)],
            ["最新版本", s(check.latestVersion)],
            ["有无更新", s(check.error) ? "检查失败（无法确认）" : check.hasUpdate === true ? "有新版本" : check.hasUpdate === false ? "已是最新" : ""],
            ["说明", s(check.error) || s(check.message) || s(check.releaseNotes)],
          ]} />
        )}
        {check && <JsonView title="检查结果（原文）" data={check} />}
        {progress && <JsonView title="更新进度与配置（原文）" data={progress} />}
        <div className="deep-cols">
          <Field label="镜像源 URL（更新包下载源）">
            <Input value={mirrorUrl} onChange={(e) => setMirrorUrl(e.target.value)} placeholder="https://…" name="update-mirror-url" autoComplete="off" spellCheck={false} />
          </Field>
        </div>
        <RowActions>
          <SmallButton disabled={!!busy || !mirrorUrl.trim() || mirrorUrl.trim() === loadedMirrorUrl} onClick={() => void act("mirror", async () => {
            if (!mirrorUrl.trim()) throw new Error("请填写镜像源 URL。");
            if (!await confirmDialog(`把更新镜像源改为 ${mirrorUrl.trim()} 吗？请确认这是可信来源，恶意镜像会带来供应链风险。`, { danger: true })) return "已取消。";
            await apiClient("/api/admin/updates/mirror", {
              method: "POST", body: JSON.stringify({ url: mirrorUrl.trim() }),
            });
            setLoadedMirrorUrl(mirrorUrl.trim());
            return "镜像源已配置。";
          })}>保存镜像源</SmallButton>
        </RowActions>
        <div className="deep-item deep-grid">
          <strong>应用更新（高危）</strong>
          <Field label='手打确认词「应用更新」后才能点'>
            <Input value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} placeholder="请手打：应用更新" name="update-confirm-word" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" />
          </Field>
          <RowActions>
            <Button
              variant="danger" className="deep-btn"
              disabled={!!busy || confirmWord.trim() !== "应用更新"}
              onClick={() => void act("apply", async () => {
                if (!await confirmDialog("最后确认：现在应用更新并重启服务吗？期间所有人无法使用系统，请确认已备份。", { danger: true })) return "已取消应用更新。";
                const r = await apiClient<AnyObj>("/api/admin/updates/apply", { method: "POST", body: "{}" });
                setConfirmWord("");
                return s(r.message) || "更新已启动，服务将重启；稍后刷新页面看进度。";
              })}
            >
              应用更新并重启
            </Button>
          </RowActions>
        </div>
      </div>
    </Card>
  );
}

/* ================= 数据库导入 ================= */

function fitBatchToSchema(
  batch: MysqlDumpBatch,
  tables: Record<string, { columns: string[]; primaryKeys: string[] }>,
): MysqlDumpBatch | null {
  const target = tables[batch.table];
  if (!target) return batch;
  const indexes = batch.columns
    .map((column, index) => target.columns.includes(column) ? index : -1)
    .filter((index) => index >= 0);
  if (!indexes.length) return null;
  return {
    table: batch.table,
    columns: indexes.map((index) => batch.columns[index]),
    rows: batch.rows.map((row) => indexes.map((index) => row[index])),
  };
}

function splitLargeBatch(batch: MysqlDumpBatch): MysqlDumpBatch[] {
  if (JSON.stringify(batch).length < 1_500_000 || batch.rows.length === 1) return [batch];
  const middle = Math.ceil(batch.rows.length / 2);
  return [
    ...splitLargeBatch({ ...batch, rows: batch.rows.slice(0, middle) }),
    ...splitLargeBatch({ ...batch, rows: batch.rows.slice(middle) }),
  ];
}

function DbImportSection() {
  const statusQ = useLoader(() => apiClient<AnyObj>("/api/system/database-import/status"), []);
  const [token, setToken] = useState("");
  const [conflictMode, setConflictMode] = useState<"skip" | "overwrite">("skip");
  const [plan, setPlan] = useState<{ file: File; plan: MysqlDumpPlan; sha256: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [job, setJob] = useState<AnyObj | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function importRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const csrf = getCsrfToken();
    const res = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        "x-database-import-token": token,
        ...(csrf && (init.method || "GET") !== "GET" ? { "x-csrf-token": csrf } : {}),
        ...(init.headers || {}),
      },
    });
    const body = await res.json().catch(() => ({})) as { message?: string };
    if (!res.ok) throw new Error(body.message || `导入请求失败（${res.status}）`);
    return body as T;
  }

  async function pickFile(file: File) {
    setError(""); setNotice(`已选《${file.name}》，正在读取解析…`); setPlan(null); setBusy(true);
    try {
      const [sql, sha256] = await Promise.all([readMysqlDumpFile(file), sha256File(file)]);
      const parsed = parseMysqlDump(sql, 50);
      setPlan({ file, plan: parsed, sha256 });
      setNotice(`解析完成：${Object.keys(parsed.tableRows).length} 张表、${parsed.rowCount} 行、忽略 ${parsed.ignoredStatements} 条非数据语句。核对下方清单再开始导入。`);
    } catch (e) { setError(errMsg(e, "文件解析失败")); } finally { setBusy(false); }
  }

  async function runImport() {
    if (!plan) return;
    if (!token.trim()) { setError("请填写服务器数据库导入令牌（页面不保存，刷新即清）。"); return; }
    const danger = conflictMode === "overwrite";
    if (!await confirmDialog(
      `开始导入「${plan.file.name}」吗？共 ${plan.plan.rowCount} 行，冲突模式：${danger ? "覆盖已有数据（高危）" : "跳过冲突行"}。导入完成后服务会重启。建议先在上方做一次数据库备份。`,
      { danger },
    )) return;
    setBusy(true); setError(""); setNotice(""); setProgress(0);
    let jobId = "";
    try {
      const schemaRes = await importRequest<AnyObj>("/api/system/database-import/schema");
      const tables = asObj(schemaRes.tables) as Record<string, { columns: string[]; primaryKeys: string[] }>;
      const created = await importRequest<AnyObj>("/api/system/database-import/jobs", {
        method: "POST",
        body: JSON.stringify({
          fileName: plan.file.name, fileSize: plan.file.size, fileSha256: plan.sha256,
          conflictMode, tableRows: plan.plan.tableRows, ignoredStatements: plan.plan.ignoredStatements,
        }),
      });
      jobId = s(asObj(created.job).id);
      setJob(asObj(created.job));
      const batches = plan.plan.batches
        .map((b) => fitBatchToSchema(b, tables))
        .filter((b): b is MysqlDumpBatch => b !== null)
        .flatMap(splitLargeBatch);
      let doneRows = 0;
      const totalRows = batches.reduce((sum, b) => sum + b.rows.length, 0) || 1;
      for (const batch of batches) {
        const r = await importRequest<AnyObj>(`/api/system/database-import/jobs/${encodeURIComponent(jobId)}/batches`, {
          method: "POST",
          body: JSON.stringify({ table: batch.table, columns: batch.columns, rows: batch.rows }),
        });
        setJob(asObj(r.job));
        doneRows += batch.rows.length;
        setProgress(Math.round((doneRows / totalRows) * 100));
      }
      const completed = await importRequest<AnyObj>(`/api/system/database-import/jobs/${encodeURIComponent(jobId)}/complete`, {
        method: "POST", body: "{}",
      });
      setJob(asObj(completed.job));
      setProgress(100);
      setNotice(completed.restartScheduled === true
        ? "导入完成，服务正在重启，稍后刷新页面。"
        : "导入完成。");
      await statusQ.reload();
    } catch (e) {
      const message = errMsg(e, "数据库导入失败");
      setError(message);
      if (jobId) {
        await importRequest(`/api/system/database-import/jobs/${encodeURIComponent(jobId)}/fail`, {
          method: "POST", body: JSON.stringify({ message: message.slice(0, 500) }),
        }).catch(() => undefined);
      }
    } finally { setBusy(false); }
  }

  const enabled = statusQ.data?.enabled === true && s(statusQ.data?.store) === "mysql";
  return (
    <Card title="数据库导入（MySQL 迁移）" sub=".sql/.sql.gz 在浏览器解析分批写入，源文件不上传服务器">
      <div className="deep-grid">
        {statusQ.loading ? <Spinner /> : !enabled ? (
          <Unavailable
            title="当前环境不能导入"
            hint={`后端状态：导入开关 ${statusQ.data?.enabled === true ? "开" : "关"}、存储模式 ${s(statusQ.data?.store) || "未知"}。只有 MySQL 持久化且服务器开启导入时才能用；这里不会假装导入成功。${statusQ.error ? `（${statusQ.error}）` : ""}`}
          />
        ) : (
          <p className="deep-notice">导入可用：支持 .sql/.sql.gz，单批最多 {s(statusQ.data?.maxBatchRows) || "100"} 行。导入前请先备份；覆盖模式会改写已有数据。</p>
        )}
        <Notice text={notice} error={error} />
        <div className="deep-cols">
          <Field label="数据库导入令牌 *（服务器配置，页面不保存）">
            <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} name="database-import-token" autoComplete="new-password" placeholder="请输入服务器配置的导入令牌（默认空，不保存）" data-lpignore="true" data-1p-ignore="true" />
          </Field>
          <Field label="冲突模式">
            <Select value={conflictMode} onChange={(e) => setConflictMode(e.target.value as "skip" | "overwrite")}>
              <option value="skip">跳过冲突行（安全）</option>
              <option value="overwrite">覆盖已有数据（高危）</option>
            </Select>
          </Field>
        </div>
        <RowActions>
          <Button variant="subtle" className="deep-btn" disabled={busy} onClick={() => fileRef.current?.click()}>
            选择 .sql / .sql.gz 解析预览
          </Button>
          <input
            ref={fileRef} type="file" accept=".sql,.sql.gz" style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pickFile(f); }}
          />
          <Button variant="danger" className="deep-btn" disabled={busy || !plan || !enabled} onClick={() => void runImport()}>
            {busy ? "导入中…" : "开始导入"}
          </Button>
        </RowActions>
        {plan && (
          <div className="deep-item deep-grid">
            <Kv rows={[
              ["文件", `${plan.file.name} · ${fmtSize(plan.file.size)}`],
              ["总行数", String(plan.plan.rowCount)],
              ["忽略语句", String(plan.plan.ignoredStatements)],
            ]} />
            {Object.entries(plan.plan.tableRows).map(([table, rows]) => (
              <RowActions key={table}><span>{table}：{rows} 行</span></RowActions>
            ))}
          </div>
        )}
        {busy && <ProgressBar value={progress} label={`导入进度 ${progress}%`} />}
        {job && <JsonView title="导入任务（原文）" data={job} />}
      </div>
    </Card>
  );
}

/* ================= 客户导入导出 ================= */

const CUSTOMER_COLUMNS: Array<[string, string]> = [
  ["company", "公司名称"], ["country", "国家"], ["contact", "联系人"], ["email", "邮箱"],
  ["phone", "电话"], ["whatsapp", "WhatsApp(+国家码)"], ["website", "网站"], ["stage", "阶段"],
  ["source", "来源"], ["grade", "等级(S/A/B/C/D)"], ["amount", "金额"], ["tags", "标签"],
];

/** 表头别名（归一化后匹配：小写、去空格/下划线/连字符/括号后缀，大小写不敏感）。 */
const CUSTOMER_HEADER_ALIASES: Record<string, string[]> = {
  company: ["公司名称", "公司", "客户名称", "客户", "企业名称", "company", "companyname", "customer", "customername", "name"],
  country: ["国家", "国家地区", "地区", "country", "region", "market"],
  contact: ["联系人", "联系人姓名", "contact", "contactname", "contactperson"],
  email: ["邮箱", "电子邮箱", "邮件", "email", "mail", "e-mail"],
  phone: ["电话", "手机", "联系电话", "phone", "mobile", "tel", "telephone"],
  whatsapp: ["whatsapp", "wa", "whatsapp号码"],
  website: ["网站", "网址", "官网", "website", "url", "web", "site"],
  stage: ["阶段", "客户阶段", "stage", "status"],
  source: ["来源", "客户来源", "source", "channel"],
  grade: ["等级", "分级", "客户等级", "grade", "level", "tier"],
  amount: ["金额", "客户金额", "预计金额", "amount", "value", "dealamount"],
  tags: ["标签", "tags", "tag", "labels"],
};

function normalizeHeaderCell(cell: string): string {
  return cell.trim().toLowerCase()
    .replace(/[（(].*?[)）]/g, "")
    .replace(/[\s_\-./\\]+/g, "");
}

/**
 * 真 CSV 解析：认引号包裹（含引号内的分隔符与换行）、双写引号转义、CRLF。
 * 分隔符按首行判断：有制表符用制表符，否则逗号。
 */
function parseCsvGrid(text: string): string[][] {
  const firstLineEnd = text.search(/\r?\n/);
  const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let cellStarted = false;
  const pushCell = () => { row.push(cell); cell = ""; cellStarted = false; };
  const pushRow = () => { pushCell(); rows.push(row); row = []; };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; }
        else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && !cellStarted && cell.trim() === "") {
      inQuotes = true;
      cell = "";
      cellStarted = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      pushRow();
    } else {
      cell += ch;
      if (ch.trim()) cellStarted = true;
    }
  }
  if (cell !== "" || row.length) pushRow();
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** 金额解析：剥千分位与货币符号/代码；解析不了返回 null（调用方报错跳过该行，不当 0）。 */
function parseImportAmount(raw: string): number | null {
  const cleaned = raw.trim()
    .replace(/^(?:USD|CNY|RMB|EUR|GBP|JPY|HKD)\s*/i, "")
    .replace(/\s*(?:USD|CNY|RMB|EUR|GBP|JPY|HKD)$/i, "")
    .replace(/[¥￥$€£,，\s]/g, "");
  if (!cleaned) return null;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

interface CustomerCsvParseResult {
  rows: AnyObj[];
  skipped: Array<{ line: number; reason: string }>;
}

function parseCustomerCsv(text: string): CustomerCsvParseResult {
  const grid = parseCsvGrid(text.replace(/^\uFEFF/, ""));
  if (!grid.length) return { rows: [], skipped: [] };
  const keyByHeader = new Map<string, string>();
  for (const [key, aliases] of Object.entries(CUSTOMER_HEADER_ALIASES)) {
    keyByHeader.set(normalizeHeaderCell(key), key);
    for (const alias of aliases) keyByHeader.set(normalizeHeaderCell(alias), key);
  }
  for (const [key, label] of CUSTOMER_COLUMNS) keyByHeader.set(normalizeHeaderCell(label), key);
  const headerKeys = grid[0].map((h) => keyByHeader.get(normalizeHeaderCell(h)) || "");
  const hasHeader = headerKeys.some(Boolean);
  const keys = hasHeader ? headerKeys : CUSTOMER_COLUMNS.map(([k]) => k);
  const rows: AnyObj[] = [];
  const skipped: Array<{ line: number; reason: string }> = [];
  grid.slice(hasHeader ? 1 : 0).forEach((cells, index) => {
    const line = index + (hasHeader ? 2 : 1);
    const row: AnyObj = {};
    let rowError = "";
    keys.forEach((k, i) => {
      const value = (cells[i] ?? "").trim();
      if (!k || !value || rowError) return;
      if (k === "amount") {
        const amount = parseImportAmount(value);
        if (amount === null) rowError = `金额「${value}」解析不了`;
        else row.amount = amount;
      } else if (k === "grade") {
        const grade = value.toUpperCase();
        if (!["S", "A", "B", "C", "D"].includes(grade)) rowError = `等级「${value}」不是 S/A/B/C/D`;
        else row.grade = grade;
      } else if (k === "whatsapp") {
        const normalized = value.replace(/[\s\-()]/g, "");
        if (!/^\+[1-9]\d{6,14}$/.test(normalized)) rowError = `WhatsApp「${value}」须带国家码（如 +49…）`;
        else row.whatsapp = normalized;
      } else if (k === "stage") {
        // 人话阶段映射到库内 canonical：「待联系」展示名 →「询盘」，
        // 否则原样落库后列表归一化会误显「跟进中」。后端同口径再映射一层。
        const stageAliases: Record<string, string> = {
          "待联系": "询盘", "未联系": "询盘", "新客户": "询盘", "询盘中": "询盘",
          "跟进中": "已联系", "联系中": "已联系", "报价中": "已报价",
          "样品中": "样品", "谈判中": "谈判", "已成交": "成交", "已丢单": "丢单",
        };
        row.stage = stageAliases[value] ?? value;
      } else if (k === "tags") {
        const tags = value.split(/[;；|、]/).map((t) => t.trim()).filter(Boolean);
        if (tags.length) row.tags = tags;
      } else {
        row[k] = value;
      }
    });
    if (rowError) {
      skipped.push({ line, reason: rowError });
      return;
    }
    if (!s(row.company)) {
      skipped.push({ line, reason: "没有公司名称" });
      return;
    }
    rows.push(row);
  });
  return { rows, skipped };
}

function CustomerIoSection() {
  const { user } = useAuth();
  const canExportCustomers = ["manager", "admin", "super_admin"].includes(user?.role || "");
  const jobsQ = useLoader(() => apiClient<AnyObj>("/api/import-export/jobs"), []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const jobs = asArr(jobsQ.data?.jobs);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await jobsQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  const doImport = () => act("import", async () => {
    const { rows, skipped } = parseCustomerCsv(text);
    const skippedNote = skipped.length
      ? `另有 ${skipped.length} 行有问题已跳过：${skipped.slice(0, 5).map((item) => `第 ${item.line} 行${item.reason}`).join("；")}${skipped.length > 5 ? "…" : ""}`
      : "";
    if (!rows.length) throw new Error(`没解析到可导入的客户行：每行至少要有公司名称，首行可放表头（公司名称,国家,联系人,邮箱…）。${skippedNote}`);
    if (rows.length > 2000) throw new Error(`一次最多导入 2000 行，当前 ${rows.length} 行，请拆分。`);
    if (!await confirmDialog(`导入 ${rows.length} 个客户吗？同公司同国家会更新已有客户，不会重复建。${skippedNote}`)) return "已取消导入。";
    const r = await apiClient<AnyObj>("/api/import-export/customers/import", {
      method: "POST", body: JSON.stringify({ rows, fileName: "客户导入" }),
    });
    const result = asObj(r.result);
    // 导入后客户列表与已打开的客户详情都要刷新，不能还看旧缓存。
    invalidateQueries("customers");
    invalidateQueries("customer-detail-");
    setText("");
    return `导入完成：新建 ${s(result.created)}、更新 ${s(result.updated)}、跳过 ${skipped.length + Number(result.skipped || 0)}，共 ${rows.length + skipped.length} 行。${skippedNote}`;
  });

  const doExport = () => act("export", async () => {
    const r = await apiClient<AnyObj>("/api/import-export/customers/export", { method: "POST", body: "{}" });
    const customers = asArr(r.customers);
    // 必须走 csv-escape：= + - @ 等开头的客户字段不转义，Excel 打开会当公式执行。
    const csv = rowsToCsv([
      CUSTOMER_COLUMNS.map(([, label]) => label),
      ...customers.map((c) => CUSTOMER_COLUMNS.map(([k]) => (Array.isArray(c[k]) ? (c[k] as unknown[]).map(s).join(";") : s(c[k])))),
    ]);
    const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "客户清单.csv";
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    return `已导出 ${customers.length} 个客户到 CSV（后端同时留了一条导出任务记录）。`;
  });

  return (
    <Card title="客户导入导出" sub="CSV 粘贴/选文件导入（同公司同国家更新不重复），一键导出客户清单">
      <div className="deep-grid">
        <Notice text={notice} error={error || jobsQ.error} />
        <Field label="粘贴 CSV（首行表头：公司名称,国家,联系人,邮箱,电话,WhatsApp,网站,阶段,来源,等级,金额）">
          <textarea
            className="deep-textarea" rows={6} value={text} onChange={(e) => setText(e.target.value)}
            placeholder="把 CSV 内容粘贴到这里（首行表头：公司名称,国家,联系人,邮箱…）。这里不预填示例，粘贴你自己的客户数据。"
          />
        </Field>
        <RowActions>
          <Button variant="subtle" className="deep-btn" disabled={!!busy} onClick={() => fileRef.current?.click()}>{busy === "read-csv" ? "读取中…" : "选 CSV 文件填入"}</Button>
          <input
            ref={fileRef} type="file" accept=".csv,.txt,.tsv" style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0]; e.target.value = "";
              if (f) { setBusy("read-csv"); setNotice(`已选《${f.name}》，正在读取…`); void f.text().then((txt) => { setText(txt); setNotice(`已选《${f.name}》，共 ${txt.split(/\r?\n/).filter(Boolean).length} 行，核对后点导入。`); }).catch(() => setError("读取文件失败")).finally(() => setBusy("")); }
            }}
          />
          <Button className="deep-btn" disabled={!!busy} onClick={() => void doImport()}>导入客户</Button>
          {canExportCustomers && <Button variant="subtle" className="deep-btn" disabled={!!busy} onClick={() => void doExport()}>导出客户清单 CSV</Button>}
          <RefreshButton small label="刷新任务" onRefresh={async () => { await jobsQ.reload(); }} />
        </RowActions>
        <strong>导入导出任务记录</strong>
        {jobsQ.loading ? <Spinner /> : jobs.length === 0 ? <div className="empty-inline">暂无导入导出记录——导入或导出一次后，任务记录会出现在这里。</div> : jobs.slice(0, 20).map((j) => (
          <RowActions key={s(j.id)}>
            <span>{s(j.name)} · {s(j.type) === "import" ? "导入" : "导出"} · {s(j.rows)} 行 · {s(j.createdAt)}</span>
            <StatusBadge value={s(j.status)} />
          </RowActions>
        ))}
      </div>
    </Card>
  );
}

/* ================= 站内通知收件箱（只收不发） ================= */

function InboxSection() {
  const messagesQ = useLoader(() => apiClient<AnyObj>("/api/internal-messages"), []);
  const unreadQ = useLoader(() => apiClient<AnyObj>("/api/internal-messages/unread-count"), []);
  const messages = asArr(messagesQ.data?.messages ?? messagesQ.data?.items);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try {
      setNotice(await fn());
      await Promise.all([messagesQ.reload(), unreadQ.reload()]);
      // 顶栏铃铛 + 侧栏角标即时同步，不等 60 秒轮询
      invalidateQueries("notifications");
    }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <Card title={`站内通知${Number(unreadQ.data?.unreadCount || 0) > 0 ? `（${s(unreadQ.data?.unreadCount)} 条未读）` : ""}`} sub="公告、提醒和站内信都在这里">
      <div className="deep-grid">
        <Notice text={notice} error={error || messagesQ.error} />
        <RowActions>
          <RefreshButton small onRefresh={async () => { await Promise.all([messagesQ.reload(), unreadQ.reload()]); }} />
          <SmallButton disabled={!!busy} onClick={() => void act("read-all", async () => {
            const r = await apiClient<AnyObj>("/api/internal-messages/read-all", { method: "POST", body: "{}" });
            return `已全部标为已读（${s(r.updatedCount)} 条）。`;
          })}>全部已读</SmallButton>
        </RowActions>
        {messagesQ.loading ? <Spinner /> : messages.length === 0 ? (
          <EmptyState title="收件箱是空的" hint="公告、商机提醒和站内信会出现在这里。" />
        ) : messages.map((m) => (
          <div key={s(m.id)} className="deep-item deep-grid">
            <Kv rows={[
              ["主题", maskPhoneNumbers(s(m.subject))],
              ["发件人 / 时间", `${maskPhoneNumbers(s((m.sender as AnyObj | undefined)?.name) || s(m.senderName)) || "系统"} · ${fmtTime(m.createdAt)}`],
              ["内容", maskPhoneNumbers(s(m.content))],
              ["状态", m.readAt || m.isRead === true ? "已读" : "未读"],
            ]} />
            {!(m.readAt || m.isRead === true) && (
              <RowActions>
                <SmallButton disabled={!!busy} onClick={() => void act(`read-${s(m.id)}`, async () => {
                  await apiClient(`/api/internal-messages/${encodeURIComponent(s(m.id))}/read`, { method: "POST", body: "{}" });
                  return "已标为已读。";
                })}>标为已读</SmallButton>
              </RowActions>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

/* ================= 发站内信（仅超级管理员，挂维护中心） ================= */

function SendMessageSection() {
  const { user } = useAuth();
  const recipientsQ = useLoader(() => apiClient<AnyObj>("/api/internal-messages/recipients"), []);
  const recipients = asArr(recipientsQ.data?.recipients);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // 双保险：维护中心路由本身仅 super_admin，这里再挡一层，普通用户看不到表单。
  if (user && user.role !== "super_admin") return null;

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try {
      setNotice(await fn());
      // 发给自己/全团队时顶栏铃铛 + 侧栏角标即时同步
      invalidateQueries("notifications");
    }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <Card title="发站内信（仅超级管理员）" sub="给单个同事发站内信，或给本团队全体成员发系统通知">
      <div className="deep-grid">
        <Notice text={notice} error={error || recipientsQ.error} />
        <div className="deep-cols">
          <Field label="收件人 *">
            <Select value={form.recipientId || ""} onChange={(e) => setForm({ ...form, recipientId: e.target.value })}>
              <option value="">请选择同事</option>
              {recipients.map((r) => <option key={s(r.id)} value={s(r.id)}>{s(r.name)}{s(r.role) ? ` · ${s(r.role)}` : ""}</option>)}
            </Select>
          </Field>
          <Field label="主题 *"><Input value={form.subject || ""} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
        </div>
        <Field label="内容 *">
          <textarea className="deep-textarea" rows={4} value={form.content || ""} onChange={(e) => setForm({ ...form, content: e.target.value })} />
        </Field>
        <RowActions>
          <Button className="deep-btn" disabled={!!busy} onClick={() => void act("send", async () => {
            if (!form.recipientId || !form.subject?.trim() || !form.content?.trim()) throw new Error("收件人、主题、内容都要填。");
            await apiClient("/api/internal-messages", {
              method: "POST",
              body: JSON.stringify({ recipientId: form.recipientId, subject: form.subject.trim(), content: form.content.trim() }),
            });
            setForm({});
            return "站内信已发送。";
          })}>发送站内信</Button>
          <SmallButton disabled={!!busy} onClick={() => void act("system", async () => {
            if (!form.subject?.trim() || !form.content?.trim()) throw new Error("系统通知也要填主题和内容。");
            if (!await confirmDialog("发送系统通知吗？会进入本团队全体成员的站内收件箱。")) return "已取消。";
            const r = await apiClient<AnyObj>("/api/internal-messages/system", {
              method: "POST",
              body: JSON.stringify({ subject: form.subject.trim(), content: form.content.trim(), scope: "team" }),
            });
            setForm({});
            return `系统通知已发送给本团队 ${s(r.recipientCount) || "?"} 名成员。`;
          })}>发系统通知</SmallButton>
        </RowActions>
      </div>
    </Card>
  );
}

/* ================= 系统设置 / OCR / 公司资料 ================= */

function SettingsSection() {
  const settingsQ = useLoader(() => apiClient<AnyObj>("/api/system-settings"), []);
  const companyQ = useLoader(() => apiClient<AnyObj>("/api/company-profile"), []);
  const settings = asObj(settingsQ.data?.settings);
  const ocr = asObj(settingsQ.data?.ocr);
  const canManage = settingsQ.data?.canManage === true;
  const canManageCompany = companyQ.data?.canManage === true;
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [ocrForm, setOcrForm] = useState<Record<string, string> | null>(null);
  const [companyForm, setCompanyForm] = useState<Record<string, string> | null>(null);
  const ocrValues = ocrForm ?? {
    provider: s(ocr.provider) || "none", enabled: ocr.enabled === true ? "1" : "",
    model: s(ocr.model), apiKey: "", secretKey: "",
  };
  const company = asObj(companyQ.data?.profile);
  const companyValues = companyForm ?? Object.fromEntries(
    ["companyName", "website", "productSummary", "address", "phone", "email"].map((k) => [k, s(company[k])]),
  );

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await Promise.all([settingsQ.reload(), companyQ.reload()]); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <Card title="系统深水：单据审批开关 · OCR 服务 · 公司资料" sub={canManage || canManageCompany ? "当前账号可修改有权限的部分" : "当前账号只读：只能查看，不能修改（输入框已禁用）"}>
      <div className="deep-grid">
        <Notice text={notice} error={error || settingsQ.error || companyQ.error} />
        <div className="deep-item deep-grid">
          <strong>单据正式 Excel 导出审批</strong>
          <p className="deep-notice">
            当前：{settings.requireDocumentExcelApproval === true ? "已开启（正式 Excel 导出前必须审批通过）" : "未开启（可直接导出 Excel）"}。
          </p>
          <RowActions>
            <SmallButton disabled={!!busy || !canManage} onClick={() => void act("approval-toggle", async () => {
              const next = settings.requireDocumentExcelApproval !== true;
              if (!await confirmDialog(next ? "开启后，正式 Excel 导出前单据必须审批通过。确定开启吗？" : "关闭后可直接导出正式 Excel。确定关闭吗？")) return "已取消。";
              await apiClient("/api/system-settings", {
                method: "PUT", body: JSON.stringify({ requireDocumentExcelApproval: next }),
              });
              return next ? "已开启 Excel 导出审批。" : "已关闭 Excel 导出审批。";
            })}>{settings.requireDocumentExcelApproval === true ? "关闭审批要求" : "开启审批要求"}</SmallButton>
          </RowActions>
        </div>
        <div className="deep-item deep-grid">
          <strong>单据 OCR 识别服务</strong>
          <Kv rows={[
            ["当前服务商", s(ocr.provider) === "baidu" ? "百度 OCR" : s(ocr.provider) === "siliconflow" ? "硅基流动（视觉模型）" : "未配置"],
            ["状态", ocr.enabled === true ? "已启用" : "未启用（单据 OCR 导入会明确报错）"],
            ["密钥", `API Key ${ocr.hasApiKey === true ? "已配置" : "未配置"} · Secret Key ${ocr.hasSecretKey === true ? "已配置" : "未配置"}（永不回显明文）`],
            ["模型", s(ocr.model)],
          ]} />
          <div className="deep-cols">
            <Field label="服务商">
              <Select disabled={!canManage} value={ocrValues.provider} onChange={(e) => setOcrForm({ ...ocrValues, provider: e.target.value })}>
                <option value="none">不使用</option>
                <option value="baidu">百度 OCR</option>
                <option value="siliconflow">硅基流动（视觉模型）</option>
              </Select>
            </Field>
            <Field label="API Key（留空=不改已存密钥）">
              <Input disabled={!canManage} type="password" value={ocrValues.apiKey} onChange={(e) => setOcrForm({ ...ocrValues, apiKey: e.target.value })} autoComplete="new-password" />
            </Field>
            <Field label="Secret Key（百度用，留空=不改）">
              <Input disabled={!canManage} type="password" value={ocrValues.secretKey} onChange={(e) => setOcrForm({ ...ocrValues, secretKey: e.target.value })} autoComplete="new-password" />
            </Field>
            <Field label="模型（硅基流动，可空用默认）">
              <Input disabled={!canManage} value={ocrValues.model} onChange={(e) => setOcrForm({ ...ocrValues, model: e.target.value })} />
            </Field>
            <label className="deep-check">
              <input
                type="checkbox" disabled={!canManage} checked={ocrValues.enabled === "1"}
                onChange={(e) => setOcrForm({ ...ocrValues, enabled: e.target.checked ? "1" : "" })}
              />
              启用 OCR
            </label>
          </div>
          <RowActions>
            <Button variant="subtle" className="deep-btn" disabled={!!busy || !canManage || ocrForm === null} onClick={() => void act("ocr-save", async () => {
              await apiClient("/api/system-settings/ocr", {
                method: "PUT",
                body: JSON.stringify({
                  provider: ocrValues.provider, enabled: ocrValues.enabled === "1",
                  apiKey: ocrValues.apiKey, secretKey: ocrValues.secretKey, model: ocrValues.model,
                }),
              });
              setOcrForm(null);
              return "OCR 配置已保存（密钥加密存储，不回显）。去单据页试 OCR 导入。";
            })}>保存 OCR 配置</Button>
          </RowActions>
        </div>
        <div className="deep-item deep-grid">
          <strong>公司资料</strong>
          <div className="deep-cols">
            {([["companyName", "公司名称"], ["website", "网站"], ["address", "地址"], ["phone", "电话"], ["email", "邮箱"]] as const).map(([k, label]) => (
              <Field key={k} label={label}>
                <Input disabled={!canManageCompany} value={companyValues[k] || ""} onChange={(e) => setCompanyForm({ ...companyValues, [k]: e.target.value })} />
              </Field>
            ))}
            <Field label="产品简介">
              <textarea
                className="deep-textarea" rows={3} disabled={!canManageCompany} value={companyValues.productSummary || ""}
                onChange={(e) => setCompanyForm({ ...companyValues, productSummary: e.target.value })}
              />
            </Field>
          </div>
          <RowActions>
            <Button variant="subtle" className="deep-btn" disabled={!!busy || !canManageCompany || companyForm === null} onClick={() => void act("company-save", async () => {
              await apiClient("/api/company-profile", { method: "PUT", body: JSON.stringify(companyValues) });
              setCompanyForm(null);
              return "公司资料已保存。";
            })}>保存公司资料</Button>
          </RowActions>
        </div>
        <p className="deep-notice">个人邮箱绑定、发件邮箱池与域名验证（SPF/DKIM/DMARC）已在邮件中心「邮箱账号」接通，不在这里重复。</p>
      </div>
    </Card>
  );
}
