import { useState, type FormEvent, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { AuthUser } from '../lib/types';
import { Button, Modal } from './UiPrimitives';

export interface ManagerPinApproval {
  approverUserId: string;
  pin: string;
  reason: string;
}

export function ManagerPinModal(props: {
  open: boolean;
  title: string;
  description: string;
  users: AuthUser[];
  extraAllowedUserIds?: readonly string[];
  requireReason?: boolean;
  defaultReason?: string;
  extraContent?: ReactNode;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (approval: ManagerPinApproval) => void | Promise<void>;
}): JSX.Element | null {
  const approvers = props.users.filter(
    (u) =>
      u.role_code === 'owner' ||
      u.role_code === 'manager' ||
      (props.extraAllowedUserIds?.includes(u.id) ?? false),
  );
  const defaultApproverId = approvers[0]?.id ?? props.users[0]?.id ?? '';

  const [approverUserId, setApproverUserId] = useState<string>(defaultApproverId);
  const [pin, setPin] = useState<string>('');
  const [reason, setReason] = useState<string>(props.defaultReason ?? '');

  if (!props.open) return null;

  const selectedId = approvers.some((u) => u.id === approverUserId)
    ? approverUserId
    : defaultApproverId;

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (!selectedId || !pin.trim()) return;
    void props.onConfirm({
      approverUserId: selectedId,
      pin: pin.trim(),
      reason: reason.trim() || props.defaultReason || 'موافقة إدارية',
    });
  };

  return (
    <Modal open={props.open} title={props.title} onClose={props.onCancel}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-start gap-3 rounded-[var(--radius-card)] border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] p-3 text-xs leading-relaxed text-[var(--tone-info-ink)]">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p>{props.description}</p>
        </div>

        {props.extraContent}

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
            حساب المدير / المالك المعتمد
          </label>
          <select
            value={selectedId}
            onChange={(e) => setApproverUserId(e.target.value)}
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 text-sm text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
          >
            {approvers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.role_name})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
            الرقم السري (PIN) للموافقة
          </label>
          <input
            type="password"
            inputMode="numeric"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="••••"
            className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-center text-lg font-bold tracking-[0.35em] text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)] focus:bg-[var(--surface-base)]"
            required
          />
        </div>

        {props.requireReason !== false ? (
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-[var(--ink-secondary)]">
              السبب (يُسجّل في سجل التدقيق)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={props.defaultReason ?? 'مثال: اعتماد مدير الفرع'}
              className="min-h-[var(--control-height)] w-full rounded-[var(--radius-control)] border border-[var(--outline-strong)] bg-[var(--surface-base)] px-3 py-1.5 text-sm text-[var(--ink-primary)] outline-none focus:border-[var(--ink-primary)]"
            />
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={props.onCancel}>
            إلغاء
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={props.busy || !pin.trim()}
            loading={props.busy}
          >
            {props.busy ? 'جاري التحقق...' : 'اعتماد وتنفيذ'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
