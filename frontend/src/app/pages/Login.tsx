/**
 * 登录页：自 CareerCompass 源码移植（https://github.com/arsh342/careercompass，MIT）。
 * 布局、样式、动画角色一字不改照搬；仅做以下替换：
 * - 品牌文案 CareerCompass → Service CRM；logo 图片换成 "S" 徽章（不外链对方 logo）
 * - Google 登录整段删除；Firebase 换成本站 /api/auth/login（apiClient + Cookie 会话）
 * - Next.js 的 Link/Image/useRouter 换成 <a> / 徽章 / hash navigate
 * - 注册入口删除；Privacy / Terms / 忘记密码改为站内 #/login 链接
 * - 2026-12-08（大哥亲口让改）：文案全改中文；“Forgot password?” 链接整个删除；
 *   输入框焦点态由紫色改成品牌蓝（三个技能共识：焦点环要用品牌色，不要用默认紫色）。
 */
import "../login-tailwind.css";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useState } from "react";
import { Eye, EyeOff, Lock, User } from "lucide-react";

import { Input } from "../components/login-ui/input";
import { Label } from "../components/login-ui/label";
import { Checkbox } from "../components/login-ui/checkbox";
import { AnimatedCharacters } from "../components/login-ui/animated-characters";
import { InteractiveHoverButton } from "../components/login-ui/interactive-hover-button";
import { apiClient } from "../api";
import { useAuth } from "../store";
import { navigate } from "../router";

const loginSchema = z.object({
  // 二开改动 2026-12-06/07：登录标识可以是用户名或邮箱，不再强制邮箱格式。
  // 默认用户名登录（员工用用户名 + 密码），邮箱是备选。
  email: z.string().trim().min(1, { message: "请输入用户名。" }),
  password: z
    .string()
    .min(6, { message: "密码至少 6 个字符。" }),
});

type LoginFormValues = z.infer<typeof loginSchema>;

