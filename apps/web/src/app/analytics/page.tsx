'use client';
import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useReviewState } from '@/lib/useReviewMode';
import { isFullAccess } from '@/lib/reviewState';
import { useT } from '@/lib/i18n';
import { apiFetch } from '@/lib/api';
import dynamic from 'next/dynamic';
import { RefreshCw } from 'lucide-react';

// ── Recharts (dynamic, browser-only) ──────────────────────────────────────────
const RechartsBundle = dynamic(() => import('./RechartsBundle'), { ssr: false });

// ── Types ─────────────────────────────────────────────────────────────────────
interface OverviewStats { published: number; pending: number; failed: number; total: number; today: number; }
interface PlatformStat  { platform: string; accountName: string; published: number; pending: number; failed: number; }
interface Post          { id: string; content: string; status: string; scheduledAt: string; integrations: { integration: { platform: string } }[]; }
interface Integration   { id: string; platform: string; accountName: string; }

interface MetricFollower  { id: string; platform: string; followersCount: number; followingCount?: number; postsCount?: number; recordedAt: string; }
interface MetricPost      { id: string; platform: string; platformPostId: string; caption?: string; mediaUrl?: string; likes: number; comments: number; shares: number; saves: number; reach: number; impressions: number; views: number; engagementRate?: number; publishedAt?: string; recordedAt: string; }
interface MetricsOverview { totalFollowers: number; newFollowers: number; growthPct: number; totalPosts: number; totalLikes: number; totalComments: number; totalReach: number; totalImpressions: number; avgEngagementRate: number; period: string; }
interface GrowthGoal      { id: string; userId: string; platform: string; metric: string; target: number; deadline: string; createdAt: string; }

type Tab = 'meta' | 'overview' | 'engagement' | 'community' | 'reach' | 'content' | 'goals' | 'top' | 'insights';
type Range = '7d' | '14d' | '30d' | '90d';

const PLATFORM_COLORS: Record<string, string> = {
  INSTAGRAM: '#E1306C', TIKTOK: '#000000', FACEBOOK: '#1877F2',
  YOUTUBE: '#FF0000', TWITTER: '#1DA1F2',
};

const PLATFORM_EMOJI: Record<string, string> = {
  INSTAGRAM: '📸', TIKTOK: '🎵', FACEBOOK: '👥', YOUTUBE: '▶️', TWITTER: '🐦',
};

const PLATFORM_LABELS: Record<string, string> = {
  INSTAGRAM: 'Instagram', TIKTOK: 'TikTok', FACEBOOK: 'Facebook',
  YOUTUBE: 'YouTube', TWITTER: 'Twitter',
};

function displayName(accountName: string | null | undefined, platform: string): string {
  if (!accountName) return PLATFORM_LABELS[platform] ?? platform;
  if (accountName.startsWith('-') || accountName.length > 40 || /^[A-Za-z0-9+/=_-]{30,}$/.test(accountName)) {
    return PLATFORM_LABELS[platform] ?? platform;
  }
  return accountName;
}

// ── KPI Card ──────────────────────────────────────────────────────────────────
function KpiCard({ icon, iconBg, label, value, sub }: { icon: string; iconBg: string; label: string; value: string | number; sub?: string }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 p-5 flex items-center gap-4 shadow-sm hover:shadow-md transition-shadow">
      <div className={`w-12 h-12 rounded-full flex items-center justify-center text-xl flex-shrink-0 ${iconBg}`}>
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-2xl font-bold text-gray-900 dark:text-white leading-tight">{value}</div>
        <div className="text-sm text-gray-500 dark:text-gray-400 font-medium truncate">{label}</div>
        {sub && <div className="text-xs text-green-500 font-medium">{sub}</div>}
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-sm font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-widest mb-3">
      {children}
    </h3>
  );
}

