'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch, API_URL } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { toast } from 'sonner';
import { CheckCircle, XCircle, Link2, Unlink, Loader2, AlertTriangle } from 'lucide-react';

const PLATFORMS = [
  { id: 'FACEBOOK',  label: 'Facebook',   color: '#1877F2', bg: 'bg-blue-950'  },
  { id: 'INSTAGRAM', label: 'Instagram',  color: '#E1306C', bg: 'bg-pink-950'  },
  { id: 'TWITTER',   label: 'X / Twitter',color: '#1DA1F2', bg: 'bg-sky-950'   },
  { id: 'TIKTOK',    label: 'TikTok',     color: '#69C9D0', bg: 'bg-gray-900'  },
  { id: 'YOUTUBE',   label: 'YouTube',    color: '#FF0000', bg: 'bg-red-950'   },
];

interface Integration {
  id: string; platform: string; accountName?: string; createdAt: string; needsReauth: boolean;
}

interface PageOption { id: string; name: string; instagramUsername: string | null }

const ERROR_MESSAGES: Record<string, string> = {
  denied: 'Cancelaste la autorización en Meta. No se conectó ninguna cuenta.',
  no_pages: 'Meta no devolvió ninguna página de Facebook. Vuelve a conectar y, en «Editar configuración», marca tu página y tu cuenta de Instagram. Si ya lo hiciste, la página puede estar gestionada desde un portafolio comercial: tu usuario necesita acceso directo como administrador.',
  meta_login: 'No se pudo completar el inicio de sesión con Meta. Inténtalo de nuevo.',
};

