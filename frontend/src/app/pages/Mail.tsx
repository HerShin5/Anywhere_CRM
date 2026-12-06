/**
 * 邮件中心：模板列表 + 渲染预览。打开/点击追踪数据在后端统计接口里。
 */
import { useState } from "react";
import { api } from "../api";
import type { MailTemplate } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Modal, Spinner, Table } from "../components/ui";

const CATEGORY_LABEL: Record<string, string> = {
  development: "开发信",
  follow_up: "跟进",
  quotation: "报价",
  general: "通用",
};

export function Mail() {
  const q = useQuery("mail-templates", () => api.mailTemplates.list());
  const [preview, setPreview] = useState<MailTemplate | null>(null);
  const templates = q.data?.templates ?? [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>邮件中心</h1>
          <p>{q.data ? `${templates.length} 个模板` : "加载中"} · 模板变量用 {"{{公司}}"} 这种写法，发送时自动替换</p>
        </div>
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : templates.length === 0 ? (
          <EmptyState title="没有邮件模板" hint="在旧版界面创建模板，或等后端模板迁移完成。" />
        ) : (
          <Table<MailTemplate>
            columns={[
              { key: "name", label: "模板名", render: (r) => <span className="cell-primary">{r.name}</span> },
              { key: "category", label: "分类", render: (r) => <Badge tone="muted">{CATEGORY_LABEL[r.category] || r.category}</Badge> },
              { key: "language", label: "语言" },
              { key: "subject", label: "主题" },
              { key: "usageCount", label: "使用次数", render: (r) => <span className="num">{r.usageCount}</span> },
              {
                key: "actions",
                label: "",
                render: (r) => (
                  <Button variant="subtle" onClick={(e) => { e.stopPropagation(); setPreview(r); }}>
                    预览
                  </Button>
                ),
              },
            ]}
            rows={templates}
            onRowClick={(r) => setPreview(r)}
          />
        )}
      </Card>

      {preview && (
        <Modal title={preview.name} onClose={() => setPreview(null)}>
          <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 8px" }}>
            {CATEGORY_LABEL[preview.category] || preview.category} · {preview.language} · 已用 {preview.usageCount} 次
          </p>
          <p style={{ fontWeight: 600, color: "var(--ink)", margin: "0 0 12px" }}>{preview.subject}</p>
          <div style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: "22px", color: "var(--text)" }}>{preview.body}</div>
        </Modal>
      )}
    </div>
  );
}
