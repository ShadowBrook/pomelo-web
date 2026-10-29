import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useChatStore } from './useChatStore';
import { MsgType, ContentKind } from '@/sdk/types';
import type { ChatMessage } from './useChatStore';
import type { IncomingMessage, StreamChunk } from '@/sdk/types';

/**
 * LLM 流式气泡生命周期回归：首片建气泡 → 分片追加（打字机）→ 正式消息同 id
 * 原地升级（全文覆盖 + 补 seq + 摘流式标记）；断连/超时中断只标注不删除，
 * 升级通道始终保留。流式全程不产生新消息计数（不进 onIncomingMessage）。
 * 思考分片（kind=REASONING）累计进瞬态思考区，升级时清除（不落库）。
 */

const STREAM_ID = '355239648642994176';
const BOT_ID = '777';
const ME_ID = '1';

function chunk(over: Partial<StreamChunk> = {}): StreamChunk {
  return {
    messageId: STREAM_ID,
    senderId: BOT_ID,
    recipientId: ME_ID,
    seqNo: 0,
    delta: '',
    kind: ContentKind.ANSWER,
    msgType: MsgType.TEXT,
    createdAt: 1700000000000,
    ...over,
  };
}

function formalMessage(over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    id: STREAM_ID,
    senderId: BOT_ID,
    recipientId: ME_ID,
    msgType: MsgType.TEXT,
    content: '你好，世界！这是完整回复。',
    seq: 1001,
    createdAt: 1700000001500,
    ...over,
  };
};

const msgsOf = (peerId = BOT_ID) => useChatStore.getState().messages[peerId] || [];

