import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest';
import { onLogoutCleanup, useAuthStore } from './useAuthStore';

describe('useAuthStore.updateAvatar', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null, token: null, isLoggedIn: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('登录态下回填头像 URL', () => {
    useAuthStore.setState({
      user: { userId: '100', userName: 'alice', nickname: '爱丽丝', avatar: '', signature: '' },
      isLoggedIn: true,
    });

    useAuthStore.getState().updateAvatar('https://minio.example/signed.png');

    expect(useAuthStore.getState().user?.avatar).toBe('https://minio.example/signed.png');
    // 其余字段不被覆盖
    expect(useAuthStore.getState().user?.nickname).toBe('爱丽丝');
  });

  it('未登录（无 user）时调用安全无副作用', () => {
    useAuthStore.getState().updateAvatar('https://minio.example/signed.png');

    expect(useAuthStore.getState().user).toBeNull();
  });

  it('register 透传 email 并保存至 user；缺少 token 时拒绝登录态', async () => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body || ''));
      return Promise.resolve(new Response(JSON.stringify({
        code: 0,
        userId: '200',
        token: 'jwt-real',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    });

    await useAuthStore.getState().register('bob', '鲍勃', 'secret123', undefined, 'bob@example.com');
    expect(JSON.parse(bodies[0]).email).toBe('bob@example.com');
    expect(useAuthStore.getState().user?.email).toBe('bob@example.com');
    expect(useAuthStore.getState().token).toBe('jwt-real');

    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({
      code: 0,
      userId: '200',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    await expect(useAuthStore.getState().login('bob', 'secret123')).rejects.toThrow(/缺少凭证/);
  });

  it('logout 触发已注册的清理回调', () => {
    const cleanup = vi.fn();
    const unsubscribe = onLogoutCleanup(cleanup);
    useAuthStore.getState().logout();
    expect(cleanup).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
