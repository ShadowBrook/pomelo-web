import React from 'react';

/**
 * 单条消息的渲染隔离边界。
 *
 * 为什么必须有：消息体渲染（尤其 markdown 管线）抛错时，React 会卸载整棵根树；
 * Chat 页随之卸载，`useIMClient` 的清理逻辑断开 WebSocket，用户看到的连锁反应是
 * 所有流式气泡瞬间变成「已中断」——一次渲染 bug 被放大成"连接断了"。
 * 边界把故障限制在单条消息内：降级为纯文本，连接与其余消息不受影响。
 */
interface Props {
  /** 降级时显示的纯文本（通常是消息原文，保证内容不丢） */
  fallback: string;
  /** 变化时重置边界（同一气泡升级为正式消息后应重新尝试渲染） */
  resetKey?: string;
  children: React.ReactNode;
}

interface State {
  failed: boolean;
}

export class MessageErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    console.error('[MessageBubble] 消息渲染失败，已降级为纯文本', error);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render(): React.ReactNode {
    if (this.state.failed) {
      return <p className="whitespace-pre-wrap">{this.props.fallback}</p>;
    }
    return this.props.children;
  }
}
