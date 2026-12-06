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
  'Meta no devolvió ninguna página de Facebook. Vuelve a conectar y, en «Editar configuración», marca tu página y tu cuenta de Instagram. Si ya lo hiciste, la página puede estar gestionada desde un portafolio comercial: tu usuario necesita acceso directo como administrador.': 'Meta returned no Facebook Pages. Connect again and, under “Edit settings”, select your Page and Instagram account. If you already did, the Page may be managed through a business portfolio: your user needs direct admin access to it.',
  'No se pudo completar el inicio de sesión con Meta. Inténtalo de nuevo.': 'Could not complete the Meta login. Please try again.',
  'No se pudo conectar la cuenta.': 'Could not connect the account.',
  // Analytics
  'Todas': 'All', 'Sync ahora': 'Sync now', 'Sincronizando...': 'Syncing...',
  'Sin integraciones activas': 'No active integrations', 'Cargando analytics...': 'Loading analytics...',
  'Sincronizar todas las plataformas': 'Sync all platforms',
  // ── added for screens (T8 part 2)
  "Post enviado a reintento ✓": "Post sent to retry ✓",
  "Publicados hoy": "Published today",
  "Programados": "Scheduled",
  "Fallidos": "Failed",
  "Total": "Total",
  "Seguidores": "Followers",
  "Engagement": "Engagement",
  "Alcance": "Reach",
  "Tasa de éxito": "Success rate",
  "necesita reconexión — sus posts fallarán hasta que reconectes la cuenta.": "needs to be reconnected — its posts will fail until you reconnect the account.",
  "cuentas necesitan reconexión — sus posts fallarán hasta que las reconectes.": "accounts need to be reconnected — their posts will fail until you reconnect them.",
  "vs semana anterior": "vs previous week",
  "Click para ver detalles →": "Click to see details →",
  "Posts Recientes": "Recent Posts",
  "No hay posts todavía": "No posts yet",
  "Caption": "Caption",
  "Fecha (Bogotá)": "Date (Bogotá)",
  "Plataformas": "Platforms",
  "Estado": "Status",
  "Editar": "Edit",
  "No hay posts fallidos 🎉": "No failed posts 🎉",
  "Error general": "General error",
  "Reintentar": "Retry",
  "Posts Fallidos": "Failed Posts",
  "No hay datos por plataforma todavía": "No platform data yet",
  "Posts por plataforma": "Posts per platform",
  "Engagement promedio por plataforma": "Average engagement per platform",
  "Publicados": "Published",
  "Pendientes": "Pending",
  "Mejores horas para publicar": "Best times to post",
  "Basado en engagement histórico": "Based on historical engagement",
  "Aún no hay suficientes datos para recomendar franjas.": "Not enough data yet to recommend time slots.",
  "Conecta una cuenta": "Connect an account",
  "Define tu cola de publicación": "Set up your posting queue",
  "Crea tu primer post": "Create your first post",
  "Empieza en 3 pasos": "Get started in 3 steps",
  "Borrador": "Draft",
  "Pendiente": "Pending",
  "Programado": "Scheduled",
  "Publicando": "Publishing",
  "Publicado": "Published",
  "Error": "Error",
  "Post actualizado correctamente": "Post updated successfully",
  "El caption no puede estar vacío": "The caption cannot be empty",
  "Selecciona al menos una plataforma": "Select at least one platform",
  "Selecciona una fecha y hora": "Select a date and time",
  "Editar Post": "Edit Post",
  "Los posts publicados no se pueden editar": "Published posts cannot be edited",
  "No editable en este estado": "Not editable in this status",
  "Caption / Título YouTube": "Caption / YouTube title",
  "El título de YouTube se recortará a 100 caracteres": "The YouTube title will be trimmed to 100 characters",
  "Descripción": "Description",
  "Descripción del video...": "Video description...",
  "Tags (separados por coma)": "Tags (comma separated)",
  "Fecha y hora": "Date and time",
  "Guardando...": "Saving...",
  "Guardar cambios": "Save changes",
  // ── added for screens (T8 part 2)
  "Cola de publicación": "Publishing queue",
  "Define horarios recurrentes por plataforma. Los posts añadidos desde": "Set recurring time slots per platform. Posts added from",
  "se programan automáticamente en el próximo hueco libre.": "are scheduled automatically in the next free slot.",
  "horario(s) activos en": "active slot(s) on",
  "Haz clic en una celda para": "Click a cell to",
  "añadir": "add",
  "o": "or",
  "quitar": "remove",
  "un horario.": "a time slot.",
  "Cargando…": "Loading…",
  "Horarios de": "Time slots for",
  // ── added for screens (T8 part 2)
  "Post reprogramado": "Post rescheduled",
  "No se pudo reprogramar:": "Could not reschedule:",
  "(sin contenido)": "(no content)",
  "más": "more",
  "Detalle del Post": "Post details",
  "¿Eliminar este post?": "Delete this post?",
  "Eliminar": "Delete",
  "No hay posts.": "No posts.",
  // ── added for screens (T8 part 2)
  "Máximo": "Maximum",
  "archivos por post": "files per post",
  "No se pudo vincular el guion:": "Could not link the script:",
  "Selecciona al menos una cuenta": "Select at least one account",
  "Espera a que terminen todas las subidas": "Wait for all uploads to finish",
  "requiere al menos un archivo de media": "requires at least one media file",
  "Escribe un caption": "Write a caption",
  "Publicando ahora…": "Publishing now…",
  "Añadido a la cola": "Added to the queue",
  "día": "day",
  "Posts añadidos a la cola": "Posts added to the queue",
  "Borrador guardado": "Draft saved",
  "Elige fecha y hora": "Pick a date and time",
  "Post programado": "Post scheduled",
  "Redacta y programa tu contenido.": "Write and schedule your content.",
  "Media y Captions": "Media and Captions",
  "Cada archivo tiene su propio caption (= título YouTube), descripción y tags.": "Each file has its own caption (= YouTube title), description and tags.",
  "Cada archivo tiene título (caption), descripción y tags para YouTube.": "Each file has a title (caption), description and tags for YouTube.",
  "Cada archivo tiene su propio caption.": "Each file has its own caption.",
  "Selecciona cuentas abajo para ver los campos de caption.": "Select accounts below to see the caption fields.",
  "Arrastra o haz clic para subir": "Drag or click to upload",
  "Imágenes y videos · Calidad original": "Images and videos · Original quality",
  "Caption (post de solo texto)": "Caption (text-only post)",
  "Escribe el caption… (Twitter/Facebook admiten posts sin media)": "Write the caption… (Twitter/Facebook allow posts without media)",
  "Instagram, TikTok y YouTube requieren al menos un archivo de media.": "Instagram, TikTok and YouTube require at least one media file.",
  "Subiste": "You uploaded",
  "y seleccionaste plataformas que solo admiten un video por post (Instagram, TikTok, YouTube).": "and selected platforms that only allow one video per post (Instagram, TikTok, YouTube).",
  "Se creará": "One",
  "un post separado por cada video": "separate post per video",
  "de forma automática.": "will be created automatically.",
  "Seleccionar Cuentas": "Select Accounts",
  "Elige en qué cuentas publicar.": "Choose which accounts to publish to.",
  "No hay cuentas conectadas.": "No connected accounts.",
  "Conecta una aquí.": "Connect one here.",
  "Sin nombre": "Unnamed",
  "Programar (opcional)": "Schedule (optional)",
  "Añadir a la Cola": "Add to Queue",
  "Programar": "Schedule",
  "Publicar ahora": "Publish now",
  "Guardar borrador": "Save draft",
  "Más acciones": "More actions",
  "Historia": "Story",
  "Subido": "Uploaded",
  "Comprimiendo…": "Compressing…",
  "Subiendo…": "Uploading…",
  "Tipo en Instagram": "Instagram type",
  "También publicar como Historia": "Also publish as a Story",
  "se recortará": "will be trimmed",
  "Escribe el caption o título del video…": "Write the caption or video title…",
  "Escribe el caption…": "Write the caption…",
  "redes sociales": "social networks",
  "opcional": "optional",
  "Descripción del video…": "Video description…",
  "separados por coma": "comma separated",
  // ── added for screens (T8 part 2)
  "Sin datos todavía": "No data yet",
  "Conecta tus cuentas y pulsa «Sync ahora» para recopilar datos.": "Connect your accounts and press “Sync now” to collect data.",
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
