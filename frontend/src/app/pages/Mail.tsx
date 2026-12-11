/**
 * 邮件中心：模板列表 + 渲染预览 + 新建/编辑/删除。
 * 打开/点击追踪数据在后端统计接口里。
 * 后端：GET/POST /api/mail-templates、PUT/DELETE /api/mail-templates/:id
 * （注册在 backend/src/routes/mail.ts）。
 */
import { useState } from "react";
import { api, apiClient } from "../api";
import type { MailTemplate } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { DeepTabs } from "./deep/DeepShared";
import { NotEnabledNotice } from "../components/StatusNotice";
import { statusLabel } from "../labels";
import { MailDeep, type MailTabKey } from "./deep/MailDeep";

const CATEGORY_LABEL: Record<string, string> = {
  development: "开发信",
  follow_up: "跟进",
  quotation: "报价",
  general: "通用",
};

const LANGUAGE_LABEL: Record<string, string> = {
  EN: "英文",
  ZH: "中文",
  ES: "西班牙语",
  RU: "俄语",
  AR: "阿拉伯语",
};

interface FormState {
  name: string;
  category: MailTemplate["category"];
  language: string;
  subject: string;
  body: string;
}

const EMPTY_FORM: FormState = {
  name: "",
  category: "general",
  language: "EN",
  subject: "",
  body: "",
};

