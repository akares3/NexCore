import type { ReactElement } from 'react';
import { Clock, ShieldAlert } from 'lucide-react';
import { Badge, type BadgeTone } from './Badge.js';

export interface TimelineEntry {
  id: string;
  type: string;
  title_ar: string;
  actor_name?: string | null;
  timestamp: string;
  detail?: string | null;
  tone?: BadgeTone;
  override_by_name?: string | null;
}

export interface ActivityTimelineProps {
  entries: readonly TimelineEntry[];
  title?: string;
  emptyText?: string;
  className?: string;
}

const DOT_TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--ink-muted)]',
  success: 'bg-[var(--tone-success-ink)]',
  warning: 'bg-[var(--tone-warning-ink)]',
  danger: 'bg-[var(--tone-danger-ink)]',
  info: 'bg-[var(--tone-info-ink)]',
};

/**
 * Chronological Activity Timeline displaying document lifecycle events, actor provenance,
 * and Manager PIN override indicators.
 */
export function ActivityTimeline(props: ActivityTimelineProps): ReactElement {
  return (
    <section
      aria-label={props.title ?? 'سجل النشاط والمراجعة'}
      className={`rounded-[var(--radius-card)] border border-[var(--outline-subtle)] bg-[var(--surface-base)] p-[var(--card-pad)] ${props.className ?? ''}`}
    >
      <div className="mb-3 flex items-center gap-1.5 text-xs font-bold text-[var(--ink-secondary)]">
        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{props.title ?? 'سجل النشاط والمراجعة'}</span>
      </div>

      {props.entries.length === 0 ? (
        <p className="text-xs text-[var(--ink-muted)]">
          {props.emptyText ?? 'لا توجد أحداث مسجلة حتى الآن.'}
        </p>
      ) : (
        <ol className="relative space-y-3 border-r border-[var(--outline-subtle)] pr-4">
          {props.entries.map((entry) => {
            const dotClass = DOT_TONE_CLASSES[entry.tone ?? 'neutral'];
            return (
              <li key={entry.id} className="relative text-xs">
                <span
                  aria-hidden="true"
                  className={`absolute -right-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--surface-base)] ${dotClass}`}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-[var(--ink-primary)]">{entry.title_ar}</span>
                    <Badge tone={entry.tone ?? 'neutral'}>{entry.type}</Badge>
                    {entry.override_by_name ? (
                      <Badge tone="warning">
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                        <span>اعتماد مدير: {entry.override_by_name}</span>
                      </Badge>
                    ) : null}
                  </div>
                  <time
                    dateTime={entry.timestamp}
                    className="text-[11px] text-[var(--ink-muted)] tabular-nums"
                  >
                    {entry.timestamp}
                  </time>
                </div>
                {entry.actor_name ? (
                  <p className="mt-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                    بواسطة: {entry.actor_name}
                  </p>
                ) : null}
                {entry.detail ? (
                  <p className="mt-1 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--ink-secondary)]">
                    {entry.detail}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