function PostCard({ post }: { post: Post }) {
  const platform = post.integrations[0]?.integration?.platform ?? 'FACEBOOK';
  const color = PLATFORM_COLORS[platform] ?? '#6366f1';
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-100 dark:border-gray-700 overflow-hidden shadow-sm hover:shadow-md transition-shadow">
      <div className="h-28 flex items-center justify-center text-3xl" style={{ background: `${color}22` }}>
        {PLATFORM_EMOJI[platform] ?? '📄'}
      </div>
      <div className="p-3">
        <p className="text-xs text-gray-600 dark:text-gray-300 line-clamp-2">{post.content}</p>
        <div className="mt-2 flex items-center justify-between">
          <span className="text-xs font-medium px-2 py-0.5 rounded-full" style={{ background: `${color}22`, color }}>
            {platform}
          </span>
          <span className="text-xs text-gray-400">
            {new Date(post.scheduledAt).toLocaleDateString('es-CO', { month: 'short', day: 'numeric' })}
          </span>
        </div>
      </div>
    </div>
  );
}

function HeatCell({ value }: { value: number }) {
  const bg = value > 70 ? 'bg-red-400' : value > 40 ? 'bg-yellow-300' : value > 10 ? 'bg-green-200' : 'bg-gray-100 dark:bg-gray-700';
  return <div className={`w-6 h-6 rounded-sm ${bg}`} title={`${value}%`} />;
}

const DAYS_ES = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOUR_BUCKETS = [0, 3, 6, 9, 12, 15, 18, 21];
const MONTHS_ES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
const MONTHS_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

interface SeriesPoint { date: string; value: number }
interface MetricsHistory {
  followers: SeriesPoint[]; reach: SeriesPoint[]; views: SeriesPoint[]; engagement: SeriesPoint[];
  likes: SeriesPoint[]; comments: SeriesPoint[]; saves: SeriesPoint[]; shares: SeriesPoint[];
  postsByWeekday: number[]; postsByMonth: { month: string; posts: number }[];
  contentMix: { photos: number; carousels: number; reels: number };
}
const EMPTY_HISTORY: MetricsHistory = {
  followers: [], reach: [], views: [], engagement: [], likes: [], comments: [], saves: [], shares: [],
  postsByWeekday: [0, 0, 0, 0, 0, 0, 0], postsByMonth: [], contentMix: { photos: 0, carousels: 0, reels: 0 },
};


// ── Real data from the official Meta APIs (Instagram Graph API / Facebook Pages API) ──────────
interface PlatformSnapshot {
  platform: string; followersCount: number; reachTotal?: number | null; impressionsTotal?: number | null;
  engagementRate?: number | null; recordedAt: string;
}

const fmt = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString('en-US'));

