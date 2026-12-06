'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { useReviewMode } from './useReviewMode';

/**
 * Minimal es→en translation for the screens shown to Meta's reviewer.
 * The Spanish text stays in the code as the key: `t('Integraciones')` returns the English text when
 * the language is English and the original Spanish otherwise (also for any string not listed here).
 *
 * Language order of precedence: ?lang=en|es in the URL (remembered) → saved choice → English for the
 * Meta review account → Spanish.
 */
export type Lang = 'es' | 'en';
const STORAGE_KEY = 'socialdrop-lang';

const EN: Record<string, string> = {
  // Navigation
  'Dashboard': 'Dashboard', 'Calendario': 'Calendar', 'Cola': 'Queue', 'Nuevo Post': 'New Post',
  'Subida Masiva': 'Bulk Upload', 'Google Drive': 'Google Drive', 'Integraciones': 'Integrations',
  'Insights': 'Insights', 'Analytics': 'Analytics', 'Competencia': 'Competitors', 'Mi Voz': 'My Voice',
  'Asistente IA': 'AI Assistant', 'Automatización': 'Automation', 'Flujos': 'Flows', 'Bandeja': 'Inbox',
  'Secuencias': 'Sequences', 'YT Comentarios': 'YT Comments', 'Configuración': 'Settings',
  'Perfil de marca': 'Brand profile', 'Estrategia': 'Strategy', 'Workspaces': 'Workspaces', 'Consumo': 'Usage',
  'Privacidad': 'Privacy', 'Términos': 'Terms', 'Soporte': 'Support',
  'Expandir menú': 'Expand menu', 'Colapsar menú': 'Collapse menu', 'scheduler': 'scheduler',
  // Login
  'Ingresa a tu cuenta': 'Sign in to your account', 'Correo': 'Email', 'Contraseña': 'Password',
  'Credenciales inválidas': 'Invalid credentials', 'Verificando...': 'Signing in...', 'Entrar': 'Sign in',
  'Crear cuenta': 'Create account', 'Olvidé mi contraseña': 'Forgot my password',
  // Integrations
  'Conecta tus redes sociales para empezar a programar publicaciones.': 'Connect your social accounts to start scheduling posts.',
  'Haz clic en': 'Click', 'Conectar': 'Connect', 'y autoriza la aplicación en cada plataforma.': 'and authorize the app on each platform.',
  'No conectado': 'Not connected', 'Conectado': 'Connected', 'Desconectado': 'Disconnected', 'Desconectar': 'Disconnect',
  'Reconectar': 'Reconnect', 'desde': 'since',
  'Integración desconectada': 'Integration disconnected',
  'Elige la página de Facebook (y su Instagram) que quieres conectar': 'Choose the Facebook Page (and its Instagram account) to connect',
  'Sin cuenta de Instagram vinculada': 'No linked Instagram account', 'Cancelar': 'Cancel',
  'La selección expiró. Vuelve a pulsar Conectar.': 'The selection expired. Press Connect again.',
  '✅ Página y cuenta de Instagram conectadas': '✅ Page and Instagram account connected',
  'Cancelaste la autorización en Meta. No se conectó ninguna cuenta.': 'You cancelled the authorization on Meta. No account was connected.',
  'Meta no devolvió ninguna página de Facebook. Vuelve a conectar y selecciona al menos una página.': 'Meta returned no Facebook Pages. Connect again and select at least one Page.',
  'No se pudo completar el inicio de sesión con Meta. Inténtalo de nuevo.': 'Could not complete the Meta login. Please try again.',
  'No se pudo conectar la cuenta.': 'Could not connect the account.',
  // Analytics
  'Todas': 'All', 'Sync ahora': 'Sync now', 'Sincronizando...': 'Syncing...',
  'Sin integraciones activas': 'No active integrations', 'Cargando analytics...': 'Loading analytics...',
  'Sincronizar todas las plataformas': 'Sync all platforms',
};

let current: Lang = 'es';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function readStored(): Lang | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'en' || v === 'es' ? v : null;
  } catch { return null; }
}

export function setLang(lang: Lang): void {
  current = lang;
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* private mode */ }
  document.documentElement.lang = lang;
  emit();
}

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

export function translate(text: string, lang: Lang): string {
  return lang === 'en' ? (EN[text] ?? text) : text;
}

/** Current language + `t()`. Reads ?lang= once, then the saved choice, then the review-account default. */
export function useT() {
  const reviewMode = useReviewMode();
  const lang = useSyncExternalStore(subscribe, () => current, () => 'es' as Lang);

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('lang');
    if (fromUrl === 'en' || fromUrl === 'es') { setLang(fromUrl); return; }
    const stored = readStored();
    if (stored) { if (stored !== current) setLang(stored); return; }
    if (reviewMode && current !== 'en') { current = 'en'; document.documentElement.lang = 'en'; emit(); }
  }, [reviewMode]);

  return { lang, t: (text: string) => translate(text, lang) };
}