export function Login() {
  const { refresh } = useAuth();
  const [showPassword, setShowPassword] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState("");
  // MFA 第二步（大修第2件 B批）：密码对了但账号绑了两步验证时，后端回 202，
  // 这里切到验证码面板；被要求绑定但还没绑的，先在登录页完成绑定再重新登录。
  const [mfaChallenge, setMfaChallenge] = useState<{ challengeId: string; email: string; remember: boolean } | null>(null);
  const [mfaSetupToken, setMfaSetupToken] = useState("");
  const [mfaEnrollment, setMfaEnrollment] = useState<{ secret: string; qrCode: string; recoveryCodes: string[] } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  const password = form.watch("password");

  const onSubmit = async (values: LoginFormValues) => {
    setIsLoading(true);
    setError("");
    try {
      const res = await apiClient<{
        mfaRequired?: boolean; mfaSetupRequired?: boolean;
        challengeId?: string; email?: string; setupToken?: string; remember?: boolean;
      }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: values.email, password: values.password, remember }),
      });
      if (res.mfaRequired && res.mfaSetupRequired && res.setupToken) {
        setMfaSetupToken(res.setupToken);
        setError("该账号被要求启用两步验证，请先完成绑定。");
        return;
      }
      if (res.mfaRequired && res.challengeId) {
        setMfaChallenge({ challengeId: res.challengeId, email: res.email || values.email, remember: !!res.remember });
        return;
      }
      await refresh();
      navigate("/dashboard");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "用户名或密码不正确，请重试。",
      );
    } finally {
      setIsLoading(false);
    }
  };

  async function submitMfaCode() {
    if (!mfaChallenge) return;
    setMfaBusy(true);
    setError("");
    try {
      await apiClient("/api/auth/mfa/verify", {
        method: "POST",
        body: JSON.stringify({ email: mfaChallenge.email, challengeId: mfaChallenge.challengeId, code: mfaCode.trim(), remember: mfaChallenge.remember }),
      });
      await refresh();
      navigate("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "验证码不正确，请重试。");
    } finally {
      setMfaBusy(false);
    }
  }

  async function startMfaEnroll() {
    setMfaBusy(true);
    setError("");
    try {
      const enr = await apiClient<{ secret: string; qrCode: string; recoveryCodes: string[] }>("/api/auth/mfa/enroll", {
        method: "POST",
        body: JSON.stringify({ setupToken: mfaSetupToken }),
      });
      setMfaEnrollment(enr);
    } catch (err) {
      setError(err instanceof Error ? err.message : "获取绑定二维码失败，请重新登录再试。");
    } finally {
      setMfaBusy(false);
    }
  }

  async function confirmMfaEnroll() {
    setMfaBusy(true);
    setError("");
    try {
      await apiClient("/api/auth/mfa/confirm", {
        method: "POST",
        body: JSON.stringify({ setupToken: mfaSetupToken, code: mfaCode.trim() }),
      });
      setMfaEnrollment(null);
      setMfaSetupToken("");
      setMfaCode("");
      setError("两步验证已启用，请重新输入密码登录，登录时再输验证码。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "验证码不正确，请重试。");
    } finally {
      setMfaBusy(false);
    }
  }

  return (
    <div className="min-h-screen max-h-screen overflow-hidden grid lg:grid-cols-2">
      {/* Left Content Section with Animated Characters */}
      <div className="relative hidden lg:flex flex-col justify-center bg-gradient-to-br from-gray-400 via-gray-500 to-gray-600 dark:from-white/90 dark:via-white/80 dark:to-white/70 p-12 text-white dark:text-gray-900">
        <div className="relative z-20 flex items-end justify-center h-[500px]">
          <AnimatedCharacters
            isTyping={isTyping}
            showPassword={showPassword}
            passwordLength={password.length}
          />
        </div>

        {/* Decorative elements */}
        <div className="absolute inset-0 bg-grid-white/[0.05] bg-[size:20px_20px]" />
        <div className="absolute top-1/4 right-1/4 size-64 bg-gray-400/20 dark:bg-gray-300/30 rounded-full blur-3xl" />
        <div className="absolute bottom-1/4 left-1/4 size-96 bg-gray-300/20 dark:bg-gray-200/20 rounded-full blur-3xl" />
      </div>

      {/* Right Login Section */}
      <div className="flex flex-col items-center justify-center p-8 bg-background">
        {/* Mobile animated characters (small screens only) */}
        <div className="lg:hidden w-full max-w-[320px] h-[180px] flex items-end justify-center mb-6 overflow-hidden">
          <AnimatedCharacters
            isTyping={isTyping}
            showPassword={showPassword}
            passwordLength={password.length}
          />
        </div>
        <div className="w-full max-w-[420px]">
          {/* Header：副标题已删（2026-12-11 大哥指出多余），标题与表单
              间距收紧到 32px，不留副标题删掉后的大空档 */}
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold tracking-tight">
              欢迎回来！
            </h1>
          </div>

          {/* Login Form */}
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="email" className="text-sm font-medium">
                用户名
              </Label>
              {/* 左侧小图标（Ant Design 登录表单做法）：灰色，聚焦时变品牌琥珀 */}
              <div className="group relative">
                <User
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-gray-400 transition-colors group-focus-within:text-amber-700"
                />
                <Input
                  id="email"
                  type="text"
                  placeholder="请输入用户名"
                  autoComplete="off"
                  {...form.register("email")}
                  onFocus={() => setIsTyping(true)}
                  onBlur={() => setIsTyping(false)}
                  className="h-12 pl-11"
                />
              </div>
              {form.formState.errors.email && (
                <p className="text-sm text-destructive">
                  {form.formState.errors.email.message}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="password" className="text-sm font-medium">
                密码
              </Label>
              <div className="group relative">
                <Lock
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-gray-400 transition-colors group-focus-within:text-amber-700"
                />
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="请输入密码"
                  {...form.register("password")}
                  className="h-12 pl-11 pr-11"
                />
                <button
                  type="button"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2 top-1/2 flex size-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700/30"
                >
                  {showPassword ? (
                    <EyeOff className="size-5" />
                  ) : (
                    <Eye className="size-5" />
                  )}
                </button>
              </div>
              {form.formState.errors.password && (
                <p className="text-sm text-destructive">
                  {form.formState.errors.password.message}
                </p>
              )}
            </div>

            {/* 记住我整行：框与文字 10px 间距、上下留点击热区，文字不可选中，
                点文字和点框一样切换（label htmlFor 关联） */}
            <div className="flex items-center">
              <div className="flex select-none items-center gap-2.5 py-1">
                <Checkbox
                  id="remember"
                  checked={remember}
                  onCheckedChange={(checked) => setRemember(checked === true)}
                />
                <Label
                  htmlFor="remember"
                  className="cursor-pointer select-none text-sm font-normal leading-none text-muted-foreground transition-colors hover:text-foreground"
                >
                  记住我 30 天
                </Label>
              </div>
            </div>

            {error && (
              <div className="p-3 text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded-lg">
                {error}
              </div>
            )}

            {(mfaChallenge || mfaSetupToken) && (
              <div className="grid gap-3 rounded-lg border border-solid border-gray-200 p-4">
                <p className="m-0 text-sm font-medium">
                  {mfaChallenge ? "两步验证：输入验证器里的 6 位验证码（或恢复码）" : "绑定两步验证"}
                </p>
                {mfaSetupToken && !mfaEnrollment && (
                  <button type="button" disabled={mfaBusy} onClick={() => void startMfaEnroll()}
                    className="h-11 cursor-pointer rounded-md border border-solid border-gray-300 bg-white text-sm">
                    获取绑定二维码
                  </button>
                )}
                {mfaEnrollment && (
                  <div className="grid justify-items-center gap-2">
                    {mfaEnrollment.qrCode && (
                      <img src={mfaEnrollment.qrCode} alt="MFA 绑定二维码" width={180} height={180} />
                    )}
                    <p className="m-0 break-all text-xs text-muted-foreground">
                      扫不了码手动输入密钥：{mfaEnrollment.secret}
                    </p>
                    <p className="m-0 break-all text-xs text-muted-foreground">
                      恢复码（只显示一次，抄下来保存）：{(mfaEnrollment.recoveryCodes ?? []).join("  ")}
                    </p>
                  </div>
                )}
                {(mfaChallenge || mfaEnrollment) && (
                  <>
                    <Input
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                      placeholder="6 位验证码 / 恢复码"
                      autoComplete="one-time-code"
                      className="h-12"
                    />
                    <button type="button" disabled={mfaBusy || mfaCode.trim().length < 6}
                      onClick={() => void (mfaChallenge ? submitMfaCode() : confirmMfaEnroll())}
                      className="h-11 cursor-pointer rounded-md border border-solid border-gray-900 bg-gray-900 text-sm text-white disabled:opacity-50">
                      {mfaBusy ? "验证中…" : mfaChallenge ? "验证并登录" : "确认绑定"}
                    </button>
                  </>
                )}
                <button type="button"
                  onClick={() => { setMfaChallenge(null); setMfaSetupToken(""); setMfaEnrollment(null); setMfaCode(""); setError(""); }}
                  className="cursor-pointer border-0 bg-transparent text-sm text-muted-foreground">
                  返回重新登录
                </button>
              </div>
            )}

            <InteractiveHoverButton
              type="submit"
              text={isLoading ? "登录中…" : "登录"}
              className="w-full h-12 text-base font-medium"
              disabled={isLoading}
            />
          </form>
        </div>
      </div>
    </div>
  );
}
