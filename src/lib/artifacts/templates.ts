import { createDefaultBlocks } from "./types";
import type { ArtifactBlockNode } from "./types";

/**
 * 内置工件模板。
 *
 * 工作台的新建入口不应该让用户从"一张白纸"开始——那既不知道能填什么，
 * 也看不到区块协议长什么样。给几个成型的起点，用户点进去就能改，
 * 改的过程中自然就理解了"区块 = 可替换的积木"。
 *
 * 模板只声明"有哪些区块、初始 props 是什么"，不声明渲染方式：
 * 渲染永远走中央 Registry 里的 BlockSpec，因此用户扩展的区块一样可以被模板引用。
 *
 * 注意 blocks 里的 id 只是占位，实例化时由调用方重新分配（见 new/page.tsx），
 * 保证同一个模板被用两次也不会出现重复 key。
 */

export interface ArtifactTemplate {
  id: string;
  name: string;
  description: string;
  themeId: string;
  /** 结构侧写，用于卡片上做"骨架预览"（形如 [hero, features, cta]）。 */
  blocks: ArtifactBlockNode[];
}

export const ARTIFACT_TEMPLATES: ArtifactTemplate[] = [
  {
    id: "product",
    name: "产品发布页",
    description: "首屏 + 特性网格 + 行动号召，最通用的三段式。",
    themeId: "indigo",
    blocks: createDefaultBlocks(),
  },
  {
    id: "growth",
    name: "增长活动页",
    description: "首屏 + 数据指标 + 图片墙 + 常见问题 + 收尾，适合活动报名。",
    themeId: "warm",
    blocks: [
      {
        id: "tpl_growth_hero",
        kind: "hero",
        props: {
          eyebrow: "限时开放",
          title: "把这一季的想法变成页面",
          subtitle:
            "从一句描述开始，十分钟内得到一个可分享的活动页；所有文案、图片、按钮都能在工作台里改。",
          primaryCta: "立即报名",
          secondaryCta: "看往期",
          align: "center",
        },
      },
      {
        id: "tpl_growth_stats",
        kind: "stats",
        props: {
          title: "往期数据",
          items: [
            { value: "1,842", label: "报名人数" },
            { value: "96%", label: "到场率" },
            { value: "4.8/5", label: "参与者评分" },
            { value: "6 城", label: "已落地城市" },
          ],
        },
      },
      {
        id: "tpl_growth_gallery",
        kind: "gallery",
        props: {
          title: "往期现场",
          columns: 3,
          items: [
            {
              url: "https://placehold.co/800x600/fdf6ee/c2410c?text=Kickoff",
              caption: "开场分享",
            },
            {
              url: "https://placehold.co/800x600/fdf6ee/c2410c?text=Workshop",
              caption: "分组工作坊",
            },
            {
              url: "https://placehold.co/800x600/fdf6ee/c2410c?text=Demo",
              caption: "成果路演",
            },
          ],
        },
      },
      {
        id: "tpl_growth_faq",
        kind: "faq",
        props: {
          title: "报名前想知道",
          items: [
            {
              question: "需要自带电脑吗？",
              answer: "建议自带，现场提供电源与网络；也可以只带笔记本和笔做纸面推演。",
            },
            {
              question: "可以开发票吗？",
              answer: "可以。报名后在邮件里回填写开票信息，三个工作日内寄出。",
            },
            {
              question: "临时来不了怎么办？",
              answer: "名额可以转给同事朋友，开场前一天在报名页面改一下姓名即可。",
            },
          ],
        },
      },
      {
        id: "tpl_growth_cta",
        kind: "cta",
        props: {
          title: "名额有限，先到先得",
          subtitle: "报名后我们会在活动前一天发送行前提醒。",
          buttonLabel: "立即报名",
          buttonHref: "#",
        },
      },
    ],
  },
  {
    id: "blank",
    name: "空白工件",
    description: "完全从零开始，从右侧「区块库」逐块搭建。",
    themeId: "slate",
    blocks: [],
  },
];

export function getTemplate(id: string): ArtifactTemplate | undefined {
  return ARTIFACT_TEMPLATES.find((t) => t.id === id);
}
