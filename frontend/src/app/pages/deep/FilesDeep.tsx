/**
 * 文件中心深水（大修第2件 C批）：挂在「文件中心」页内，上方原表管列表/回收站。
 * 这里补：分片上传（大文件断点续传）、版本管理（上传新版/设为当前版）、
 * 分享链接（预览/下载、有效期、次数、密码、水印、撤销）、打包 ZIP 与合并 PDF、
 * 批量操作与合规保留、访问审计与文件台账、存储巡检、分类与实体关联。
 * 全部照后端 files.ts / file-center.ts 真实接口；文件存储未就绪（503）时原样显示。
 * 分享链接是公开出口：创建前确认，密码只在创建时填、列表永不回显。
 */
import { useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import { invalidateQueries } from "../../store";
import { Button, Card, EmptyState, Input, ProgressBar, Select, Spinner } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import { useToast } from "../../components/Toast";
import {
  DeepTabs, Field, JsonView, Kv, MemberSelect, Notice, RowActions, SmallButton, StatusBadge,
  asArr, asObj, chunkedUpload, confirmSameNameFileUpload, downloadViaApi, errMsg, fmtSize, fmtTime, s, uploadRaw, useLoader, type AnyObj,
} from "./DeepShared";

type Tab = "upload" | "manage" | "share" | "audit" | "category";

export function FilesDeep() {
  const [tab, setTab] = useState<Tab>("upload");
  return (
    <Card title="文件高级功能：分片上传 · 版本 · 分享 · 打包 · 审计" sub="大文件走分片续传；分享链接是公开出口，创建前请确认有效期与密码">
      <div className="deep-grid">
        <DeepTabs
          tabs={[
            { key: "upload", label: "分片上传" },
            { key: "manage", label: "版本/打包/批量" },
            { key: "share", label: "分享链接" },
            { key: "audit", label: "审计/台账/存储" },
            { key: "category", label: "分类与关联" },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "upload" && <UploadTab />}
        {tab === "manage" && <ManageTab />}
        {tab === "share" && <ShareTab />}
        {tab === "audit" && <AuditTab />}
        {tab === "category" && <CategoryTab />}
      </div>
    </Card>
  );
}

function useFiles() {
  return useLoader(
    () => apiClient<AnyObj>("/api/files?status=active&page=1&pageSize=50"),
    [],
  );
}

function UploadTab() {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [kind, setKind] = useState("other");
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  useEffect(() => { const el = fileRef.current; if (!el) return; const onCancel = () => { setNote(""); toast.info("已取消选择，没有上传文件。"); }; el.addEventListener("cancel", onCancel); return () => el.removeEventListener("cancel", onCancel); }, [toast]);

  async function upload(file: File) {
    if (file.size === 0) { setError("空文件无法上传。"); return; }
    // 同名先提示再传（与文件中心直传同一口径），取消就不传、不报失败。
    setError(""); setNote(`正在检查是否有同名文件「${file.name}」…`);
    if (!await confirmSameNameFileUpload(file.name)) {
      setNote(`已取消上传「${file.name}」，没有新增文件。`);
      return;
    }
    setBusy(true); setError(""); setNote(""); setProgress(0);
    try {
      const uploaded = await chunkedUpload(file, (pct, n) => { setProgress(pct); setNote(n); }, kind);
      setNote(`上传完成：${s(uploaded.name) || file.name}（${fmtSize(uploaded.size || file.size)}），刷新上方列表可见。`);
      setProgress(100);
    } catch (e) {
      setError(errMsg(e, "分片上传失败"));
    } finally { setBusy(false); }
  }

  return (
    <div className="deep-grid">
      <p className="deep-notice">
        分片上传适合大文件：建会话 → 逐片上传（断网重试同会话不重传已到分片）→ 后端拼装并校验大小与类型。
        支持 PDF、Office、图片、ZIP、文本；不支持的类型会在拼装后被后端拒绝并说明。
      </p>
      <div className="deep-cols">
        <Field label="文件类别 kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="other">其他</option><option value="contract">合同</option>
            <option value="quotation">报价单</option><option value="product">产品资料</option>
          </Select>
        </Field>
      </div>
      <RowActions>
        <Button className="deep-btn" disabled={busy} onClick={() => { setError(""); setNote("请选择要分片上传的大文件…（取消选择不会上传）"); fileRef.current?.click(); }}>
          {busy ? "分片上传中…" : "选择大文件分片上传"}
        </Button>
        <input ref={fileRef} type="file" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
      </RowActions>
      {busy && <ProgressBar value={progress} label={`上传进度 ${progress}%`} />}
      <Notice text={note} error={error} />
    </div>
  );
}

function ManageTab() {
  const filesQ = useFiles();
  const files = asArr(filesQ.data?.items);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState("");
  const focus = files.find((f) => s(f.id) === focusId) || files[0];
  const versionsQ = useLoader(
    () => focus ? apiClient<AnyObj>(`/api/files/${encodeURIComponent(s(focus.id))}/versions`) : Promise.resolve({} as AnyObj),
    [s(focus?.id)],
    Boolean(focus),
  );
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [meta, setMeta] = useState<AnyObj | null>(null);
  const [transfer, setTransfer] = useState({ fromUserId: "", toUserId: "" });
  const versionRef = useRef<HTMLInputElement>(null);
  const versions = asArr(versionsQ.data?.versions ?? versionsQ.data?.items);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await Promise.all([filesQ.reload(), versionsQ.reload()]); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }
  const ids = [...selected];
  const needSelected = (min = 1) => { if (ids.length < min) throw new Error(`请先勾选至少 ${min} 个文件。`); };

  if (filesQ.loading) return <Spinner />;
  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || filesQ.error} />
      {files.length === 0 ? <EmptyState title="暂无文件" hint="先在上方上传或用分片上传，再回来做版本、打包和批量操作。" /> : (
        <>
          <div className="deep-grid">
            {files.map((f) => (
              <RowActions key={s(f.id)}>
                <label className="deep-check">
                  <input
                    type="checkbox" checked={selected.has(s(f.id))}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(s(f.id)); else next.delete(s(f.id));
                      setSelected(next);
                    }}
                  />
                  <span>{s(f.name)} · {fmtSize(f.size)} · {s(f.ownerName) || s(f.ownerId)}</span>
                </label>
                <SmallButton onClick={() => setFocusId(s(f.id))}>看版本</SmallButton>
              </RowActions>
            ))}
          </div>
          <RowActions>
            <SmallButton disabled={!!busy} onClick={() => void act("zip", async () => {
              needSelected();
              const { name, skipped } = await downloadViaApi("/api/files/zip", {
                method: "POST", body: JSON.stringify({ ids, name: "文件打包" }),
              }, "文件打包.zip");
              return `已下载 ${name}${skipped && skipped !== "0" ? `（${skipped} 个文件无权/不存在被跳过）` : ""}。`;
            })}>打包下载 ZIP（勾选）</SmallButton>
            <SmallButton disabled={!!busy} onClick={() => void act("merge", async () => {
              needSelected(2);
              const { name } = await downloadViaApi("/api/files/merge-pdf", {
                method: "POST", body: JSON.stringify({ ids, name: "合并文件" }),
              }, "合并文件.pdf");
              return `已下载 ${name}（按勾选顺序合并，仅 PDF）。`;
            })}>合并 PDF（勾选 2–20 个）</SmallButton>
            {(["recycle", "restore", "hold", "unhold", "delete"] as const).map((action) => (
              <SmallButton
                key={action} danger={action === "delete"} disabled={!!busy}
                onClick={() => void act(`batch-${action}`, async () => {
                  needSelected();
                  const label = { recycle: "移入回收站", restore: "恢复", hold: "设合规保留", unhold: "解除合规保留", delete: "彻底删除" }[action];
                  if (!await confirmDialog(`确定把勾选的 ${ids.length} 个文件${label}吗？${action === "delete" ? "彻底删除不可恢复，且须先在回收站。" : ""}`, { danger: action === "delete" })) return "已取消。";
                  const r = await apiClient<AnyObj>("/api/files/batch", {
                    method: "POST", body: JSON.stringify({ action, ids }),
                  });
                  setSelected(new Set());
                  return `批量${label}完成：成功 ${s(r.okCount)} 个、失败 ${s(r.failCount)} 个（失败原因见后端返回，合规保留/有引用会被拦）。`;
                })}
              >
                批量{{ recycle: "回收站", restore: "恢复", hold: "合规保留", unhold: "解除保留", delete: "彻底删除" }[action]}
              </SmallButton>
            ))}
          </RowActions>
          {focus && (
            <div className="deep-item deep-grid">
              <strong>版本管理：{s(focus.name)}</strong>
              <Kv rows={[
                ["大小 / 类型", `${fmtSize(focus.size)} · ${s(focus.mime)}`],
                ["状态", <StatusBadge key="st" value={s(focus.status)} />],
                ["合规保留", focus.legalHold === true ? "是（不能删除）" : "否"],
                ["转换状态", s(focus.deriveStatus) || "—"],
              ]} />
              <RowActions>
                <a href={`/api/files/${encodeURIComponent(s(focus.id))}/preview`} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                  <button className="btn btn-ghost deep-btn" type="button">在线预览</button>
                </a>
                <SmallButton disabled={!!busy} onClick={() => void act("meta", async () => {
                  const r = await apiClient<AnyObj>(`/api/files/${encodeURIComponent(s(focus.id))}/meta`);
                  setMeta(r);
                  return "文件详情已加载（见下方原文）。";
                })}>文件详情</SmallButton>
                <SmallButton disabled={!!busy} onClick={() => versionRef.current?.click()}>上传新版本</SmallButton>
                <input
                  ref={versionRef} type="file" style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0]; e.target.value = "";
                    if (!f) return;
                    void act("version-upload", async () => {
                      await uploadRaw(`/api/files/${encodeURIComponent(s(focus.id))}/versions`, f);
                      return `新版本「${f.name}」已上传，旧版本保留在下方列表。`;
                    });
                  }}
                />
                <SmallButton disabled={!!busy} onClick={() => void act("derive", async () => {
                  await apiClient(`/api/files/${encodeURIComponent(s(focus.id))}/derive`, { method: "POST", body: "{}" });
                  return "已排队重新转换预览格式，稍后点在线预览查看。";
                })}>重试预览转换</SmallButton>
                <SmallButton disabled={!!busy} onClick={() => void act("hold", async () => {
                  const hold = focus.legalHold !== true;
                  if (!await confirmDialog(hold ? "把该文件设为合规保留吗？保留期内不能删除（管理员操作）。" : "解除该文件的合规保留吗？")) return "已取消。";
                  await apiClient(`/api/files/${encodeURIComponent(s(focus.id))}/hold`, {
                    method: "POST", body: JSON.stringify({ hold }),
                  });
                  return hold ? "已设合规保留。" : "已解除合规保留。";
                })}>{focus.legalHold === true ? "解除合规保留" : "设合规保留"}</SmallButton>
              </RowActions>
              {versionsQ.loading ? <Spinner /> : versions.length === 0 ? (
                <p className="deep-notice">暂无历史版本（上传新版本后旧版会出现在这里，可设回当前版）。</p>
              ) : versions.map((v) => (
                <RowActions key={s(v.id)}>
                  <span>{s(v.name) || s(v.originalName) || s(v.id)} · {fmtSize(v.size)} · {fmtTime(v.createdAt)}{v.isCurrent === true || s(v.id) === s(focus.id) ? " · 当前版" : ""}</span>
                  <SmallButton disabled={!!busy} onClick={() => void act(`promote-${s(v.id)}`, async () => {
                    if (!await confirmDialog("把这个历史版本设为当前版吗？引用会按后端规则迁移。")) return "已取消。";
                    await apiClient(`/api/files/${encodeURIComponent(s(focus.id))}/versions/${encodeURIComponent(s(v.id))}/promote`, {
                      method: "POST", body: JSON.stringify({ migrateReferences: true }),
                    });
                    return "已设为当前版。";
                  })}>设为当前版</SmallButton>
                </RowActions>
              ))}
              {meta && <JsonView title="文件详情（原文）" data={meta} />}
            </div>
          )}
          <div className="deep-item deep-grid">
            <strong>转移文件归属（管理员）</strong>
            <div className="deep-cols">
              <Field label="原归属成员"><MemberSelect value={transfer.fromUserId} onChange={(id) => setTransfer({ ...transfer, fromUserId: id })} /></Field>
              <Field label="接收成员"><MemberSelect value={transfer.toUserId} onChange={(id) => setTransfer({ ...transfer, toUserId: id })} /></Field>
            </div>
            <RowActions>
              <SmallButton disabled={!!busy} onClick={() => void act("transfer", async () => {
                if (!transfer.fromUserId.trim() || !transfer.toUserId.trim()) throw new Error("请选择原归属成员与接收成员。");
                if (!await confirmDialog("确定把原归属名下全部文件转给接收人吗？")) return "已取消。";
                const r = await apiClient<AnyObj>("/api/files/transfer-owner", {
                  method: "POST", body: JSON.stringify(transfer),
                });
                return `已转移 ${s(r.moved)} 个文件。`;
              })}>转移归属</SmallButton>
            </RowActions>
          </div>
        </>
      )}
    </div>
  );
}

