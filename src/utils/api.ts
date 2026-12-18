const BASE_URL = '/api';

let unauthorizedHandler: (() => void) | null = null;

/** 注册 HTTP 401 未授权回调（由 auth store 在初始化时注入，避免 api ↔ store 循环依赖） */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

interface ApiResponse<T = any> {
  code: number;
  message: string;
  data?: T;
  userId?: string;
  // 允许后端返回的额外字段（如 friends/users/pending）直接挂在顶层
  [key: string]: any;
}

async function request<T = any>(path: string, options?: RequestInit): Promise<ApiResponse<T>> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });

  // 401 → 默认按 token 失效处理（触发登出）。登录/注册的 401 是凭证错误，单独处理。
  if (res.status === 401) {
    let msg = '登录已过期，请重新登录';
    try {
      const body = await res.json();
      if (body.message) msg = body.message;
    } catch {
      // 响应体非 JSON，保留默认文案
    }
    // 登录/注册 401 = 用户名不存在/密码错误，不是 token 过期，不清 token、不提示过期
    if (path.startsWith('/user/login') || path.startsWith('/user/register')) {
      throw new Error(msg);
    }
    unauthorizedHandler?.();
    throw new Error(msg);
  }

  // 处理 409（用户已存在 / 已发送过好友申请）作为带 code 的特殊响应
  if (res.status === 409) {
    try {
      const body = await res.json();
      return { code: body.code ?? 409, message: body.message || 'User already exists' };
    } catch {
      return { code: 409, message: 'User already exists' };
    }
  }

  if (!res.ok) {
    // 尝试解析错误响应体中的 message，给调用方更准确的信息
    let errMsg = `HTTP ${res.status}: ${res.statusText}`;
    try {
      const body = await res.json();
      if (body.message) errMsg = body.message;
    } catch {
      // 响应体非 JSON，忽略
    }
    throw new Error(errMsg);
  }

  return res.json();
}

// 用户注册（入参 userName 替代原来的 userId；email 可选，用于找回密码）
export async function register(userName: string, nickname: string, password: string, avatar?: string, email?: string) {
  return request('/user/register', {
    method: 'POST',
    body: JSON.stringify({ userName, nickname, password, avatar: avatar || '', email: email || '' }),
  });
}

// 服务条款（公开接口；登录页与设置菜单共用同一份文案，改文案只需改服务端）
export async function getTerms() {
  return request<{ title: string; version: string; content: string }>('/legal/terms');
}

/** 找回密码第一步：请求验证码（发到账号已绑定邮箱）。
 *  用户名不存在 / 未绑定邮箱 / 未配置邮件服务分别返回 404/400/503，取其 message 展示即可。 */
export async function requestPasswordReset(userName: string) {
  return request<{ message: string; email: string; ttlSeconds: number }>('/user/password-reset/request', {
    method: 'POST',
    body: JSON.stringify({ userName }),
  });
}

/** 找回密码第二步：校验验证码并重置密码。
 *  验证码错误返回 401，故不走 request 助手（其把 401 一律按 token 过期登出处理）。 */
export async function confirmPasswordReset(userName: string, code: string, newPassword: string) {
  const res = await fetch(`${BASE_URL}/user/password-reset/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userName, code, newPassword }),
  });
  const body = await res.json().catch(() => ({ code: res.status, message: `HTTP ${res.status}` }));
  return { code: body.code ?? res.status, message: body.message || '' };
}

/** 绑定/更换邮箱（找回密码用）：需登录态 */
export async function bindEmail(token: string, email: string) {
  const res = await fetch(`${BASE_URL}/user/bind-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ email }),
  });
  const body = await res.json().catch(() => ({ code: res.status, message: `HTTP ${res.status}` }));
  return { code: body.code ?? res.status, message: body.message || '', email: body.email as string | undefined };
}

// 用户登录（platform 写入 token，供 gateway setCodec 多端预留）
export async function login(userName: string, password: string) {
  return request<{ userId: string; userName: string; nickname: string; avatar: string }>(
    '/user/login',
    {
      method: 'POST',
      body: JSON.stringify({ userName, password, platform: 'web' }),
    },
  );
}

// 查询用户信息
/** 修改密码：需要登录态（Authorization: Bearer JWT）。
 *  原密码错误也返回 401，因此不走 request 助手（其会把 401 一律按登录过期处理）。 */
export async function changePassword(token: string, oldPassword: string, newPassword: string) {
  const res = await fetch(`${BASE_URL}/user/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ oldPassword, newPassword }),
  });
  const body = await res.json().catch(() => ({ code: res.status, message: `HTTP ${res.status}` }));
  return { code: body.code ?? res.status, message: body.message || '' };
}

// 需登录的接口统一带凭证；凭证缺失/过期时服务端回 401，由 request 按登录过期处理并登出
function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

// 查询用户信息（需登录；可查看他人资料）
export async function getProfile(userId: string, token: string) {
  return request<{ userId: string; userName: string; nickname: string; avatar: string; status: number }>(
    `/user/${userId}/profile`,
    { headers: authHeaders(token) },
  );
}

// 健康检查
export async function healthCheck() {
  return request('/health');
}

// 好友列表（仅已接受的）。身份取自凭证，服务端只返回登录用户自己的好友
export async function getFriends(token: string) {
  return request<
    { userId: string; userName: string; nickname: string; avatar: string; online: boolean; friendedAt: number }[]
  >('/friends', { headers: authHeaders(token) });
}

// 获取发给登录用户的好友申请
export async function getPendingFriends(token: string) {
  return request<
    { userId: string; userName: string; nickname: string; avatar: string; requestedAt: number }[]
  >('/friends/pending', { headers: authHeaders(token) });
}

export interface AdminAiConfig {
  format: 'echo' | 'openai' | 'anthropic';
  baseUrl: string;
  apiKeyMasked?: string;
  hasApiKey?: boolean;
  apiKey?: string;
  model: string;
  maxTokens: number;
  systemPrompt: string;
  serverFallback: boolean;
  botUserIds: string;
}

export interface AdminOssConfig {
  endpoint: string;
  publicEndpoint: string;
  bucket: string;
  accessKey: string;
  secretKeyMasked?: string;
  hasSecretKey?: boolean;
  secretKey?: string;
  putUrlTtlSeconds: number;
  getUrlTtlSeconds: number;
}

export interface AdminConfigView {
  ai: AdminAiConfig;
  oss: AdminOssConfig;
}

export async function getAdminConfig(token: string): Promise<ApiResponse & AdminConfigView> {
  return request('/admin/config', { headers: authHeaders(token) }) as Promise<ApiResponse & AdminConfigView>;
}

export async function updateAdminAiConfig(
  token: string,
  payload: Partial<AdminAiConfig>,
): Promise<ApiResponse & AdminConfigView> {
  return request('/admin/config/ai', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(payload),
  }) as Promise<ApiResponse & AdminConfigView>;
}

export async function updateAdminOssConfig(
  token: string,
  payload: Partial<AdminOssConfig>,
): Promise<ApiResponse & AdminConfigView> {
  return request('/admin/config/oss', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(payload),
  }) as Promise<ApiResponse & AdminConfigView>;
}

export async function testAdminOssConfig(
  token: string,
  payload: Partial<AdminOssConfig>,
): Promise<ApiResponse & { ok: boolean; bucketExists: boolean; latencyMs: number }> {
  return request('/admin/config/oss/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(payload),
  }) as Promise<ApiResponse & { ok: boolean; bucketExists: boolean; latencyMs: number }>;
}
