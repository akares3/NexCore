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
    :root {
      --surface-canvas: #f8f8f8;
      --surface-base: #ffffff;
      --surface-subtle: #f3f3f3;
      --outline-subtle: #ededed;
      --outline-strong: #d4d4d4;
      --ink-primary: #171717;
      --ink-secondary: #525252;
      --ink-muted: #737373;
      --tone-success-bg: #f0faf3;
      --tone-success-fg: #146c43;
      --tone-success-border: #bbf7d0;
      --tone-warning-bg: #fdf8ed;
      --tone-warning-fg: #9a3412;
      --tone-warning-border: #fde68a;
      --tone-danger-bg: #fff5f5;
      --tone-danger-fg: #b91c1c;
      --tone-danger-border: #fecaca;
      --elevation-sm: 0 1px 2px rgba(23, 23, 23, 0.05);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --surface-canvas: #101419;
        --surface-base: #171c22;
        --surface-subtle: #1f262e;
        --outline-subtle: #2b3440;
        --outline-strong: #3e4a59;
        --ink-primary: #f3f4f6;
        --ink-secondary: #c7cdd6;
        --ink-muted: #9aa4b2;
        --tone-success-bg: #0f2e1f;
        --tone-success-fg: #6ee7b7;
        --tone-success-border: #1b5e3f;
        --tone-warning-bg: #2e220d;
        --tone-warning-fg: #fcd34d;
        --tone-warning-border: #634818;
        --tone-danger-bg: #331518;
        --tone-danger-fg: #fda4af;
        --tone-danger-border: #6e242c;
        --elevation-sm: 0 1px 3px rgba(0, 0, 0, 0.35);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, system-ui, -apple-system, sans-serif;
      background: var(--surface-canvas);
      color: var(--ink-primary);
      padding: 16px;
      line-height: 1.5;
    }
    .container { max-width: 720px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 16px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--outline-subtle);
    }
    h1 { font-size: 1.25rem; font-weight: 700; margin: 0; color: var(--ink-primary); }
    .meta { color: var(--ink-secondary); font-size: 0.82rem; margin-top: 2px; }
    .badge {
      display: inline-flex;
      align-items: center;
      min-height: 32px;
      padding: 4px 12px;
      border-radius: 9999px;
      font-size: 0.8rem;
      font-weight: 700;
    }
    .badge.ok { background: var(--tone-success-bg); color: var(--tone-success-fg); border: 1px solid var(--tone-success-border); }
    .badge.warn { background: var(--tone-danger-bg); color: var(--tone-danger-fg); border: 1px solid var(--tone-danger-border); }
    .badge.neutral { background: var(--tone-warning-bg); color: var(--tone-warning-fg); border: 1px solid var(--tone-warning-border); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .card {
      background: var(--surface-base);
      border: 1px solid var(--outline-subtle);
      border-radius: 12px;
      padding: 16px;
      box-shadow: var(--elevation-sm);
    }
    .label { color: var(--ink-secondary); font-size: 0.78rem; margin-bottom: 4px; }
    .value {
      font-size: 1.08rem;
      font-weight: 700;
      color: var(--ink-primary);
      font-variant-numeric: tabular-nums;
    }
    .sub {
      color: var(--ink-muted);
      font-size: 0.76rem;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    button, .touch-btn {
      min-height: 44px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid var(--outline-strong);
      background: var(--surface-subtle);
      color: var(--ink-primary);
      font-family: inherit;
      font-weight: 600;
      cursor: pointer;
    }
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
