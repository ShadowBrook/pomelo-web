import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * 本地缓存接入 store 后的行为回归：
 *   - 恢复：登录时从 IndexedDB 取回历史，且不把刚读出来的这页原样回写
 *   - 翻页：本地能翻到的历史不打服务端（这正是「减少服务端压力」的落点）
 *   - 游标：群增量从本地最大 seq 往后拉；账号水位只算收到的 c2c 消息
 *   - 落库：store 变更自动增量写库；登出整库清空
 */

const { fakeClient } = vi.hoisted(() => ({
  fakeClient: {
    pullHistory: vi.fn(),
    pullGroupMessages: vi.fn(),
  },
}));

vi.mock('@/hooks/useIMClient', () => ({ getIMClient: () => fakeClient }));

import * as idb from '@/utils/idb';
import { MsgType } from '@/sdk/types';
import { useChatStore, groupPullCursor, localInboxWatermark } from './useChatStore';
import { useConversationStore } from './useConversationStore';
import { useAuthStore } from './useAuthStore';

const writeSpy = vi.spyOn(idb, 'messagesWrite');

function row(peerId: string, id: string, timestamp: number, overrides: Partial<idb.StoredMessage> = {}): idb.StoredMessage {
  return {
    peerId,
    id,
    senderId: 'peer-1',
    recipientId: 'me',
    msgType: 1,
    content: 'hi',
    status: 'seen',
    timestamp,
    ...overrides,
  };
}

beforeEach(async () => {
  await idb.wipeMessages();
  await idb.kvDelete('cache:owner');
  await idb.kvDeletePrefix('snap:');
  useChatStore.setState({ messages: {}, hasMoreHistory: {}, loadingHistory: {}, groupReadStates: {} });
  useConversationStore.setState({ conversations: {}, activePeerId: null });
  vi.clearAllMocks();
});

describe('增量游标', () => {
  it('群聊：本地最大 seq 作游标；本地为空时拉最近一页', () => {
    const msgs = [
      { id: 'a', senderId: 'u1', recipientId: 'g', msgType: 1, content: '', status: 'seen', timestamp: 1, seq: 7 },
      { id: 'b', senderId: 'u1', recipientId: 'g', msgType: 1, content: '', status: 'seen', timestamp: 2, seq: 12 },
    ] as never;
    expect(groupPullCursor(msgs)).toEqual({ cursor: 12, backward: false });
    expect(groupPullCursor([])).toEqual({ cursor: 0, backward: true });
  });

  it('账号水位只算收到的单聊消息：排除自己发的与群消息', () => {
    useConversationStore.setState({
      conversations: {
        'peer-1': { peerId: 'peer-1', type: 'c2c', nickname: 'p1', avatar: '', lastMessage: '', lastMessageTime: 0, unreadCount: 0 },
        g1: { peerId: 'g1', type: 'group', nickname: 'g1', avatar: '', lastMessage: '', lastMessageTime: 0, unreadCount: 0 },
      },
    });
    useChatStore.setState({
      messages: {
        'peer-1': [
          { id: 'r1', senderId: 'peer-1', recipientId: 'me', msgType: 1, content: '', status: 'seen', timestamp: 1, seq: 5 },
          { id: 'own', senderId: 'me', recipientId: 'peer-1', msgType: 1, content: '', status: 'seen', timestamp: 2, seq: 99 },
        ],
        g1: [
          { id: 'gm', senderId: 'peer-2', recipientId: 'g1', msgType: 1, content: '', status: 'seen', timestamp: 3, seq: 1000 },
        ],
      } as never,
    });
    expect(localInboxWatermark('me')).toBe(5);
  });
});

