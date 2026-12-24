/**
 * 设置：账号信息（可编辑）+ 修改密码 + MCP/REST API 密钥说明 + 团队信息。
 * - 我的账号：姓名可改；用户名一旦注册即锁定，只能在未设置时首次设置。
 * - 修改密码：需验证当前密码，改完要重新登录。
 * MCP 密钥的创建/吊销在集成中心页（IntegrationCenter），本页只做说明。
 */
import { useState } from "react";
import { useAuth } from "../store";
import { apiClient } from "../api";
import { Badge, Button, Card, EmptyState, Input, Spinner } from "../components/ui";
import { MfaDeep } from "./deep/MfaDeep";
import { SystemDeep } from "./deep/SystemDeep";
import { AccordionGroup, AccordionSection } from "../components/Accordion";

// 第 5 集：设置行样式走 app.css 的 .setting-row（名称左、控件右，行间细线），
// 不再用内联 inputRow/labelStyle；校验提示是整行通栏 <p>，不在半列里。
const hintStyle: React.CSSProperties = { fontSize: 13, color: "var(--muted)", marginTop: 4, lineHeight: "18px" };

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
    <div className="page-grid settings-page">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>账号、团队与接入方式</p>
        </div>
      </div>

      <AccordionGroup label="设置分区">
      <AccordionSection title="我的账号" summary={user ? `${user.name} · ${{ super_admin: "超级管理员", admin: "管理员", manager: "销售主管", sales: "销售", finance: "财务" }[user.role] || user.role} · ${user.email}` : "加载中…"} defaultOpen>
        {user && !editing && (
          <div style={{ display: "flex", justifyContent: "flex-start", marginBottom: 8 }}>
            <Button variant="subtle" onClick={openEdit}>编辑账号</Button>
          </div>
        )}
        {loading ? (
          <Spinner />
        ) : !user ? (
          <EmptyState title="未登录" hint="登录状态已失效，请重新登录后再回到这里。" />
        ) : editing ? (
          <div>
            <div className="setting-row">
              <span className="setting-row-label">姓名</span>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="真实姓名，例如：张三"
              />
            </div>
            <div className="setting-row">
              <span className="setting-row-label">用户名</span>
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
              <p style={{ fontSize: 13, color: profileMsg.ok ? "var(--green)" : "var(--rose)", margin: "8px 0" }}>
                {profileMsg.text}
              </p>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <Button variant="ghost" onClick={() => { setEditing(false); setProfileMsg(null); }}>
                取消
              </Button>
              <Button onClick={saveProfile} disabled={saving || (form.name.trim() === user.name && (Boolean(user.username) || !form.username.trim()))}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            {/* 第 5 集：只读视图和编辑态用同一套行（96px 标签列 + 细线分隔），左右对齐 */}
            <div className="setting-row">
              <span className="setting-row-label">姓名</span>
              <span style={{ fontSize: 14, color: "var(--ink)" }}>{user.name}</span>
            </div>
            <div className="setting-row">
              <span className="setting-row-label">用户名</span>
              <span style={{ fontSize: 14, color: "var(--ink)" }}>{user.username || "未设置（点右上角编辑设置）"}</span>
            </div>
            <div className="setting-row">
              <span className="setting-row-label">邮箱</span>
              <span style={{ fontSize: 14, color: "var(--ink)" }}>{user.email}</span>
            </div>
            <div className="setting-row">
              <span className="setting-row-label">角色</span>
              <span>
                <Badge tone="muted">{{ super_admin: "超级管理员", admin: "管理员", manager: "销售主管", sales: "销售", finance: "财务" }[user.role] || user.role}</Badge>
              </span>
            </div>
            <div className="setting-row">
              <span className="setting-row-label">团队</span>
              <span style={{ fontSize: 14, color: "var(--ink)" }}>{user.teamId === "all" ? "全部团队（平台）" : "本团队"}</span>
            </div>
            {profileMsg && (
              <p style={{ fontSize: 13, color: profileMsg.ok ? "var(--green)" : "var(--rose)", margin: "8px 0 0" }}>
                {profileMsg.text}
              </p>
            )}
          </div>
        )}
      </AccordionSection>

      <AccordionSection title="修改密码" summary="需验证当前密码，改完要重新登录">
        <div className="setting-row">
          <span className="setting-row-label">当前密码</span>
          <Input
            type="password"
            value={pwd.currentPassword}
            onChange={(e) => setPwd({ ...pwd, currentPassword: e.target.value })}
            placeholder="请输入当前密码"
            autoComplete="off"
          />
        </div>
        <div className="setting-row">
          <span className="setting-row-label">新密码</span>
          <Input
            type="password"
            value={pwd.newPassword}
            onChange={(e) => setPwd({ ...pwd, newPassword: e.target.value })}
            placeholder="至少 8 位"
            autoComplete="new-password"
          />
        </div>
        <div className="setting-row">
          <span className="setting-row-label">确认新密码</span>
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
          <p style={{ fontSize: 13, color: pwdMsg.ok ? "var(--green)" : "var(--rose)", margin: "8px 0" }}>
            {pwdMsg.text}
          </p>
        )}
        <div style={{ marginTop: 12 }}>
          <Button onClick={changePassword} disabled={pwdSaving || !pwd.currentPassword || !pwd.newPassword || !pwd.confirmPassword}>
            {pwdSaving ? "修改中…" : "修改密码"}
          </Button>
        </div>
      </AccordionSection>

      <AccordionSection title="两步验证（MFA）" summary="登录时除密码外再验一次验证器验证码" hideCardHead>
        <MfaDeep />
      </AccordionSection>
      <AccordionSection title="站内通知" summary="公告、提醒和站内信收件箱" hideCardHead>
        <SystemDeep section="inbox" />
      </AccordionSection>
      {user?.role === "super_admin" && (
      <AccordionSection title="系统设置" summary="单据审批开关 · OCR 服务 · 公司资料" hideCardHead>
        <SystemDeep section="settings" />
      </AccordionSection>
      )}

      {/* API 接入（MCP / REST）：只给 super_admin 看。密钥等同于创建者本人，
          普通成员看到 curl 示例和密钥说明没有意义，还容易误用/泄露。 */}
      {user?.role === "super_admin" && (
      <AccordionSection title="API 接入（MCP / REST）" summary="仅超级管理员可见，含密钥用法">
        <details>
          <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--muted)" }}>展开接入说明（仅超级管理员可见，含密钥用法）</summary>
        <p style={{ margin: "8px 0", fontSize: 14, color: "var(--text)" }}>
          同一枚密钥（gj_mcp_ 开头）两种用法：Claude Code / Codex 走 MCP；
          n8n 等外部系统直接调 REST API 读写业务数据，不用网页登录。
        </p>
        <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--muted)", lineHeight: "18px" }}>
          REST 用法（n8n HTTP 节点）：Authorization: Bearer 密钥，或 X-API-Key: 密钥。
          读（GET）要 crm:read 权限，写（POST/PUT/DELETE）要 crm:write 权限；
          可调客户 / 线索 / 商机 / 报表等业务接口。密钥等同于创建者本人，
          权限是多少就是多少；登录、改密、密钥管理、成员管理、发邮件 / 发 WhatsApp
          不接受密钥，必须网页登录。每密钥每分钟 300 次。
        </p>
        <pre style={{ margin: 0, fontSize: 13, color: "var(--text)", background: "var(--surface-muted)", padding: 10, borderRadius: 6, overflowX: "auto" }}>
{`# 查客户（n8n 示例）
curl https://你的CRM域名/api/customers \\
  -H "Authorization: Bearer gj_mcp_你的密钥"
# 新建线索
curl -X POST https://你的CRM域名/api/leads \\
  -H "Authorization: Bearer gj_mcp_你的密钥" \\
  -H "Content-Type: application/json" -d '{"name":"张三"}'`}
        </pre>
        <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--muted)" }}>
          密钥明文只在创建时显示一次；发邮件每天每密钥上限 50 封。
          创建与吊销请去「集成中心」页的密钥管理（或用 CLI：cli/crm.mjs）；旧版界面已退役，没有那个入口了。
        </p>
        </details>
      </AccordionSection>
      )}
      </AccordionGroup>
    </div>
  );
}
