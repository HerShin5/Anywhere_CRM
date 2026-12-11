import React from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "./utils";

interface InteractiveHoverButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  text?: string;
  icon?: React.ReactNode;
}

const InteractiveHoverButton = React.forwardRef<
  HTMLButtonElement,
  InteractiveHoverButtonProps
>(({ text = "Button", icon, className, ...props }, ref) => {
  return (
    <button
      ref={ref}
      className={cn(
        // 2026-12-11 参考 shadcn/ui / Ant Design 主按钮：品牌色填充白字保持，
        // 圆角与输入框统一 rounded-lg，轻微阴影，hover 加深一档（amber-800），
        // active 按下微缩，focus 品牌色柔和光环，disabled 半透明去阴影。
        // border-solid 不能省：登录页 Tailwind 关了 preflight，button 默认
        // border-style 是 outset 立体斜面，只写 border 会四边明暗不均。
        "group relative w-32 cursor-pointer overflow-hidden rounded-lg border border-solid border-primary bg-primary px-6 py-2 text-center font-semibold text-primary-foreground shadow-sm transition-all duration-150 hover:border-amber-800 hover:bg-amber-800 hover:shadow focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-700/25 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none",
        className,
      )}
      {...props}
    >
      <span className="inline-block transition-all duration-300 group-hover:translate-x-12 group-hover:opacity-0">
        {text}
      </span>
      <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-amber-800 text-primary-foreground opacity-0 transition-all duration-300 group-hover:opacity-100 rounded-lg">
        <span>{text}</span>
        {icon || <ArrowRight className="h-4 w-4" />}
      </div>
    </button>
  );
});

InteractiveHoverButton.displayName = "InteractiveHoverButton";

export { InteractiveHoverButton };