describe('恢复与落库', () => {
  it('登录恢复：读回本地历史、标记可继续上翻，且不重复写库', async () => {
    await idb.messagesWrite([row('peer-1', 'm1', 1000), row('peer-1', 'm2', 2000)], []);
    useAuthStore.setState({
      user: { userId: 'me', userName: 'me', nickname: 'me', avatar: '', signature: '' },
      token: 't',
      isLoggedIn: true,
    });
    useConversationStore.setState({
      conversations: {
        'peer-1': { peerId: 'peer-1', type: 'c2c', nickname: 'p1', avatar: '', lastMessage: '', lastMessageTime: 2000, unreadCount: 0 },
      },
    });

    writeSpy.mockClear();
    await useChatStore.getState().hydrateFromDb();

    const state = useChatStore.getState();
    expect(state.messages['peer-1']?.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(state.hasMoreHistory['peer-1']).toBe(true);
    // 刚读出来的这页不再写回去（否则每次刷新都把整页重写一遍）
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('store 变更自动增量落库', async () => {
    useChatStore.setState((s) => ({
      messages: {
        ...s.messages,
        'peer-7': [
          { id: 'live-1', senderId: 'peer-7', recipientId: 'me', msgType: 1, content: 'live', status: 'delivered', timestamp: 1234 },
        ],
      },
    }));
    await vi.waitFor(async () => {
      const rows = await idb.messagesLatest('peer-7', 10);
      expect(rows.map((r) => r.id)).toEqual(['live-1']);
    });
  });

  it('登出清空本地库', async () => {
    await idb.messagesWrite([row('peer-5', 'x1', 10)], []);
    useChatStore.getState().clearAll();
    await vi.waitFor(async () => expect(await idb.messagesLatest('peer-5', 10)).toHaveLength(0));
  });
});

describe('历史翻页：先本地、后服务端', () => {
  it('本地满一页时完全不打扰服务端', async () => {
    const older = Array.from({ length: 60 }, (_, i) => row('peer-8', `old-${i}`, 100 + i));
    await idb.messagesWrite(older, []);
    useChatStore.setState({
      messages: {
        'peer-8': [
          { id: 'new-1', senderId: 'peer-8', recipientId: 'me', msgType: 1, content: 'new', status: 'seen', timestamp: 900 },
        ],
      },
      hasMoreHistory: {},
      loadingHistory: {},
    });

    await useChatStore.getState().loadMoreHistory('peer-8', 'c2c');
    expect(fakeClient.pullHistory).not.toHaveBeenCalled();
    const ids = useChatStore.getState().messages['peer-8'].map((m) => m.id);
    // 本地补进来一页（50 条）：最旧的 10 条留待下一次继续本地翻
    expect(ids).toHaveLength(51);
    expect(ids[0]).toBe('old-10');
    expect(useChatStore.getState().loadingHistory['peer-8']).toBe(false);
  });

  it('本地不足一页时同一次动作里回落服务端，且游标前移到最新的最旧一条', async () => {
    await idb.messagesWrite([row('peer-9', 'old-1', 100), row('peer-9', 'old-2', 200)], []);
    useChatStore.setState({
      messages: {
        'peer-9': [
          { id: 'new-1', senderId: 'peer-9', recipientId: 'me', msgType: 1, content: 'new', status: 'seen', timestamp: 500 },
        ],
      },
      hasMoreHistory: {},
      loadingHistory: {},
    });
    fakeClient.pullHistory.mockResolvedValue({
      messages: [
        { id: 'srv-1', senderId: 'peer-9', recipientId: 'me', msgType: 1, content: 'older', createdAt: 50, seq: 1 } as never,
      ],
      hasMore: true,
      code: 0,
      message: '',
    });

    await useChatStore.getState().loadMoreHistory('peer-9', 'c2c');
    expect(fakeClient.pullHistory).toHaveBeenCalledTimes(1);
    // 游标 = 本地补完之后的当前最旧一条（100），而不是调用开始时的 500
    expect(fakeClient.pullHistory.mock.calls[0][1]).toBe(100);
    // 本地 id 不是服务端数字 id（未同步的乐观气泡等）：不带 id 游标，退化为纯时间游标
    expect(fakeClient.pullHistory.mock.calls[0][2]).toBe('');
    expect(useChatStore.getState().messages['peer-9'].map((m) => m.id)).toEqual([
      'srv-1', 'old-1', 'old-2', 'new-1',
    ]);

    // 本地已翻到底：下次直接走服务端
    fakeClient.pullHistory.mockClear();
    await useChatStore.getState().loadMoreHistory('peer-9', 'c2c');
    expect(fakeClient.pullHistory).toHaveBeenCalledTimes(1);

    // 服务端说没有了（hasMore=false）：再滚也不再发请求
    fakeClient.pullHistory.mockClear();
    fakeClient.pullHistory.mockResolvedValue({ messages: [], hasMore: false, code: 0, message: '' });
    await useChatStore.getState().loadMoreHistory('peer-9', 'c2c');
    expect(fakeClient.pullHistory).toHaveBeenCalledTimes(1);
    fakeClient.pullHistory.mockClear();
    await useChatStore.getState().loadMoreHistory('peer-9', 'c2c');
    expect(fakeClient.pullHistory).not.toHaveBeenCalled();
  });

  it('服务端游标同时带上最旧一条的消息 id（同一毫秒的消息靠 id 决胜回退）', async () => {
    useChatStore.setState({
      messages: {
        'peer-10': [
          { id: '9007199254740993', senderId: 'peer-10', recipientId: 'me', msgType: 1, content: 'a', status: 'seen', timestamp: 300 },
          { id: '9007199254740995', senderId: 'peer-10', recipientId: 'me', msgType: 1, content: 'b', status: 'seen', timestamp: 300 },
          { id: 'new-1', senderId: 'peer-10', recipientId: 'me', msgType: 1, content: 'new', status: 'seen', timestamp: 500 },
        ],
      },
      hasMoreHistory: {},
      loadingHistory: {},
    });
    fakeClient.pullHistory.mockResolvedValue({ messages: [], hasMore: false, code: 0, message: '' });

    await useChatStore.getState().loadMoreHistory('peer-10', 'c2c');

    // 消息 id 超出 JS 安全整数范围，必须以字符串原样传递
    expect(fakeClient.pullHistory.mock.calls[0].slice(1, 3)).toEqual([300, '9007199254740993']);
  });
});

describe('打开会话：缓存薄时补拉首页（推送先到 / 首装无缓存）', () => {
  it('缓存只有推送来的单条消息时，仍拉最新一页并合并旧历史', async () => {
    useChatStore.setState({
      messages: {
        'peer-11': [
          {
            id: 'call-1', senderId: 'peer-11', recipientId: 'me', msgType: MsgType.SYSTEM,
            content: '{"kind":"call","durationMs":13000}', status: 'delivered', timestamp: 1000, seq: 3,
          },
        ],
      },
      hasMoreHistory: {},
      loadingHistory: {},
    });
    fakeClient.pullHistory.mockResolvedValue({
      messages: [
        { id: 'srv-old', senderId: 'peer-11', recipientId: 'me', msgType: 1, content: '更早的消息', createdAt: 500, seq: 1 } as never,
        { id: 'call-1', senderId: 'peer-11', recipientId: 'me', msgType: MsgType.SYSTEM, content: '{"kind":"call","durationMs":13000}', createdAt: 1000, seq: 3 } as never,
      ],
      hasMore: true,
      code: 0,
      message: '',
    });

    await useChatStore.getState().openConversation('peer-11', 'c2c');

    // 有缓存也不能跳过首页：否则只有一条消息时列表不可滚动，永远触发不了 loadMoreHistory
    expect(fakeClient.pullHistory).toHaveBeenCalledTimes(1);
    expect(fakeClient.pullHistory.mock.calls[0][1]).toBe(0);
    const state = useChatStore.getState();
    expect(state.messages['peer-11'].map((m) => m.id)).toEqual(['srv-old', 'call-1']);
    expect(state.hasMoreHistory['peer-11']).toBe(true);
  });

  it('缓存已满一页且不需要刷签名时，不额外打扰服务端', async () => {
    const fullPage = Array.from({ length: 50 }, (_, i) => ({
      id: `m-${i}`, senderId: 'peer-12', recipientId: 'me', msgType: 1,
      content: `msg-${i}`, status: 'seen' as const, timestamp: 100 + i,
    }));
    useChatStore.setState({
      messages: { 'peer-12': fullPage },
      hasMoreHistory: {},
      loadingHistory: {},
    });

    await useChatStore.getState().openConversation('peer-12', 'c2c');

    expect(fakeClient.pullHistory).not.toHaveBeenCalled();
  });

  it('首页拉取失败不把会话永久标成「没有更早的历史」', async () => {
    useChatStore.setState({
      messages: {
        'peer-13': [
          {
            id: 'call-1', senderId: 'peer-13', recipientId: 'me', msgType: MsgType.SYSTEM,
            content: '{}', status: 'delivered', timestamp: 1000, seq: 3,
          },
        ],
      },
      hasMoreHistory: {},
      loadingHistory: {},
    });
    fakeClient.pullHistory.mockResolvedValue({
      messages: [],
      hasMore: false,
      code: 500,
      message: '服务请求失败或超时',
    });

    await useChatStore.getState().openConversation('peer-13', 'c2c');

    const state = useChatStore.getState();
    expect(state.hasMoreHistory['peer-13']).toBeUndefined();
    expect(state.messages['peer-13'].map((m) => m.id)).toEqual(['call-1']);
  });
});
