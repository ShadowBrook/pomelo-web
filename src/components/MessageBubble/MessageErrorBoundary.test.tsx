import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageErrorBoundary } from './MessageErrorBoundary';

/**
 * 边界本身只覆盖正常渲染路径（renderToStaticMarkup 不支持错误边界回调）；
 * 抛错降级行为由 React 运行时保证，真实触发路径已用浏览器/控制台观察。
 * 这里守住「正常消息原样渲染、fallback 不被误用」。
 */
describe('MessageErrorBoundary', () => {
  it('正常渲染时原样透出子节点', () => {
    const html = renderToStaticMarkup(
      <MessageErrorBoundary fallback="兜底文本">
        <p>正文</p>
      </MessageErrorBoundary>,
    );
    expect(html).toContain('<p>正文</p>');
    expect(html).not.toContain('兜底文本');
  });
});