describe('useChatStore LLM 流式气泡', () => {
  beforeEach(() => useChatStore.getState().clearAll());

  afterEach(() => {
    vi.useRealTimers();
  });

  it('首片建流式气泡（无 seq），后续分片同 id 纯追加', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: '你好' }));
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 1, delta: '，世界' }));

    const msgs = msgsOf();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      id: STREAM_ID,
      senderId: BOT_ID,
      recipientId: ME_ID,
      msgType: MsgType.TEXT,
      content: '你好，世界',
      status: 'delivered',
      streaming: true,
      timestamp: 1700000000000,
    });
    expect(msgs[0].seq).toBeUndefined();
  });

  it('正式消息（pull 回来）同 id 原地升级：全文覆盖、补 seq、摘流式标记，不新增气泡', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: '你好，世界' }));
    useChatStore.getState().onIncomingMessage(formalMessage());

    const msgs = msgsOf();
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe('你好，世界！这是完整回复。');
    expect(msgs[0].seq).toBe(1001);
    expect(msgs[0].streaming).toBeUndefined();
  });

  it('升级后：重复正式消息不再入列，迟到的重发分片不再追加', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: '你好' }));
    useChatStore.getState().onIncomingMessage(formalMessage());

    useChatStore.getState().onIncomingMessage(formalMessage({ seq: 1001 }));
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 2, delta: '!!!' }));

    const msgs = msgsOf();
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe('你好，世界！这是完整回复。');
  });

  it('同 id 但内容为空串的正式消息不回退已有分片内容', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: '你好' }));
    useChatStore.getState().onIncomingMessage(formalMessage({ content: '' }));

    expect(msgsOf()[0].content).toBe('你好');
  });

  it('断连中断：标注 streamInterrupted 但保留内容与流式标记，升级通道保留', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: '说到一' }));
    useChatStore.getState().markStreamingInterrupted();

    let msgs = msgsOf();
    expect(msgs[0].streaming).toBe(true);
    expect(msgs[0].streamInterrupted).toBe(true);
    expect(msgs[0].content).toBe('说到一');

    // 中断后正式消息仍可升级（bot 其实收尾了、消息经重连离线同步回来）
    useChatStore.getState().onIncomingMessage(formalMessage());
    msgs = msgsOf();
    expect(msgs).toHaveLength(1);
    expect(msgs[0].streaming).toBeUndefined();
    expect(msgs[0].streamInterrupted).toBeUndefined();
    expect(msgs[0].content).toBe('你好，世界！这是完整回复。');
  });

  it('看门狗：30s 无分片未升级则标注中断；已升级的气泡到点不受影响', () => {
    vi.useFakeTimers();
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: 'a' }));
    vi.advanceTimersByTime(29_999);
    expect(msgsOf()[0].streamInterrupted).toBeUndefined();

    vi.advanceTimersByTime(1);
    expect(msgsOf()[0].streamInterrupted).toBe(true);

    // 已升级（streaming 摘除）后看门狗到点空跑，不会改动正式气泡
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 1, delta: 'b', messageId: 'stream-2' }));
    useChatStore.getState().onIncomingMessage(
      formalMessage({ id: 'stream-2', content: '全文', createdAt: 1700000002000 }),
    );
    vi.advanceTimersByTime(60_000);
    const done = msgsOf().find((m) => m.id === 'stream-2')!;
    expect(done.streaming).toBeUndefined();
    expect(done.streamInterrupted).toBeUndefined();
    expect(done.content).toBe('全文');
  });

  it('addMessage 同 id：流式气泡原地升级，正式气泡维持去重丢弃', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: '你好' }));

    const formal: ChatMessage = {
      id: STREAM_ID,
      senderId: BOT_ID,
      recipientId: ME_ID,
      msgType: MsgType.TEXT,
      content: '正式全文',
      status: 'seen',
      timestamp: 1700000001500,
      seq: 7,
    };
    useChatStore.getState().addMessage(formal);
    expect(msgsOf()).toHaveLength(1);
    expect(msgsOf()[0].content).toBe('正式全文');
    expect(msgsOf()[0].streaming).toBeUndefined();

    useChatStore.getState().addMessage({ ...formal, content: '重复投递' });
    expect(msgsOf()).toHaveLength(1);
    expect(msgsOf()[0].content).toBe('正式全文');
  });

  it('流式气泡归档在 bot 会话名下（peerId = senderId），与本人其他会话互不干扰', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, delta: 'only-bot' }));
    expect(msgsOf()).toHaveLength(1);
    expect(useChatStore.getState().messages['other-peer']).toBeUndefined();
  });

  it('思考分片累计进 reasoning、正文分片累计进 content，首片正文定格思考耗时', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, kind: ContentKind.REASONING, delta: '先想' }));
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 1, kind: ContentKind.REASONING, delta: '一下', createdAt: 1700000003000 }));

    let msgs = msgsOf();
    expect(msgs[0].reasoning).toBe('先想一下');
    expect(msgs[0].content).toBe('');
    expect(msgs[0].reasoningMs).toBeUndefined();

    useChatStore.getState().onStreamChunk(chunk({ seqNo: 2, delta: '答', createdAt: 1700000005000 }));
    msgs = msgsOf();
    expect(msgs[0].content).toBe('答');
    expect(msgs[0].reasoning).toBe('先想一下');
    // 思考耗时 = 首片正文时刻 − 首片思考时刻（总思考时长）
    expect(msgs[0].reasoningMs).toBe(5000);
    expect(msgs[0].reasoningStart).toBe(1700000000000);
  });

  it('纯思考首片也能建气泡（msgType 随流透传 MARKDOWN）', () => {
    useChatStore.getState().onStreamChunk(chunk({
      seqNo: 0, kind: ContentKind.REASONING, delta: '想', msgType: MsgType.MARKDOWN,
    }));

    const msgs = msgsOf();
    expect(msgs[0].msgType).toBe(MsgType.MARKDOWN);
    expect(msgs[0].reasoning).toBe('想');
    expect(msgs[0].content).toBe('');
    expect(msgs[0].streaming).toBe(true);
  });

  it('升级为正式消息时清空瞬态思考（思考不落库，历史拉取回来的消息无思考区）', () => {
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 0, kind: ContentKind.REASONING, delta: '想' }));
    useChatStore.getState().onStreamChunk(chunk({ seqNo: 1, delta: '答' }));
    useChatStore.getState().onIncomingMessage(formalMessage({ content: '完整正文' }));

    const msgs = msgsOf();
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe('完整正文');
    expect(msgs[0].reasoning).toBeUndefined();
    expect(msgs[0].reasoningStart).toBeUndefined();
    expect(msgs[0].reasoningMs).toBeUndefined();
    expect(msgs[0].streaming).toBeUndefined();
  });
});
