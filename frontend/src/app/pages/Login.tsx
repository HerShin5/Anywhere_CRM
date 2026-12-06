/**
 * 登录页：Service CRM
 */
import { useState } from "react";
import { apiClient } from "../api";
import { useAuth } from "../store";
import { navigate } from "../router";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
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
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#f5f5f4" }}>
      <form onSubmit={onSubmit} style={{ width: 360, background: "#fff", border: "1px solid #e7e5e4", borderRadius: 12, padding: 32 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 24 }}>
          <div style={{ width: 36, height: 36, borderRadius: 8, background: "#be123c", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>S</div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>Service CRM</div>
        </div>
        <div style={{ marginBottom: 16 }}>
          <label style={{ display: "block", fontSize: 13, marginBottom: 6 }}>邮箱</label>
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="text" placeholder="hershin5" required
            style={{ width: "100%", height: 38, border: "1px solid #d6d3d1", borderRadius: 6, padding: "0 10px", boxSizing: "border-box" }} />
        </div>
        <div style={{ marginBottom: 20 }}>
          <label style={{ display: "block", fontSize: 13, marginBottom: 6 }}>密码</label>
          <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required
            style={{ width: "100%", height: 38, border: "1px solid #d6d3d1", borderRadius: 6, padding: "0 10px", boxSizing: "border-box" }} />
        </div>
        {error && <div style={{ color: "#dc2626", fontSize: 13, marginBottom: 12 }}>{error}</div>}
        <button type="submit" disabled={busy}
          style={{ width: "100%", height: 40, background: "#be123c", color: "#fff", border: 0, borderRadius: 6, fontSize: 15, cursor: busy ? "wait" : "pointer" }}>
          {busy ? "登录中…" : "登录"}
        </button>
      </form>
    </div>
  );
}
