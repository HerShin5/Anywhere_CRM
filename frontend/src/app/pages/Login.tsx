/**
 * 登录页：自 CareerCompass 源码移植（https://github.com/arsh342/careercompass，MIT）。
 * 布局、样式、动画角色一字不改照搬；仅做以下替换：
 * - 品牌文案 CareerCompass → Service CRM；logo 图片换成 "S" 徽章（不外链对方 logo）
 * - Google 登录整段删除；Firebase 换成本站 /api/auth/login（apiClient + Cookie 会话）
 * - Next.js 的 Link/Image/useRouter 换成 <a> / 徽章 / hash navigate
 * - 注册入口删除；Privacy / Terms / 忘记密码改为站内 #/login 链接
 */
import "../login-tailwind.css";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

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
    .min(6, { message: "Password must be at least 6 characters." }),
});

type LoginFormValues = z.infer<typeof loginSchema>;

export function Login() {
  const { refresh } = useAuth();
  const [showPassword, setShowPassword] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");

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
      await apiClient("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: values.email, password: values.password }),
      });
      await refresh();
      navigate("/dashboard");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Invalid email or password. Please try again.",
      );
    } finally {
      setIsLoading(false);
    }
  };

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
          {/* Header */}
          <div className="text-center mb-10">
            <h1 className="text-3xl font-bold tracking-tight mb-2">
              Welcome back!
            </h1>
            <p className="text-muted-foreground text-sm">
              Please enter your details
            </p>
          </div>

          {/* Login Form */}
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="email" className="text-sm font-medium">
                用户名
              </Label>
              <Input
                id="email"
                type="text"
                placeholder="请输入用户名"
                autoComplete="off"
                {...form.register("email")}
                onFocus={() => setIsTyping(true)}
                onBlur={() => setIsTyping(false)}
                className="h-12"
              />
              <p className="text-xs text-muted-foreground">也可以用邮箱登录；用户名一旦注册即锁定，全系统唯一。</p>
              {form.formState.errors.email && (
                <p className="text-sm text-destructive">
                  {form.formState.errors.email.message}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="password" className="text-sm font-medium">
                Password
              </Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  {...form.register("password")}
                  className="h-12 pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-900 transition-colors bg-transparent border-0 cursor-pointer p-1"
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

            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Checkbox id="remember" />
                <Label
                  htmlFor="remember"
                  className="text-sm font-normal cursor-pointer"
                >
                  Remember for 30 days
                </Label>
              </div>
              <a
                href="#/login"
                className="text-sm text-primary hover:underline font-medium"
              >
                Forgot password?
              </a>
            </div>

            {error && (
              <div className="p-3 text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded-lg">
                {error}
              </div>
            )}

            <InteractiveHoverButton
              type="submit"
              text={isLoading ? "Signing in..." : "Log in"}
              className="w-full h-12 text-base font-medium"
              disabled={isLoading}
            />
          </form>
        </div>
      </div>
    </div>
  );
}
