import { createElement } from "react";

import { registerBlock } from "@/lib/extensions/registry";
import type { AnyBlockSpec, BlockSpec } from "@/lib/extensions/types";

import { HeroBlock, heroSchema, type HeroProps } from "./hero";
import { TextBlock, textSchema, type TextProps } from "./text";
import { FeaturesBlock, featuresSchema, type FeaturesProps } from "./features";
import { StatsBlock, statsSchema, type StatsProps } from "./stats";
import {
  TestimonialBlock,
  testimonialSchema,
  type TestimonialProps,
} from "./testimonial";
import { FaqBlock, faqSchema, type FaqProps } from "./faq";
import { CtaBlock, ctaSchema, type CtaProps } from "./cta";
import { GalleryBlock, gallerySchema, type GalleryProps } from "./gallery";
import { FooterBlock, footerSchema, type FooterProps } from "./footer";

/**
 * 内置落地页区块（category = "layout"）。
 *
 * 这些区块同时服务两个场景：
 *   1. 对话里 —— AI 用 ```artifact``` / ```component``` 围栏引用它们；
 *   2. 工作台里 —— 区块库把它们列成"可选积木"，检视器从它们各自的 Zod schema 派生表单。
 *
 * 每个 spec 都带 example：区块库"添加"时用它做初始 payload，
 * 保证新加入的区块不会因为缺字段而渲染成空壳。
 *
 * render 统一用 createElement 转发（而非 JSX）：这样本文件可以保持 .ts，
 * 也避开 SWC 在 `return <Type ... />` 上的泛型歧义。
 */

