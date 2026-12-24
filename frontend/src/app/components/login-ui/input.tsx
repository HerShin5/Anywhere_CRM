import * as React from "react"

import { cn } from "./utils"

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          // 输入框视觉（2026-12-08 大哥让改）：三个技能共识——
          // ① 焦点环用琥珀 amber-700（= 站内 --brand #b45309），不要用默认紫 violet-500，也不用蓝；
          // ② 悬停时边框加深，给用户“可点”的反馈（impeccable：hover 是必备状态）；
          // ③ 边框/阴影变化加过渡，不要生硬跳变；④ 占位文字保持 gray-400，够淡但可读。
          // 2026-12-11 参考 Ant Design / Mantine 输入框：圆角与登录按钮统一 rounded-lg，
          // 扁平无阴影（与 checkbox 同口径），hover 边框加深，focus 品牌色边框 + 柔和光环（ring-4 低透明度，
          // 不要生硬粗环）。
          "flex h-10 w-full rounded-lg border border-solid border-gray-300 bg-white px-4 text-gray-900 caret-gray-900 py-2 text-base shadow-none transition-[border-color,box-shadow] duration-150 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-gray-400 hover:border-gray-400 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-700/15 focus-visible:border-amber-700 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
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
