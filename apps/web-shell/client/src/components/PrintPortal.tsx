import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { formatDateTime, formatEgp, ORDER_TYPE_AR, PAYMENT_METHOD_AR } from '../lib/format';
import type {
  BranchLetterheadConfig,
  PrintConfigData,
  PrintPaperWidth,
  ReceiptTemplateDefinition,
} from '../lib/types';

export interface PrintableOrderItem {
  item_name: string;
  quantity: number;
  unit_price_piasters: number;
  line_total_piasters: number;
  modifiers?: string[];
  notes?: string | null;
  voided_at?: string | null;
}

export interface PrintableOrderPayment {
  payment_method: string;
  amount_piasters: number;
  cash_tendered_piasters?: number | null;
  change_piasters?: number | null;
}

export interface PrintableOrderData {
  order_number: string;
  order_type: string;
  status: string;
  created_at: string;
  cashier_name?: string | null;
  table_code?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_address?: string | null;
  subtotal_piasters: number;
  discount_piasters: number;
  service_charge_piasters?: number;
  delivery_fee_piasters?: number;
  tax_piasters: number;
  rounding_piasters?: number;
  total_piasters: number;
  paid_piasters?: number;
  items: PrintableOrderItem[];
  payments?: PrintableOrderPayment[];
  is_reprint?: boolean;
  is_precheck?: boolean;
}

export interface PrintableDailyCloseData {
  shift_id: string;
  branch_name: string;
  cashier_name: string;
  opened_at: string;
  closed_at: string | null;
  opening_float_piasters: number;
  orders_count: number;
  sales_total_piasters: number;
  counted_cash_piasters: number | null;
  counted_card_piasters: number | null;
  counted_wallet_piasters: number | null;
  counted_instapay_piasters: number | null;
  expected_cash_piasters: number | null;
  variance_cash_piasters: number | null;
  discrepancy_resolution?: string | null;
  channel_totals?: {
    dine_in_piasters: number | null;
    takeaway_piasters: number | null;
    delivery_piasters: number | null;
    aggregator_piasters: number | null;
    delivery_fees_piasters: number | null;
    service_charge_piasters: number | null;
    discounts_piasters: number | null;
    paid_orders_count: number | null;
    voided_orders_count: number | null;
    open_orders_count: number | null;
  } | null;
}

export interface PrintJobSpec {
  templateId: string;
  paperWidthOverride?: PrintPaperWidth;
  order?: PrintableOrderData;
  dailyClose?: PrintableDailyCloseData;
}

const FALLBACK_LETTERHEAD: BranchLetterheadConfig = {
  branch_id: 'branch_br1',
  display_name: 'NexCore ERP',
  logo_url: '/brand/nc-logo-dark.png',
  show_logo: true,
  phone: '',
  address: '',
  tax_id: '',
  footer_note: 'شكراً لتعاملكم معنا',
  default_paper_width: '80mm',
};

const FALLBACK_TEMPLATE: ReceiptTemplateDefinition = {
  id: 'thermal_80_customer',
  name_ar: 'إيصال عميل حراري 80mm',
  kind: 'customer_receipt',
  paper_width: '80mm',
  header_title_ar: 'إيصال مبيعات',
  return_title_ar: 'إشعار مرتجع',
  show_logo: true,
  show_prices: true,
  show_customer: true,
  show_vat: true,
  show_cashier: true,
  footer_text: 'شكراً لزيارتكم — Powered by ©Nex Solutions',
  is_builtin: true,
  is_default: true,
};

export function resolvePrintTemplate(
  printConfig: PrintConfigData | undefined,
  templateId: string,
): { letterhead: BranchLetterheadConfig; template: ReceiptTemplateDefinition } {
  const letterhead = printConfig?.letterhead ?? FALLBACK_LETTERHEAD;
  const template =
    printConfig?.templates.find((t) => t.id === templateId) ??
    printConfig?.templates[0] ??
    FALLBACK_TEMPLATE;
  return { letterhead, template };
}