function ShareTab() {
  const filesQ = useFiles();
  const sharesQ = useLoader(() => apiClient<AnyObj>("/api/shares"), []);
  const files = asArr(filesQ.data?.items);
  const shares = asArr(sharesQ.data?.items);
  const [fileId, setFileId] = useState("");
  const [form, setForm] = useState<Record<string, string>>({ mode: "preview", expiresInHours: "168" });
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [created, setCreated] = useState<AnyObj | null>(null);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await sharesQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || sharesQ.error} />
      <div className="deep-item deep-grid">
        <strong>新建分享链接（公开出口，请确认）</strong>
        <div className="deep-cols">
          <Field label="文件">
            <Select value={fileId || s(files[0]?.id)} onChange={(e) => setFileId(e.target.value)}>
              {files.map((f) => <option key={s(f.id)} value={s(f.id)}>{s(f.name)}</option>)}
            </Select>
          </Field>
          <Field label="模式">
            <Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
              <option value="preview">只预览</option><option value="download">可下载</option>
            </Select>
          </Field>
          <Field label="有效期（小时，168=7天）">
            <Input type="number" value={form.expiresInHours} onChange={(e) => setForm({ ...form, expiresInHours: e.target.value })} />
          </Field>
          <Field label="最多打开次数（0/空=不限）">
            <Input type="number" value={form.maxViews || ""} onChange={(e) => setForm({ ...form, maxViews: e.target.value })} />
          </Field>
          <Field label="访问密码（可空，列表不回显）">
            <Input type="password" value={form.password || ""} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" />
          </Field>
          <Field label="水印文字（可空）">
            <Input value={form.watermarkText || ""} onChange={(e) => setForm({ ...form, watermarkText: e.target.value })} placeholder="例如：仅供客户预览" />
          </Field>
        </div>
        <RowActions>
          <Button className="deep-btn" disabled={!!busy || files.length === 0} onClick={() => void act("create-share", async () => {
            const targetId = fileId || s(files[0]?.id);
            if (!targetId) throw new Error("暂无可分享文件，先上传。");
            const file = files.find((f) => s(f.id) === targetId);
            if (!await confirmDialog(`创建公开分享链接吗？拿到链接的人${form.password ? "（需密码）" : "（无密码）"}可在有效期内${form.mode === "download" ? "下载" : "预览"}「${s(file?.name)}」。`)) return "已取消创建。";
            const r = await apiClient<AnyObj>(`/api/files/${encodeURIComponent(targetId)}/shares`, {
              method: "POST",
              body: JSON.stringify({
                mode: form.mode,
                expiresInHours: Number(form.expiresInHours || 168),
                ...(form.maxViews ? { maxViews: Number(form.maxViews) } : {}),
                ...(form.password ? { password: form.password } : {}),
                watermarkText: form.watermarkText || "",
              }),
            });
            setCreated(asObj(r.share));
            setForm({ ...form, password: "" });
            return "分享链接已创建，复制下方链接发给对方；不用了请及时撤销。";
          })}>创建分享链接</Button>
        </RowActions>
        {created && (
          <Kv rows={[
            ["分享链接", s(created.url)],
            ["模式 / 到期", `${s(created.mode)} · ${fmtTime(created.expiresAt)}`],
            ["密码", created.hasPassword === true ? "已设密码" : "无密码"],
          ]} />
        )}
      </div>
      <strong>我的分享链接（{shares.length}）</strong>
      {sharesQ.loading ? <Spinner /> : shares.length === 0 ? <EmptyState title="暂无分享链接" /> : shares.map((share) => (
        <div key={s(share.id)} className="deep-item deep-grid">
          <Kv rows={[
            ["文件", s(share.fileName) || s(share.fileId)],
            ["链接", s(share.url)],
            ["模式 / 已打开", `${s(share.mode)} · ${s(share.viewCount)} 次${Number(share.maxViews || 0) > 0 ? ` / 上限 ${s(share.maxViews)}` : ""}`],
            ["到期 / 状态", `${fmtTime(share.expiresAt)} · ${share.revokedAt ? `已撤销 ${fmtTime(share.revokedAt)}` : "有效"}`],
          ]} />
          {!share.revokedAt && (
            <RowActions>
              <SmallButton danger disabled={!!busy} onClick={() => void act(`revoke-${s(share.id)}`, async () => {
                if (!await confirmDialog("撤销这个分享链接吗？撤销后链接立即失效。", { danger: true })) return "已取消。";
                await apiClient(`/api/share-links/${encodeURIComponent(s(share.id))}`, { method: "DELETE" });
                return "分享链接已撤销。";
              })}>撤销链接</SmallButton>
            </RowActions>
          )}
        </div>
      ))}
    </div>
  );
}

