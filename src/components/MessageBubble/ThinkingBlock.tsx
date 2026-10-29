import { memo, useState } from 'react';
import type { ChatMessage } from '@/stores/useChatStore';

/**
 * LLM 思考过程折叠区（瞬态内容，随升级消失）。
 *
 * 思考中（尚无正文）默认展开，同时充当 typing 指示——reasoning 阶段可能持续
 * 数十秒且没有任何正文分片；首片正文到达（reasoningMs 定格）后自动收起为
 * 「已思考 N 秒」，可手动展开回看。
 */
export const ThinkingBlock = memo(function ThinkingBlock({ message }: { message: ChatMessage }) {
  // 手动开合优先；未动过时跟随流式状态（思考中展开、出正文即收起）
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  if (!message.reasoning) return null;
  const autoOpen = !!message.streaming && !message.content && message.reasoningMs == null;
  const open = userToggled ?? autoOpen;
  const seconds = message.reasoningMs != null
    ? Math.max(1, Math.round(message.reasoningMs / 1000))
    : null;

  return (
    <div className="mb-1 rounded bg-black/[0.04] px-2 py-1" style={{ maxWidth: 260 }}>
      <div
        className="flex items-center gap-1 cursor-pointer text-[11px] text-text-sub select-none"
        onClick={() => setUserToggled(!open)}
      >
        <span className="w-2 inline-block">{open ? '▾' : '▸'}</span>
        <span data-testid="thinking-label">
          {open ? '思考过程' : seconds ? `已思考 ${seconds} 秒` : '思考中…'}
        </span>
      </div>
      {open && (
        <div className="mt-1 text-[11px] leading-relaxed text-text-sub whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
          {message.reasoning}
          {autoOpen && <span className="stream-cursor" aria-hidden="true" />}
        </div>
      )}
    </div>
  );
});
