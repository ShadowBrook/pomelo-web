import { useEffect, useRef } from 'react';
import { ChatMessage } from '@/stores/useChatStore';
import { MsgType } from '@/sdk/types';
import { callRecordIsSelf } from '@/sdk/media';
import { MessageBubble } from '@/components/MessageBubble';
import { formatMsgTime } from '@/utils/imTime';

interface Props {
  messages: ChatMessage[];
  currentUserId: string;
  /** 会话对端（单聊=对方 userId；群聊=groupId），透传给气泡解析发送者头像 */
  peerId?: string;
  onRetry?: (messageId: string) => void;
  onLoadMore?: () => void;
  loadingHistory?: boolean;
  hasMore?: boolean;
  isGroup?: boolean;
  onReadClick?: (messageId: string, seq: number) => void;
  /** 群聊已读人数（seq → 人数），透传给气泡 */
  readCounts?: Record<number, number>;
  /** 群成员总数（含自己），用于判断全部已读 */
  groupMemberCount?: number;
  onReply?: (m: ChatMessage) => void;
  onForward?: (m: ChatMessage) => void;
  selecting?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (m: ChatMessage) => void;
  onStartSelect?: (m: ChatMessage) => void;
}

function shouldShowTimeDivider(prev: ChatMessage | null, curr: ChatMessage): boolean {
  if (!prev) return true;
  return curr.timestamp - prev.timestamp > 5 * 60 * 1000;
}

