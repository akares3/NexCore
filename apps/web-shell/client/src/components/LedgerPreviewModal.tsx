import { Badge, Button, Modal } from './UiPrimitives';
import type { LedgerPreviewResultDto } from '../lib/api';
import { formatEgp } from '../lib/format';
import { useI18n } from '../lib/i18n';

export function LedgerPreviewModal(props: {
  open: boolean;
  preview: LedgerPreviewResultDto | null;
  onClose: () => void;
}): JSX.Element {
  const { lang, tx } = useI18n();
  const preview = props.preview;

  return (
    <Modal
      open={props.open && preview !== null}
      onClose={props.onClose}
      title={tx('معاينة القيد وحركة المخزن', 'Ledger & Stock Preview')}
    >
      {preview ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-subtle)] p-2.5 text-xs">
            <div className="flex items-center gap-2">
              <Badge tone={preview.balanced ? 'success' : 'danger'}>
                {preview.balanced
                  ? tx('قيد متوازن (0 فرق)', 'Balanced (0 diff)')
                  : tx('غير متوازن', 'Unbalanced')}
              </Badge>
              <span className="font-semibold text-[var(--ink-secondary)]">
                {tx('مدين', 'DR')}: {formatEgp(preview.total_debit_piasters, lang)}
              </span>
              <span className="font-semibold text-[var(--ink-secondary)]">
                {tx('دائن', 'CR')}: {formatEgp(preview.total_credit_piasters, lang)}
              </span>
            </div>
            <Badge tone="info">{tx('معاينة فقط بدون حفظ', 'Preview only')}</Badge>
          </div>

          {preview.journal_lines.length > 0 ? (
            <div className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--outline-subtle)]">
              <table className="w-full text-xs">
                <thead className="bg-[var(--surface-subtle)] text-[var(--ink-muted)]">
                  <tr>
                    <th className="px-2.5 py-2 text-start">{tx('الكود', 'Code')}</th>
                    <th className="px-2.5 py-2 text-start">{tx('الحساب', 'Account')}</th>
                    <th className="px-2.5 py-2 text-start">{tx('البيان', 'Memo')}</th>
                    <th className="px-2.5 py-2 text-end">{tx('مدين', 'Debit')}</th>
                    <th className="px-2.5 py-2 text-end">{tx('دائن', 'Credit')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-subtle)]">
                  {preview.journal_lines.map((line, idx) => (
                    <tr key={`${line.account_id}-${idx}`}>
                      <td className="px-2.5 py-1.5 font-mono">{line.account_code}</td>
                      <td className="px-2.5 py-1.5 font-semibold">{line.account_name}</td>
                      <td className="px-2.5 py-1.5 text-[var(--ink-muted)]">
                        {line.memo ?? line.description}
                      </td>
                      <td className="px-2.5 py-1.5 text-end font-semibold tabular-nums">
                        {line.debit_piasters > 0 ? formatEgp(line.debit_piasters, lang) : '—'}
                      </td>
                      <td className="px-2.5 py-1.5 text-end font-semibold tabular-nums">
                        {line.credit_piasters > 0 ? formatEgp(line.credit_piasters, lang) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-[var(--ink-muted)]">
              {tx('لا توجد سطور قيود مالية لهذه العملية.', 'No GL lines generated for this action.')}
            </p>
          )}

          {preview.stock_impacts.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[var(--ink-secondary)]">
                {tx('أثر المخزون المتوقع', 'Expected Stock Impact')}
              </div>
              <div className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--outline-subtle)]">
                <table className="w-full text-xs">
                  <thead className="bg-[var(--surface-subtle)] text-[var(--ink-muted)]">
                    <tr>
                      <th className="px-2.5 py-1.5 text-start">{tx('الصنف', 'Item')}</th>
                      <th className="px-2.5 py-1.5 text-start">{tx('المخزن', 'Warehouse')}</th>
                      <th className="px-2.5 py-1.5 text-end">{tx('الكمية', 'Delta')}</th>
                      <th className="px-2.5 py-1.5 text-end">{tx('التكلفة', 'Cost')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--outline-subtle)]">
                    {preview.stock_impacts.map((sm, idx) => (
                      <tr key={`${sm.item_id}-${idx}`}>
                        <td className="px-2.5 py-1.5 font-semibold">{sm.item_name}</td>
                        <td className="px-2.5 py-1.5">{sm.warehouse_name}</td>
                        <td className="px-2.5 py-1.5 text-end font-semibold tabular-nums">
                          {sm.quantity_delta_base_units > 0
                            ? `+${sm.quantity_delta_base_units}`
                            : sm.quantity_delta_base_units}
                        </td>
                        <td className="px-2.5 py-1.5 text-end tabular-nums">
                          {formatEgp(sm.cost_piasters_total, lang)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          <div className="flex justify-end">
            <Button type="button" variant="primary" onClick={props.onClose}>
              {tx('إغلاق', 'Close')}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
