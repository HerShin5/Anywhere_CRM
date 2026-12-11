"use client"

import * as React from "react"
import * as CheckboxPrimitive from "@radix-ui/react-checkbox"
import { Check } from "lucide-react"

import { cn } from "./utils"

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      // 2026-12-11 参考 shadcn/ui / Mantine 的扁平 Checkbox 做法：
      // 20px 框（原 16px 与 48px 高的输入框/按钮不协调）、6px 圆角、
      // 白底中性灰边、无阴影不拟物（大哥反馈 shadow-sm 有立体感，已去掉）；
      // hover 边框变品牌琥珀，勾选品牌色平填白勾，
      // focus 品牌色柔和光环保留键盘可见，全程平滑过渡。
      // p-0 不能省：登录页 Tailwind 关了 preflight，button 的浏览器默认
      // padding（1px 6px）没被清掉，20px 框的内容区被挤到只剩 6px 宽，
      // 白勾被 flex 压扁成一条小线（实测笔画仅 4×2.75px），又小又看不清。
      // border-solid 不能省：同理 preflight 关了，button 默认 border-style
      // 是 outset（立体斜面），Tailwind 的 border 只给宽度不给样式，
      // 结果上/左边几乎看不见、只有下/右边一道弧线，像阴影立体框
      // （大哥截图反馈，去 shadow 后仍在；实测 computed 四边 outset）。
      "peer h-5 w-5 shrink-0 cursor-pointer rounded-md border border-solid border-gray-300 bg-white p-0 shadow-none ring-offset-background transition-colors duration-150 hover:border-amber-700 focus-visible:outline-none focus-visible:border-amber-700 focus-visible:ring-4 focus-visible:ring-amber-700/20 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
      className
    )}
    {...props}
  >
    {/* Indicator 撑满框内区再居中，勾才不会贴着上沿偏位；
        Lucide Check 的笔画只占 24 画布中间 16×11（四周留白），
        图标给满 20px 时实际笔画约 13.3px 宽、占框宽约 67%，
        与 shadcn 默认（16px 框配 16px 图标）同一比例；shrink-0 防再被挤压。 */}
    <CheckboxPrimitive.Indicator
      className={cn("flex h-full w-full items-center justify-center text-current")}
    >
      <Check className="h-5 w-5 shrink-0" strokeWidth={3} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
))
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
