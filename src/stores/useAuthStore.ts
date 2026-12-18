import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import * as api from '@/utils/api';
import { sameOriginMediaUrl } from '@/utils/mediaUrl';

interface UserInfo {
  userId: string;   // Snowflake 全局唯一 ID（字符串形式）
  userName: string; // 用户名, 登录凭证
  nickname: string;
  avatar: string;
  signature: string; // 个性签名
  email?: string;   // 已绑定邮箱（找回密码用；未绑定为空）
  isAdmin?: boolean;
}

interface AuthState {
  user: UserInfo | null;
  token: string | null;
  isLoggedIn: boolean;

  // Actions
  login: (userName: string, password: string) => Promise<void>;
  register: (userName: string, nickname: string, password: string, avatar?: string, email?: string) => Promise<void>;
  logout: () => void;
  restoreSession: () => void;
  /** 头像更新成功后回填（avatar 为读侧预签名 URL） */
  updateAvatar: (avatar: string) => void;
  /** 个性签名更新成功后回填 */
  updateSignature: (signature: string) => void;
  /** 绑定邮箱成功后回填 */
  setEmail: (email: string) => void;
}

const logoutCleanups = new Set<() => void>();

/** 注册登出清理回调（供业务 store / 页面注册，确保主动与被动登出都能清干净状态） */
export function onLogoutCleanup(fn: () => void): () => void {
  logoutCleanups.add(fn);
  return () => {
    logoutCleanups.delete(fn);
  };
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      token: null,
      isLoggedIn: false,

      login: async (userName: string, password: string) => {
        const res = await api.login(userName, password);
        if (res.code === 0) {
          if (!res.token) {
            throw new Error('登录响应缺少凭证');
          }
          set({
            user: {
              userId: res.userId!,
              userName: res.userName || userName,
              nickname: res.nickname || userName,
              avatar: sameOriginMediaUrl(res.avatar || ''),
              signature: res.signature || '',
              email: res.email || '',
              isAdmin: Boolean(res.isAdmin),
            },
            token: res.token,
            isLoggedIn: true,
          });
        } else {
          throw new Error(res.message || '登录失败');
        }
      },

      register: async (userName: string, nickname: string, password: string, avatar?: string, email?: string) => {
        const res = await api.register(userName, nickname, password, avatar, email);
        if (res.code === 0 || res.code === 201) {
          if (!res.token) {
            throw new Error('注册响应缺少凭证');
          }
          // 注册成功，后端返回 Snowflake userId（字符串）
          set({
            user: {
              userId: res.userId!,
              userName: userName,
              nickname,
              avatar: sameOriginMediaUrl(avatar || ''),
              signature: '',
              email: email || '',
              isAdmin: Boolean(res.isAdmin),
            },
            token: res.token,
            isLoggedIn: true,
          });
        } else if (res.code === 409) {
          // 用户名已存在，尝试登录
          await get().login(userName, password);
        } else {
          throw new Error(res.message || '注册失败');
        }
      },

      logout: () => {
        set({ user: null, token: null, isLoggedIn: false });
        for (const cleanup of logoutCleanups) {
          try {
            cleanup();
          } catch {
            // 清理回调互不阻塞
          }
        }
      },

      restoreSession: () => {
        const { user, token } = get();
        if (user && token) {
          // 兼容持久化里的旧 http 直连头像 URL（Safari 混合内容拦截）
          set({ isLoggedIn: true, user: { ...user, signature: user.signature ?? '', avatar: sameOriginMediaUrl(user.avatar) } });
        }
      },

      updateAvatar: (avatar) => {
        set((state) => (state.user ? { user: { ...state.user, avatar: sameOriginMediaUrl(avatar) } } : state));
      },

      updateSignature: (signature) => {
        set((state) => (state.user ? { user: { ...state.user, signature } } : state));
      },
      setEmail: (email: string) => {
        set((state) => (state.user ? { user: { ...state.user, email } } : state));
      },
    }),
    {
      name: 'pomelo-auth',
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        isLoggedIn: state.isLoggedIn,
      }),
    }
  )
);

api.setUnauthorizedHandler(() => {
  useAuthStore.getState().logout();
});
