import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAdminConfig, getFriends, getPendingFriends, getProfile, testAdminOssConfig, updateAdminAiConfig, updateAdminOssConfig } from './api';

/** 需登录的接口契约（后端见 ApiVerticle 的 friends / pending / profile 路由）：
 *  好友列表与待处理申请的身份只取自 Bearer 凭证，路径里不再带 userId。 */
describe('api：需登录的好友与资料接口', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(status: number, body: unknown) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    return calls;
  }

  it('getFriends：GET /api/friends，带 Bearer 凭证', async () => {
    const calls = stubFetch(200, { code: 0, friends: [{ userId: '2', nickname: 'bob' }] });
    const res = await getFriends('tok-1');
    expect(calls[0].url).toBe('/api/friends');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
    expect(res.friends[0].nickname).toBe('bob');
  });

  it('getPendingFriends：GET /api/friends/pending，带 Bearer 凭证', async () => {
    const calls = stubFetch(200, { code: 0, pending: [] });
    const res = await getPendingFriends('tok-2');
    expect(calls[0].url).toBe('/api/friends/pending');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-2');
    expect(res.pending).toEqual([]);
  });

  it('getProfile：按 ID 查资料（可查他人），带 Bearer 凭证', async () => {
    const calls = stubFetch(200, { code: 0, nickname: 'bob', avatar: '' });
    const res = await getProfile('2', 'tok-3');
    expect(calls[0].url).toBe('/api/user/2/profile');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-3');
    expect(res.nickname).toBe('bob');
  });

  it('凭证过期（401）：按登录过期处理并登出', async () => {
    stubFetch(401, { code: 401, message: '登录已过期' });
    const { useAuthStore } = await import('@/stores/useAuthStore');
    const logout = vi.spyOn(useAuthStore.getState(), 'logout');
    await expect(getFriends('expired')).rejects.toThrow('登录已过期');
    expect(logout).toHaveBeenCalled();
  });

  it('管理端配置接口：带 Bearer 凭证访问 GET/PUT/POST', async () => {
    const calls = stubFetch(200, { code: 0, ai: { format: 'echo' }, oss: { bucket: 'b' }, ok: true });
    await getAdminConfig('admin-tok');
    await updateAdminAiConfig('admin-tok', { format: 'openai', model: 'gpt-4o' });
    await updateAdminOssConfig('admin-tok', { endpoint: 'http://10.0.0.2:9000' });
    await testAdminOssConfig('admin-tok', { endpoint: 'http://10.0.0.2:9000' });

    expect(calls.map((c) => c.url)).toEqual([
      '/api/admin/config',
      '/api/admin/config/ai',
      '/api/admin/config/oss',
      '/api/admin/config/oss/test',
    ]);
    expect(calls[1].init?.method).toBe('PUT');
    expect(calls[3].init?.method).toBe('POST');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer admin-tok');
  });
});
