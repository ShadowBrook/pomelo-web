import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuthStore } from '@/stores/useAuthStore';
import { toast } from '@/stores/useToastStore';
import { ToastHost } from '@/components/ToastHost';
import {
  getAdminConfig,
  testAdminOssConfig,
  updateAdminAiConfig,
  updateAdminOssConfig,
  type AdminAiConfig,
  type AdminOssConfig,
} from '@/utils/api';

const EMPTY_AI: AdminAiConfig = {
  format: 'echo',
  baseUrl: '',
  apiKeyMasked: '',
  hasApiKey: false,
  apiKey: '',
  model: '',
  maxTokens: 8192,
  systemPrompt: '',
  serverFallback: true,
  botUserIds: '',
};

const EMPTY_OSS: AdminOssConfig = {
  endpoint: '',
  publicEndpoint: '',
  bucket: 'pomelo-media',
  accessKey: '',
  secretKeyMasked: '',
  hasSecretKey: false,
  secretKey: '',
  putUrlTtlSeconds: 300,
  getUrlTtlSeconds: 604800,
};

export default function AdminPage() {
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token) || '';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [ai, setAi] = useState<AdminAiConfig>(EMPTY_AI);
  const [aiSaving, setAiSaving] = useState(false);

  const [oss, setOss] = useState<AdminOssConfig>(EMPTY_OSS);
  const [ossSaving, setOssSaving] = useState(false);
  const [ossTesting, setOssTesting] = useState(false);
  const [ossProbeResult, setOssProbeResult] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getAdminConfig(token)
      .then((res) => {
        if (cancelled) return;
        setAi({ ...res.ai, apiKey: '' });
        setOss({ ...res.oss, secretKey: '' });
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载配置失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleSaveAi = async (e: FormEvent) => {
    e.preventDefault();
    setAiSaving(true);
    try {
      const res = await updateAdminAiConfig(token, {
        format: ai.format,
        baseUrl: ai.baseUrl.trim(),
        apiKey: ai.apiKey?.trim() || '',
        model: ai.model.trim(),
        maxTokens: Number(ai.maxTokens) || 8192,
        systemPrompt: ai.systemPrompt,
        serverFallback: ai.serverFallback,
        botUserIds: ai.botUserIds.trim(),
      });
      setAi({ ...res.ai, apiKey: '' });
      toast('AI 配置已保存并热生效');
    } catch (err) {
      toast(err instanceof Error ? err.message : '保存 AI 配置失败');
    } finally {
      setAiSaving(false);
    }
  };

  const handleTestOss = async () => {
    setOssTesting(true);
    setOssProbeResult(null);
    try {
      const res = await testAdminOssConfig(token, {
        endpoint: oss.endpoint.trim(),
        bucket: oss.bucket.trim(),
        accessKey: oss.accessKey.trim(),
        secretKey: oss.secretKey?.trim() || '',
      });
      setOssProbeResult(
        res.bucketExists
          ? `连接成功（${res.latencyMs}ms，Bucket 已存在）`
          : `连接成功（${res.latencyMs}ms，但 Bucket "${oss.bucket}" 尚不存在）`,
      );
    } catch (err) {
      setOssProbeResult(err instanceof Error ? err.message : '连通性探测失败');
    } finally {
      setOssTesting(false);
    }
  };

  const handleSaveOss = async (e: FormEvent) => {
    e.preventDefault();
    setOssSaving(true);
    try {
      const res = await updateAdminOssConfig(token, {
        endpoint: oss.endpoint.trim(),
        publicEndpoint: oss.publicEndpoint.trim(),
        bucket: oss.bucket.trim(),
        accessKey: oss.accessKey.trim(),
        secretKey: oss.secretKey?.trim() || '',
        putUrlTtlSeconds: Number(oss.putUrlTtlSeconds) || 300,
        getUrlTtlSeconds: Number(oss.getUrlTtlSeconds) || 604800,
      });
      setOss({ ...res.oss, secretKey: '' });
      toast('OSS 配置已保存并全节点热生效');
    } catch (err) {
      toast(err instanceof Error ? err.message : '保存 OSS 配置失败');
    } finally {
      setOssSaving(false);
    }
  };

  return (
    <div className="min-h-dvh bg-bg-page text-text-main">
      <header className="h-14 bg-titlebar-main text-white px-4 md:px-8 flex items-center justify-between shadow-sm">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/chat')}
            className="px-3 py-1.5 text-xs rounded bg-white/15 hover:bg-white/25 transition-colors"
          >
            ← 返回聊天
          </button>
          <h1 className="text-base font-semibold">管理后台 · 动态配置</h1>
        </div>
        <span className="text-xs text-white/75">修改后即时持久化并热生效</span>
      </header>

      <main className="max-w-4xl mx-auto p-4 md:p-6 space-y-6">
        {loading && (
          <div className="bg-panel border border-line rounded-lg p-6 text-sm text-text-sub">
            正在加载当前运行时配置…
          </div>
        )}

        {error && (
          <div className="bg-danger/10 border border-danger/30 text-danger rounded-lg p-4 text-sm">
            {error}
          </div>
        )}

        {!loading && !error && (
          <>
            <form onSubmit={handleSaveOss} className="bg-panel border border-line rounded-lg shadow-sm overflow-hidden">
              <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold">OSS 对象存储配置</h2>
                  <p className="text-xs text-text-sub mt-0.5">
                    拆机独立部署 OSS 时，分别填写服务端内网地址与浏览器公网访问地址，建议先测试连通性再保存。
                  </p>
                </div>
              </div>
              <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">服务端内网地址 (media.endpoint)</span>
                  <input
                    type="url"
                    required
                    value={oss.endpoint}
                    onChange={(e) => setOss({ ...oss, endpoint: e.target.value })}
                    placeholder="http://10.0.1.20:9000"
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">客户端公网地址 (media.publicEndpoint)</span>
                  <input
                    type="url"
                    value={oss.publicEndpoint}
                    onChange={(e) => setOss({ ...oss, publicEndpoint: e.target.value })}
                    placeholder="https://oss.example.com"
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">Bucket 名称</span>
                  <input
                    type="text"
                    required
                    value={oss.bucket}
                    onChange={(e) => setOss({ ...oss, bucket: e.target.value })}
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">Access Key</span>
                  <input
                    type="text"
                    required
                    value={oss.accessKey}
                    onChange={(e) => setOss({ ...oss, accessKey: e.target.value })}
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">
                    Secret Key {oss.hasSecretKey ? `（当前已配置 ${oss.secretKeyMasked}，留空则保持不变）` : '（未配置）'}
                  </span>
                  <input
                    type="password"
                    value={oss.secretKey || ''}
                    onChange={(e) => setOss({ ...oss, secretKey: e.target.value })}
                    placeholder="留空不修改原密钥"
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-text-sub">PUT 签名有效期 (秒)</span>
                    <input
                      type="number"
                      min={1}
                      max={604800}
                      value={oss.putUrlTtlSeconds}
                      onChange={(e) => setOss({ ...oss, putUrlTtlSeconds: Number(e.target.value) })}
                      className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-text-sub">GET 签名有效期 (秒)</span>
                    <input
                      type="number"
                      min={1}
                      max={604800}
                      value={oss.getUrlTtlSeconds}
                      onChange={(e) => setOss({ ...oss, getUrlTtlSeconds: Number(e.target.value) })}
                      className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                    />
                  </label>
                </div>
              </div>
              <div className="px-5 py-3 bg-bg-page/60 border-t border-line flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-text-sub">
                  {ossProbeResult || '提示：点击「测试连接」可用当前表单参数验证新 OSS 服务可达性。'}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={ossTesting}
                    onClick={handleTestOss}
                    className="px-3.5 py-1.5 text-xs rounded border border-line bg-white hover:bg-bg-page disabled:opacity-50"
                  >
                    {ossTesting ? '测试中…' : '测试连接'}
                  </button>
                  <button
                    type="submit"
                    disabled={ossSaving}
                    className="px-4 py-1.5 text-xs rounded bg-primary text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {ossSaving ? '保存中…' : '保存 OSS 配置'}
                  </button>
                </div>
              </div>
            </form>

            <form onSubmit={handleSaveAi} className="bg-panel border border-line rounded-lg shadow-sm overflow-hidden">
              <div className="px-5 py-3.5 border-b border-line">
                <h2 className="text-sm font-semibold">AI 模型与 Token 配置</h2>
                <p className="text-xs text-text-sub mt-0.5">
                  同时作用于 logic-server 服务端代答（实时生效）与 pomelo-ai 独立进程（30 秒内自动同步）。
                </p>
              </div>
              <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">协议格式 (ai.format)</span>
                  <select
                    value={ai.format}
                    onChange={(e) => setAi({ ...ai, format: e.target.value as AdminAiConfig['format'] })}
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  >
                    <option value="openai">openai（OpenAI 兼容）</option>
                    <option value="anthropic">anthropic（Claude）</option>
                    <option value="echo">echo（测试回显）</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">模型名称 (ai.model)</span>
                  <input
                    type="text"
                    value={ai.model}
                    onChange={(e) => setAi({ ...ai, model: e.target.value })}
                    placeholder="deepseek-chat"
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1 md:col-span-2">
                  <span className="text-xs text-text-sub">API Base URL (ai.baseUrl)</span>
                  <input
                    type="url"
                    value={ai.baseUrl}
                    onChange={(e) => setAi({ ...ai, baseUrl: e.target.value })}
                    placeholder="https://api.deepseek.com"
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">
                    API Key {ai.hasApiKey ? `（当前已配置 ${ai.apiKeyMasked}，留空则保持不变）` : '（未配置）'}
                  </span>
                  <input
                    type="password"
                    value={ai.apiKey || ''}
                    onChange={(e) => setAi({ ...ai, apiKey: e.target.value })}
                    placeholder="sk-..."
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">Max Tokens</span>
                  <input
                    type="number"
                    min={1}
                    max={2000000}
                    value={ai.maxTokens}
                    onChange={(e) => setAi({ ...ai, maxTokens: Number(e.target.value) })}
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-text-sub">Bot 账号 ID 列表 (stream.botUserIds)</span>
                  <input
                    type="text"
                    value={ai.botUserIds}
                    onChange={(e) => setAi({ ...ai, botUserIds: e.target.value })}
                    placeholder="多个用英文逗号分隔"
                    className="w-full h-9 px-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
                <label className="flex items-center gap-2 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ai.serverFallback}
                    onChange={(e) => setAi({ ...ai, serverFallback: e.target.checked })}
                    className="h-4 w-4 accent-primary"
                  />
                  <span className="text-xs text-text-main">Bot 离线时启用服务端代答 (serverFallback)</span>
                </label>
                <label className="block space-y-1 md:col-span-2">
                  <span className="text-xs text-text-sub">System Prompt</span>
                  <textarea
                    rows={3}
                    value={ai.systemPrompt}
                    onChange={(e) => setAi({ ...ai, systemPrompt: e.target.value })}
                    className="w-full p-3 rounded border border-line bg-white focus:outline-none focus:border-accent"
                  />
                </label>
              </div>
              <div className="px-5 py-3 bg-bg-page/60 border-t border-line flex justify-end">
                <button
                  type="submit"
                  disabled={aiSaving}
                  className="px-4 py-1.5 text-xs rounded bg-primary text-white hover:opacity-90 disabled:opacity-50"
                >
                  {aiSaving ? '保存中…' : '保存 AI 配置'}
                </button>
              </div>
            </form>
          </>
        )}
      </main>
      <ToastHost />
    </div>
  );
}