function AuditTab() {
  const auditQ = useLoader(() => apiClient<AnyObj>("/api/files/audit"), [], false);
  const ledgerQ = useLoader(() => apiClient<AnyObj>("/api/files/ledger"), [], false);
  const dashboardQ = useLoader(() => apiClient<AnyObj>("/api/storage/dashboard"), [], false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [autoPurge, setAutoPurge] = useState(false);
  const [autoPurgeTouched, setAutoPurgeTouched] = useState(false);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error} />
      <RowActions>
        <SmallButton disabled={!!busy} onClick={() => void auditQ.reload()}>加载访问审计（管理员）</SmallButton>
        <SmallButton disabled={!!busy} onClick={() => void ledgerQ.reload()}>加载文件台账</SmallButton>
        <SmallButton disabled={!!busy} onClick={() => void dashboardQ.reload()}>加载存储总览</SmallButton>
        <SmallButton disabled={!!busy} onClick={() => void act("verify", async () => {
          const r = await apiClient<AnyObj>("/api/storage/verify", {
            method: "POST", body: JSON.stringify({ limit: 50 }),
          });
          return `完整性巡检完成（本批 50 个）：${JSON.stringify(r).slice(0, 300)}`;
        })}>存储完整性巡检（管理员）</SmallButton>
      </RowActions>
      {auditQ.error && <Notice error={`访问审计：${auditQ.error}`} />}
      {auditQ.data && <JsonView title="文件访问审计（原文）" data={auditQ.data} />}
      {ledgerQ.error && <Notice error={`文件台账：${ledgerQ.error}`} />}
      {ledgerQ.data && <JsonView title="文件台账（原文，含孤儿/引用情况）" data={ledgerQ.data} />}
      {dashboardQ.error && <Notice error={`存储总览：${dashboardQ.error}`} />}
      {dashboardQ.data && <JsonView title="存储总览（原文）" data={dashboardQ.data} />}
      <div className="deep-item deep-grid">
        <strong>存储设置（平台超级管理员）</strong>
        <label className="deep-check">
          <input type="checkbox" checked={autoPurge} onChange={(e) => { setAutoPurge(e.target.checked); setAutoPurgeTouched(true); }} />
          自动清理回收站过期文件
        </label>
        <RowActions>
          <SmallButton disabled={!!busy || !autoPurgeTouched} onClick={() => void act("storage-settings", async () => {
            if (!await confirmDialog(`确定${autoPurge ? "开启" : "关闭"}回收站自动清理吗？`)) return "已取消。";
            await apiClient("/api/storage/settings", {
              method: "POST", body: JSON.stringify({ autoPurgeEnabled: autoPurge }),
            });
            setAutoPurgeTouched(false);
            return "存储设置已保存。";
          })}>保存存储设置</SmallButton>
        </RowActions>
        <p className="deep-notice">存储根目录不在页面里改（改错会让全部文件找不到），需要时走服务器运维流程。</p>
      </div>
    </div>
  );
}

