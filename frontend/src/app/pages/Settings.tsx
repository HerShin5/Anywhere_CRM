/**
 * 设置：账号信息（可编辑）+ 修改密码 + MCP/REST API 密钥说明 + 团队信息。
 * - 我的账号：姓名可改；用户名一旦注册即锁定，只能在未设置时首次设置。
 * - 修改密码：需验证当前密码，改完要重新登录。
 * MCP 密钥管理走后端 API；本页先做只读展示，创建/吊销走 API 或旧版界面。
 */
import { useState } from "react";
import { useAuth } from "../store";
import { apiClient } from "../api";
import { Badge, Button, Card, EmptyState, Input, Spinner } from "../components/ui";

const inputRow: React.CSSProperties = { display: "grid", gridTemplateColumns: "96px 1fr", alignItems: "center", gap: 12, marginBottom: 12 };
const labelStyle: React.CSSProperties = { fontSize: 13, color: "var(--muted)" };
const hintStyle: React.CSSProperties = { fontSize: 12, color: "var(--muted)", marginTop: 4, lineHeight: "18px" };

export function Settings() {
  const { user, loading, refresh } = useAuth();

  // ---- 我的账号（编辑） ----
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", username: "" });
  const [saving, setSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // ---- 修改密码 ----
  const [pwd, setPwd] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function openEdit() {
    if (!user) return;
    setForm({ name: user.name, username: user.username || "" });
    setProfileMsg(null);
    setEditing(true);
  }

  async function saveProfile() {
    if (!user) return;
    setSaving(true);
    setProfileMsg(null);
    try {
      const payload: { name?: string; username?: string } = {};
      if (form.name.trim() && form.name.trim() !== user.name) payload.name = form.name.trim();
      if (!user.username && form.username.trim()) payload.username = form.username.trim();
      if (Object.keys(payload).length === 0) {
        setProfileMsg({ ok: false, text: "没有需要保存的改动。" });
        return;
      }
      await apiClient<{ user: unknown }>("/api/profile", { method: "PATCH", body: JSON.stringify(payload) });
      await refresh();
      setEditing(false);
      setProfileMsg({ ok: true, text: "已保存。" });
    } catch (err) {
      setProfileMsg({ ok: false, text: err instanceof Error ? err.message : "保存失败，请重试。" });
    } finally {
      setSaving(false);
    }
  }

  async function changePassword() {
    setPwdSaving(true);
    setPwdMsg(null);
    try {
      if (!pwd.currentPassword || !pwd.newPassword || !pwd.confirmPassword) {
        setPwdMsg({ ok: false, text: "请把三项密码都填上。" });
        return;
      }
      if (pwd.newPassword !== pwd.confirmPassword) {
        setPwdMsg({ ok: false, text: "两次输入的新密码不一致。" });
        return;
      }
      await apiClient<{ requiresRelogin?: boolean; message?: string }>("/api/profile/password", {
        method: "PATCH",
        body: JSON.stringify(pwd),
      });
      setPwdMsg({ ok: true, text: "密码已修改，请重新登录。" });
      setPwd({ currentPassword: "", newPassword: "", confirmPassword: "" });
      setTimeout(() => {
        window.location.hash = "#/login";
        window.location.reload();
      }, 1200);
    } catch (err) {
      setPwdMsg({ ok: false, text: err instanceof Error ? err.message : "修改失败，请重试。" });
    } finally {
      setPwdSaving(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>账号、团队与接入方式</p>
        </div>
      </div>

      <Card
        title="我的账号"
        extra={
          user && !editing ? (
            <Button variant="ghost" onClick={openEdit}>
              编辑
            </Button>
          ) : undefined
        }
      >
        {loading ? (
          <Spinner />
        ) : !user ? (
          <EmptyState title="未登录" hint="请先在旧版界面登录，再回到这里。" />
        ) : editing ? (
          <div>
            <div style={inputRow}>
              <span style={labelStyle}>姓名</span>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="真实姓名，例如：张三"
              />
            </div>
            <div style={inputRow}>
              <span style={labelStyle}>用户名</span>
              <Input
                value={form.username}
                disabled={!!user.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="登录用的用户名，例如：zhangsan"
              />
            </div>
            <p style={hintStyle}>
              {user.username
                ? "用户名一旦注册即锁定，不可修改。"
                : "用户名设置后即锁定，不可再改；全系统唯一，别人注册不了相同的用户名。只能用字母、数字、. _ -，3-80 个字符。"}
            </p>
            {profileMsg && (
              <p style={{ fontSize: 13, color: profileMsg.ok ? "var(--success, #15803d)" : "var(--danger, #be123c)", margin: "8px 0" }}>
                {profileMsg.text}
              </p>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <Button variant="ghost" onClick={() => { setEditing(false); setProfileMsg(null); }}>
                取消
              </Button>
              <Button onClick={saveProfile} disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <dl className="kv">
              <dt>姓名</dt>
              <dd>{user.name}</dd>
              <dt>用户名</dt>
              <dd>{user.username || "未设置（点右上角编辑设置）"}</dd>
              <dt>邮箱</dt>
              <dd>{user.email}</dd>
              <dt>角色</dt>
              <dd>
                <Badge tone="brand">{user.role}</Badge>
              </dd>
              <dt>团队</dt>
              <dd>{user.teamId}</dd>
            </dl>
            {profileMsg && (
              <p style={{ fontSize: 13, color: profileMsg.ok ? "var(--success, #15803d)" : "var(--danger, #be123c)", margin: "8px 0 0" }}>
                {profileMsg.text}
              </p>
            )}
          </div>
        )}
      </Card>

      <Card title="修改密码">
        <div style={inputRow}>
          <span style={labelStyle}>当前密码</span>
          <Input
            type="password"
            value={pwd.currentPassword}
            onChange={(e) => setPwd({ ...pwd, currentPassword: e.target.value })}
            placeholder="请输入当前密码"
            autoComplete="current-password"
          />
        </div>
        <div style={inputRow}>
          <span style={labelStyle}>新密码</span>
          <Input
            type="password"
            value={pwd.newPassword}
            onChange={(e) => setPwd({ ...pwd, newPassword: e.target.value })}
            placeholder="至少 12 位，含大小写字母、数字和特殊字符"
            autoComplete="new-password"
          />
        </div>
        <div style={inputRow}>
          <span style={labelStyle}>确认新密码</span>
          <Input
            type="password"
            value={pwd.confirmPassword}
            onChange={(e) => setPwd({ ...pwd, confirmPassword: e.target.value })}
            placeholder="再输入一次新密码"
            autoComplete="new-password"
          />
        </div>
        <p style={hintStyle}>密码不显示明文；修改后需要重新登录。忘记密码请联系管理员在成员管理里重置。</p>
        {pwdMsg && (
          <p style={{ fontSize: 13, color: pwdMsg.ok ? "var(--success, #15803d)" : "var(--danger, #be123c)", margin: "8px 0" }}>
            {pwdMsg.text}
          </p>
        )}
        <div style={{ marginTop: 12 }}>
          <Button onClick={changePassword} disabled={pwdSaving}>
            {pwdSaving ? "修改中…" : "修改密码"}
          </Button>
        </div>
      </Card>

      <Card title="API 接入（MCP / REST）">
        <p style={{ margin: "0 0 8px", fontSize: 14, color: "var(--text)" }}>
          同一枚密钥（gj_mcp_ 开头）两种用法：Claude Code / Codex 走 MCP；
          n8n 等外部系统直接调 REST API 读写业务数据，不用网页登录。
        </p>
        <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--muted)", lineHeight: "18px" }}>
          REST 用法（n8n HTTP 节点）：Authorization: Bearer 密钥，或 X-API-Key: 密钥。
          读（GET）要 crm:read 权限，写（POST/PUT/DELETE）要 crm:write 权限；
          可调客户 / 线索 / 商机 / 报表等业务接口。密钥等同于创建者本人，
          权限是多少就是多少；登录、改密、密钥管理、成员管理、发邮件 / 发 WhatsApp
          不接受密钥，必须网页登录。每密钥每分钟 300 次。
        </p>
        <pre style={{ margin: 0, fontSize: 12, color: "var(--muted)", background: "var(--surface-muted)", padding: 10, borderRadius: 6, overflowX: "auto" }}>
{`# 查客户（n8n 示例）
curl http://38.76.191.196:4188/api/customers \\
  -H "Authorization: Bearer gj_mcp_你的密钥"
# 新建线索
curl -X POST http://38.76.191.196:4188/api/leads \\
  -H "Authorization: Bearer gj_mcp_你的密钥" \\
  -H "Content-Type: application/json" -d '{"name":"张三"}'`}
        </pre>
        <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--muted)" }}>
          密钥明文只在创建时显示一次；发邮件每天每密钥上限 50 封。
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