function MetaDataPanel({ range, platform }: { range: Range; platform: string }) {
  const { t } = useT();
  const platformParam = platform !== 'ALL' ? `&platform=${platform}` : '';
  const { data: snaps = [], isLoading } = useQuery({
    queryKey: ['meta-snapshots', platform, range],
    queryFn: () => apiFetch<PlatformSnapshot[]>(`/api/metrics/followers?period=${range}${platformParam}`),
  });
  const { data: posts = [] } = useQuery({
    queryKey: ['meta-posts', platform, range],
    queryFn: () => apiFetch<MetricPost[]>(`/api/metrics/posts?limit=25&period=${range}${platformParam}`),
  });
  const metaSnaps = snaps.filter((s) => s.platform === 'INSTAGRAM' || s.platform === 'FACEBOOK');
  const metaPosts = posts.filter((p) => p.platform === 'INSTAGRAM' || p.platform === 'FACEBOOK');

  return (
    <div className="space-y-6">
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Data pulled live from the official APIs: Instagram Graph API (<code>instagram_manage_insights</code>) and
        Facebook Pages API (<code>pages_read_engagement</code>). Press “{t('Sync ahora')}” to refresh.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {metaSnaps.length === 0 && !isLoading && (
          <p className="text-sm text-gray-500">No data yet. Connect an account in {t('Integraciones')} and press “{t('Sync ahora')}”.</p>
        )}
        {metaSnaps.map((s) => (
          <div key={s.platform} className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-gray-900 dark:text-white">
                {s.platform === 'INSTAGRAM' ? 'Instagram account' : 'Facebook page'}
              </h3>
              <span className="text-xs text-gray-400">updated {new Date(s.recordedAt).toLocaleString('en-US')}</span>
            </div>
            <dl className="grid grid-cols-3 gap-3 text-center">
              <div><dt className="text-xs text-gray-500">Followers</dt><dd className="text-xl font-bold text-gray-900 dark:text-white">{fmt(s.followersCount)}</dd></div>
              <div><dt className="text-xs text-gray-500">Reach (28d)</dt><dd className="text-xl font-bold text-gray-900 dark:text-white">{fmt(s.reachTotal)}</dd></div>
              <div><dt className="text-xs text-gray-500">Views (28d)</dt><dd className="text-xl font-bold text-gray-900 dark:text-white">{fmt(s.impressionsTotal)}</dd></div>
            </dl>
          </div>
        ))}
      </div>

      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase text-gray-500 border-b border-gray-100 dark:border-gray-700">
              <th className="p-3">Post</th><th className="p-3">Network</th>
              <th className="p-3 text-right">Reach</th><th className="p-3 text-right">Views</th>
              <th className="p-3 text-right">Likes</th><th className="p-3 text-right">Comments</th>
              <th className="p-3 text-right">Saves</th><th className="p-3 text-right">Shares</th>
            </tr>
          </thead>
          <tbody>
            {metaPosts.length === 0 && (
              <tr><td colSpan={8} className="p-4 text-gray-500">No posts synced yet.</td></tr>
            )}
            {metaPosts.map((p) => (
              <tr key={p.id} className="border-b border-gray-50 dark:border-gray-700/50">
                <td className="p-3 max-w-xs truncate text-gray-800 dark:text-gray-200">{p.caption || p.platformPostId}</td>
                <td className="p-3">{p.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'}</td>
                <td className="p-3 text-right">{fmt(p.reach)}</td>
                <td className="p-3 text-right">{fmt(p.views || p.impressions)}</td>
                <td className="p-3 text-right">{fmt(p.likes)}</td>
                <td className="p-3 text-right">{fmt(p.comments)}</td>
                <td className="p-3 text-right">{p.platform === 'INSTAGRAM' ? fmt(p.saves) : '—'}</td>
                <td className="p-3 text-right">{fmt(p.shares)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function AnalyticsPage() {
  const qc = useQueryClient();
  const reviewState = useReviewState();
  const fullAccess = isFullAccess(reviewState); // fails closed: restricted until the server confirms a normal account
  const { t, lang } = useT();
  const [tabChoice, setTab]    = useState<Tab>('meta');
  const tab: Tab = fullAccess ? tabChoice : 'meta';
  const [range, setRange]       = useState<Range>('30d');
  const [platform, setPlatform] = useState<string>('ALL');
  const [mounted, setMounted]   = useState(false);
  const [syncMsg, setSyncMsg]   = useState('');

  // Goal form state
  const [goalForm, setGoalForm] = useState({ platform: 'INSTAGRAM', metric: 'followers', target: '', deadline: '' });

  useEffect(() => { setMounted(true); }, []);

  const { data: overview }          = useQuery({ queryKey: ['stats-overview'],  queryFn: () => apiFetch<OverviewStats>('/api/stats/overview?userId=demo-user') });
  const { data: byPlatform = [] }   = useQuery({ queryKey: ['stats-platform'],  queryFn: () => apiFetch<PlatformStat[]>('/api/stats/by-platform?userId=demo-user') });
  const { data: posts = [] }        = useQuery({ queryKey: ['posts-all'],       queryFn: async () => (await apiFetch<{ posts: Post[] }>('/api/posts?userId=demo-user')).posts });
  const { data: integrations = [] } = useQuery({ queryKey: ['integrations'],    queryFn: () => apiFetch<Integration[]>('/api/integrations?userId=demo-user') });

  const platformParam = platform !== 'ALL' ? `&platform=${platform}` : '';

  // ── Real metrics queries — all filtered by selected platform AND range ──────
  const { data: metricsFollowers = [] } = useQuery({
    queryKey: ['metrics-followers', platform, range],
    queryFn: () => apiFetch<MetricFollower[]>(`/api/metrics/followers?userId=demo-user${platformParam}&period=${range}`),
  });
  const { data: metricsPosts = [] } = useQuery({
    queryKey: ['metrics-posts', platform, range],
    queryFn: () => apiFetch<MetricPost[]>(
      `/api/metrics/posts?userId=demo-user${platformParam}&limit=25&period=${range}`,
    ),
  });
  // Real series for the charts (no generated data): empty arrays render as "no data yet".
  const { data: history = EMPTY_HISTORY } = useQuery({
    queryKey: ['metrics-history', platform, range],
    queryFn: () => apiFetch<MetricsHistory>(`/api/metrics/history?period=${range}${platformParam}`),
  });
  const { data: bestTimes } = useQuery({
    queryKey: ['stats-best-times', platform],
    queryFn: () => apiFetch<{ heatmap: { dayOfWeek: number; hour: number; avgEngagement: number; count: number }[] }>(
      `/api/stats/best-times${platform !== 'ALL' ? `?platform=${platform}` : ''}`,
    ),
  });
  const { data: metricsOverview } = useQuery({
    queryKey: ['metrics-overview', range, platform],
    queryFn: () => apiFetch<MetricsOverview>(
      `/api/metrics/overview?userId=demo-user&period=${range}${platformParam}`,
    ),
  });

  // Top content queries by different sortBy
  const { data: topByEngagement = [] } = useQuery({
    queryKey: ['metrics-top-engagement', platform, range],
    queryFn: () => apiFetch<MetricPost[]>(`/api/metrics/posts?userId=demo-user${platformParam}&limit=10&period=${range}&sortBy=engagement`),
    enabled: tab === 'top',
  });
  const { data: topByViews = [] } = useQuery({
    queryKey: ['metrics-top-views', platform, range],
    queryFn: () => apiFetch<MetricPost[]>(`/api/metrics/posts?userId=demo-user${platformParam}&limit=10&period=${range}&sortBy=views`),
    enabled: tab === 'top',
  });

  // Goals
  const { data: goals = [], refetch: refetchGoals } = useQuery({
    queryKey: ['metrics-goals'],
    queryFn: () => apiFetch<GrowthGoal[]>('/api/metrics/goals?userId=demo-user'),
    enabled: tab === 'goals',
  });

  // ── Mutations ──────────────────────────────────────────────────────────────
  const syncMutation = useMutation({
    mutationFn: () => apiFetch<{ ok: boolean; results: Record<string, string> }>('/api/metrics/sync?userId=demo-user', { method: 'POST' }),
    onSuccess: (data) => {
      const r = data.results ?? {};
      const parts = Object.entries(r)
        .filter(([, v]) => v !== 'skipped')
        .map(([k, v]) => `${k}: ${v}`);
      setSyncMsg(parts.length ? parts.join(' | ') : 'Sin integraciones activas');
      void qc.invalidateQueries({ queryKey: ['metrics-followers'] });
      void qc.invalidateQueries({ queryKey: ['metrics-posts'] });
      void qc.invalidateQueries({ queryKey: ['metrics-overview'] });
      void qc.invalidateQueries({ queryKey: ['integrations'] });
      setTimeout(() => setSyncMsg(''), 8000);
    },
    onError: (e: Error) => setSyncMsg(`Error: ${e.message}`),
  });

  const createGoalMutation = useMutation({
    mutationFn: (data: { platform: string; metric: string; target: number; deadline: string }) =>
      apiFetch('/api/metrics/goals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, userId: 'demo-user' }),
      }),
    onSuccess: () => {
      setGoalForm({ platform: 'INSTAGRAM', metric: 'followers', target: '', deadline: '' });
      void refetchGoals();
    },
  });

  const deleteGoalMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/metrics/goals/${id}`, { method: 'DELETE' }),
    onSuccess: () => void refetchGoals(),
  });

  // ── Derived data ───────────────────────────────────────────────────────────
  const published      = overview?.published ?? 0;
  const total          = overview?.total ?? 0;
  const loc = lang === 'en' ? 'en-US' : 'es-CO';
  const fmtDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(loc, { month: 'short', day: 'numeric' });
  const withLabels = (pts: SeriesPoint[]) => pts.map((d) => ({ date: fmtDay(d.date), value: d.value }));
  const followerData   = withLabels(history.followers);
  const engagementData = withLabels(history.engagement);
  const reachData      = withLabels(history.reach);
  const viewsData      = withLabels(history.views);
  const likesData      = withLabels(history.likes);
  const commentsData   = withLabels(history.comments);
  const savesData      = withLabels(history.saves);
  const sharesData     = withLabels(history.shares);
  // Net follower change between consecutive syncs (Meta does not give gained/lost separately).
  const gainedLost = history.followers.slice(1).map((d, i) => {
    const diff = d.value - history.followers[i].value;
    return { day: fmtDay(d.date), gained: Math.max(diff, 0), lost: Math.min(diff, 0) };
  });
  const postTypeData = [
    { type: lang === 'en' ? 'Photos' : 'Fotos', value: history.contentMix.photos },
    { type: lang === 'en' ? 'Carousels' : 'Carrusel', value: history.contentMix.carousels },
    { type: 'Reels', value: history.contentMix.reels },
  ];
  const DAYS = lang === 'en' ? DAYS_EN : DAYS_ES;
  const weekdayOrder = [1, 2, 3, 4, 5, 6, 0]; // Monday first; API uses Sunday = 0
  const postsByDay = DAYS.map((d, i) => ({ day: d, posts: history.postsByWeekday[weekdayOrder[i]] ?? 0 }));
  const MONTHS = lang === 'en' ? MONTHS_EN : MONTHS_ES;
  const postsByMonth = history.postsByMonth.map((m) => ({
    month: `${MONTHS[parseInt(m.month.slice(5, 7), 10) - 1] ?? m.month} ${m.month.slice(2, 4)}`,
    posts: m.posts,
  }));
  // Heatmap from real publishing history (3-hour buckets, scaled 0-100). Empty = no data yet.
  const heatmap = (() => {
    const cells = (bestTimes?.heatmap ?? []).filter((c) => c.count > 0);
    if (cells.length === 0) return [] as { day: string; hours: number[] }[];
    const useEngagement = cells.some((c) => c.avgEngagement > 0);
    const score = (c: { avgEngagement: number; count: number }) => (useEngagement ? c.avgEngagement : c.count);
    const max = Math.max(...cells.map(score));
    return DAYS.map((day, i) => ({
      day,
      hours: HOUR_BUCKETS.map((h) => {
        const inBucket = cells.filter((c) => c.dayOfWeek === weekdayOrder[i] && c.hour >= h && c.hour < h + 3);
        const best = inBucket.length ? Math.max(...inBucket.map(score)) : 0;
        return max > 0 ? Math.round((best / max) * 100) : 0;
      }),
    }));
  })();

  // The demo tabs below chart sample data, not API data. The Meta App Review account only sees the real-data tab.
  const ALL_TABS: { id: Tab; label: string }[] = [
    { id: 'meta',       label: 'Meta data (API)' },
    { id: 'overview',   label: 'Vista general' },
    { id: 'engagement', label: 'Engagement' },
    { id: 'community',  label: 'Comunidad' },
    { id: 'reach',      label: 'Alcance' },
    { id: 'content',    label: 'Contenido' },
    { id: 'goals',      label: 'Metas' },
    { id: 'top',        label: 'Top Contenido' },
    { id: 'insights',   label: 'Insights' },
  ];
  const TABS = fullAccess ? ALL_TABS : ALL_TABS.filter(t => t.id === 'meta');

  const RANGES: Range[] = ['7d', '14d', '30d', '90d'];

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">

      {/* ── Top bar ── */}
      <div className="bg-white dark:bg-gray-900 border-b border-gray-100 dark:border-gray-800 px-6 py-4 flex flex-wrap items-center gap-4 shadow-sm sticky top-0 z-10">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white mr-4">Analytics</h1>

        {/* Platform selector */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setPlatform('ALL')}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
              platform === 'ALL'
                ? 'bg-indigo-600 text-white'
                : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
            }`}
          >
            {t('Todas')}
          </button>
          {integrations.length > 0
            ? integrations.map(i => {
                const isActive = platform === i.platform;
                const label = displayName(i.accountName, i.platform);
                return (
                  <button
                    key={i.id}
                    onClick={() => setPlatform(i.platform)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      isActive
                        ? 'text-white'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                    }`}
                    style={isActive ? { background: PLATFORM_COLORS[i.platform] ?? '#6366f1' } : {}}
                    title={i.platform}
                  >
                    <span>{PLATFORM_EMOJI[i.platform]}</span>
                    {label}
                  </button>
                );
              })
            : ['INSTAGRAM', 'TIKTOK', 'FACEBOOK'].map(p => (
                <button
                  key={p}
                  onClick={() => setPlatform(p)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    platform === p
                      ? 'text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                  }`}
                  style={platform === p ? { background: PLATFORM_COLORS[p] } : {}}
                >
                  <span>{PLATFORM_EMOJI[p]}</span>
                  {PLATFORM_LABELS[p] ?? p}
                </button>
              ))}
        </div>

        {/* Sync button */}
        <button
          onClick={() => syncMutation.mutate()}
          disabled={syncMutation.isPending}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors disabled:opacity-60 max-w-xs truncate"
          title={syncMsg || t('Sincronizar todas las plataformas')}
        >
          <RefreshCw size={12} className={syncMutation.isPending ? 'animate-spin flex-shrink-0' : 'flex-shrink-0'} />
          {syncMutation.isPending ? t('Sincronizando...') : (syncMsg || t('Sync ahora'))}
        </button>

        {/* Date range */}
        <div className="ml-auto flex items-center gap-1 bg-gray-100 dark:bg-gray-800 rounded-xl p-1">
          {RANGES.map(r => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                range === r
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {/* ── Horizontal tab bar ── */}
      <div className="bg-white dark:bg-gray-900 border-b border-gray-100 dark:border-gray-800 px-6">
        <nav className="flex gap-0 overflow-x-auto">
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-5 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                tab === t.id
                  ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400 dark:border-indigo-400'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:border-gray-300 dark:hover:border-gray-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      {/* ── Content ── */}
      <div className="p-6 space-y-8 max-w-screen-xl mx-auto">
        {!mounted ? (
          <div className="flex items-center justify-center h-64 text-gray-400">{t('Cargando analytics...')}</div>
        ) : tab === 'meta' ? (
          <MetaDataPanel range={range} platform={platform} />
        ) : (
          <RechartsBundle
            tab={tab as Exclude<Tab, 'meta'>}
            range={range}
            overview={overview}
            byPlatform={byPlatform}
            posts={posts}
            followerData={followerData}
            engagementData={engagementData}
            reachData={reachData}
            likesData={likesData}
            commentsData={commentsData}
            savesData={savesData}
            sharesData={sharesData}
            gainedLost={gainedLost}
            postTypeData={postTypeData}
            postsByDay={postsByDay}
            postsByMonth={postsByMonth}
            viewsData={viewsData}
            heatmap={heatmap}
            published={published}
            total={total}
            KpiCard={KpiCard}
            SectionTitle={SectionTitle}
            PostCard={PostCard}
            HeatCell={HeatCell}
            metricsFollowers={metricsFollowers}
            metricsPosts={metricsPosts}
            metricsOverview={metricsOverview}
            goals={goals}
            goalForm={goalForm}
            setGoalForm={setGoalForm}
            onCreateGoal={(data) => createGoalMutation.mutate(data)}
            onDeleteGoal={(id) => deleteGoalMutation.mutate(id)}
            topByEngagement={topByEngagement}
            topByViews={topByViews}
          />
        )}
      </div>
    </div>
  );
}
