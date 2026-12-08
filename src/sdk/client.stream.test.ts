import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { IMClient } from './client';
import { decode, encode } from './protocol';
import { enc, im, plain } from './pbcodec';
import { Cmd, ContentKind, MsgType } from './types';
import type { StreamChunk } from './types';

/**
 * LLM 流式分片（CMD_STREAM_NOTIFY）回归：
 *
 * 分片是瞬态推送，不是消息——必须走独立分支，不进 _onMessageReceived 的
 * 去重/水位/ACK 语义；收尾正式消息（id = stream_id）服务端只落库不推送，
 * 客户端靠「最后一片静默后的退避 PULL」拉回来完成气泡升级（拉到即停）。
 */
class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  binaryType = '';
  sent: ArrayBuffer[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((e: { wasClean: boolean; code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor() {
    FakeWebSocket.instances.push(this);
  }

  send(buf: ArrayBuffer) {
    this.sent.push(buf);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ wasClean: true, code: 1000 });
  }

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  serverPush(buf: ArrayBuffer) {
    this.onmessage?.({ data: buf });
  }

  frames() {
    return this.sent.map((buf) => decode(buf));
  }
}

// snowflake 量级的 stream_id（> 2^53，必须以字符串保全精度）
const STREAM_ID = '355239648642994176';

function streamNotifyFrame(
  seqNo: number,
  delta: string,
  streamId = STREAM_ID,
  kind: number = ContentKind.ANSWER,
  msgType: number = MsgType.TEXT,
): ArrayBuffer {
  return encode(
    Cmd.CMD_STREAM_NOTIFY,
    'f',
    enc(im.stream.StreamChunk, {
      streamId,
      senderId: '777',
      recipientId: '1',
      seqNo,
      delta,
      kind,
      msgType,
      createdAt: 1700000000000,
    }),
    '',
  );
}

function authRespFrame(code: number, userId = 1): ArrayBuffer {
  return encode(Cmd.AUTH_RESP, 'a', enc(im.auth.AuthResp, { code, message: 'ok', userId }), '');
}

/** 收尾正式消息经 PULL 回来：id = stream_id，带信箱 seq */
function pullRespFrame(messageId: string, id: string, seq: number): ArrayBuffer {
  return encode(
    Cmd.PULL_RESP,
    messageId,
    enc(im.pull.PullResp, {
      code: 0,
      hasMore: false,
      messages: [
        {
          msgType: 1,
          content: new TextEncoder().encode('全文'),
          timestamp: 1700000001000,
          ext: {
            id,
            seq: String(seq),
            senderId: '777',
            recipientId: '1',
          },
        },
      ],
    }),
    '',
  );
}

const pullReqs = (fake: FakeWebSocket) =>
  fake
    .frames()
    .filter((f) => f.cmd === Cmd.PULL_REQ)
    .map((f) => Number(plain(im.pull.PullReq, f.body)?.seq ?? 0));

describe('LLM 流式分片', () => {
  let client: IMClient;
  let fake: FakeWebSocket;
  const streamEvents: StreamChunk[] = [];
  const messages: unknown[] = [];

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    streamEvents.length = 0;
    messages.length = 0;
  });

  afterEach(() => {
    client?.disconnect();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function connectClient(): Promise<FakeWebSocket> {
    client = new IMClient({ url: 'ws://test' });
    client.on('stream', (c) => streamEvents.push(c));
    client.on('message', (m) => messages.push(m));
    const p = client.connect('1', 'tok', 'alice', 'Alice');
    fake = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    fake.serverOpen();
    await p;
    fake.serverPush(authRespFrame(0));
    await vi.waitFor(() => expect(pullReqs(fake)).toContain(0));
    return fake;
  }

  it('分片归一化进 stream 事件：int64 以字符串保全、字段对齐 proto', async () => {
    await connectClient();
    fake.serverPush(streamNotifyFrame(0, '你好'));

    await vi.waitFor(() => expect(streamEvents).toHaveLength(1));
    expect(streamEvents[0]).toMatchObject({
      messageId: STREAM_ID,
      senderId: '777',
      recipientId: '1',
      seqNo: 0,
      delta: '你好',
      createdAt: 1700000000000,
    });
  });

  it('分片不进消息语义：不动水位、不进 ACK 批处理', async () => {
    await connectClient();
    const baselineFrames = fake.sent.length;
    fake.serverPush(streamNotifyFrame(0, 'a'));
    fake.serverPush(streamNotifyFrame(1, 'b'));
    await vi.waitFor(() => expect(streamEvents).toHaveLength(2));

    expect(client.getSyncSeq()).toBe(0);
    // 分片到达前后新增的帧里没有 ACK_REQ
    const acks = fake.frames().slice(baselineFrames).filter((f) => f.cmd === Cmd.ACK_REQ);
    expect(acks).toHaveLength(0);
  });

  it('kind/msg_type 归一化：思考分片与 MARKDOWN 类型如实透传，缺省回退正文/TEXT', async () => {
    await connectClient();
    fake.serverPush(streamNotifyFrame(0, '想', STREAM_ID, ContentKind.REASONING, MsgType.MARKDOWN));
    fake.serverPush(streamNotifyFrame(1, '答'));

    await vi.waitFor(() => expect(streamEvents).toHaveLength(2));
    expect(streamEvents[0].kind).toBe(ContentKind.REASONING);
    expect(streamEvents[0].msgType).toBe(MsgType.MARKDOWN);
    // 旧 bot 不设 kind/msg_type（proto3 缺省 0）：回退正文 + TEXT
    expect(streamEvents[1].kind).toBe(ContentKind.ANSWER);
    expect(streamEvents[1].msgType).toBe(MsgType.TEXT);
  });

  it('重复/回退分片按 seqNo 去重，乱序跳片照常追加（最终以正式消息全文覆盖）', async () => {
    await connectClient();
    fake.serverPush(streamNotifyFrame(0, 'a'));
    await vi.waitFor(() => expect(streamEvents).toHaveLength(1));

    fake.serverPush(streamNotifyFrame(0, 'a'));
    fake.serverPush(streamNotifyFrame(1, 'b'));
    fake.serverPush(streamNotifyFrame(1, 'b'));
    fake.serverPush(streamNotifyFrame(3, 'd'));
    await vi.waitFor(() => expect(streamEvents).toHaveLength(3));
    expect(streamEvents.map((e) => e.seqNo)).toEqual([0, 1, 3]);
  });

  it('最后一片静默后退避 PULL 拉正式消息；拉到（id = stream_id）即停止', async () => {
    vi.useFakeTimers();
    await connectClient();
    // AUTH 后的首次 PULL 已在 waitFor 中消费（真实定时器阶段），切 fake 后重新计数
    const pullsAfter = () => pullReqs(fake).length;

    fake.serverPush(streamNotifyFrame(0, 'a'));
    fake.serverPush(streamNotifyFrame(1, 'b'));
    const baseline = pullsAfter();

    vi.advanceTimersByTime(1200);
    expect(pullsAfter()).toBe(baseline + 1);

    // 正式消息经 PULL_RESP 回来：message 事件触发，活跃流摘除
    const pullFrames = fake.frames().filter((f) => f.cmd === Cmd.PULL_REQ);
    const pullFrame = pullFrames[pullFrames.length - 1];
    fake.serverPush(pullRespFrame(pullFrame.messageId, STREAM_ID, 1001));
    await vi.waitFor(() => expect(messages).toHaveLength(1));

    const spent = pullsAfter();
    vi.advanceTimersByTime(60000);
    expect(pullsAfter()).toBe(spent);
  });

  it('bot 迟迟不收尾：退避拉满次数后停手（空拉幂等，不再无限续拉）', async () => {
    vi.useFakeTimers();
    await connectClient();
    fake.serverPush(streamNotifyFrame(0, 'a'));
    const baseline = pullReqs(fake).length;

    // 1.2s + 2.4s + 4.8s + 9.6s + 19.2s = 37.2s 后应拉满 streamMaxPulls(5) 次并停
    vi.advanceTimersByTime(1200 + 2400 + 4800 + 9600 + 19200 + 60000);
    expect(pullReqs(fake).length - baseline).toBe(5);
  });
});
