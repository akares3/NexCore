import { useState, type FormEvent, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { AuthUser } from '../lib/types';
import { Modal } from './UiPrimitives';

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
  requireReason?: boolean;
  defaultReason?: string;
  extraContent?: ReactNode;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (approval: ManagerPinApproval) => void | Promise<void>;
}): JSX.Element | null {
  const approvers = props.users.filter(
    (u) => u.role_code === 'owner' || u.role_code === 'manager',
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
        <div className="flex items-start gap-3 rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs leading-relaxed text-indigo-900">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" />
          <p>{props.description}</p>
        </div>

        {props.extraContent}

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-slate-700">
            حساب المدير / المالك المعتمد
          </label>
          <select
            value={selectedId}
            onChange={(e) => setApproverUserId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          >
            {approvers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.role_name})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-slate-700">
            الرقم السري (PIN) للموافقة
          </label>
          <input
            type="password"
            inputMode="numeric"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="••••"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-center text-lg font-bold tracking-[0.35em] text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
            required
          />
        </div>

        {props.requireReason !== false ? (
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              السبب (يُسجّل في سجل التدقيق)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={props.defaultReason ?? 'مثال: اعتماد مدير الفرع'}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
            />
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={props.onCancel}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            إلغاء
          </button>
          <button
            type="submit"
            disabled={props.busy || !pin.trim()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {props.busy ? 'جاري التحقق...' : 'اعتماد وتنفيذ'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
