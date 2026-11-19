import {
  computeCloudOwnerBranchSummary,
  formatPiastersAsEgp,
  type OwnerBranchSummary,
  type OwnerParityReport,
  type StoredCloudSyncRecord,
} from '@nexcore/sync-engine';

export interface OwnerPwaFormattedMetrics {
  completed_sales_egp: string;
  net_collected_egp: string;
  refunds_egp: string;
  service_charge_egp: string;
  vat_output_egp: string;
  vat_input_egp: string;
  net_vat_payable_egp: string;
  expected_cash_egp: string;
  expected_card_egp: string;
  expected_wallet_egp: string;
  expected_instapay_egp: string;
  expenses_total_egp: string;
  drawer_expenses_egp: string;
}

export interface OwnerPwaViewModel {
  branch_id: string;
  branch_name: string;
  locale: 'ar-EG';
  generated_at: string;
  source: 'cloud_sync_snapshot';
  summary: OwnerBranchSummary;
  formatted: OwnerPwaFormattedMetrics;
  parity: OwnerParityReport | null;
}

export interface BuildOwnerPwaOptions {
  cloudRecords: readonly StoredCloudSyncRecord[];
  branchId: string;
  branchName?: string;
  parity?: OwnerParityReport | null;
  generatedAt?: string;
}

/**
 * Pure read-only Owner Mobile PWA view-model builder sourced strictly from cloud-synced records.
 */
