import React, { Fragment, isValidElement, memo, useMemo } from 'react';
import type { ReactNode, ReactElement } from 'react';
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
 * - 安全：不挂 rehype-raw，raw HTML 一律转义（内容按不可信处理）。
 * - remark-breaks：聊天语义的单换行渲染为 <br>（纯文本走本管线也几乎无损）。
 */

/** 流式哨兵：正文末尾的光标占位符，渲染树构建后替换为闪烁 span（不可见字符防撞正文） */
const CURSOR_SENTINEL = '\u2063';

export function prepareStreamingMarkdown(content: string, streaming?: boolean): string {
  if (!streaming) return content;
  let out = content;
  // 代码围栏未闭合：临时补一个闭合（收尾后用原文直接 parse）
  const fences = (out.match(/```/g) || []).length;
  if (fences % 2 === 1) out += '\n```';
  return out + CURSOR_SENTINEL;
}

/** 递归把渲染树文本节点里的哨兵替换为光标 span（覆盖 p/li/pre/code 等一切块型） */
function injectCursor(node: ReactNode): ReactNode {
  if (typeof node === 'string') {
    if (!node.includes(CURSOR_SENTINEL)) return node;
    const parts = node.split(CURSOR_SENTINEL);
    return parts.map((part, i) => (
      <Fragment key={i}>
        {part}
        {i < parts.length - 1 && <span className="stream-cursor" aria-hidden="true" />}
      </Fragment>
    ));
  }
  if (Array.isArray(node)) {
    return node.map((child, i) => <Fragment key={i}>{injectCursor(child)}</Fragment>);
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<{ children?: ReactNode }>;
    return cloneWithInjectedChildren(el);
  }
  return node;
}

function cloneWithInjectedChildren(el: ReactElement<{ children?: ReactNode }>): ReactNode {
  return React.cloneElement(el, { children: injectCursor(el.props.children) });
}

interface Props {
  content: string;
  streaming?: boolean;
}

export const MarkdownBody = memo(function MarkdownBody({ content, streaming }: Props) {
  const prepared = useMemo(() => prepareStreamingMarkdown(content, streaming), [content, streaming]);
  const tree = useMemo(
    () => (
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>
        {prepared}
      </ReactMarkdown>
    ),
    [prepared],
  );
  return <div className="md-body">{streaming ? injectCursor(tree) : tree}</div>;
});
