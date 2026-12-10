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
      // 2026-12-11 参考 shadcn/ui / Mantine / Ant Design 的 Checkbox 做法：
      // 20px 框（原 16px 与 48px 高的输入框/按钮不协调）、6px 圆角、白底浅灰边
      // + 轻微阴影；hover 边框变品牌琥珀，勾选品牌色填充白勾，
      // focus 品牌色柔和光环，全程平滑过渡。
      "peer h-5 w-5 shrink-0 cursor-pointer rounded-md border border-gray-300 bg-white shadow-sm ring-offset-background transition-all duration-150 hover:border-amber-700 focus-visible:outline-none focus-visible:border-amber-700 focus-visible:ring-4 focus-visible:ring-amber-700/20 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      className={cn("flex items-center justify-center text-current")}
    >
      <Check className="h-3.5 w-3.5" strokeWidth={3} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
))
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