export function buildOwnerPwaViewModel(options: BuildOwnerPwaOptions): OwnerPwaViewModel {
  const summary = computeCloudOwnerBranchSummary(options.cloudRecords, options.branchId);
  return {
    branch_id: options.branchId,
    branch_name: options.branchName ?? options.branchId,
    locale: 'ar-EG',
    generated_at: options.generatedAt ?? new Date().toISOString(),
    source: 'cloud_sync_snapshot',
    summary,
    formatted: {
      completed_sales_egp: formatPiastersAsEgp(summary.completed_orders_total_piasters),
      net_collected_egp: formatPiastersAsEgp(summary.net_collected_piasters),
      refunds_egp: formatPiastersAsEgp(summary.refund_payments_total_piasters),
      service_charge_egp: formatPiastersAsEgp(summary.service_charge_piasters),
      vat_output_egp: formatPiastersAsEgp(summary.gl_vat_output_net_piasters),
      vat_input_egp: formatPiastersAsEgp(summary.gl_vat_input_net_piasters),
      net_vat_payable_egp: formatPiastersAsEgp(summary.gl_net_vat_payable_piasters),
      expected_cash_egp: formatPiastersAsEgp(summary.expected_cash_total_piasters),
      expected_card_egp: formatPiastersAsEgp(summary.expected_card_total_piasters),
      expected_wallet_egp: formatPiastersAsEgp(summary.expected_wallet_total_piasters),
      expected_instapay_egp: formatPiastersAsEgp(summary.expected_instapay_total_piasters),
      expenses_total_egp: formatPiastersAsEgp(summary.expenses_total_piasters),
      drawer_expenses_egp: formatPiastersAsEgp(summary.drawer_expenses_piasters),
    },
    parity: options.parity ?? null,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders a self-contained offline RTL HTML dashboard snapshot for the Owner Mobile PWA.
 */
export function renderOwnerPwaHtml(model: OwnerPwaViewModel): string {
  const parityBadge =
    model.parity === null
      ? '<span class="badge neutral">لقطة قراءة سحابية بدون فحص محلي</span>'
      : model.parity.ok
        ? '<span class="badge ok">تطابق كامل بالقرش (0 قرش فرق)</span>'
        : `<span class="badge warn">تحذير: يوجد ${model.parity.mismatches.length} فرق في التطابق</span>`;

  return `<!DOCTYPE html>
<html lang="ar-EG" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NexCore — لوحة المالك (${escapeHtml(model.branch_name)})</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0b1120; color: #f8fafc; padding: 16px; }
    .container { max-width: 680px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
    h1 { font-size: 1.25rem; margin: 0; }
    .meta { color: #94a3b8; font-size: 0.82rem; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 700; }
    .badge.ok { background: #064e3b; color: #6ee7b7; border: 1px solid #10b981; }
    .badge.warn { background: #7f1d1d; color: #fca5a5; border: 1px solid #ef4444; }
    .badge.neutral { background: #1e293b; color: #cbd5e1; border: 1px solid #475569; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .card { background: #111c33; border: 1px solid #1e293b; border-radius: 12px; padding: 12px; }
    .label { color: #94a3b8; font-size: 0.78rem; margin-bottom: 4px; }
    .value { font-size: 1.05rem; font-weight: 700; color: #38bdf8; }
    .sub { color: #cbd5e1; font-size: 0.75rem; margin-top: 2px; }
  </style>
</head>
<body>
  <main class="container">
    <header>
      <div>
        <h1>لوحة المالك — ${escapeHtml(model.branch_name)}</h1>
        <div class="meta">الفرع: ${escapeHtml(model.branch_id)} | التحديث: ${escapeHtml(model.generated_at)}</div>
      </div>
      ${parityBadge}
    </header>
    <section class="grid" aria-label="ملخص المبيعات والضريبة">
      <article class="card">
        <div class="label">صافي التحصيل</div>
        <div class="value" data-metric="net_collected">${escapeHtml(model.formatted.net_collected_egp)}</div>
        <div class="sub">${model.summary.net_collected_piasters} قرش</div>
      </article>
      <article class="card">
        <div class="label">إجمالي الفواتير المكتملة</div>
        <div class="value" data-metric="completed_sales">${escapeHtml(model.formatted.completed_sales_egp)}</div>
        <div class="sub">${model.summary.completed_orders_count} طلب مكتمل | ${model.summary.refunded_orders_count} مرتجع</div>
      </article>
      <article class="card">
        <div class="label">صافي ضريبة المخرجات (GL VAT)</div>
        <div class="value" data-metric="vat_output">${escapeHtml(model.formatted.vat_output_egp)}</div>
        <div class="sub">صافي المستحق: ${escapeHtml(model.formatted.net_vat_payable_egp)}</div>
      </article>
      <article class="card">
        <div class="label">الورديات</div>
        <div class="value" data-metric="shifts">${model.summary.shifts_total_count} وردية</div>
        <div class="sub">مغلقة: ${model.summary.closed_shifts_count} | مفتوحة: ${model.summary.open_shifts_count}</div>
      </article>
    </section>
    <section class="grid" aria-label="تفاصيل أوعية التحصيل">
      <article class="card">
        <div class="label">النقدية المتوقعة بالدرج</div>
        <div class="value" data-metric="expected_cash">${escapeHtml(model.formatted.expected_cash_egp)}</div>
        <div class="sub">${model.summary.expected_cash_total_piasters} قرش</div>
      </article>
      <article class="card">
        <div class="label">مبيعات الكارت</div>
        <div class="value" data-metric="expected_card">${escapeHtml(model.formatted.expected_card_egp)}</div>
        <div class="sub">${model.summary.expected_card_total_piasters} قرش</div>
      </article>
      <article class="card">
        <div class="label">المحفظة الإلكترونية</div>
        <div class="value" data-metric="expected_wallet">${escapeHtml(model.formatted.expected_wallet_egp)}</div>
        <div class="sub">${model.summary.expected_wallet_total_piasters} قرش</div>
      </article>
      <article class="card">
        <div class="label">إنستاباي</div>
        <div class="value" data-metric="expected_instapay">${escapeHtml(model.formatted.expected_instapay_egp)}</div>
        <div class="sub">${model.summary.expected_instapay_total_piasters} قرش</div>
      </article>
    </section>
  </main>
</body>
</html>`;
}