function injectPageRule(paperWidth: PrintPaperWidth): void {
  if (typeof document === 'undefined') return;
  const styleId = 'nexcore-dynamic-page-rule';
  let el = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = styleId;
    document.head.appendChild(el);
  }
  if (paperWidth === 'A4') {
    el.textContent = '@page { size: A4 portrait; margin: 10mm; }';
  } else if (paperWidth === '58mm') {
    el.textContent = '@page { size: 58mm auto; margin: 1mm; }';
  } else {
    el.textContent = '@page { size: 80mm auto; margin: 2mm; }';
  }
}

export function ReceiptPreviewSurface(props: {
  printConfig?: PrintConfigData;
  job: PrintJobSpec;
  previewMode?: boolean;
}): JSX.Element {
  const { letterhead, template } = resolvePrintTemplate(props.printConfig, props.job.templateId);
  const paperWidth = props.job.paperWidthOverride ?? template.paper_width ?? letterhead.default_paper_width;
  const widthClass =
    paperWidth === 'A4'
      ? 'nexcore-receipt-a4 max-w-[700px]'
      : paperWidth === '58mm'
        ? 'nexcore-receipt-58mm max-w-[230px]'
        : 'nexcore-receipt-80mm max-w-[310px]';

  const order = props.job.order;
  const dailyClose = props.job.dailyClose;
  const isRefund =
    order?.status === 'refunded' ||
    order?.status === 'voided_after_prep' ||
    order?.status === 'voided_before_prep';
  const docTitle = isRefund ? template.return_title_ar : template.header_title_ar;
  const activeItems = (order?.items ?? []).filter((it) => !it.voided_at);

  const isKitchen = template.kind === 'kitchen_ticket';
  const isDelivery = template.kind === 'delivery_receipt' || order?.order_type === 'delivery';
  const isA4 = template.kind === 'a4_invoice' || paperWidth === 'A4';
  const isDailyClose = template.kind === 'daily_close';

  return (
    <div
      dir="rtl"
      className={`${widthClass} mx-auto bg-white text-black ${
        props.previewMode ? 'rounded-lg border border-neutral-300 p-4 shadow-sm' : ''
      }`}
      style={{ fontFamily: "'Cairo', 'Segoe UI', Tahoma, sans-serif" }}
    >
      {/* Letterhead */}
      {!isKitchen ? (
        <div className="border-b border-dashed border-black pb-2 text-center">
          {template.show_logo && letterhead.show_logo && letterhead.logo_url ? (
            <img
              src={letterhead.logo_url}
              alt={letterhead.display_name}
              className="mx-auto mb-1.5 h-10 w-auto max-w-[140px] object-contain"
            />
          ) : null}
          <div className={isA4 ? 'text-lg font-extrabold' : 'text-sm font-extrabold'}>
            {letterhead.display_name}
          </div>
          {letterhead.address ? <div className="text-[11px]">{letterhead.address}</div> : null}
          {letterhead.phone ? (
            <div className="text-[11px] tabular-nums">هاتف: {letterhead.phone}</div>
          ) : null}
          {letterhead.tax_id ? (
            <div className="text-[10px] tabular-nums">الرقم الضريبي: {letterhead.tax_id}</div>
          ) : null}
        </div>
      ) : null}

      {/* Document Title Banner */}
      <div className="my-2 border-y border-black py-1 text-center">
        <div className={isKitchen ? 'text-base font-black' : 'text-xs font-extrabold'}>
          {order?.is_precheck ? 'شيك مبدئي — غير مدفوع' : docTitle}
          {order?.is_reprint ? ' (نسخة معادة)' : ''}
        </div>
      </div>

      {/* Order Metadata */}
      {order ? (
        <div className="space-y-0.5 border-b border-dashed border-black pb-2 text-[11px]">
          <div className="flex justify-between gap-2">
            <span>رقم الفاتورة:</span>
            <strong className="tabular-nums">{order.order_number}</strong>
          </div>
          <div className="flex justify-between gap-2">
            <span>التاريخ:</span>
            <span className="tabular-nums">{formatDateTime(order.created_at)}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span>النوع:</span>
            <strong>
              {ORDER_TYPE_AR[order.order_type] ?? order.order_type}
              {order.table_code ? ` · طاولة ${order.table_code}` : ''}
            </strong>
          </div>
          {template.show_cashier && order.cashier_name ? (
            <div className="flex justify-between gap-2">
              <span>الكاشير:</span>
              <span>{order.cashier_name}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Delivery / Customer Box */}
      {order &&
      template.show_customer &&
      (order.customer_name || order.customer_phone || order.customer_address) ? (
        <div
          className={`my-2 rounded border border-black p-2 text-[11px] ${
            isDelivery ? 'font-bold' : ''
          }`}
        >
          <div className="mb-1 border-b border-dashed border-black pb-0.5 text-[10px] font-bold">
            بيانات العميل والتوصيل
          </div>
          {order.customer_name ? <div>الاسم: {order.customer_name}</div> : null}
          {order.customer_phone ? (
            <div className="tabular-nums">الهاتف: {order.customer_phone}</div>
          ) : null}
          {order.customer_address ? <div>العنوان: {order.customer_address}</div> : null}
        </div>
      ) : null}

      {/* Order Items Table */}
      {order ? (
        <table className="my-2 w-full border-collapse text-[11px]">
          <thead>
            <tr className="border-b border-black">
              <th className="py-1 text-right font-bold">الصنف</th>
              <th className="py-1 text-center font-bold">الكمية</th>
              {template.show_prices ? (
                <>
                  {isA4 ? <th className="py-1 text-left font-bold">السعر</th> : null}
                  <th className="py-1 text-left font-bold">الإجمالي</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {activeItems.map((it, idx) => (
              <tr key={`${it.item_name}-${idx}`} className="border-b border-dotted border-neutral-400">
                <td className={`py-1.5 ${isKitchen ? 'text-sm font-extrabold' : 'font-semibold'}`}>
                  <div>{it.item_name}</div>
                  {it.modifiers && it.modifiers.length > 0 ? (
                    <div className="text-[10px] font-bold">+ {it.modifiers.join('، ')}</div>
                  ) : null}
                  {it.notes ? (
                    <div className="text-[10px] font-bold">* {it.notes}</div>
                  ) : null}
                </td>
                <td
                  className={`py-1.5 text-center tabular-nums ${
                    isKitchen ? 'text-base font-black' : 'font-bold'
                  }`}
                >
                  {it.quantity}
                </td>
                {template.show_prices ? (
                  <>
                    {isA4 ? (
                      <td className="py-1.5 text-left tabular-nums">
                        {formatEgp(it.unit_price_piasters, 'ar')}
                      </td>
                    ) : null}
                    <td className="py-1.5 text-left font-semibold tabular-nums">
                      {formatEgp(it.line_total_piasters, 'ar')}
                    </td>
                  </>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {/* Order Financial Totals */}
      {order && template.show_prices ? (
        <div className="space-y-1 border-t border-black pt-2 text-[11px]">
          <div className="flex justify-between">
            <span>المجموع الفرعي:</span>
            <span className="tabular-nums">{formatEgp(order.subtotal_piasters, 'ar')}</span>
          </div>
          {order.discount_piasters > 0 ? (
            <div className="flex justify-between">
              <span>الخصم:</span>
              <span className="tabular-nums">- {formatEgp(order.discount_piasters, 'ar')}</span>
            </div>
          ) : null}
          {(order.service_charge_piasters ?? 0) > 0 ? (
            <div className="flex justify-between">
              <span>الخدمة:</span>
              <span className="tabular-nums">
                {formatEgp(order.service_charge_piasters ?? 0, 'ar')}
              </span>
            </div>
          ) : null}
          {(order.delivery_fee_piasters ?? 0) > 0 ? (
            <div className="flex justify-between">
              <span>رسوم التوصيل:</span>
              <span className="tabular-nums">
                {formatEgp(order.delivery_fee_piasters ?? 0, 'ar')}
              </span>
            </div>
          ) : null}
          {template.show_vat && order.tax_piasters > 0 ? (
            <div className="flex justify-between">
              <span>ضريبة القيمة المضافة:</span>
              <span className="tabular-nums">{formatEgp(order.tax_piasters, 'ar')}</span>
            </div>
          ) : null}
          <div className="flex justify-between border-t border-black pt-1.5 text-sm font-black">
            <span>{isRefund ? 'إجمالي المرتجع:' : 'الإجمالي النهائي:'}</span>
            <span className="tabular-nums">{formatEgp(order.total_piasters, 'ar')}</span>
          </div>

          {order.payments && order.payments.length > 0 ? (
            <div className="mt-1.5 space-y-0.5 border-t border-dashed border-black pt-1.5 text-[11px]">
              {order.payments.map((p, idx) => (
                <div key={`${p.payment_method}-${idx}`} className="flex justify-between">
                  <span>{PAYMENT_METHOD_AR[p.payment_method] ?? p.payment_method}:</span>
                  <span className="tabular-nums">{formatEgp(p.amount_piasters, 'ar')}</span>
                </div>
              ))}
              {order.payments.some((p) => (p.change_piasters ?? 0) > 0) ? (
                <div className="flex justify-between font-bold">
                  <span>الباقي للعميل:</span>
                  <span className="tabular-nums">
                    {formatEgp(
                      order.payments.reduce((acc, p) => acc + (p.change_piasters ?? 0), 0),
                      'ar',
                    )}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Daily Close / Closed Shift Summary */}
      {isDailyClose && dailyClose ? (
        <div className="space-y-1.5 text-[11px]">
          <div className="flex justify-between">
            <span>الفرع:</span>
            <strong>{dailyClose.branch_name}</strong>
          </div>
          <div className="flex justify-between">
            <span>الكاشير:</span>
            <strong>{dailyClose.cashier_name}</strong>
          </div>
          <div className="flex justify-between">
            <span>بداية الوردية:</span>
            <span className="tabular-nums">{formatDateTime(dailyClose.opened_at)}</span>
          </div>
          <div className="flex justify-between">
            <span>الإغلاق:</span>
            <span className="tabular-nums">{formatDateTime(dailyClose.closed_at)}</span>
          </div>
          <div className="my-1.5 border-t border-dashed border-black pt-1.5 space-y-1">
            <div className="flex justify-between">
              <span>عهدة الفتح:</span>
              <span className="tabular-nums">
                {formatEgp(dailyClose.opening_float_piasters, 'ar')}
              </span>
            </div>
            <div className="flex justify-between">
              <span>عدد الفواتير المكتملة:</span>
              <strong className="tabular-nums">{dailyClose.orders_count}</strong>
            </div>
            <div className="flex justify-between font-bold">
              <span>إجمالي المبيعات:</span>
              <span className="tabular-nums">
                {formatEgp(dailyClose.sales_total_piasters, 'ar')}
              </span>
            </div>
          </div>
          <div className="my-1.5 border-t border-dashed border-black pt-1.5 space-y-1">
            <div className="flex justify-between">
              <span>جرد النقدي:</span>
              <span className="tabular-nums">
                {formatEgp(dailyClose.counted_cash_piasters ?? 0, 'ar')}
              </span>
            </div>
            <div className="flex justify-between">
              <span>جرد الفيزا:</span>
              <span className="tabular-nums">
                {formatEgp(dailyClose.counted_card_piasters ?? 0, 'ar')}
              </span>
            </div>
            <div className="flex justify-between">
              <span>جرد إنستاباي:</span>
              <span className="tabular-nums">
                {formatEgp(dailyClose.counted_instapay_piasters ?? 0, 'ar')}
              </span>
            </div>
            <div className="flex justify-between">
              <span>جرد المحفظة:</span>
              <span className="tabular-nums">
                {formatEgp(dailyClose.counted_wallet_piasters ?? 0, 'ar')}
              </span>
            </div>
            {dailyClose.expected_cash_piasters !== null ? (
              <div className="flex justify-between border-t border-black pt-1 font-bold">
                <span>النقدي المتوقع:</span>
                <span className="tabular-nums">
                  {formatEgp(dailyClose.expected_cash_piasters, 'ar')}
                </span>
              </div>
            ) : null}
            {dailyClose.variance_cash_piasters !== null ? (
              <div className="flex justify-between font-extrabold">
                <span>فرق الجرد:</span>
                <span className="tabular-nums">
                  {formatEgp(dailyClose.variance_cash_piasters, 'ar')}
                </span>
              </div>
            ) : null}
          </div>
          {dailyClose.channel_totals && dailyClose.channel_totals.paid_orders_count !== null ? (
            <div className="my-1.5 border-t border-dashed border-black pt-1.5 space-y-1">
              <div className="flex justify-between">
                <span>صالة:</span>
                <span className="tabular-nums">
                  {formatEgp(dailyClose.channel_totals.dine_in_piasters ?? 0, 'ar')}
                </span>
              </div>
              <div className="flex justify-between">
                <span>تيك أواي:</span>
                <span className="tabular-nums">
                  {formatEgp(dailyClose.channel_totals.takeaway_piasters ?? 0, 'ar')}
                </span>
              </div>
              <div className="flex justify-between">
                <span>دليفري:</span>
                <span className="tabular-nums">
                  {formatEgp(dailyClose.channel_totals.delivery_piasters ?? 0, 'ar')}
                </span>
              </div>
              {(dailyClose.channel_totals.delivery_fees_piasters ?? 0) > 0 ? (
                <div className="flex justify-between">
                  <span>رسوم التوصيل:</span>
                  <span className="tabular-nums">
                    {formatEgp(dailyClose.channel_totals.delivery_fees_piasters ?? 0, 'ar')}
                  </span>
                </div>
              ) : null}
              {(dailyClose.channel_totals.service_charge_piasters ?? 0) > 0 ? (
                <div className="flex justify-between">
                  <span>خدمة الصالة:</span>
                  <span className="tabular-nums">
                    {formatEgp(dailyClose.channel_totals.service_charge_piasters ?? 0, 'ar')}
                  </span>
                </div>
              ) : null}
              {(dailyClose.channel_totals.discounts_piasters ?? 0) > 0 ? (
                <div className="flex justify-between">
                  <span>الخصومات:</span>
                  <span className="tabular-nums">
                    -{formatEgp(dailyClose.channel_totals.discounts_piasters ?? 0, 'ar')}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between">
                <span>فواتير ملغاة / مرتجعة:</span>
                <span className="tabular-nums">{dailyClose.channel_totals.voided_orders_count ?? 0}</span>
              </div>
              {(dailyClose.channel_totals.open_orders_count ?? 0) > 0 ? (
                <div className="flex justify-between">
                  <span>أوردرات مفتوحة:</span>
                  <span className="tabular-nums">{dailyClose.channel_totals.open_orders_count ?? 0}</span>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Footer */}
      <div className="mt-3 border-t border-dashed border-black pt-2 text-center text-[10px]">
        {!isKitchen && letterhead.footer_note ? (
          <div className="mb-0.5 font-semibold">{letterhead.footer_note}</div>
        ) : null}
        <div className="font-bold">
          {template.footer_text || 'Powered by ©Nex Solutions'}
        </div>
      </div>
    </div>
  );
}

/**
 * Isolated top-level print portal that renders into #nexcore-print-root outside #root,
 * triggers native window.print() with exact 80mm / 58mm / A4 page rules (zero blank PDFs),
 * and cleans up automatically after print completes.
 */
export function PrintPortal(props: {
  job: PrintJobSpec | null;
  printConfig?: PrintConfigData;
  onComplete: () => void;
}): JSX.Element | null {
  const { job, printConfig, onComplete } = props;

  useEffect(() => {
    if (!job || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const { letterhead, template } = resolvePrintTemplate(printConfig, job.templateId);
    const width = job.paperWidthOverride ?? template.paper_width ?? letterhead.default_paper_width;
    injectPageRule(width);
    document.body.setAttribute('data-nexcore-print-active', 'true');

    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      document.body.removeAttribute('data-nexcore-print-active');
      onComplete();
    };

    window.addEventListener('afterprint', finish, { once: true });
    const printTimer = window.setTimeout(() => {
      window.print();
    }, 80);
    const safetyTimer = window.setTimeout(finish, 3000);

    return () => {
      window.clearTimeout(printTimer);
      window.clearTimeout(safetyTimer);
      window.removeEventListener('afterprint', finish);
      document.body.removeAttribute('data-nexcore-print-active');
    };
  }, [job, printConfig, onComplete]);

  if (!job || typeof document === 'undefined') {
    return null;
  }

  const target = document.getElementById('nexcore-print-root');
  if (!target) {
    return null;
  }

  return createPortal(
    <ReceiptPreviewSurface printConfig={printConfig} job={job} />,
    target,
  );
}