export function Mail() {
  const toast = useToast();
  const q = useQuery("mail-templates", () => api.mailTemplates.list());
  const [preview, setPreview] = useState<MailTemplate | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<MailTemplate | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const templates = q.data?.templates ?? [];
  const accountsQ = useQuery("mail-accounts-status", () =>
    apiClient<{ accounts?: unknown[] }>("/api/mail-center/accounts"),
  );
  const mailBound = (accountsQ.data?.accounts ?? []).length > 0;
  const [tab, setTab] = useState<MailTabKey | "templates">("inbox");

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (t: MailTemplate) => {
    setForm({
      name: t.name,
      category: t.category,
      language: t.language,
      subject: t.subject,
      body: t.body,
    });
    setSaveError(null);
    setEditing(t);
  };

  const save = async () => {
    if (!form.name.trim()) {
      setSaveError("模板名必填。");
      return;
    }
    if (!form.subject.trim()) {
      setSaveError("主题必填。");
      return;
    }
    if (!form.body.trim()) {
      setSaveError("正文必填。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        name: form.name.trim(),
        category: form.category,
        language: form.language,
        subject: form.subject.trim(),
        body: form.body,
      };
      if (showCreate) {
        await api.mailTemplates.create(payload);
      } else if (editing) {
        await apiClient(`/api/mail-templates/${encodeURIComponent(editing.id)}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
      }
      invalidateQueries("mail-templates");
      await q.refetch();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (t: MailTemplate) => {
    if (!await confirmDialog(`确定删除模板「${t.name}」吗？删除后不可恢复。`, { danger: true })) return;
    try {
      await apiClient(`/api/mail-templates/${encodeURIComponent(t.id)}`, { method: "DELETE" });
      invalidateQueries("mail-templates");
      await q.refetch();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>邮件中心</h1>
          <p>收件同步、写信与 AI、开发信、回流追踪、账号签名与模板都在这里</p>
        </div>
        {tab === "templates" ? (
          <div style={{ display: "flex", gap: 8 }}>
            <Button
              variant="subtle"
              onClick={() => {
                invalidateQueries("mail-templates");
                q.refetch();
              }}
            >
              刷新
            </Button>
            <Button magnetic onClick={openCreate}>新建模板</Button>
          </div>
        ) : null}
      </div>

      {accountsQ.data && !mailBound && (
        <NotEnabledNotice title="邮箱未绑定，收件/发信未开通。" badge="未配置">
          先到「账号与签名」绑定发件邮箱（需要邮箱授权码），收件箱同步和写信才能用；
          邮件模板可以先写，不受影响。没绑之前不会假装同步成功。
        </NotEnabledNotice>
      )}
      {accountsQ.error && (
        <NotEnabledNotice title="邮件服务未开通或不可用。">
          邮箱账号读不到，收件/发信暂时不能用；模板仍可编辑。服务恢复后刷新本页即可。
        </NotEnabledNotice>
      )}

      <DeepTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "inbox", label: "收件箱与旅程" },
          { key: "compose", label: "写信与 AI" },
          { key: "dev", label: "开发信与自动方案" },
          { key: "tracking", label: "回流追踪" },
          { key: "accounts", label: "账号与签名" },
          { key: "templates", label: "邮件模板" },
        ]}
      />

      <p className="tab-guide">
        {tab === "inbox" && "日常收发：同步进来的邮件与客户旅程。还没绑定邮箱时这里是空的——先去「账号与签名」绑定发件邮箱（SMTP+IMAP 授权码）。"}
        {tab === "compose" && "日常收发：写新邮件、AI 辅助润色。未绑定发件邮箱时只能写草稿，发送前请先到「账号与签名」绑定。"}
        {tab === "dev" && "获客发送：批量开发信与自动跟进方案。未绑定邮箱/未配发送通道时后端会明确报错，不会假装发出。"}
        {tab === "tracking" && "效果回流：开发信打开/点击/回复追踪。没有发送记录时这里为空，先发一封带追踪的开发信。"}
        {tab === "accounts" && "设置：绑定发件邮箱（SMTP+IMAP 授权码）、签名与同步。其他标签为空，多半是这里还没绑邮箱。"}
        {tab === "templates" && "设置：可复用的邮件模板，写信与开发信时直接套用。"}
      </p>

      {tab !== "templates" ? <MailDeep tab={tab} /> : null}

      {tab === "templates" ? (
      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : templates.length === 0 ? (
          <EmptyState compact title="没有邮件模板" hint="点右上角「新建模板」，先写一封开发信试试。" />
        ) : (
          <Table<MailTemplate>
            columns={[
              { key: "name", label: "模板名", render: (r) => <span className="cell-primary">{r.name}</span> },
              { key: "category", label: "分类", render: (r) => <Badge tone="muted">{CATEGORY_LABEL[r.category] || statusLabel(r.category, "其他分类")}</Badge> },
              { key: "language", label: "语言", render: (r) => LANGUAGE_LABEL[r.language] || "其他语言" },
              { key: "subject", label: "主题" },
              { key: "usageCount", label: "使用次数", render: (r) => <span className="num">{r.usageCount}</span> },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" onClick={(e) => { e.stopPropagation(); setPreview(r); }}>
                      预览
                    </button>
                    <button className="btn btn-ghost" onClick={(e) => { e.stopPropagation(); openEdit(r); }}>
                      编辑
                    </button>
                    <button className="btn btn-ghost" onClick={(e) => { e.stopPropagation(); remove(r); }}>
                      删除
                    </button>
                  </span>
                ),
              },
            ]}
            rows={templates}
            onRowClick={(r) => setPreview(r)}
          />
        )}
      </Card>
      ) : null}

      {preview && (
        <Modal title={preview.name} onClose={() => setPreview(null)}>
          <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 8px" }}>
            {CATEGORY_LABEL[preview.category] || preview.category} · {preview.language} · 已用 {preview.usageCount} 次
          </p>
          <p style={{ fontWeight: 600, color: "var(--ink)", margin: "0 0 12px" }}>{preview.subject}</p>
          <div style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: "22px", color: "var(--text)" }}>{preview.body}</div>
        </Modal>
      )}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建邮件模板" : `编辑模板：${editing?.name}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              模板名 *
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：开发信-越野配件-英文" />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                分类
                <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as FormState["category"] })}>
                  <option value="development">开发信</option>
                  <option value="follow_up">跟进</option>
                  <option value="quotation">报价</option>
                  <option value="general">通用</option>
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                语言
                <Select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
                  <option value="EN">英文</option>
                  <option value="ZH">中文</option>
                  <option value="ES">西班牙语</option>
                  <option value="RU">俄语</option>
                  <option value="AR">阿拉伯语</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              主题 *
              <Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="例如：{{公司}} - 越野改装配件合作邀请" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              正文 *
              <textarea className="input" rows={10} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder={"正文支持 {{公司}} {{联系人}} {{国家}} {{电话}} {{邮箱}} 这类变量，发送时自动替换。"} />
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
