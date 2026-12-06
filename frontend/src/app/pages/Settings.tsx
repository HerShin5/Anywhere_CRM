/**
 * 设置：账号信息 + MCP 密钥说明 + 团队信息。
 * MCP 密钥管理走后端 API；本页先做只读展示，创建/吊销走 API 或旧版界面。
 */
import { useAuth } from "../store";
import { Badge, Card, EmptyState, Spinner } from "../components/ui";

export function Settings() {
  const { user, loading } = useAuth();

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>账号、团队与接入方式</p>
        </div>
      </div>

      <Card title="我的账号">
        {loading ? (
          <Spinner />
        ) : !user ? (
          <EmptyState title="未登录" hint="请先在旧版界面登录，再回到这里。" />
        ) : (
          <dl className="kv">
            <dt>姓名</dt>
            <dd>{user.name}</dd>
            <dt>邮箱</dt>
            <dd>{user.email}</dd>
            <dt>角色</dt>
            <dd>
              <Badge tone="brand">{user.role}</Badge>
            </dd>
            <dt>团队</dt>
            <dd>{user.teamId}</dd>
          </dl>
        )}
      </Card>

      <Card title="MCP 接入">
        <p style={{ margin: "0 0 8px", fontSize: 14, color: "var(--text)" }}>
          Claude Code / Codex 可以通过 MCP 直接操作 CRM：查客户、建线索、发邮件。
        </p>
        <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
          密钥以 gj_mcp_ 开头，明文只在创建时显示一次；发邮件每天每密钥上限 50 封。
          创建与吊销请用 CLI（cli/crm.mjs）或旧版界面的密钥管理。
        </p>
      </Card>

      <Card title="关于新版前端">
        <p style={{ margin: 0, fontSize: 12, color: "var(--muted)", lineHeight: "18px" }}>
          新版前端（app.html）与旧版并行运行：旧版界面不受影响。设计参考 Twenty 的视图模式、
          Refine 的 dataProvider 架构、Apple HIG 与 Linear 的视觉语言；品牌色沿用旧版 #be123c。
          发现界面问题请在 AGENTS.md 留言，或直接回旧版继续工作。
        </p>
      </Card>
    </div>
  );
}
