import { useState, useCallback, useRef, useEffect } from 'react';
import { IMClient } from '@/sdk/client';
import { ConnectionState, IncomingMessage, StatusUpdate, MsgType, StreamChunk } from '@/sdk/types';
import type { FriendNotify, FriendDeleteNotify, GroupMessage, GroupMemberChangeNotify, GroupSyncSignal } from '@/sdk/types';
import { useChatStore, groupPullCursor, localInboxWatermark } from '@/stores/useChatStore';
import { useConversationStore } from '@/stores/useConversationStore';
import { useAuthStore } from '@/stores/useAuthStore';
import { useFriendStore } from '@/stores/useFriendStore';
import { useGroupStore } from '@/stores/useGroupStore';
import { useConnStore } from '@/stores/useConnStore';
import { useCallStore } from '@/stores/useCallStore';
import { toast } from '@/stores/useToastStore';
import { mediaPreview } from '@/sdk/media';
import { whenHydrated } from '@/utils/chatCache';

// 模块级单例
let clientInstance: IMClient | null = null;

/**
 * 获取当前 IMClient 单例。
 * 供 Store 在 action 中调用 SDK 方法（避免 Store 直接导入 useIMClient Hook）。
 * 循环依赖安全：useFriendStore 仅在 action 体内部运行时调用此函数，
 * 而非模块加载期；useIMClient 也仅在事件回调中引用 useFriendStore。
 */
export function getIMClient(): IMClient | null {
  return clientInstance;
}

/**
 * 群聊离线增量同步：**以本地最大 seq 作游标**拉 seq 之后的增量。
 *
 * 在重连/首次上线后对每个已加入的群调用（C2C 离线由 client 内部 _pullOfflineMessages 处理）。
 * 游标口径见 useChatStore.groupPullCursor：本地最大 seq 只会重复不会漏，重复的按 id 去重；
 * 若响应还有更多（离线期间攒了多页），继续往后拉，最多 MAX_CATCHUP_PAGES 页。
 * 不推进已读水位——已读回执由群 ACK 在用户查看消息后更新。
 */
const MAX_CATCHUP_PAGES = 20;
// 超大群轻量同步信令按群防抖合并窗口（ms），避免高频消息触发重叠拉取
const GROUP_SYNC_DEBOUNCE_MS = 150;
const groupSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleGroupSync(groupId: string): void {
  if (groupSyncTimers.has(groupId)) return;
  const timer = setTimeout(() => {
    groupSyncTimers.delete(groupId);
    syncGroupMessages(groupId);
  }, GROUP_SYNC_DEBOUNCE_MS);
  groupSyncTimers.set(groupId, timer);
}

export function syncGroupMessages(groupId: string): void {
  void (async () => {
    // 等本地恢复完成：游标是「本地最大 seq」，本地还没读出来时会误判成首次同步
    await whenHydrated();
    const client = getIMClient();
    if (!client) return;
    const state = useChatStore.getState();
    const known = state.messages[groupId] || [];
    const start = groupPullCursor(known);
    let cursor = start.cursor;
    let backward = start.backward;

    for (let page = 0; page < MAX_CATCHUP_PAGES; page++) {
      const res = await client.pullGroupMessages(groupId, cursor, 50, backward);
      const batch = res?.messages || [];
      if (batch.length === 0) return;

      const existing = useChatStore.getState().messages[groupId] || [];
      const existingIds = new Set(existing.map((m) => m.id));
      const fresh = batch.filter((m) => !existingIds.has(String(m.id)));
      if (fresh.length > 0) {
        const incoming = fresh.map((m) => ({
          id: String(m.id),
          senderId: m.senderId,
          recipientId: groupId,
          senderUserName: m.senderUserName,
          senderNickname: m.senderNickname,
          msgType: m.msgType as MsgType,
          content: m.content || '',
          status: 'delivered' as const,
          timestamp: m.createdAt || Date.now(),
          seq: m.seq,
        }));
        const merged = [...existing, ...incoming].sort((a, b) => a.timestamp - b.timestamp);
        useChatStore.setState({ messages: { ...useChatStore.getState().messages, [groupId]: merged } });
        // 更新会话最后一条消息 + 未读数（按最大时间选预览，backward 返回的是倒序）
        const newest = incoming.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
        useConversationStore.setState((s) => {
          const conv = s.conversations[groupId];
          if (!conv) return s;
          const isActive = s.activePeerId === groupId;
          return {
            conversations: {
              ...s.conversations,
              [groupId]: {
                ...conv,
                lastMessage: mediaPreview(newest.msgType, newest.content || ''),
                lastMessageTime: newest.timestamp,
                lastMessageId: newest.id,
                unreadCount: isActive ? 0 : conv.unreadCount + incoming.length,
              },
            },
          };
        });
      }

      // 拉最近一页（backward）只拉一次；正向拉取在还有更多时继续往后追
      if (backward || !res.hasMore) return;
      const maxSeq = batch.reduce((max, m) => Math.max(max, m.seq || 0), 0);
      if (maxSeq <= cursor) return;
      cursor = maxSeq;
      backward = false;
    }
  })().catch((err) => console.error(`群聊离线同步失败 groupId=${groupId}:`, err));
}