export function MessageList({
  messages,
  currentUserId,
  peerId,
  onRetry,
  onLoadMore,
  loadingHistory = false,
  hasMore = false,
  isGroup,
  onReadClick,
  readCounts,
  groupMemberCount,
  onReply,
  onForward,
  selecting,
  selectedIds,
  onToggleSelect,
  onStartSelect,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  // 加载历史前的滚动位置（用于加载完成后恢复，避免内容跳动）
  const prevScrollHeightRef = useRef(0);
  const prevScrollTopRef = useRef(0);
  // 一次「加载更早历史」的完整生命周期：触发时置位，恢复滚动位置后清除。
  // 期间忽略 scroll 事件（恢复位置本身也会产生 scrollTop<50 的滚动事件，不当触发源）
  const pendingLoadRef = useRef(false);
  const pendingLoadTimerRef = useRef<number | undefined>(undefined);
  // 历史页恢复后压制同一次提交里的自动滚底：恢复 effect 与自动滚底 effect 在同一次
  // 提交中先后执行，恢复先把标记清零的话，自动滚底会误判为新消息把视口拽回底部
  const suppressAutoScrollRef = useRef(false);

  // 滚动事件：到顶部时触发加载更早的历史
  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (!el) return;
    if (pendingLoadRef.current) return;
    // 50px 阈值，避免边界抖动
    if (el.scrollTop < 50 && onLoadMore && !loadingHistory && hasMore) {
      // 保存加载前的滚动尺寸，便于加载后恢复
      pendingLoadRef.current = true;
      prevScrollHeightRef.current = el.scrollHeight;
      prevScrollTopRef.current = el.scrollTop;
      // 兜底：store 早退（如连接断开）不会走 loadingHistory 周期，超时后自行解锁
      window.clearTimeout(pendingLoadTimerRef.current);
      pendingLoadTimerRef.current = window.setTimeout(() => { pendingLoadRef.current = false; }, 15000);
      onLoadMore();
    }
  };

  // 历史加载完成（loadingHistory 从 true 变 false）时恢复滚动位置
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!loadingHistory && pendingLoadRef.current) {
      const newScrollHeight = el.scrollHeight;
      el.scrollTop = newScrollHeight - prevScrollHeightRef.current + prevScrollTopRef.current;
      prevScrollHeightRef.current = 0;
      prevScrollTopRef.current = 0;
      suppressAutoScrollRef.current = true;
      pendingLoadRef.current = false;
      window.clearTimeout(pendingLoadTimerRef.current);
    }
  }, [loadingHistory]);

  // 新消息到达时自动滚动到底部；历史加载恢复期间不滚动，避免跳动。
  // LLM 流式期间气泡内容增长不改 messages.length，改跟最后一条的流式内容长度走
  const lastMsg = messages[messages.length - 1];
  const streamingLen = lastMsg?.streaming ? lastMsg.content.length : 0;
  useEffect(() => {
    if (pendingLoadRef.current) return;
    if (suppressAutoScrollRef.current) {
      suppressAutoScrollRef.current = false;
      return;
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, streamingLen]);

  // 内容不足一屏时容器没有可滚动高度，scroll 事件永远不会触发，顶部的
  // 「滚到顶加载历史」就成了一条死路（典型：会话里只有刚推送来的一条通话记录，
  // 服务端明明还有历史却永远拉不下来）。渲染后主动补拉一页，补完再判断，
  // 直到内容可滚动或服务端确认没有更早的。
  const autoFillRef = useRef(-1);
  useEffect(() => {
    autoFillRef.current = -1;
  }, [peerId]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !onLoadMore || loadingHistory || !hasMore) return;
    // 空会话由 openConversation 拉首页，这里只管「有内容但不满一屏」
    if (messages.length === 0 || pendingLoadRef.current) return;
    if (el.scrollHeight > el.clientHeight) return;
    // 上一次补拉没有带来任何新消息（全重复/失败）就停手，避免同一游标无限重试
    if (autoFillRef.current === messages.length) return;
    autoFillRef.current = messages.length;
    pendingLoadRef.current = true;
    prevScrollHeightRef.current = el.scrollHeight;
    prevScrollTopRef.current = el.scrollTop;
    window.clearTimeout(pendingLoadTimerRef.current);
    pendingLoadTimerRef.current = window.setTimeout(() => { pendingLoadRef.current = false; }, 15000);
    onLoadMore();
  }, [messages.length, loadingHistory, hasMore, onLoadMore, peerId]);

  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-text-sub text-sm bg-chat-bg">
        {loadingHistory ? '加载历史消息...' : '暂无消息记录'}
      </div>
    );
  }

  return (
    <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto py-3 bg-chat-bg">
      {/* 顶部状态：加载中提示 / 服务端确认无更早历史 */}
      {loadingHistory && (
        <div className="text-center py-2">
          <span className="text-xs text-text-sub">加载历史消息...</span>
        </div>
      )}
      {!loadingHistory && !hasMore && (
        <div className="text-center py-2">
          <span className="text-xs text-text-sub">没有更早的消息了</span>
        </div>
      )}
      {messages.map((msg, idx) => {
        const prev = idx > 0 ? messages[idx - 1] : null;
        const showTime = shouldShowTimeDivider(prev, msg);
        // 通话记录（SYSTEM）的气泡方向由服务端 outgoing 标记决定；
        // 旧数据无标记（null）或普通消息回退按 senderId 判断。
        // '__self__' 是 sendText 里的占位，实际比较时需匹配当前用户
        const callSelf = msg.msgType === MsgType.SYSTEM ? callRecordIsSelf(msg.content) : null;
        const isSelf = callSelf ?? (msg.senderId === currentUserId || msg.senderId === '__self__');

        return (
          <div key={msg.id}>
            <div className={`mb-1 ${isSelf ? 'text-right pr-[52px]' : 'text-left pl-[52px]'}`}>
              {showTime && <span className="text-[11px] text-text-sub">{formatMsgTime(msg.timestamp)}</span>}
            </div>
            <MessageBubble message={msg} isSelf={isSelf} peerId={peerId} onRetry={onRetry} isGroup={isGroup} onReadClick={onReadClick} readCount={readCounts?.[msg.seq ?? -1]} groupMemberCount={groupMemberCount} onReply={onReply} onForward={onForward} selecting={selecting} selected={selectedIds?.has(msg.id)} onToggleSelect={onToggleSelect} onStartSelect={onStartSelect} />
          </div>
        );
      })}
      <div ref={bottomRef} />
    </div>
  );
}
