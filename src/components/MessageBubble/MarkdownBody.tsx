import { memo, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';

/**
 * 流式 markdown 正文渲染。
 *
 * - 整段重解析：markdown 是块级语法，逐片增量解析不可行；累计全文每次重新 parse，
 *   中间态允许不完美，收尾正式消息（全文）落地即收敛为最终形态。
 * - 流式期间补闭合：``` 围栏数为奇数时临时补一个闭合，避免尾部内容被吞进代码块
 *   （哨兵光标同样只存在于流式临时副本，不污染 store 里的原文）。
 * - 光标在 hast 语法树层注入（rehype 插件）：不能事后遍历 React 树——那样会把
 *   `<ReactMarkdown>` 自身的 children（markdown 源串）也换成元素，触发其
 *   "children must be string" 断言。
 * - 安全：不挂 rehype-raw，raw HTML 一律转义（内容按不可信处理）。
 * - remark-breaks：聊天语义的单换行渲染为 <br>（纯文本走本管线也几乎无损）。
 */

/** 流式哨兵：正文末尾的光标占位符，渲染前被替换为闪烁 span（不可见字符防撞正文） */
const CURSOR_SENTINEL = '\u2063';

export function prepareStreamingMarkdown(content: string, streaming?: boolean): string {
  if (!streaming) return content;
  let out = content;
  // 代码围栏未闭合：临时补一个闭合（收尾后用原文直接 parse）
  const fences = (out.match(/```/g) || []).length;
  if (fences % 2 === 1) out += '\n```';
  return out + CURSOR_SENTINEL;
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** 递归把文本节点里的哨兵替换成光标 span（p/li/pre/code 等任意块内都成立） */
function injectCursorNodes(parent: HastNode): void {
  if (!parent.children) return;
  const next: HastNode[] = [];
  for (const child of parent.children) {
    if (child.type === 'text' && child.value?.includes(CURSOR_SENTINEL)) {
      const parts = child.value.split(CURSOR_SENTINEL);
      parts.forEach((part, i) => {
        if (part) {
          next.push({ type: 'text', value: part });
        }
        if (i < parts.length - 1) {
          next.push({
            type: 'element',
            tagName: 'span',
            properties: { className: ['stream-cursor'], 'aria-hidden': 'true' },
            children: [],
          });
        }
      });
    } else {
      injectCursorNodes(child);
      next.push(child);
    }
  }
  parent.children = next;
}

/** rehype 插件：光标注入（只在流式时挂载，收尾正式消息不引入任何额外节点） */
function rehypeStreamCursor() {
  return (tree: HastNode) => {
    injectCursorNodes(tree);
  };
}

interface Props {
  content: string;
  streaming?: boolean;
}

export const MarkdownBody = memo(function MarkdownBody({ content, streaming }: Props) {
  const prepared = useMemo(() => prepareStreamingMarkdown(content, streaming), [content, streaming]);
  return (
    <div className="md-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={streaming ? [rehypeStreamCursor] : []}
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
});
