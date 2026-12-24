import * as React from "react"

import { cn } from "./utils"

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          // 输入框视觉（2026-12-08 大哥让改）：三个技能共识——
          // ① 苹果风（2026-12-24 大哥要求）：12px 大圆角、柔和灰填充无边框，聚焦变白底+品牌蓝 #0071e3 光环；
          // ② 悬停时边框加深，给用户“可点”的反馈（impeccable：hover 是必备状态）；
          // ③ 边框/阴影变化加过渡，不要生硬跳变；④ 占位文字保持 gray-400，够淡但可读。
          // 2026-12-11 参考 Ant Design / Mantine 输入框：圆角与登录按钮统一 rounded-lg，
          // 扁平无阴影（与 checkbox 同口径），hover 边框加深，focus 品牌色边框 + 柔和光环（ring-4 低透明度，
          // 不要生硬粗环）。
          "flex h-10 w-full rounded-xl border border-solid border-transparent bg-black/[0.045] px-4 text-gray-900 caret-[#0071e3] py-2 text-base shadow-none transition-[background-color,box-shadow,border-color] duration-150 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-gray-500 hover:bg-black/[0.07] focus-visible:bg-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#0071e3]/25 focus-visible:border-[#0071e3] disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-white/10 dark:text-gray-50 dark:placeholder:text-gray-400 dark:hover:bg-white/[0.14] dark:focus-visible:bg-white/[0.16]",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