const CATEGORIES: Array<[string, string]> = [
  ["contract", "合同"], ["quotation", "报价单"], ["product", "产品资料"], ["customer", "客户文件"],
  ["invoice", "发票"], ["shipping", "物流单据"], ["certificate", "证书资质"], ["other", "其他"],
];

function CategoryTab() {
  const categoriesQ = useLoader(() => apiClient<AnyObj>("/api/file-center/categories"), []);
  const filesQ = useFiles();
  const categories = asArr(categoriesQ.data?.categories);
  const files = asArr(filesQ.data?.items);
  const [form, setForm] = useState<Record<string, string>>({ category: "other", linkType: "customer" });
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [links, setLinks] = useState<{ fileId: string; rows: AnyObj[] } | null>(null);
  const [entityFiles, setEntityFiles] = useState<AnyObj[] | null>(null);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await categoriesQ.reload(); invalidateQueries("file-center-stats"); invalidateQueries("files-list-"); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || categoriesQ.error} />
      <strong>文件分类（{categories.length} 个）</strong>
      {categoriesQ.loading && categories.length === 0 ? <Spinner /> : categories.length === 0 ? <p className="deep-notice">暂无自定义分类，在下方新增。</p> :
        categories.map((c) => (
          <RowActions key={s(c.id)}>
            <span>{s(c.name)} · {CATEGORIES.find(([v]) => v === s(c.category))?.[1] || s(c.category)} · {s(c.fileCount)} 个文件</span>
            <SmallButton danger disabled={!!busy} onClick={() => void act(`del-cat-${s(c.id)}`, async () => {
              if (!await confirmDialog(`删除分类「${s(c.name)}」吗？`, { danger: true })) return "已取消。";
              await apiClient(`/api/file-center/categories/${encodeURIComponent(s(c.id))}`, { method: "DELETE" });
              return "分类已删除。";
            })}>删除</SmallButton>
          </RowActions>
        ))}
      <div className="deep-cols">
        <Field label="分类名称 *"><Input value={form.name || ""} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="归属大类">
          <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
            {CATEGORIES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </Select>
        </Field>
        <Field label="说明"><Input value={form.description || ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
      </div>
      <RowActions>
        <Button variant="subtle" className="deep-btn" disabled={!!busy} onClick={() => void act("create-cat", async () => {
          if (!form.name?.trim()) throw new Error("请填写分类名称。");
          await apiClient("/api/file-center/categories", {
            method: "POST",
            body: JSON.stringify({ name: form.name.trim(), category: form.category, description: form.description || "" }),
          });
          setForm({ ...form, name: "", description: "" });
          return "分类已新增。";
        })}>新增分类</Button>
      </RowActions>
      <div className="deep-item deep-grid">
        <strong>文件关联到客户/线索/商机/订单</strong>
        <div className="deep-cols">
          <Field label="文件">
            <Select value={form.fileId || s(files[0]?.id)} onChange={(e) => setForm({ ...form, fileId: e.target.value })}>
              {files.map((f) => <option key={s(f.id)} value={s(f.id)}>{s(f.name)}</option>)}
            </Select>
          </Field>
          <Field label="关联类型">
            <Select value={form.linkType} onChange={(e) => setForm({ ...form, linkType: e.target.value })}>
              <option value="customer">客户</option><option value="lead">线索</option>
              <option value="deal">商机</option><option value="order">订单</option>
            </Select>
          </Field>
          <Field label="关联对象 ID *"><Input value={form.linkId || ""} onChange={(e) => setForm({ ...form, linkId: e.target.value })} /></Field>
          <Field label="关联对象名称"><Input value={form.linkName || ""} onChange={(e) => setForm({ ...form, linkName: e.target.value })} /></Field>
        </div>
        <RowActions>
          <SmallButton disabled={!!busy} onClick={() => void act("link", async () => {
            const fileId = form.fileId || s(files[0]?.id);
            if (!fileId || !form.linkId?.trim()) throw new Error("请选择文件并填写关联对象 ID。");
            await apiClient(`/api/file-center/files/${encodeURIComponent(fileId)}/links`, {
              method: "POST",
              body: JSON.stringify({ linkType: form.linkType, linkId: form.linkId.trim(), linkName: form.linkName || "" }),
            });
            return "关联已建立。";
          })}>建立关联</SmallButton>
          <SmallButton disabled={!!busy} onClick={() => void act("links", async () => {
            const fileId = form.fileId || s(files[0]?.id);
            const r = await apiClient<AnyObj>(`/api/file-center/files/${encodeURIComponent(fileId)}/links`);
            setLinks({ fileId, rows: asArr(r.links) });
            return "关联列表已加载。";
          })}>看该文件关联</SmallButton>
          <SmallButton disabled={!!busy} onClick={() => void act("entity", async () => {
            if (!form.linkId?.trim()) throw new Error("请填写关联对象 ID。");
            const r = await apiClient<AnyObj>(`/api/file-center/entities/${form.linkType}/${encodeURIComponent(form.linkId.trim())}/files`);
            setEntityFiles(asArr(r.files));
            return "该对象的关联文件已加载。";
          })}>按对象查文件</SmallButton>
        </RowActions>
        {links && (links.rows.length === 0 ? <p className="deep-notice">该文件暂无关联。</p> : links.rows.map((l) => (
          <RowActions key={s(l.id)}>
            <span>{s(l.linkType)} · {s(l.linkName) || s(l.linkId)}</span>
            <SmallButton danger disabled={!!busy} onClick={() => void act(`unlink-${s(l.id)}`, async () => {
              await apiClient(`/api/file-center/files/${encodeURIComponent(links.fileId)}/links/${encodeURIComponent(s(l.id))}`, { method: "DELETE" });
              setLinks(null);
              return "关联已取消。";
            })}>取消关联</SmallButton>
          </RowActions>
        )))}
        {entityFiles && <JsonView title="该对象的关联文件（原文）" data={entityFiles} />}
      </div>
    </div>
  );
}
