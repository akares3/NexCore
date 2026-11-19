export interface CashierScreenDescriptor {
  title: string;
  locale: 'ar-EG';
  actions: readonly string[];
  sections: readonly string[];
}

/**
 * Describes the offline cashier & KDS shell capabilities exposed in UI.
 */
export function getCashierScreenDescriptor(): CashierScreenDescriptor {
  return {
    title: 'NexCore ERP — نقطة البيع وشاشة المطبخ (أوفلاين)',
    locale: 'ar-EG',
    actions: [
      'pos.shift.open',
      'pos.order.create',
      'pos.order.addItems',
      'pos.order.fireItems',
      'pos.order.payAndComplete',
      'pos.shift.closeBlind',
      'kds.ticket.list',
    ],
    sections: ['إدارة الوردية', 'الطلب والدفع', 'شاشة التحضير KDS'],
  };
}
