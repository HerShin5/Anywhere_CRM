/**
 * MFA 两步验证自助管理（大修第2件 B批）：挂在「设置」页。
 * 状态 / 绑定（验当前密码 → 扫码 → 输验证码确认）/ 解绑（密码 + 验证码双确认）。
 * 恢复码只在绑定时显示一次给本人保存，不落本地存储、不进日志。
 * 账号没有 MFA 通道（非平台运维账号）时明确说明原因，不假装能绑。
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import { Badge, Button, Card, Input } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import { Field, Kv, Notice, RowActions, SmallButton, Unavailable, errMsg } from "./DeepShared";

// MFA 验证码 6 格输入（input-otp）：懒加载，进设置页打开绑定/解绑时才拉 chunk。
const MfaCodeInput = lazy(() => import("../../components/MfaCodeInput").then((m) => ({ default: m.MfaCodeInput })));

interface MfaStatus {
  available: boolean;
  required: boolean;
  configured: boolean;
  enforced: boolean;
  reason: string;
}

export function MfaDeep() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [password, setPassword] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [enrollment, setEnrollment] = useState<{ secret: string; qrCode: string; recoveryCodes: string[] } | null>(null);
  const [code, setCode] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [savedRecovery, setSavedRecovery] = useState(false);
  const [showSecret, setShowSecret] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setStatus(await apiClient<MfaStatus>("/api/auth/mfa/status"));
      setLoadError("");
    } catch (e) { setLoadError(errMsg(e, "MFA 状态加载失败，请重试")); }
    finally { setLoading(false); }
  }, []);
  const reloadRef = useRef(reload); reloadRef.current = reload;
  useEffect(() => { void reloadRef.current(); }, []);

  async function startBind() {
    setBusy("setup"); setError(""); setNotice("");
    try {
      const { setupToken: token } = await apiClient<{ setupToken: string }>("/api/auth/mfa/setup", {
        method: "POST", body: JSON.stringify({ password }),
      });
      const enr = await apiClient<{ secret: string; qrCode: string; recoveryCodes: string[] }>("/api/auth/mfa/enroll", {
        method: "POST", body: JSON.stringify({ setupToken: token }),
      });
      setSetupToken(token);
      setEnrollment(enr);
      setPassword("");
      setSavedRecovery(false);
      setNotice("用验证器 App（Google Authenticator / 1Password 等）扫码，然后输入 App 里的 6 位验证码完成绑定。");
    } catch (e) { setError(errMsg(e, "开始绑定失败")); }
    finally { setBusy(""); }
  }

  // 绑定/解绑成功后后端会作废所有旧登录（防旧令牌绕过第二步），
  // 这里明确引导回登录页，而不是让下一次请求莫名 401。
  async function backToLogin() {
    try { await apiClient("/api/auth/logout", { method: "POST" }); } catch { /* 忽略，直接回登录页 */ }
    window.location.hash = "#/login";
    window.location.reload();
  }

  async function confirmBind() {
    setBusy("confirm"); setError(""); setNotice("");
    try {
      await apiClient("/api/auth/mfa/confirm", {
        method: "POST", body: JSON.stringify({ setupToken, code: code.trim() }),
      });
      setEnrollment(null); setSetupToken(""); setCode("");
      setNotice("MFA 已启用。为安全起见旧登录已失效，正在回登录页，请重新登录（输完密码还要输验证码）。");
      await backToLogin();
    } catch (e) { setError(errMsg(e, "验证码确认失败")); }
    finally { setBusy(""); }
  }

  async function disable() {
    if (!await confirmDialog("解绑两步验证？解绑后只凭密码就能登录，账号保护会变弱。", { danger: true })) return;
    setBusy("disable"); setError(""); setNotice("");
    try {
      await apiClient("/api/auth/mfa/disable", {
        method: "POST",
        body: JSON.stringify({ password: disablePassword, code: disableCode.trim() }),
      });
      setDisablePassword(""); setDisableCode("");
      setNotice("MFA 已解绑。为安全起见旧登录已失效，正在回登录页，请重新登录。");
      await backToLogin();
    } catch (e) { setError(errMsg(e, "解绑失败")); }
    finally { setBusy(""); }
  }

  return (
    <Card title="两步验证（MFA）" sub="登录时除密码外再验一次验证器验证码">
      <div className="deep-grid">
        <Notice text={notice} error={error} />
        {loading && !status ? <p className="deep-muted" style={{ margin: 0 }}>正在查询两步验证状态…</p> : null}
        {loadError ? (
          <>
            <Unavailable title="MFA 状态不可用" hint={loadError} />
            <RowActions><SmallButton onClick={() => void reload()}>重试</SmallButton></RowActions>
          </>
        ) : null}
        {status && !status.available ? (
          <Unavailable title="当前账号不能绑定两步验证" hint={status.reason || "后端未提供 MFA 通道。"} />
        ) : null}
        {status?.available ? (
          <>
            <div className="deep-item-head">
              <strong>当前状态</strong>
              <Badge tone={status.configured ? "green" : "amber"} dot>
                {status.configured ? "已启用" : "未启用"}
              </Badge>
            </div>
            <Kv rows={[
              ["平台要求", status.required
                ? (status.enforced ? "该账号被要求启用，强制开关已开启（不能自助解绑）" : "该账号在要求名单内，但强制开关未开启（可自愿绑定，也可解绑）")
                : "未强制，可自愿绑定"],
              ["登录强制开关", status.enforced ? "已开启" : "未开启（但已绑定的账号登录仍会验第二步）"],
            ]} />

            {!status.configured && !enrollment ? (
              <div className="deep-grid">
                <Field label="当前密码（绑定前先验明本人）">
                  <Input type="password" autoComplete="current-password" value={password}
                    onChange={(e) => setPassword(e.target.value)} placeholder="请输入当前密码" />
                </Field>
                <RowActions>
                  <Button className="deep-btn" disabled={busy === "setup" || !password} onClick={() => void startBind()}>
                    开始绑定
                  </Button>
                </RowActions>
              </div>
            ) : null}

            {enrollment ? (
              <div className="deep-grid">
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
                  {enrollment.qrCode ? (
                    <img src={enrollment.qrCode} alt="MFA 绑定二维码" width={180} height={180}
                      style={{ border: "1px solid var(--line)", borderRadius: 10, background: "#fff" }} />
                  ) : null}
                  <div className="deep-grid" style={{ flex: 1, minWidth: 240 }}>
                    <Field label="扫不了码时手动输入密钥">
                      <span style={{ display: "flex", gap: 8 }}>
                        <Input readOnly type={showSecret ? "text" : "password"} value={enrollment.secret} autoComplete="off" />
                        <SmallButton onClick={() => setShowSecret((v) => !v)}>{showSecret ? "隐藏" : "显示"}</SmallButton>
                      </span>
                    </Field>
                    <Field label="恢复码（只显示这一次，抄下来放安全处；手机丢了靠它登录）">
                      <textarea className="input" rows={4} readOnly style={{ width: "100%" }}
                        value={(enrollment.recoveryCodes ?? []).join("\n")} />
                    </Field>
                    <label className="deep-check">
                      <input type="checkbox" checked={savedRecovery} onChange={(e) => setSavedRecovery(e.target.checked)} />
                      我已保存恢复码
                    </label>
                  </div>
                </div>
                <Field label="验证器里的 6 位验证码">
                  <Suspense fallback={<Input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="例如：123456" />}>
                    <MfaCodeInput value={code} onChange={setCode} />
                  </Suspense>
                </Field>
                <RowActions>
                  <Button className="deep-btn" disabled={busy === "confirm" || code.trim().length < 6 || !savedRecovery}
                    onClick={() => void confirmBind()}>确认绑定</Button>
                  <SmallButton onClick={() => { setEnrollment(null); setSetupToken(""); setCode(""); }}>
                    取消（未绑定，可重新开始）
                  </SmallButton>
                </RowActions>
              </div>
            ) : null}

            {status.configured && !(status.required && status.enforced) ? (
              <div className="deep-grid">
                <p className="deep-muted" style={{ margin: 0 }}>
                  解绑要同时验当前密码和验证码（或一枚未用过的恢复码），防别人拿到登录态就关掉保护。
                </p>
                <div className="deep-cols">
                  <Field label="当前密码">
                    <Input type="password" autoComplete="current-password" value={disablePassword}
                      onChange={(e) => setDisablePassword(e.target.value)} placeholder="请输入当前密码" />
                  </Field>
                  <Field label="6 位验证码或恢复码">
                    <Suspense fallback={<Input autoComplete="one-time-code" value={disableCode} onChange={(e) => setDisableCode(e.target.value)} placeholder="验证码 / 恢复码" />}>
                      <MfaCodeInput value={disableCode} onChange={setDisableCode} allowRecovery />
                    </Suspense>
                  </Field>
                </div>
                <RowActions>
                  <Button variant="danger" className="deep-btn"
                    disabled={busy === "disable" || !disablePassword || disableCode.trim().length < 6}
                    onClick={() => void disable()}>解绑两步验证</Button>
                </RowActions>
              </div>
            ) : null}
            {status.configured && status.required && status.enforced ? (
              <p className="deep-muted" style={{ margin: 0 }}>
                该账号被要求启用 MFA 且强制开关已开启，不能自助解绑；换设备请联系管理员先调整要求，解绑后立即重新绑定。
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </Card>
  );
}

