import { lazy, Suspense, useCallback, useEffect } from 'react';
import { onLogoutCleanup, useAuthStore } from '@/stores/useAuthStore';
import { useCallStore } from '@/stores/useCallStore';
import { useIMClient } from '@/hooks/useIMClient';
import { useChatStore } from '@/stores/useChatStore';
import { useConversationStore } from '@/stores/useConversationStore';
import { openMostRecentConversation } from '@/stores/conversationActions';
import { useFriendStore } from '@/stores/useFriendStore';
import { useGroupStore } from '@/stores/useGroupStore';
import { useWindowStore } from '@/stores/useWindowStore';
import { useConnStore } from '@/stores/useConnStore';
import { useUnreadCount } from '@/hooks/useUnreadCount';
import { IMShell } from '@/components/IMShell';
import { ToastHost } from '@/components/ToastHost';

const CallOverlay = lazy(() => import('@/components/CallOverlay').then((m) => ({ default: m.CallOverlay })));

export default function ChatPage() {
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const callPhase = useCallStore((s) => s.phase);
  const { connect, disconnect, errorMessage, kickedReason } = useIMClient();
  const { totalUnread } = useUnreadCount();

  // 页面加载时连接 IM（useIMClient 仅此处调用——它有卸载断连副作用）
  // 顺序：先把 IndexedDB 里的本地缓存（消息/群/好友/已读水位）恢复出来，再连网关。
  // 这样首屏直接用本地数据渲染，网关侧只需要拉「本地最大 seq 之后」的增量；
  // 好友列表仍以服务端为准，本地只是首屏兜底（未进过"好友"页签也不会命中陌生人兜底）。
  useEffect(() => {
    if (!user || !token) return;
    let cancelled = false;
    void (async () => {
      await Promise.all([
        useChatStore.getState().hydrateFromDb(),
        useGroupStore.getState().hydrateFromDb(),
        useFriendStore.getState().hydrateFromDb(),
      ]);
      if (cancelled) return;
      connect(user.userId, token, user.userName, user.nickname);
      useFriendStore.getState().loadFriends(token);
      useFriendStore.getState().loadPendingRequests(token);
      // 默认打开的会话由另一个 effect 在挂载时切换（早于 connect），那时还没有
      // IMClient，openConversation 会直接返回；连上网关后补拉一次当前会话，
      // 否则刷新后首屏那个会话永远拿不到历史（缓存薄时尤其明显）。
      const activePeerId = useConversationStore.getState().activePeerId;
      if (activePeerId) {
        const type = useConversationStore.getState().conversations[activePeerId]?.type ?? 'c2c';
        void useChatStore.getState().openConversation(activePeerId, type);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, token, connect]);

  // 进入工作台：默认打开最近一个会话
  useEffect(() => {
    openMostRecentConversation();
  }, []);

  // 未读计数更新 title
  useEffect(() => {
    document.title = totalUnread > 0 ? `(${totalUnread}) Pomelo Chat` : 'Pomelo Chat';
  }, [totalUnread]);

  // 断线重连（主面板头部通信状态通过 useConnStore 触发）
  const handleReconnect = useCallback(() => {
    if (user && token) {
      disconnect();
      setTimeout(() => connect(user.userId, token, user.userName, user.nickname), 300);
    }
  }, [user, token, disconnect, connect]);

  useEffect(() => {
    useConnStore.getState().setReconnect(handleReconnect);
    return () => {
      useConnStore.getState().setReconnect(null);
    };
  }, [handleReconnect]);

  const clearSessionStores = useCallback(() => {
    disconnect();
    useChatStore.getState().clearAll();
    useConversationStore.getState().clearAll();
    useFriendStore.getState().clearAll();
    useGroupStore.getState().clearAll();
    useWindowStore.getState().clearAll();
  }, [disconnect]);

  // 被动登出（401 / kicked / authExpired）同样清理内存中的业务 Store
  useEffect(() => onLogoutCleanup(clearSessionStores), [clearSessionStores]);

  // 退出登录（MainPanel 底栏通过 useConnStore 触发）
  const handleLogout = useCallback(() => {
    // 1. 清除认证状态 → onLogoutCleanup 自动断开连接并清理所有业务 Store
    useAuthStore.getState().logout();
  }, []);

  useEffect(() => {
    useConnStore.getState().setLogout(handleLogout);
    return () => {
      useConnStore.getState().setLogout(null);
    };
  }, [handleLogout]);

  return (
    <div className="h-dvh w-screen overflow-hidden bg-panel pt-[env(safe-area-inset-top)]">
      {/* 错误提示 toast */}
      {errorMessage && (
        <div className="fixed top-4 right-4 bg-danger text-white px-4 py-2 rounded-lg shadow-lg z-[9999]">
          {errorMessage}
        </div>
      )}
      {/* 被踢下线提示 */}
      {kickedReason && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 bg-warn text-white px-4 py-2 rounded-lg shadow-lg z-[9999]">
          已下线：{kickedReason}
        </div>
      )}

      {/* 聊天界面填满整个视口 */}
      <IMShell />

      {/* 音视频通话浮层（仅在非空闲态按需加载 livekit-client） */}
      {callPhase !== 'idle' && (
        <Suspense fallback={null}>
          <CallOverlay />
        </Suspense>
      )}

      <ToastHost />
    </div>
  );
}
