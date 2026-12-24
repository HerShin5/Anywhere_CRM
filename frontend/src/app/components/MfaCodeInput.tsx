/**
 * MFA 验证码输入（input-otp 1.5.0 锁版本）：6 格分段输入，支持粘贴整串、自动跳格、退格回退。
 * 本文件只被 Login / MfaDeep 以 React.lazy 引入，input-otp 不进主包，MFA 出现时才加载。
 * 恢复码不是 6 位数字：allowRecovery 时给「改用恢复码」切换，切回普通输入框，值仍走同一 onChange。
 */
import { useState } from "react";
import { OTPInput, REGEXP_ONLY_DIGITS } from "input-otp";

export interface MfaCodeInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  /** 登录验证/解绑可用恢复码；绑定确认只能用验证器 6 位码，不给切换。 */
  allowRecovery?: boolean;
  describedBy?: string;
}

export function MfaCodeInput({ id, value, onChange, autoFocus, allowRecovery, describedBy }: MfaCodeInputProps) {
  const [recoveryMode, setRecoveryMode] = useState(false);

  if (allowRecovery && recoveryMode) {
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <input
          id={id}
          className="input"
          style={{ height: 48, width: "100%" }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="输入一组恢复码"
          autoComplete="one-time-code"
          aria-describedby={describedBy}
          autoFocus={autoFocus}
        />
        <button
          type="button"
          onClick={() => { setRecoveryMode(false); onChange(""); }}
          style={{ justifySelf: "start", border: 0, background: "transparent", padding: 0, cursor: "pointer", fontSize: 13, color: "var(--muted, #6b7280)" }}
        >
          改用 6 位验证码
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <OTPInput
        id={id}
        maxLength={6}
        pattern={REGEXP_ONLY_DIGITS}
        value={value.replace(/\D/g, "").slice(0, 6)}
        onChange={onChange}
        autoFocus={autoFocus}
        autoComplete="one-time-code"
        inputMode="numeric"
        aria-label="6 位验证码"
        aria-describedby={describedBy}
        containerClassName="mfa-otp"
        render={({ slots }) => (
          <div style={{ display: "flex", gap: 8 }}>
            {slots.map((slot, i) => (
              <div
                key={i}
                aria-hidden="true"
                style={{
                  width: 44, height: 52, display: "grid", placeItems: "center",
                  fontSize: 22, fontWeight: 600, borderRadius: 10,
                  border: `1.5px solid ${slot.isActive ? "var(--brand, #0071e3)" : "var(--line, #d1d5db)"}`,
                  background: "var(--surface, #fff)", color: "var(--text, #111827)",
                  boxShadow: slot.isActive ? "0 0 0 3px color-mix(in srgb, var(--brand, #0071e3) 18%, transparent)" : "none",
                  position: "relative",
                }}
              >
                {slot.char ?? (slot.hasFakeCaret ? (
                  <span style={{ width: 2, height: 24, background: "var(--brand, #0071e3)", animation: "mfa-otp-caret 1s steps(1) infinite" }} />
                ) : (
                  <span style={{ color: "var(--faint, #c4c9d1)" }}>{slot.placeholderChar ?? "·"}</span>
                ))}
              </div>
            ))}
            <style>{"@keyframes mfa-otp-caret{0%,49%{opacity:1}50%,100%{opacity:0}}@media (prefers-reduced-motion: reduce){.mfa-otp *{animation:none!important}}"}</style>
          </div>
        )}
      />
      {allowRecovery && (
        <button
          type="button"
          onClick={() => { setRecoveryMode(true); onChange(""); }}
          style={{ justifySelf: "start", border: 0, background: "transparent", padding: 0, cursor: "pointer", fontSize: 13, color: "var(--muted, #6b7280)" }}
        >
          没有验证器？改用恢复码
        </button>
      )}
    </div>
  );
}
