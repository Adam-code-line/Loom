"use client";

import * as React from "react";
import * as HoverCardPrimitive from "@radix-ui/react-hover-card";

import { cn } from "@/lib/utils";

/**
 * 悬停卡片原语：Radix HoverCard 的样式包装。
 *
 * 与 Popover 的分工：Popover 是"点开才出现的面板"（要点击才能触发），
 * HoverCard 是"鼠标停在某个条目上时补给的详细信息"（不需要点、也不承载操作）。
 * 用它把长说明从列表里挪出来：列表只留名字，详细描述在悬停卡片里看。
 */

const HoverCard = HoverCardPrimitive.Root;
const HoverCardTrigger = HoverCardPrimitive.Trigger;

const HoverCardContent = React.forwardRef<
  React.ElementRef<typeof HoverCardPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof HoverCardPrimitive.Content>
>(({ className, align = "start", sideOffset = 8, collisionPadding = 16, ...props }, ref) => (
  <HoverCardPrimitive.Portal>
    <HoverCardPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      // 贴边时至少留 16px：列表最后几行的卡片否则会紧贴视口底部，
      // 供应商那行文字几乎被切在边上。
      collisionPadding={collisionPadding}
      className={cn(
        "z-50 w-64 rounded-xl border border-foreground/10 bg-popover p-3 text-popover-foreground shadow-panel-lg outline-none",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:duration-150",
        "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:duration-100",
        "data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2",
        "data-[side=top]:slide-in-from-bottom-2 data-[side=bottom]:slide-in-from-top-2",
        className,
      )}
      {...props}
    />
  </HoverCardPrimitive.Portal>
));
HoverCardContent.displayName = HoverCardPrimitive.Content.displayName;

export { HoverCard, HoverCardTrigger, HoverCardContent };
