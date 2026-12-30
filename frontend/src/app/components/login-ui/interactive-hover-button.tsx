import React from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "./utils";

interface InteractiveHoverButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  text?: string;
  icon?: React.ReactNode;
  /** L2 波浪条加载态：定宽不变形、只一处动效、关 hover 覆盖层防重复文案。 */
  loading?: boolean;
}

const InteractiveHoverButton = React.forwardRef<
  HTMLButtonElement,
  InteractiveHoverButtonProps
>(({ text = "Button", icon, loading, className, ...props }, ref) => {
  return (
    <button
      ref={ref}
      className={cn(
        // 2026-12-11 参考 shadcn/ui / Ant Design 主按钮：品牌色填充白字保持，
        // 圆角与输入框统一 rounded-xl，B黑白极简黑色按钮（2026-12-24大哥选B），hover纯黑，
        // active 按下微缩，focus 黑色柔和光环，disabled 半透明去阴影。
        // border-solid 不能省：登录页 Tailwind 关了 preflight，button 默认
        // border-style 是 outset 立体斜面，只写 border 会四边明暗不均。
        "group relative w-32 cursor-pointer overflow-hidden rounded-xl border border-solid border-[#1d1d1f] bg-[#1d1d1f] px-6 py-2 text-center font-semibold text-white shadow-none transition-all duration-150 hover:border-black hover:bg-black focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-black/20 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none",
        className,
      )}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <span className="login-wave" role="status" aria-label={text}>
          <span>{text.replace(/(?:…|\.\.\.)$/, "")}</span>
          <span className="wave-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>
        </span>
      ) : (
        <>
          <span className="inline-block transition-all duration-300 group-hover:translate-x-12 group-hover:opacity-0">
            {text}
          </span>
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-black text-white opacity-0 transition-all duration-300 group-hover:opacity-100 rounded-xl">
            <span>{text}</span>
            {icon || <ArrowRight className="h-4 w-4" />}
          </div>
        </>
      )}
    </button>
  );
});

InteractiveHoverButton.displayName = "InteractiveHoverButton";

export { InteractiveHoverButton };