export function useIMClient() {
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [kickedReason, setKickedReason] = useState<string | null>(null);
  const userIdRef = useRef<string>('');

  const connect = useCallback((userId: string, token: string, userName?: string, nickname?: string) => {
    // 防止重复连接
    if (clientInstance && clientInstance.getState() !== 'disconnected') {
      clientInstance.disconnect();
    }

    userIdRef.current = userId;
    // 重置错误状态
    setErrorMessage(null);
    setKickedReason(null);

    const client = new IMClient({
      // 网关地址：优先 VITE_WS_URL；否则按页面协议派生并走同源 /ws 代理
      // （Vite 开发代理到网关 wss，浏览器免信任自签证书；局域网手机同样适用）
      url: import.meta.env.VITE_WS_URL
        || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`,
      maxReconnectAttempts: 10,
      heartbeatInterval: 30000,
    });

    // C2C 离线水位 = 本地已存消息里最大的收件箱 seq：登录后只拉这之后的，
    // 不再把收件箱（最多 50 条一页）从头同步一遍
    client.setSyncSeq(localInboxWatermark(userId));

    // 注册事件监听 —— 使用 getState() 避免闭包捕获旧 state
    client.on('message', (msg: IncomingMessage) => {
      useChatStore.getState().onIncomingMessage(msg);
      useConversationStore.getState().onNewMessage(msg, userId);
    });

    // LLM 流式分片：只进 chat store 建流式气泡（打字机），不碰会话预览/未读——
    // 收尾正式消息走 'message' 事件时才计未读、更新预览并按同 id 升级气泡
    client.on('stream', (chunk: StreamChunk) => {
      useChatStore.getState().onStreamChunk(chunk);
    });

    client.on('statusChange', (update: StatusUpdate) => {
      useChatStore.getState().onStatusChange(update);
    });

    client.on('connectionChange', (state: ConnectionState) => {
      useConnStore.getState().set(state);
      setConnectionState(state);
      if (state === 'disconnected') {
        // 断连即中断：仍在流式的气泡标注「已中断」（bot 后续收尾的正式消息
        // 由重连后的离线同步拉回，按同 id 原地升级覆盖）
        useChatStore.getState().markStreamingInterrupted();
      }
      if (state === 'connected') {
        // 群列表：登录/重连后即拉取。之前只在"群聊"页签挂载时才拉，
        // 直接从会话列表进群聊时 groups 为空 → 群名/群主都显示成数字 ID
        client.getMyGroups()
          .then((list) => {
            useGroupStore.getState().setGroups(list);
            // 群名以服务端列表为准回填会话昵称：改名可能发生在别的端/本机离线期间，
            // 那时只有推送或什么都没有，不回填的话会话列表会一直停在旧群名
            useConversationStore.getState().applyGroupNames(list);
            for (const g of list) {
              // 群聊离线增量（首次登录时序：连接先建立、群列表后到，旧逻辑在此处会空跑）
              syncGroupMessages(g.groupId);
            }
          })
          .catch((err) => {
            console.error('群列表加载失败:', err);
            // 兜底：已知的群仍做离线增量同步
            const groups = useGroupStore.getState().groups;
            for (const gid of Object.keys(groups)) {
              syncGroupMessages(gid);
            }
          });
      }
    });

    client.on('kicked', (reason: string) => {
      console.warn('Kicked:', reason);
      setKickedReason(reason);
      // 触发登出
      useAuthStore.getState().logout();
    });

    client.on('authExpired', (reason: string) => {
      console.warn('Auth expired:', reason);
      setKickedReason(reason);
      useAuthStore.getState().logout();
    });

    client.on('error', (err: Error) => {
      console.error('IMClient error:', err);
      setErrorMessage(err.message);
      // 3 秒后清除
      setTimeout(() => setErrorMessage(null), 3000);
    });

    // 好友相关 Notify 事件 —— 桥接到 useFriendStore
    client.on('friendRequest', (notify: FriendNotify) => {
      useFriendStore.getState().onFriendRequestReceived(notify);
    });

    client.on('friendAccepted', (notify: FriendNotify) => {
      useFriendStore.getState().onFriendAccepted(notify);
    });

    client.on('friendDeleted', (notify: FriendDeleteNotify) => {
      useFriendStore.getState().onFriendDeleted(notify);
    });

    // 超大群读扩散轻量信令：不含正文，合并防抖后触发增量拉取
    client.on('groupSync', (signal: GroupSyncSignal) => {
      const { groupId, seq, name } = signal;
      const conv = useConversationStore.getState().conversations[groupId];
      if (!conv) {
        const groupName = name || useGroupStore.getState().groups[groupId]?.name || groupId;
        useConversationStore.getState().createConversation(groupId, groupName, '', 'group');
      }
      if (seq > 0) {
        const known = useChatStore.getState().messages[groupId] || [];
        const maxSeq = known.reduce((m, item) => Math.max(m, item.seq || 0), 0);
        if (maxSeq >= seq) return;
      }
      scheduleGroupSync(groupId);
    });

    // 群聊相关事件
    client.on('groupMessage', (msg: GroupMessage) => {
      const groupId = msg.groupId;
      const state = useConversationStore.getState();
      const conv = state.conversations[groupId];
      // 群名优先用推送携带的 name，其次群列表缓存；都没有才回退 groupId
      const groupName = msg.name || useGroupStore.getState().groups[groupId]?.name || msg.groupId;
      // 自己（另一端）发的消息回推：更新预览但不加未读
      const isSelfMessage = !!msg.senderId && msg.senderId === userIdRef.current;
      if (!conv) {
        useConversationStore.getState().createConversation(groupId,
          groupName, '', 'group');
      } else {
        // 直接增量更新群会话（不走 onNewMessage 避免 peerId 算成 sender）
        const isActive = state.activePeerId === groupId;
        const lastMessage = mediaPreview(msg.msgType, msg.content || '');
        useConversationStore.setState((s) => ({
          conversations: {
            ...s.conversations,
            [groupId]: {
              ...s.conversations[groupId],
              // 修正历史 bug：之前把 groupId 当昵称创建了会话，这里替换为群名
              nickname: s.conversations[groupId].nickname === msg.groupId ? groupName : s.conversations[groupId].nickname,
              lastMessage,
              lastMessageTime: msg.createdAt || Date.now(),
              lastMessageId: String(msg.id),
              unreadCount: isActive || isSelfMessage
                ? s.conversations[groupId].unreadCount
                : s.conversations[groupId].unreadCount + 1,
              mentionedMe: msg.mentions?.includes(userIdRef.current ?? '')
                ? true
                : s.conversations[groupId].mentionedMe,
            },
          },
        }));
      }
      // 写入消息到 chat store（key = groupId，不走 addMessage 避免 peerId 算成 sender）
      useChatStore.setState((s) => {
        const existing = s.messages[groupId] || [];
        // 按 id 或 clientMsgId 合并：本机乐观气泡已在时（多端回推先于
        // C2G_RESP 到达的竞态）原地替换 id，不新增气泡
        const idx = existing.findIndex(
          (m) => m.id === String(msg.id)
            || (!!msg.clientMsgId && (m.id === msg.clientMsgId || m.clientMsgId === msg.clientMsgId)),
        );
        if (idx !== -1) {
          const cur = existing[idx];
          const merged = {
            ...cur,
            id: String(msg.id),
            clientMsgId: cur.clientMsgId ?? msg.clientMsgId,
            seq: msg.seq || cur.seq,
            status: cur.status === 'sending' ? ('sent' as const) : cur.status,
          };
          const next = [...existing];
          next[idx] = merged;
          return { messages: { ...s.messages, [groupId]: next } };
        }
        const newMsg = {
          id: String(msg.id),
          senderId: msg.senderId,
          recipientId: groupId,
          senderUserName: msg.senderUserName,
          senderNickname: msg.senderNickname,
          msgType: msg.msgType as any,
          content: msg.content || '',
          status: 'delivered' as const,
          timestamp: msg.createdAt || Date.now(),
          seq: msg.seq,
        };
        return {
          messages: {
            ...s.messages,
            [groupId]: [...existing, newMsg].sort((a, b) => a.timestamp - b.timestamp),
          },
        };
      });
    });

    client.on('groupMemberChange', (notify: GroupMemberChangeNotify) => {
      // 群被解散：清本地群、成员与会话（历史消息保留在服务端），关聊天窗由组件自行响应
      if (notify.type === 'DISSOLVED') {
        useGroupStore.getState().removeGroup(notify.groupId);
        useGroupStore.getState().markRemoved(notify.groupId);
        useGroupStore.getState().removeMember(notify.groupId, notify.userId);
        useConversationStore.getState().removeConversation(notify.groupId);
        toast('该群已被群主解散');
        return;
      }
      // 群信息修改（群名/公告）：通知扇出到全体成员的各端（含操作者自己的其他端），
      // 就地刷新，多端即时回显
      if (notify.type === 'INFO_UPDATED' && (notify.name !== undefined || notify.description !== undefined)) {
        const patch: { name?: string; description?: string } = {};
        if (notify.name !== undefined) patch.name = notify.name;
        if (notify.description !== undefined) patch.description = notify.description;
        useGroupStore.getState().updateGroup(notify.groupId, patch);
        if (notify.name !== undefined) {
          const name = notify.name;
          useConversationStore.setState((s) => {
            const conv = s.conversations[notify.groupId];
            if (!conv) return s;
            return {
              conversations: {
                ...s.conversations,
                [notify.groupId]: { ...conv, nickname: name },
              },
            };
          });
        }
        return;
      }
      // 群主转让：刷新群列表（ownerId）与成员角色缓存
      if (notify.type === 'OWNER_TRANSFERRED') {
        client.getMyGroups()
          .then((groups) => useGroupStore.getState().setGroups(groups))
          .catch((err) => console.error('刷新群列表失败:', err));
        client.getGroupMembers(notify.groupId)
          .then((members) => useGroupStore.getState().setMembers(notify.groupId, members))
          .catch((err) => console.error('刷新群成员失败:', err));
        if (notify.userId === userIdRef.current) {
          toast('你现在是该群的群主了');
        }
        return;
      }
      // LEFT/KICKED 移除成员；INVITED/JOINED 等刷新群成员列表
      if (notify.type === 'LEFT' || notify.type === 'KICKED') {
        useGroupStore.getState().removeMember(notify.groupId, notify.userId);
        // 自己被移出群：整群从列表移除并打上只读标记（会话与历史消息保留）
        if (notify.userId === userIdRef.current) {
          useGroupStore.getState().removeGroup(notify.groupId);
          useGroupStore.getState().markRemoved(notify.groupId);
          toast('你已被移出该群');
        }
      } else {
        // 自己被重新邀请入群：恢复群列表（setGroups 会清掉移出标记）
        if (notify.userId === userIdRef.current) {
          client.getMyGroups()
            .then((groups) => useGroupStore.getState().setGroups(groups))
            .catch((err) => console.error('刷新群列表失败:', err));
        }
        client.getGroupMembers(notify.groupId)
          .then((members) => useGroupStore.getState().setMembers(notify.groupId, members))
          .catch((err) => console.error('刷新群成员失败:', err));
      }
    });

    // 音视频通话事件（振铃/接通/结束）→ 通话状态机
    client.on('callEvent', (event) => {
      void useCallStore.getState().onCallEvent(event);
    });

    // 发起连接
    // Fix: 捕获 connect Promise 的 rejection，避免 onerror 触发 reject 时
    // 产生 Uncaught (in promise) Error: WebSocket error
    client.connect(userId, token, userName, nickname).catch((err) => {
      console.error('[useIMClient] connect failed:', err);
      setErrorMessage(err?.message || '连接失败');
    });
    clientInstance = client;
    setConnectionState('connecting');
  }, []);

  const disconnect = useCallback(() => {
    if (clientInstance) {
      clientInstance.disconnect();
      clientInstance = null;
      setConnectionState('disconnected');
    }
  }, []);

  const sendMessage = useCallback((params: { recipientId: string; msgType: MsgType; content: string }) => {
    if (!clientInstance) {
      throw new Error('IMClient not connected');
    }
    return clientInstance.sendMessage(params);
  }, []);

  const markSeen = useCallback((messageIds: string[]) => {
    if (clientInstance) {
      clientInstance.markSeen(messageIds);
    }
  }, []);

  // 好友操作：转发到 SDK 单例（供组件直接调用；Store 通过 getIMClient 调用）
  const searchUsers = useCallback((keyword: string) => {
    if (!clientInstance) {
      return Promise.reject(new Error('IMClient not connected'));
    }
    return clientInstance.searchUsers(keyword);
  }, []);

  const addFriend = useCallback((friendId: string) => {
    if (!clientInstance) {
      return Promise.reject(new Error('IMClient not connected'));
    }
    return clientInstance.addFriend(friendId);
  }, []);

  const acceptFriend = useCallback((friendId: string) => {
    if (!clientInstance) {
      return Promise.reject(new Error('IMClient not connected'));
    }
    return clientInstance.acceptFriend(friendId);
  }, []);

  const deleteFriend = useCallback((friendId: string) => {
    if (!clientInstance) {
      return Promise.reject(new Error('IMClient not connected'));
    }
    return clientInstance.deleteFriend(friendId);
  }, []);

  const sendGroupMessage = useCallback((groupId: string, msgType: MsgType, content: string) => {
    if (!clientInstance) throw new Error('IMClient not connected');
    return clientInstance.sendGroupMessage(groupId, msgType, content);
  }, []);

  const pullGroupMessages = useCallback((groupId: string, cursor: number, limit: number, backward: boolean) => {
    if (!clientInstance) throw new Error('IMClient not connected');
    return clientInstance.pullGroupMessages(groupId, cursor, limit, backward);
  }, []);

  const sendGroupAck = useCallback((groupId: string, lastReadSeq: number) => {
    if (clientInstance) clientInstance.sendGroupAck(groupId, lastReadSeq);
  }, []);

  // 组件卸载时断开
  useEffect(() => {
    return () => {
      if (clientInstance) {
        clientInstance.disconnect();
        clientInstance = null;
      }
    };
  }, []);

  return {
    connectionState,
    errorMessage,
    kickedReason,
    connect,
    disconnect,
    sendMessage,
    markSeen,
    searchUsers,
    addFriend,
    acceptFriend,
    deleteFriend,
    sendGroupMessage,
    pullGroupMessages,
    sendGroupAck,
    client: clientInstance,
  };
}