export function registerBuiltinLayoutBlocks(): void {
  // 每块 payload 的类型都不同，用 AnyBlockSpec 承载"异构 spec 集合"；
  // 单个 spec 仍然用 BlockSpec<XxxProps> 声明，保持作者侧的强类型。
  const specs: AnyBlockSpec[] = [];

  const heroSpec: BlockSpec<HeroProps> = {
    kind: "hero",
    label: "首屏 Hero",
    description: "页面第一屏：标签 + 主标题 + 副标题 + 两个按钮。",
    category: "layout",
    schema: heroSchema,
    example: {
      eyebrow: "新产品发布",
      title: "把对话编织成任意界面",
      subtitle:
        "描述你想要的页面，Loom 会把它拆成可编辑的区块；每一块都能在检视器里逐项精修。",
      primaryCta: "免费开始",
      secondaryCta: "看示例",
      align: "center",
    },
    render: ({ payload }) => createElement(HeroBlock, { payload }),
  };

  // 文本段落：让"对话里 AI 说过的话"能原样成为页面的一块。
  // 没有它，把对话导出成页面时文字部分无处安放，只剩图表和空壳区块。
  const textSpec: BlockSpec<TextProps> = {
    kind: "text",
    label: "文本段落",
    description: "一段 Markdown 正文（可带小标题）。用来讲清背景、结论、步骤。",
    category: "layout",
    schema: textSchema,
    example: {
      title: "关于这组数据",
      source:
        "一季度营收环比增长 **50%**，主要来自企业版订阅。\n\n- 新签客户 120 家\n- 续约率 92%",
      align: "left",
    },
    render: ({ payload }) => createElement(TextBlock, { payload }),
  };

  const featuresSpec: BlockSpec<FeaturesProps> = {
    kind: "features",
    label: "特性网格",
    description: "三列卡片，每张一个白名单图标 + 标题 + 说明。",
    category: "layout",
    schema: featuresSchema,
    example: {
      title: "为什么是区块化的",
      subtitle: "页面不再是黑盒 HTML，而是一组可替换、可排序、可精修的积木。",
      items: [
        {
          icon: "Layers",
          title: "结构可读",
          desc: "每个区块都有明确字段，AI 与人都能理解、修改、复用它。",
        },
        {
          icon: "SlidersHorizontal",
          title: "逐项可调",
          desc: "文案、配色、排列方式全部参数化，改一处不必重写整页。",
        },
        {
          icon: "Share2",
          title: "随时可发",
          desc: "定稿后一键发布，得到一个可分享的只读快照页面。",
        },
      ],
    },
    render: ({ payload }) => createElement(FeaturesBlock, { payload }),
  };

  const statsSpec: BlockSpec<StatsProps> = {
    kind: "stats",
    label: "数据指标",
    description: "一排大数字，用于信任背书。",
    category: "layout",
    schema: statsSchema,
    example: {
      title: "已被验证的效果",
      items: [
        { value: "10x", label: "页面产出速度" },
        { value: "99.9%", label: "服务可用性" },
        { value: "12,000+", label: "已生成页面" },
        { value: "4.9/5", label: "用户评分" },
      ],
    },
    render: ({ payload }) => createElement(StatsBlock, { payload }),
  };

  const testimonialSpec: BlockSpec<TestimonialProps> = {
    kind: "testimonial",
    label: "用户评价",
    description: "深色区的一条大引用 + 署名。",
    category: "layout",
    schema: testimonialSchema,
    example: {
      quote:
        "以前做一版落地页要拉上设计师和前端，现在我自己在对话里改几轮就能发出去。",
      author: "陈默",
      role: "独立开发者",
    },
    render: ({ payload }) => createElement(TestimonialBlock, { payload }),
  };

  const faqSpec: BlockSpec<FaqProps> = {
    kind: "faq",
    label: "常见问题",
    description: "原生 details 折叠列表，预览与发布页都能展开。",
    category: "layout",
    schema: faqSchema,
    example: {
      title: "常见问题",
      items: [
        {
          question: "生成的内容可以商用吗？",
          answer: "可以。你在 Loom 里产出的页面与文案归你所有，没有任何附加限制。",
        },
        {
          question: "支持自定义区块吗？",
          answer:
            "在 src/extensions/blocks/ 下写一个 Zod schema + render 函数即可，无需改动框架代码。",
        },
        {
          question: "发布后还能改吗？",
          answer: "可以。每次发布都会生成新的快照，历史版本不会被覆盖。",
        },
      ],
    },
    render: ({ payload }) => createElement(FaqBlock, { payload }),
  };

  const ctaSpec: BlockSpec<CtaProps> = {
    kind: "cta",
    label: "行动号召",
    description: "深色收尾区 + 一个高对比按钮。",
    category: "layout",
    schema: ctaSchema,
    example: {
      title: "现在就开始编织",
      subtitle: "三步得到属于你的产品页：描述、精修、发布。",
      buttonLabel: "进入对话",
      buttonHref: "#",
    },
    render: ({ payload }) => createElement(CtaBlock, { payload }),
  };

  const gallerySpec: BlockSpec<GalleryProps> = {
    kind: "gallery",
    label: "图片网格",
    description: "1–4 列的图片墙，接受任意图片地址。",
    category: "layout",
    schema: gallerySchema,
    example: {
      title: "界面一览",
      columns: 3,
      items: [
        { url: "https://placehold.co/800x600/0f172a/ffffff?text=Chat", caption: "对话视图" },
        { url: "https://placehold.co/800x600/334155/ffffff?text=Workspace", caption: "精修工作台" },
        { url: "https://placehold.co/800x600/64748b/ffffff?text=Share", caption: "分享页" },
      ],
    },
    render: ({ payload }) => createElement(GalleryBlock, { payload }),
  };

  const footerSpec: BlockSpec<FooterProps> = {
    kind: "footer",
    label: "页脚",
    description: "品牌 + 多组链接 + 版权行。",
    category: "layout",
    schema: footerSchema,
    example: {
      brand: "Loom",
      tagline: "把任意对话编织成任意界面。",
      columns: [
        {
          title: "产品",
          links: [
            { label: "功能", href: "#" },
            { label: "模板", href: "#" },
            { label: "更新日志", href: "#" },
          ],
        },
        {
          title: "资源",
          links: [
            { label: "文档", href: "#" },
            { label: "扩展开发", href: "#" },
          ],
        },
        {
          title: "公司",
          links: [
            { label: "关于", href: "#" },
            { label: "联系", href: "#" },
          ],
        },
      ],
      copyright: "© 2026 Loom. 由对话编织而成。",
    },
    render: ({ payload }) => createElement(FooterBlock, { payload }),
  };

  specs.push(
    heroSpec,
    textSpec,
    featuresSpec,
    statsSpec,
    testimonialSpec,
    faqSpec,
    ctaSpec,
    gallerySpec,
    footerSpec,
  );

  for (const spec of specs) registerBlock(spec);
}

/**
 * 区块库的"新建区块"顺序：按落地页的自然阅读顺序排列，
 * 而不是按字母序，让用户添加时更容易找到想要的。
 */
export const LAYOUT_BLOCK_ORDER = [
  "hero",
  "text",
  "chart",
  "canvas",
  "table",
  "features",
  "stats",
  "gallery",
  "testimonial",
  "faq",
  "cta",
  "pricing-card",
  "footer",
];
