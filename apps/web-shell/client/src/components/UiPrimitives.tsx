import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export function Card(props: { children: ReactNode; className?: string }): JSX.Element {
  return (
    <div
      className={`rounded-xl border border-slate-200 bg-white shadow-sm ${props.className ?? ''}`}
    >
      {props.children}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-200',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  danger: 'bg-rose-50 text-rose-700 border-rose-200',
  info: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

export function Badge(props: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}): JSX.Element {
  const tone = props.tone ?? 'neutral';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${BADGE_CLASSES[tone]} ${props.className ?? ''}`}
    >
      {props.children}
    </span>
  );
}

export function StatCard(props: {
  label: string;
  value: string;
  hint?: string;
  icon: ReactNode;
  tone?: BadgeTone;
}): JSX.Element {
  const iconTone: Record<BadgeTone, string> = {
    neutral: 'bg-slate-100 text-slate-700',
    success: 'bg-emerald-50 text-emerald-700',
    warning: 'bg-amber-50 text-amber-700',
    danger: 'bg-rose-50 text-rose-700',
    info: 'bg-indigo-50 text-indigo-700',
  };
  const cls = iconTone[props.tone ?? 'info'];
  return (
    <Card className="p-4 transition-colors hover:border-slate-300">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">{props.label}</p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {props.value}
          </p>
          {props.hint ? <p className="mt-1 text-xs text-slate-500">{props.hint}</p> : null}
        </div>
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${cls}`}>
          {props.icon}
        </div>
      </div>
    </Card>
  );
}

export function PageHeader(props: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}): JSX.Element {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-xl font-bold text-slate-900">{props.title}</h2>
        {props.subtitle ? <p className="mt-0.5 text-sm text-slate-500">{props.subtitle}</p> : null}
      </div>
      {props.actions ? <div className="flex flex-wrap items-center gap-2">{props.actions}</div> : null}
    </div>
  );
}

export function EmptyState(props: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <Card className="flex flex-col items-center justify-center p-10 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
        {props.icon}
      </div>
      <h3 className="text-base font-bold text-slate-900">{props.title}</h3>
      <p className="mt-1 max-w-md text-sm text-slate-500">{props.description}</p>
      {props.action ? <div className="mt-4">{props.action}</div> : null}
    </Card>
  );
}

export function Drawer(props: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}): JSX.Element | null {
  if (!props.open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={props.onClose} />
      <aside
        className={`relative z-10 flex h-full w-full flex-col bg-white shadow-2xl border-r border-slate-200 ${
          props.wide ? 'max-w-2xl' : 'max-w-lg'
        }`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">{props.title}</h3>
            {props.subtitle ? <p className="mt-0.5 text-xs text-slate-500">{props.subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={props.onClose}
            aria-label="إغلاق"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{props.children}</div>
        {props.footer ? (
          <div className="border-t border-slate-200 bg-slate-50 px-5 py-3.5">{props.footer}</div>
        ) : null}
      </aside>
    </div>
  );
}

export function Modal(props: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  maxWidth?: string;
}): JSX.Element | null {
  if (!props.open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={props.onClose} />
      <div
        className={`relative z-10 w-full ${props.maxWidth ?? 'max-w-md'} rounded-2xl border border-slate-200 bg-white shadow-2xl`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">{props.title}</h3>
            {props.subtitle ? <p className="mt-0.5 text-xs text-slate-500">{props.subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={props.onClose}
            aria-label="إغلاق"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="max-h-[80vh] overflow-y-auto px-5 py-4">{props.children}</div>
      </div>
    </div>
  );
}

export interface ToastMessage {
  id: number;
  kind: 'success' | 'error' | 'info';
  text: string;
}

export function ToastStack(props: {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}): JSX.Element | null {
  if (props.toasts.length === 0) return null;
  const styles: Record<ToastMessage['kind'], string> = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    error: 'border-rose-200 bg-rose-50 text-rose-900',
    info: 'border-slate-200 bg-white text-slate-900',
  };
  return (
    <div className="no-print fixed bottom-4 left-4 z-[60] flex max-w-sm flex-col gap-2">
      {props.toasts.map((t) => (
        <div
          key={t.id}
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${styles[t.kind]}`}
        >
          <span>{t.text}</span>
          <button
            type="button"
            onClick={() => props.onDismiss(t.id)}
            className="shrink-0 opacity-60 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
