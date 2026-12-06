'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { toast } from 'sonner';
import { ListOrdered } from 'lucide-react';
import { PlatformChip, Platform } from '@/components/PlatformChip';
import { useT } from '@/lib/i18n';

const PLATFORMS: { id: Platform; label: string }[] = [
  { id: 'INSTAGRAM', label: 'Instagram' },
  { id: 'TIKTOK', label: 'TikTok' },
  { id: 'FACEBOOK', label: 'Facebook' },
  { id: 'TWITTER', label: 'Twitter / X' },
  { id: 'LINKEDIN', label: 'LinkedIn' },
  { id: 'YOUTUBE', label: 'YouTube' },
];

const DAY_LABELS_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const DAY_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

interface QueueSlot {
  id: string;
  platform: string;
  dayOfWeek: number;
  hour: number;
  minute: number;
  isActive: boolean;
}

export default function QueuePage() {
  const { t, lang } = useT();
  const DAY_LABELS = lang === 'en' ? DAY_LABELS_EN : DAY_LABELS_ES;
  const qc = useQueryClient();
  const [activePlatform, setActivePlatform] = useState(PLATFORMS[0].id);

  const activeMeta = PLATFORMS.find((p) => p.id === activePlatform)!;

  const { data: slots = [], isLoading } = useQuery({
    queryKey: ['queue-slots', activePlatform],
    queryFn: () =>
      apiFetch<QueueSlot[]>(`/api/queue?platform=${activePlatform}`),
  });

  const createSlot = useMutation({
    mutationFn: (slot: Omit<QueueSlot, 'id' | 'isActive'> & { isActive?: boolean }) =>
      apiFetch('/api/queue', { method: 'POST', body: JSON.stringify(slot) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['queue-slots'] });
    },
    onError: (e: Error) => toast.error(`Error: ${e.message}`),
  });

  const deleteSlot = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/queue/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['queue-slots'] });
    },
    onError: (e: Error) => toast.error(`Error: ${e.message}`),
  });

  // Fast lookup: `${dayOfWeek}-${hour}` -> slot.id (only counts :00 slots in the grid)
  const slotMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of slots) {
      if (s.minute === 0) map.set(`${s.dayOfWeek}-${s.hour}`, s.id);
    }
    return map;
  }, [slots]);

  const toggleCell = (dayOfWeek: number, hour: number) => {
    const existingId = slotMap.get(`${dayOfWeek}-${hour}`);
    if (existingId) {
      deleteSlot.mutate(existingId);
    } else {
      createSlot.mutate({
        platform: activePlatform,
        dayOfWeek,
        hour,
        minute: 0,
      });
    }
  };

  const totalActive = slots.filter((s) => s.isActive).length;

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      <header>
        <div className="flex items-center gap-2">
          <ListOrdered size={20} className="text-accent" />
          <h1 className="text-2xl font-display font-bold text-ink">{t('Cola de publicación')}</h1>
        </div>
        <p className="text-sm text-ink-muted">
          {t('Define horarios recurrentes por plataforma. Los posts añadidos desde')} <em>{t('Nuevo Post')}</em>{' '}
          {t('se programan automáticamente en el próximo hueco libre.')}
        </p>
      </header>

      {/* Platform tabs */}
      <div className="bg-surface rounded-card p-3 flex flex-wrap items-center gap-2">
        {PLATFORMS.map((p) => (
          <button
            key={p.id}
            onClick={() => setActivePlatform(p.id)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-pill text-sm transition-colors ${
              activePlatform === p.id
                ? 'bg-accent/15 text-ink'
                : 'bg-base text-ink-muted hover:bg-surface-2'
            }`}
          >
            <PlatformChip platform={p.id} size="md" />
            {p.label}
          </button>
        ))}
        <span className="ml-auto text-xs text-ink-muted font-mono-nums">
          {totalActive} {t('horario(s) activos en')} <strong>{activeMeta.label}</strong>
        </span>
      </div>

      {/* Grid */}
      <div className="bg-surface rounded-card p-3 overflow-auto">
        <p className="text-xs text-ink-muted mb-2">
          {t('Haz clic en una celda para')} <span className="text-accent">{t('añadir')}</span> {t('o')}{' '}
          <span className="text-warning">{t('quitar')}</span> {t('un horario.')}
        </p>

        {isLoading ? (
          <div className="py-10 text-center text-ink-muted text-sm">{t('Cargando…')}</div>
        ) : (
          <div className="inline-block min-w-full">
            {/* Header row — hours 0..23 */}
            <div
              className="grid text-[10px] text-ink-muted font-mono-nums mb-1"
              style={{ gridTemplateColumns: `48px repeat(24, minmax(28px, 1fr))` }}
            >
              <div />
              {HOURS.map((h) => (
                <div key={h} className="text-center">
                  {String(h).padStart(2, '0')}
                </div>
              ))}
            </div>

            {DAY_LABELS.map((dayLabel, dayIdx) => (
              <div
                key={dayLabel}
                className="grid gap-px mb-px"
                style={{ gridTemplateColumns: `48px repeat(24, minmax(28px, 1fr))` }}
              >
                <div className="flex items-center justify-center text-xs text-ink-muted font-mono-nums">
                  {dayLabel}
                </div>
                {HOURS.map((h) => {
                  const active = slotMap.has(`${dayIdx}-${h}`);
                  return (
                    <button
                      key={h}
                      onClick={() => toggleCell(dayIdx, h)}
                      disabled={createSlot.isPending || deleteSlot.isPending}
                      className={`h-8 rounded-sm transition-colors ${
                        active
                          ? 'bg-accent/24'
                          : 'bg-surface hover:bg-surface-2'
                      } disabled:opacity-50`}
                      title={`${dayLabel} ${String(h).padStart(2, '0')}:00`}
                    >
                      {active && (
                        <span className="block mx-auto w-1.5 h-1.5 rounded-full bg-accent" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Summary of active slots */}
      {slots.length > 0 && (
        <div className="bg-surface rounded-card p-4">
          <h3 className="text-sm font-display font-semibold text-ink mb-2">
            {t('Horarios de')} {activeMeta.label}
          </h3>
          <div className="flex flex-wrap gap-2">
            {slots
              .slice()
              .sort((a, b) =>
                a.dayOfWeek !== b.dayOfWeek
                  ? a.dayOfWeek - b.dayOfWeek
                  : a.hour !== b.hour
                  ? a.hour - b.hour
                  : a.minute - b.minute,
              )
              .map((s) => (
                <span
                  key={s.id}
                  className="text-xs px-2.5 py-1 rounded-pill bg-surface-2 text-ink-muted font-mono-nums"
                >
                  {DAY_LABELS[s.dayOfWeek]} · {String(s.hour).padStart(2, '0')}:
                  {String(s.minute).padStart(2, '0')}
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