export default function IntegrationsPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const [userId] = useState('demo-user');
  const searchParams = useSearchParams();

  // Show success toast when redirected back with ?connected=PLATFORM
  useEffect(() => {
    const connected = searchParams.get('connected');
    if (connected) {
      const platform = PLATFORMS.find(p => p.id === connected.toUpperCase());
      toast.success(`✅ ${platform?.label ?? connected} ${t('Conectado').toLowerCase()}`);
      qc.invalidateQueries({ queryKey: ['integrations'] });
      // Clean query param without full reload
      const url = new URL(window.location.href);
      url.searchParams.delete('connected');
      window.history.replaceState({}, '', url.toString());
    }
  }, [searchParams, qc]);

  // ?error=... after a failed/cancelled Meta login
  useEffect(() => {
    const error = searchParams.get('error');
    if (error) {
      toast.error(t(ERROR_MESSAGES[error] ?? 'No se pudo conectar la cuenta.'));
      const url = new URL(window.location.href);
      url.searchParams.delete('error');
      window.history.replaceState({}, '', url.toString());
    }
  }, [searchParams]);

  // ?select=<pendingId>: the user granted several pages — let them pick one.
  const [pendingId, setPendingId] = useState<string | null>(null);
  useEffect(() => {
    const select = searchParams.get('select');
    if (select) {
      setPendingId(select);
      const url = new URL(window.location.href);
      url.searchParams.delete('select');
      window.history.replaceState({}, '', url.toString());
    }
  }, [searchParams]);

  const { data: pageOptions = [], isError: pagesError } = useQuery({
    queryKey: ['meta-pending', pendingId],
    queryFn: () => apiFetch<PageOption[]>(`/api/integrations/meta/pending/${pendingId}`),
    enabled: !!pendingId,
    retry: false,
  });

  const selectMutation = useMutation({
    mutationFn: (pageId: string) =>
      apiFetch('/api/integrations/meta/select', { method: 'POST', body: JSON.stringify({ pendingId, pageId }) }),
    onSuccess: () => {
      setPendingId(null);
      qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(t('✅ Página y cuenta de Instagram conectadas'));
    },
    onError: (e: Error) => toast.error(`Error: ${e.message}`),
  });

  const { data: integrations = [], isLoading } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => apiFetch<Integration[]>(`/api/integrations?userId=${userId}`),
    refetchInterval: 10_000,
  });

  const disconnectMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/integrations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(t('Integración desconectada'));
    },
    onError: (e: Error) => toast.error(`Error: ${e.message}`),
  });

  // Ask the API for the login URL (sends the session cookie + X-Workspace-Id), then go to Meta/Google/etc.
  const [connecting, setConnecting] = useState<string | null>(null);
  async function startConnect(platformId: string) {
    setConnecting(platformId);
    try {
      const { url } = await apiFetch<{ url: string }>(`/api/integrations/connect-url?platform=${platformId}`);
      window.location.href = url;
    } catch (e) {
      setConnecting(null);
      toast.error(`Error: ${(e as Error).message}`);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">{t('Integraciones')}</h1>
        {isLoading && <Loader2 className="animate-spin text-gray-400" size={20} />}
      </div>

      <p className="text-gray-400 text-sm">
        {t('Conecta tus redes sociales para empezar a programar publicaciones.')}{' '}
        {t('Haz clic en')} <strong>{t('Conectar')}</strong> {t('y autoriza la aplicación en cada plataforma.')}
      </p>

      {pendingId && (
        <div className="bg-gray-900 border border-indigo-700 rounded-xl p-5 space-y-3" role="dialog" aria-label="Selecciona una página">
          <h2 className="font-semibold text-white">{t('Elige la página de Facebook (y su Instagram) que quieres conectar')}</h2>
          {pagesError && <p className="text-sm text-red-300">{t('La selección expiró. Vuelve a pulsar Conectar.')}</p>}
          {!pagesError && pageOptions.length === 0 && <Loader2 className="animate-spin text-gray-400" size={18} />}
          <ul className="space-y-2">
            {pageOptions.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 bg-gray-800/60 rounded-lg px-3 py-2">
                <div>
                  <p className="text-sm text-white">{o.name}</p>
                  <p className="text-xs text-gray-400">
                    {o.instagramUsername ? `Instagram: @${o.instagramUsername}` : t('Sin cuenta de Instagram vinculada')}
                  </p>
                </div>
                <button
                  onClick={() => selectMutation.mutate(o.id)}
                  disabled={selectMutation.isPending}
                  className="px-3 py-1.5 bg-indigo-700 hover:bg-indigo-600 rounded-lg text-sm text-white disabled:opacity-50"
                >
                  {t('Conectar')}
                </button>
              </li>
            ))}
          </ul>
          <button onClick={() => setPendingId(null)} className="text-xs text-gray-400 hover:text-gray-200">{t('Cancelar')}</button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {PLATFORMS.map(({ id, label, color, bg }) => {
          const integration = integrations.find(i => i.platform === id);
          const isDisconnecting = disconnectMutation.isPending &&
            disconnectMutation.variables === integration?.id;

          return (
            <div key={id} className={`${bg} border border-gray-800 rounded-xl p-5 space-y-4`}>
              {/* Header */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-sm"
                    style={{ background: color }}
                  >
                    {label[0]}
                  </div>
                  <div>
                    <p className="font-semibold text-white">{label}</p>
                    {integration ? (
                      <p className="text-xs text-green-400">{integration.accountName ?? t('Conectado')}</p>
                    ) : (
                      <p className="text-xs text-gray-500">{t('No conectado')}</p>
                    )}
                  </div>
                </div>
                {integration?.needsReauth
                  ? <AlertTriangle className="text-warning shrink-0" size={22} />
                  : integration
                  ? <CheckCircle className="text-positive shrink-0" size={22} />
                  : <XCircle className="text-gray-600 shrink-0" size={22} />}
              </div>

              {/* Status badge */}
              <div className="flex items-center gap-2">
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-pill text-xs font-medium ${
                  integration?.needsReauth
                    ? 'bg-warning/15 text-warning'
                    : integration
                    ? 'bg-positive/15 text-positive'
                    : 'bg-gray-800 text-gray-400 border border-gray-700'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    integration?.needsReauth ? 'bg-warning' : integration ? 'bg-positive' : 'bg-gray-600'
                  }`} />
                  {integration?.needsReauth ? t('Reconectar') : integration ? t('Conectado') : t('Desconectado')}
                </span>
                {integration?.createdAt && (
                  <span className="text-xs text-gray-500">
                    {t('desde')} {new Date(integration.createdAt).toLocaleDateString(t('desde') === 'since' ? 'en-US' : 'es-CO')}
                  </span>
                )}
              </div>

              {/* Action button */}
              {integration?.needsReauth ? (
                <button
                  onClick={() => startConnect(id)}
                  disabled={connecting === id}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-warning/15 hover:bg-warning/25 rounded-pill text-sm text-warning font-medium transition-colors disabled:opacity-50"
                >
                  <AlertTriangle size={14} /> {t('Reconectar')}
                </button>
              ) : integration ? (
                <button
                  onClick={() => disconnectMutation.mutate(integration.id)}
                  disabled={isDisconnecting}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-red-900/40 hover:bg-red-900/70 border border-red-800/60 rounded-lg text-sm text-red-300 transition-colors disabled:opacity-50"
                >
                  {isDisconnecting
                    ? <Loader2 size={14} className="animate-spin" />
                    : <Unlink size={14} />}
                  {t('Desconectar')}
                </button>
              ) : (
                <button
                  onClick={() => startConnect(id)}
                  disabled={connecting === id}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-indigo-700 hover:bg-indigo-600 border border-indigo-600 rounded-lg text-sm text-white font-medium transition-colors disabled:opacity-50"
                >
                  {connecting === id ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} {t('Conectar')}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Debug: API URL indicator */}
      <p className="text-xs text-gray-600">
        API: <code className="text-gray-500">{API_URL}</code>
      </p>
    </div>
  );
}
