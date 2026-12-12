/**
 * Wiki 首页「知识目录」投影（docs/04-知识区与Wiki/Wiki统一索引树方案.md §八）。
 *
 * 唯一事实源是统一索引树 `WikiNavigationTree`：首页左栏与目录卡只回答
 * 「索引 / 主题放在哪」，不展开来源文档叶子——来源清单留给主题页与全局快照。
 *
 * 纯函数、无 IO：页面 RSC 取树后调用，纯对象结果可直接跨组件边界传递。
 */

import type {
  WikiIndexTreeNode,
  WikiNavigationTree,
  WikiTopicTreeNode,
} from "./index-tree";

export interface WikiNavTopic {
  kind: "topic";
  id: string;
  title: string;
  /** 主题声明的有效来源数（只在主题页 / 快照展开）。 */
  sourceCount: number;
}

export interface WikiNavIndex {
  kind: "index";
  id: string;
  title: string;
  /** 全部后代主题去重数（含子索引里的主题）。 */
  topicCount: number;
  children: Array<WikiNavIndex | WikiNavTopic>;
}

export interface WikiIndexNav {
  roots: WikiNavIndex[];
  /** 没有有效父索引的正式主题：虚拟分组，不是文档。 */
  unplacedTopics: WikiNavTopic[];
  indexCount: number;
  topicCount: number;
}

function projectTopic(node: WikiTopicTreeNode): WikiNavTopic {
  return {
    kind: "topic",
    id: node.id,
    title: node.title,
    sourceCount: node.sourceCount,
  };
}

function projectIndex(node: WikiIndexTreeNode): WikiNavIndex {
  return {
    kind: "index",
    id: node.id,
    title: node.title,
    topicCount: node.recursiveTopicCount,
    children: node.children.map((child) =>
      child.kind === "index" ? projectIndex(child) : projectTopic(child),
    ),
  };
}

/** 首页目录投影：顺序、层级、统计全部沿用统一树，不重新排序或选主。 */
export function buildWikiIndexNav(navigation: WikiNavigationTree): WikiIndexNav {
  return {
    roots: navigation.roots.map(projectIndex),
    unplacedTopics: navigation.unplacedTopics.map(projectTopic),
    indexCount: navigation.stats.indexCount,
    topicCount: navigation.stats.topicCount,
  };
}
