/**
 * 登录页：Service CRM
 * 左右分栏：左品牌区，右登录表单（仿 CareerCompass 布局，二开自研）
 */
import { useState } from "react";
import { apiClient } from "../api";
import { useAuth } from "../store";
import { navigate } from "../router";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { refresh } = useAuth();

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await apiClient("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      await refresh();
      navigate("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: "100vh", display: "grid", gridTemplateColumns: "1fr 1fr" }}>
      {/* 左侧品牌区 */}
      <div style={{ background: "linear-gradient(135deg, #1e1b4b 0%, #4c1d95 50%, #7c3aed 100%)", color: "#fff", padding: 48, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 36, height: 36, borderRadius: 8, background: "#fff", color: "#7c3aed", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: 18 }}>S</div>
          <div style={{ fontSize: 18, fontWeight: 700 }}>Service CRM</div>
        </div>
        <div>
          <h1 style={{ fontSize: 48, fontWeight: 800, lineHeight: 1.1, margin: "0 0 16px" }}>Service CRM</h1>
          <p style={{ fontSize: 18, opacity: 0.85, margin: 0 }}>AI 驱动的客户增长，从这里开始。</p>
          <div style={{ marginTop: 48, display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#f97316" }} />
              <span style={{ fontSize: 14 }}>自动获客 <span style={{ opacity: 0.6 }}>Lead flow</span></span>
            </div>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#22c55e" }} />
              <span style={{ fontSize: 14 }}>客户管理 <span style={{ opacity: 0.6 }}>Relationship memory</span></span>
            </div>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#3b82f6" }} />
              <span style={{ fontSize: 14 }}>AI 管家 <span style={{ opacity: 0.6 }}>Always working</span></span>
            </div>
          </div>
        </div>
        <div style={{ fontSize: 13, opacity: 0.6 }}>Service CRM · 外贸获客 CRM</div>
      </div>

      {/* 右侧登录表单 */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 32, background: "#fff" }}>
        <form onSubmit={onSubmit} style={{ width: "100%", maxWidth: 420 }}>
          <h2 style={{ fontSize: 28, fontWeight: 700, margin: "0 0 8px" }}>Welcome back.</h2>
          <p style={{ fontSize: 14, color: "#78716c", margin: "0 0 32px" }}>登录 Service CRM，继续推进你的客户增长。</p>

          <div style={{ marginBottom: 20 }}>
            <label style={{ display: "block", fontSize: 13, fontWeight: 500, marginBottom: 6 }}>账号</label>
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="text" placeholder="hershin5" required
              style={{ width: "100%", height: 48, border: "1px solid #d6d3d1", borderRadius: 8, padding: "0 14px", fontSize: 15, boxSizing: "border-box" }} />
          </div>

          <div style={{ marginBottom: 20 }}>
            <label style={{ display: "block", fontSize: 13, fontWeight: 500, marginBottom: 6 }}>密码</label>
            <div style={{ position: "relative" }}>
              <input value={password} onChange={(e) => setPassword(e.target.value)} type={showPassword ? "text" : "password"} placeholder="••••••••" required
                style={{ width: "100%", height: 48, border: "1px solid #d6d3d1", borderRadius: 8, padding: "0 44px 0 14px", fontSize: 15, boxSizing: "border-box" }} />
              <button type="button" onClick={() => setShowPassword(!showPassword)}
                style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", background: "none", border: 0, cursor: "pointer", fontSize: 16, color: "#78716c" }}>
                {showPassword ? "🙈" : "👁"}
              </button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              记住我 30 天
            </label>
            <span style={{ fontSize: 13, color: "#7c3aed", cursor: "pointer" }}>忘记密码？</span>
          </div>

          {error && <div style={{ color: "#dc2626", fontSize: 13, background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: "10px 12px", marginBottom: 16 }}>{error}</div>}

          <button type="submit" disabled={busy}
            style={{ width: "100%", height: 48, background: "#7c3aed", color: "#fff", border: 0, borderRadius: 8, fontSize: 16, fontWeight: 600, cursor: busy ? "wait" : "pointer" }}>
            {busy ? "登录中…" : "登录"}
          </button>
        </form>
      </div>
    </div>
  );
}
