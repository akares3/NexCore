# Playbook: VIP CRM Follow-up (متابعة عملاء VIP والغائبين)

## متى تستخدم هذا الدليل؟
عندما يسأل المالك: "مين عملاء VIP اللي مجوش بقالهم فترة؟" أو "إيه وضع الآجل عند العملاء؟".

## خطوات الفحص عبر MCP (`tools/call`)
1. استدعِ `crm.customer.list` (يدعم الفلتر `segment`: `'all'` | `'vip'` | `'dormant'` | `'credit'`، بالإضافة إلى `query`, `limit`, `offset`) و `crm.customer.lookup` للبحث السريع عن عميل محدد.
2. استدعِ `accounting.reports.balances` لمطابقة إجمالي رصيد ذمم العملاء (`1140`) مع إجمالي `outstanding_balance_piasters` للعملاء.
3. صنّف القائمة للمالك إلى:
   - عملاء VIP نشطين (`is_vip: true`).
   - عملاء غائبين لأكثر من 30 يوماً (`is_dormant: true` — فرصة لعرض استرجاع).
   - أرصدة آجل مستحقة للتحصيل (`outstanding_balance_piasters > 0`).
4. التزم بالخصوصية ولا تقترح أي تعديل بيانات إلا عبر `nexpilot.proposal.propose`.
