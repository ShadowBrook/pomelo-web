import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownBody, prepareStreamingMarkdown } from './MarkdownBody';

/**
 * 流式 markdown 渲染回归：
 * 曾经的 bug——光标注入遍历整棵 React 树，把 <ReactMarkdown> 自身的 children
 * （markdown 源串）也替换成元素数组，触发 react-markdown 的
 * "Unexpected value ... for children prop, expected string" 断言。
 * 现在改为 hast 语法树注入，这里守住「不崩 + 光标位置正确 + 非流式无副作用」。
 */
describe('MarkdownBody 流式渲染', () => {
  it('流式渲染不抛断言：children 始终是字符串，光标以 span 形式出现在正文末尾', () => {
    const html = renderToStaticMarkup(<MarkdownBody content="你好，世界" streaming />);
    expect(html).toContain('你好，世界');
    expect(html).toContain('stream-cursor');
  });

  it('非流式：不注入光标，也不补围栏', () => {
    const html = renderToStaticMarkup(<MarkdownBody content="普通 **文本**" />);
    expect(html).toContain('<strong>文本</strong>');
    expect(html).not.toContain('stream-cursor');
  });

  it('光标落在块级结构内部（列表/代码块里也不外溢成独立段落）', () => {
    const html = renderToStaticMarkup(<MarkdownBody content={'- 第一项\n- 第二项'} streaming />);
    expect(html).toContain('<li>第二项<span class="stream-cursor"');
  });

  it('未闭合代码围栏：流式期间临时补闭合，尾部内容不被吞进代码块', () => {
    const prepared = prepareStreamingMarkdown('```js\nconst a = 1;', true);
    // 补一个闭合围栏，哨兵（光标）追加在闭合之后
    expect((prepared.match(/```/g) || []).length).toBe(2);
    expect(prepared).toContain('```\u2063');
    const html = renderToStaticMarkup(<MarkdownBody content={'```js\nconst a = 1;'} streaming />);
    expect(html).toContain('<code');
    // 补闭合后代码块正常结束，光标跟在后面而不是被吞进去
    expect(html).not.toContain('const a = 1;\u2063');
  });

  it('已闭合围栏不重复补：说明符内容原样保留', () => {
    const prepared = prepareStreamingMarkdown('```\ncode\n```', true);
    expect((prepared.match(/```/g) || []).length).toBe(2);
  });

  it('GFM 表格与单换行（remark-breaks）生效', () => {
    const table = renderToStaticMarkup(<MarkdownBody content={'| a | b |\n| - | - |\n| 1 | 2 |'} />);
    expect(table).toContain('<table>');
    const br = renderToStaticMarkup(<MarkdownBody content={'第一行\n第二行'} />);
    expect(br).toContain('<br');
  });
});
