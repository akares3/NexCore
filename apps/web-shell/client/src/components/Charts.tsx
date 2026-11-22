import { formatEgp, formatNumber } from '../lib/format';

export interface DonutSlice {
  label: string;
  valuePiasters: number;
  color: string;
}

export function PaymentDonutChart(props: {
  slices: DonutSlice[];
  emptyText?: string;
}): JSX.Element {
  const active = props.slices.filter((s) => s.valuePiasters > 0);
  const total = active.reduce((sum, s) => sum + s.valuePiasters, 0);

  if (total <= 0) {
    return (
      <div className="flex h-48 flex-col items-center justify-center text-center text-sm text-[var(--ink-muted)]">
        {props.emptyText ?? 'لا توجد مبيعات مسجلة لعرض توزيع وسائل الدفع'}
      </div>
    );
  }

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let accumulated = 0;

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <div className="relative h-40 w-40 shrink-0">
        <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90">
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="var(--outline-subtle)"
            strokeWidth="18"
          />
          {active.map((slice) => {
            const pct = slice.valuePiasters / total;
            const dash = pct * circumference;
            const offset = -accumulated * circumference;
            accumulated += pct;
            return (
              <circle
                key={slice.label}
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth="18"
                strokeDasharray={`${dash} ${circumference}`}
                strokeDashoffset={offset}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[11px] font-medium text-[var(--ink-muted)]">الإجمالي</span>
          <span className="text-xs font-bold text-[var(--ink-primary)] tabular-nums">
            {formatEgp(total)}
          </span>
        </div>
      </div>

      <div className="w-full flex-1 space-y-2.5">
        {active.map((slice) => {
          const pct = Math.round((slice.valuePiasters / total) * 100);
          return (
            <div key={slice.label} className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: slice.color }}
                />
                <span className="font-medium text-[var(--ink-secondary)]">{slice.label}</span>
              </div>
              <div className="flex items-center gap-2 tabular-nums">
                <span className="font-bold text-[var(--ink-primary)]">
                  {formatEgp(slice.valuePiasters)}
                </span>
                <span className="w-9 text-left text-[var(--ink-muted)]">({pct}%)</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface HorizontalBarItem {
  label: string;
  sublabel?: string;
  value: number;
  formattedValue?: string;
  colorClass?: string;
}

export function HorizontalBarChart(props: {
  items: HorizontalBarItem[];
  emptyText?: string;
}): JSX.Element {
  if (props.items.length === 0) {
    return (
      <div className="flex h-48 flex-col items-center justify-center text-center text-sm text-[var(--ink-muted)]">
        {props.emptyText ?? 'لا توجد بيانات متاحة للعرض'}
      </div>
    );
  }
  const maxVal = Math.max(1, ...props.items.map((i) => i.value));

  return (
    <div className="space-y-3.5">
      {props.items.map((item) => {
        const pct = Math.max(4, Math.round((item.value / maxVal) * 100));
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0 truncate">
                <span className="font-semibold text-[var(--ink-primary)]">{item.label}</span>
                {item.sublabel ? (
                  <span className="mr-1.5 text-[var(--ink-muted)]">· {item.sublabel}</span>
                ) : null}
              </div>
              <span className="font-bold text-[var(--ink-primary)] tabular-nums">
                {item.formattedValue ?? formatNumber(item.value)}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-[var(--radius-pill)] bg-[var(--surface-subtle)]">
              <div
                className={`h-full rounded-[var(--radius-pill)] transition-all ${
                  item.colorClass ?? 'bg-[var(--ink-primary)]'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
