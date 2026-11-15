# 🚀 NexCore ERP — الخطة التنفيذية والمعمارية الشاملة المعتمدة (`nexcore_master_plan_v2.5.md`)

> **حالة الوثيقة:** الإصدار `v2.5` النهائي الكامل والمكتفي ذاتياً بنسبة 100% (Zero External References / Complete DDL + Triggers + Seeds + Pure Shell Gate Commands).
> **المرجعية:** يدمج هذا الإصدار كافة قرارات `v1.1` + التحسينات التسعة (`D1–D9`) من `v2.0` + البنود (1–50) والملاحظات الخمس من `v2.1` و`v2.2` و`v2.3` + **البنود الـ 35 الجديدة (51–85) والخلافات السبعة المحسومة من المراجعة النهائية المجمّعة (`nexcore_v2.3_review_final.md`)**.
> **قاعدة حاكمة:** يُمنع استخدام أي ملف سابق (`v1.0` إلى `v2.4`). هذا الملف (`nexcore_master_plan_v2.5.md`) هو المصدر الوحيد للحقيقة للباني (**Antigravity / AGY**) والمُراجع المستقل (**[anomalyco/opencode](https://github.com/anomalyco/opencode)**)، ويُمنع داخله أي إحالة مبهمة مثل «كما في المواصفة».

---

## 0. مصفوفة التحقق الشاملة للبنود (51–85) والموجة 0 النهائية مع أرقام الأسطر الدقيقة

### 0.0 جدول حسم الموجة 0 وشروط المراحل النهائية (`v2.4 -> v2.5 Final Closure Matrix`)

| البند | الموضوع | الحالة في `v2.5` | رقم السطر في `v2.5` | التنفيذ النهائي المعتمد في الوثيقة |
| :--- | :--- | :--- | :--- | :--- |
| **0-1** | تعريف `NEXCORE_ACCEPTANCE_DIR` واستبدال `$TMPDIR` بـ `mktemp -d` ومتطلبات البيئة | **اتطبق** | `س163` | أُضيف `export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"` واستُبدل `$TMPDIR` بـ `mktemp -d` مع جدول متطلبات البيئة (`Node 22+`, `bash 5+`, `sqlite3`, `rg`, `curl`, `git`). |
| **0-2** | ترحيل مخطط `core` المبدئي في المرحلة 0 لتشغيل بندي `C.0/6` و`C.0/8` | **اتطبق** | `س271` | اعتُمد الخيار (أ): تشمل المرحلة 0 ترحيل جداول `core` التأسيسية (`users`, `devices`, `audit_logs`, `event_outbox`) ليعمل فحص `audit_logs` و`crash-recovery` في `C.0` على جداول حقيقية. |
| **0-3** | تحديد مالك `OPENCODE_REVIEWER_SECRET` واعتماد `git tag -a` + `HMAC-SHA256` | **اتطبق** | `س206` | مالك السر هو المؤسس (`Ahmed Shaker` في `~/.nexcore_reviewer_secret`)، واعتُمد `git tag -a phase-N-accepted` مع توقيع `HMAC-SHA256` في `signoff.json` وحُذف البديل الملتبس نهائياً. |
| **0-4** | جدول عقود السكربتات الأربعة (`verify-manifest`, `write-acceptance-result`, `sign-phase`, `verify-signoff`) | **اتطبق** | `س209` | أُضيف جدول العقود الكامل في §2.2 (المدخلات، المخرجات، `exit codes`، والمالك) مع فشل فوري لو `junit.xml` غائب أو `skipped > 0`. |
| **0-5** | إلزامية `PRAGMA foreign_keys = ON` في كود الاتصال واختبار رفض FK وهمي | **اتطبق** | `س169` | كُتب كود فتح القاعدة نصاً في §2.1 (`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`) مع اختبار إجباري في البوابة. |
| **0-6** | استكمال الـ Triggers إلى **16 Trigger** (منع حذف سطور القيد، منع تعديل التدقيق، منع القيد في شهر مقفول، وفحص دور المدير في `86`) | **اتطبق** | `س1719` | أُضيفت `trg_journal_lines_no_delete`, `trg_audit_logs_no_update`, `trg_journal_entries_closed_period`, وتريجر `INSERT` لـ `manual_86` مع التحقق من دور المدير في §E.6. |
| **0-7** | نقل أوامر البوابات لبلوكات `bash` نظيفة وتصحيح مؤشرات الأسطر ومدى الأكواد `1010–6070` | **اتطبق** | `س379` | نُقلت جميع الأوامر التنفيذية إلى بلوكات ```` ```bash ```` قابلة للنسخ والتشغيل المباشر تحت كل جدول بوابة بدون `\|`، وصُححت كافة مؤشرات الأسطر ومدى الأكواد `1010–6070`. |
| **1-1** | زراعة صلاحيات الأدوار التشغيلية الأربعة (`cashier`, `barista`, `courier`, `accountant`) | **اتطبق** | `س1593` | أُضيفت جمل `INSERT INTO role_permissions` لجميع الأدوار الـ 7 في §E.5.1 بحيث يملك كل دور تشغيلي صلاحياته الدقيقة. |
| **1-2** | زراعة المنشأة والفرع والسياسة الضريبية الافتراضية (`branch_tax_policies` Seed) | **اتطبق** | `س1662` | أُضيفت جمل `INSERT` التأسيسية لـ `organizations`, `branches`, و`branch_tax_policies` (`vat=1400`, `service=1200`) لتعمل `pos.shift.open` فوراً. |
| **1-3** | ربط `expenses.shift_id` بمفتاح أجنبي صريح `REFERENCES shifts(id)` | **اتطبق** | `س1127` | أُضيف `REFERENCES shifts(id)` على `expenses.shift_id` و`event_outbox.shift_id` مع ترتيب إنشاء الجداول ليعمل مع `PRAGMA foreign_keys = ON`. |
| **1-4** | حارس إقلاع (`Boot Guard`) للتحقق من وجود كافة أدوار `system_role` في `accounts` | **اتطبق** | `س251` | أُضيف شرط فحص الإقلاع الإلزامي في §3.3 و§5: غياب أي `system_role` مستخدم في الملحق B يوقف الإقلاع فوراً. |
| **م3-4** | تحسينات المرحلة 3 و4 (`phone_search_hmac` + `phone_display`، اشتقاق `void_stage`، `printing_started_at`، `superseded`، و`idempotency_key` في عجز الطيار) | **اتطبق** | `س1273` | دُمجت بالكامل في §3 و§4 والملحق E لتكون الوثيقة جاهزة للتنفيذ من المرحلة 0 حتى المرحلة 6 دون أي مراجعة إضافية. |

### 0.1 مصفوفة البنود (51–85)

يوضح الجدول التالي موقف الإصدار `v2.5` من كافة البنود الـ 35 الجديدة (`51–85`) الواردة في `nexcore_v2.3_review_final.md`، مع حالة التنفيذ، ورقم السطر الفعلي في هذه الوثيقة، والسبب الفني:

| رقم البند | الموضوع | الحالة في `v2.5` | رقم السطر في `v2.5` | السبب الفني وما تم تنفيذه نصاً في الوثيقة |
| :--- | :--- | :--- | :--- | :--- |
| **51** | تطابق رقم الجداول المعلن مع العدّ الفعلي في الملحق E | **اتطبق** | `س259` | تم تحديث الرقم في كل موضع ليطابق العدّ الفعلي: **61 جدولاً** (`15 core + 19 inventory + 7 accounting + 20 pos/kds`) مع جدول عدّ آلي في القسم 8. |
| **52** | زراعة شجرة الحسابات القياسية (35 حساباً) كـ `INSERT` صريح | **اتطبق** | `س1673` | كُتبت جمل `INSERT INTO accounts` الـ 35 كاملة بأكوادها (`1000`–`6999`) وأدوارها (`system_role` يسمح بـ `NULL` للحسابات الإضافية وفريد للأدوار الـ 35) في §E.5.2 مع حارس إقلاع. |
| **53** | زراعة الأدوار السبعة (`roles`) وسقوف الخصم والصلاحيات (`role_permissions`) | **اتطبق** | `س1514` | كُتبت جمل `INSERT` للأدوار السبعة (`owner=10000`, `manager=10000`, `cashier=500`, والبقية `0`) و66 صلاحية في `permissions` موزعة بالكامل على الأدوار الـ 7 وربطها في `role_permissions` في §E.5.1. |
| **54** | إزالة المفتاح الأجنبي العابر للوحدات `journal_lines.supplier_id` | **اتطبق** | `س1111` | استُبدل بـ `subledger_entity_type` (`'supplier'` أو `'customer'` أو `'courier'` أو `'employee'` أو `'bank'` أو `'tax_authority'`) و`subledger_entity_id` بلا FK عابر للوحدات. |
| **55** | كتابة `CREATE TRIGGER` صريحة في SQLite لحماية الجداول التراكمية والثوابت | **اتطبق** | `س1719` | كُتبت 16 Trigger صريحة في §E.6 تمنع التعديل/الحذف على السياسات الضريبية وحركات المخزون والقيود وسجل التدقيق، وتمنع تغيير `payment_method`، وتفرض موافقة `manual_86` وشرط الـ `COD` واسترجاع نفس وسيلة الدفع. |
| **56** | منع تكرار الطباعة وتذاكر المطبخ (`idempotency` و`UNIQUE`) | **اتطبق** | `س1490` | أُضيفت `idempotency_key UNIQUE` و`round_number` و`source_print_job_id` و`UNIQUE(order_id, document_type, round_number)` في `print_jobs`، و`UNIQUE(ticket_id, order_item_id)` في `kds_ticket_items`، و`UNIQUE(order_id, round_number, station)` في `kds_tickets`. |
| **57** | مصدر الحقيقة الواحد للإكراميات (`order_payments`) | **اتطبق** | `س1318` | `order_payments(payment_kind='tip')` هو المصدر الوحيد للقيد والمتوقع، و`orders.tip_piasters` عمود مشتق يُتحقق من تطابقه بالقرش في بوابة المرحلة 4. |
| **58** | جعل `settlement_status` افتراضياً `'pending'` وحارس `COD` من مصدر واحد | **اتطبق** | `س1378` | عُدّل `order_payments.settlement_status` إلى `DEFAULT 'pending'` مع قيد `CHECK` يمنع `'settled'` في الـ `COD` بدون `cod_collected_at`، وتقرأ بوابة `closeBlind` من `order_payments` كمصدر وحيد. |
| **59** | قصر `courier_settlements` على دفعات `COD` فقط بعمود وTrigger | **اتطبق** | `س1795` | أُضيف `payment_method_snapshot TEXT NOT NULL CHECK (payment_method_snapshot = 'cod')` وTrigger `trg_settle_only_cod` يرفض بـ `ABORT` أي دفعة غير `cod`. |
| **60** | تفصيل صلاحيات الإلغاء (`before_prep` مقابل `after_prep`) وإضافة `performed_by_user_id` | **اتطبق** | `س1386` | أُضيف `performed_by_user_id` و`void_stage ('before_prep' أو 'after_prep' أو 'served')` في `order_voids`؛ الإلغاء قبل التحضير مسموح للكاشير بدون مدير، وبعد التحضير أو الاسترجاع أو عجز الطيار يشترط `approved_by_user_id`. |
| **61** | حوكمة `dead_letter` ومسار الاستثناء `closeWithExceptions` والاسترجاع الدوري كل 60 ثانية | **اتطبق** | `س253` | حُصر منع `closeBlind` في الأحداث المالية فقط، وأُضيف أمر المدير `pos.shift.closeWithExceptions` لتحويل الحدث السام إلى `'escalated'`، ودعم `--all --dry-run` في `replay`، وتشغيل `Crash Recovery` كل 60 ثانية للأحداث العالقة أكثر من 5 دقائق. |
| **62** | فصل اختبار `inventory.item.setAvailability` في المرحلة 2 عن `pos.item.set86` في المرحلة 4 | **اتطبق** | `س496` | تختبر بوابة المرحلة 2 (`P2-T03`) أمر `inventory.item.setAvailability` فقط، بينما يُختبر الغلاف `pos.item.set86` في بوابة المرحلة 4 (`P4-T01`). |
| **63** | إصلاح أمر الفحص النصي `rg` في البوابة لمنع النجاح الكاذب عند غياب المجلدات أو الأداة | **اتطبق** | `س358` | استُبدل `! rg` بدالة `scan()` الصارمة مع `set -euo pipefail` و`command -v rg` و`mkdir -p packages modules apps` وفحص كود الخروج `rc=1` مقابل `rc=0` أو `rc>=2`. |
| **64** | إزالة التكرار بحذف عمود `items_json` من `kds_tickets` | **اتطبق** | `س1464` | حُذف `items_json` نهائياً من جدول `kds_tickets` وأصبح `kds_ticket_items` هو المصدر الوحيد لسطور التذكرة. |
| **65** | إضافة قيود التفرد لتقارير الماكينات `device_z_reports` وأمر التصحيح | **اتطبق** | `س1242` | أُضيفت `UNIQUE(device_id, reference)` و`UNIQUE(device_id, shift_id)` في `device_z_reports` مع أمر `pos.zreport.correct` لتحديث التقرير الخاطئ بالسبب. |
| **66** | منع تكرار تسجيل فاتورة المورد (`UNIQUE(supplier_id, invoice_number)`) | **اتطبق** | `س961` | أُضيف قيد `UNIQUE (supplier_id, invoice_number)` في جدول `purchase_invoices` ليرجع خطأ `duplicate_invoice` برقم وتاريخ الفاتورة الأصلية. |
| **67** | جعل `journal_entry_id` اختيارياً مع `accounting_status` في جداول POS الثلاثة | **اتطبق** | `س1205` | في `shift_deposits` و`tip_payouts` و`courier_settlements` أصبح `journal_entry_id` يقبل `NULL` بدون FK عابر للوحدات مع عمود `accounting_status ('pending' أو 'posted' أو 'failed')` يملؤه الـ Worker. |
| **68** | فصل ملف نتيجة الفحص (`acceptance-result.json`) عن توقيع المراجع المشفر (`signoff.json` + `HMAC` + `git tag -a`) | **اتطبق** | `س198` | يكتب سكربت البوابة `acceptance-result.json` ببصمات `sha256`، ويكتب المراجع المستقل وحده `signoff.json` بـ `signature_hmac_sha256` وتاج معرّف `git tag -a phase-N-accepted` تتحقق منه المرحلة التالية. |
| **69** | تحويل كافة بنود البوابات (C.0–C.6) لأوامر شل نقية 100% وتعريف `pnpm verify` نصاً | **اتطبق** | `س178` | عُرّف `"verify": "pnpm typecheck && pnpm lint && pnpm test && pnpm build"` نصاً في §2.1، وكُتبت أوامر شل تنفيذية نقية 100% لكل بند من البنود الـ 48 في الملحق C. |
| **70** | جدول كتالوج الصلاحيات (`permissions`)، وعزل فروع المستخدمين (`users.branch_id`)، وتدقيق النظام | **اتطبق** | `س720` | أُضيف جدول `permissions` بـ FK من `role_permissions`، وأُضيف `branch_id` في `users`، وعُدّل `audit_logs` ليقبل `NULL` في `actor_id` و`device_id` عندما يكون `actor_type = 'system'`. |
| **71** | استكمال أعمدة التشفير (`salt`, `nonce`) وعتبات `RPO/RTO` وجدولة النسخ اليومية والشهرية | **اتطبق** | `س815` | أُضيفت `salt`, `nonce`, `rpo_ms CHECK (<=3600000)`, `rto_ms CHECK (<=14400000)`, `encryption_verified`, و`restore_device_id` في `backups_log`، وأوامر `runDaily` و`runMonthly` والاختبارات الثلاثة في C.1. |
| **72** | تصحيح أسماء الأعمدة وفلاتر الوردية في معادلة `expected_cash` وإلزامية `expenses.shift_id` | **اتطبق** | `س231` | صُححت المعادلة لتستخدم `paid_from_account_role='cash_drawer'` وفلتر `shift_id = :shift` على كل جمع، وشرط `status='posted'` للتوريدات. |
| **73** | تقريب الفاتورة مرة واحدة على الإجمالي وحقول السداد الجزئي والباقي في الدفع المختلط | **اتطبق** | `س228` | التقريب يُطبق مرة واحدة على إجمالي الفاتورة في `orders.rounding_piasters`، وأُضيفت `paid_piasters`, `amount_due_piasters`, وحالة `'partially_paid'` في `orders`، و`cash_tendered_piasters` و`change_piasters` في `order_payments`. |
| **74** | دورة حياة الـ `COD` الكاملة وجدولا `driver_custody` و`courier_shortages` | **اتطبق** | `س1406` | أُضيف جدولا `driver_custody` و`courier_shortages`؛ يمنع `closeBlind` الإغلاق فقط للطلبات المسلمة غير المسوّاة (`delivered` + `pending`)، بينما تبقى الطلبات التي في الطريق (`out_with_courier`) في `driver_custody` وتنتقل للوردية التالية. |
| **75** | معادلة التسامح النسبية للنقدي، وتسامح الـ 5 قروش للإلكتروني، ومعالجة الزيادة (`write_on_to_shop`) | **اتطبق** | `س244` | التسامح النقدي `MIN(1000, MAX(300, expected_cash * 10 / 10000))`، والإلكتروني `5` قروش، وأُضيف `counted_denominations_json` وخيارا `'write_on_to_shop'` (للزيادة) و`'recount_requested'` في `discrepancy_resolution`. |
| **76** | سكيما وأمر دمج الطلبات (`pos.order.merge` وحالة `'merged'`) | **اتطبق** | `س1294` | أُضيف `merge_group_id` و`merged_into_order_id` وحالة `'merged'` في `orders` (تُستبعد من الإيراد كـ `'split_parent'`) مع أمر `pos.order.mergeOrders`. |
| **77** | جدول تاريخ التوفر (`item_availability_log`) وتقرير أثر الطلبات المفتوحة (`openOrdersImpact`) | **اتطبق** | `س1034` | أُضيف جدول `item_availability_log` لتتبع تاريخ حجب وفك الأصناف، وأمر `pos.item.openOrdersImpact` لعرض الطلبات المفتوحة المتأثرة. |
| **78** | إضافة حالة التوريد (`status`) وأمر عكس التوريد الخاطئ (`pos.shift.reverseDeposit`) | **اتطبق** | `س1210` | أُضيف `status ('posted' أو 'reversed')` و`reversal_entry_id` في `shift_deposits` وأمر `pos.shift.reverseDeposit` بصلاحية مدير. |
| **79** | استرجاع مهام الطباعة العالقة بعد انقطاع الكهرباء وأمر إعادة إرسال التحضير `pos.order.refirePrep` | **اتطبق** | `س1504` | يعيد النظام أي مهمة `'printing'` أقدم من دقيقتين إلى `'queued'`، وأُضيف أمر `pos.order.refirePrep` لإنشاء تذكرة تحضير جديدة بـ `round_number + 1` و`source_print_job_id` مسجلة في التدقيق. |
| **80** | إلزامية تطابق وسيلة الدفع في الاسترجاع (`trg_refund_same_payment_method`) ومعالجة استرجاع وردية مقفلة | **اتطبق** | `س1801` | أُضيف Trigger يفرض تطابق `payment_method` مع الدفعة الأصلية، وأُضيف `original_shift_id` للاسترجاع عبر الورديات دون كسر `device_z_reports` المقفلة، و`voided_at`/`voided_by_user_id` في `orders`. |
| **81** | منع تكرار الريسبي لنفس الصنف والحجم (`UNIQUE` في `recipes`) | **اتطبق** | `س931` | أُضيف `variant_key TEXT NOT NULL DEFAULT 'BASE'` وقيد `UNIQUE (parent_item_id, variant_key)` في جدول `recipes` لمنع ازدواج استهلاك الخامات. |
| **82** | تثبيت لقطة الضريبة والخدمة على مستوى سطر الطلب (`order_items` Tax Snapshot) | **اتطبق** | `س225` | أُضيفت أعمدة `vat_applicable`, `tax_rate_bps`, `tax_policy_id`, `line_tax_piasters`, و`line_service_piasters` في `order_items` لتثبيت الحساب وقت البيع. |
| **83** | تحويل الفحوصات الشكلية في البوابات إلى فحوصات رقمية حتمية، وفصل `GATE-*` عن `P*-T*` | **اتطبق** | `س379` | صُححت فحوصات `P0-T06`, `P0-T08`, `P2-T01`, `P3-T02`, و`P4-T03` لتعتمد على قيم حتمية من الـ Seed والقاعدة، وفُصلت معرفات فحص البوابة (`GATE-P*-*`) عن اختبارات الكود (`P*-T*`). |
| **84** | عدم بلع التكرار في `audit_logs`، وجدول `mcp_tokens` قابل للإلغاء، وتشفير PII في `customers`، ودعم الـ Workers في الحركات | **اتطبق** | `س747` | استُبدل `UNIQUE` في `audit_logs` بـ `deduplicated_of_audit_id`، وأُضيف جدول `mcp_tokens`، وشُفرت بيانات العملاء (`phone_encrypted`, `phone_last4`, `national_id_encrypted`)، وأُضيف `actor_type` مع جواز `NULL` لـ `created_by`/`updated_by` للنظام. |
| **85** | جدول كتالوج الأوامر الكامل (§1.5 — 74 أمراً) واستكمال القيود الأربعة في الملحق B | **اتطبق** | `س76` | أُنشئ القسم §1.5 بجدول يضم الـ 74 أمراً (الاسم، الوحدة، `permission_code`، المدخلات، `idempotency_key`، `--dry-run`، والحدث المنشور)، وأُضيفت قيود `cod_sale`, `void_before_prep`, `purchase_reversal`, و`drawer_topup` للملحق B. |

---

## 1. هوية المشروع ورؤيته وكتالوج الأوامر الكامل

**NexCore** هو نظام ERP معياري (**Modular Plugin-Based ERP**) مبني من الجذور ليكون **Agent-Native / CLI-First** و**Offline-First** لتشغيل الكافيهات والمطاعم في السوق المصري عبر 5 وحدات معزولة الحدود (`packages/core`, `modules/inventory`, `modules/accounting`, `modules/pos`, `modules/kds`).

### 1.5 كتالوج الأوامر التنفيذية الكامل (`Complete Action Catalog` — 74 أمراً)

يُعرّف كل أمر من الأوامر الـ 74 التالية مرة واحدة عبر `defineAction` فيتولد منه تلقائياً أمر CLI وأداة MCP ومعالج واجهة:

| #   | اسم الأمر (`Action Name`)            | الوحدة       | `permission_code`               | الحقول الإلزامية الأساسية                                                                                          | `idempotency` | `--dry-run` | الحدث المنشور في `event_outbox`  |
| :-- | :----------------------------------- | :----------- | :------------------------------ | :----------------------------------------------------------------------------------------------------------------- | :------------ | :---------- | :------------------------------- |
| 1   | `system.ping`                        | `core`       | `system.ping.exec`              | `message (optional)`                                                                                               | نعم           | نعم         | —                                |
| 2   | `core.org.setup`                     | `core`       | `core.org.manage`               | `name, default_currency`                                                                                           | نعم           | نعم         | —                                |
| 3   | `core.branch.create`                 | `core`       | `core.branch.manage`            | `organization_id, code, name, is_local_server`                                                                     | نعم           | نعم         | —                                |
| 4   | `core.taxPolicy.create`              | `core`       | `core.tax.manage`               | `branch_id, policy_version, effective_from, tax_rate_bps, service_charge_bps, price_includes_tax`                  | نعم           | نعم         | —                                |
| 5   | `core.device.register`               | `core`       | `core.device.manage`            | `branch_id, code, name, device_type`                                                                               | نعم           | نعم         | —                                |
| 6   | `core.user.create`                   | `core`       | `core.user.manage`              | `organization_id, name, role_id, pin_code`                                                                         | نعم           | نعم         | —                                |
| 7   | `core.auth.verifyPin`                | `core`       | `core.auth.login`               | `user_id, pin_code, device_id`                                                                                     | نعم           | لا          | —                                |
| 8   | `core.rbac.override`                 | `core`       | `core.rbac.override`            | `manager_user_id, manager_pin, target_action, reason`                                                              | نعم           | لا          | —                                |
| 9   | `core.module.toggle`                 | `core`       | `core.module.manage`            | `branch_id, module_id, is_enabled`                                                                                 | نعم           | نعم         | —                                |
| 10  | `core.audit.list`                    | `core`       | `core.audit.read`               | `branch_id, from_date, to_date`                                                                                    | لا            | لا          | —                                |
| 11  | `core.outbox.replay`                 | `core`       | `core.outbox.manage`            | `event_id (or all=true)`                                                                                           | نعم           | نعم         | —                                |
| 12  | `core.mcpToken.issue`                | `core`       | `core.mcp.manage`               | `branch_id, ttl_hours`                                                                                             | نعم           | نعم         | —                                |
| 13  | `core.mcpToken.revoke`               | `core`       | `core.mcp.manage`               | `token_id, reason`                                                                                                 | نعم           | نعم         | —                                |
| 14  | `core.backup.run`                    | `core`       | `core.backup.manage`            | `branch_id, backup_type`                                                                                           | نعم           | نعم         | —                                |
| 15  | `core.backup.runDaily`               | `core`       | `core.backup.manage`            | `branch_id`                                                                                                        | نعم           | نعم         | —                                |
| 16  | `core.backup.runMonthly`             | `core`       | `core.backup.manage`            | `branch_id`                                                                                                        | نعم           | نعم         | —                                |
| 17  | `core.backup.verify`                 | `core`       | `core.backup.read`              | `backup_id`                                                                                                        | لا            | لا          | —                                |
| 18  | `core.backup.restore`                | `core`       | `core.backup.restore`           | `backup_id, target_path, restore_device_id`                                                                        | نعم           | نعم         | —                                |
| 19  | `inventory.supplier.create`          | `inventory`  | `inventory.supplier.manage`     | `name, phone, tax_id`                                                                                              | نعم           | نعم         | —                                |
| 20  | `inventory.item.create`              | `inventory`  | `inventory.item.manage`         | `sku, name, category_id, item_type, base_unit, conversion_to_base`                                                 | نعم           | نعم         | —                                |
| 21  | `inventory.modifierGroup.create`     | `inventory`  | `inventory.item.manage`         | `name, min_select, max_select, modifiers[]`                                                                        | نعم           | نعم         | —                                |
| 22  | `inventory.recipe.set`               | `inventory`  | `inventory.recipe.manage`       | `parent_item_id, variant_key, lines[]`                                                                             | نعم           | نعم         | —                                |
| 23  | `inventory.stock.opening`            | `inventory`  | `inventory.stock.manage`        | `warehouse_id, item_id, qty_base_units, unit_cost_milli_piasters`                                                  | نعم           | نعم         | `inventory.opening_recorded`     |
| 24  | `inventory.stock.recordPurchase`     | `inventory`  | `inventory.purchase.record`     | `supplier_id, invoice_number, warehouse_id, lines[]`                                                               | نعم           | نعم         | `inventory.purchase_recorded`    |
| 25  | `inventory.purchase.reverse`         | `inventory`  | `inventory.purchase.reverse`    | `purchase_invoice_id, reason, approved_by_user_id`                                                                 | نعم           | نعم         | `inventory.purchase_reversed`    |
| 26  | `inventory.purchase.settle`          | `inventory`  | `inventory.purchase.settle`     | `purchase_invoice_id, amount_piasters, paid_from_account_role`                                                     | نعم           | نعم         | `inventory.supplier_paid`        |
| 27  | `inventory.stock.recordWaste`        | `inventory`  | `inventory.waste.record`        | `warehouse_id, item_id, qty_base_units, reason`                                                                    | نعم           | نعم         | `inventory.waste_recorded`       |
| 28  | `inventory.stock.reconcile`          | `inventory`  | `inventory.stock.reconcile`     | `warehouse_id, counted_lines[], approved_by_user_id`                                                               | نعم           | نعم         | `inventory.stock_reconciled`     |
| 29  | `inventory.item.setAvailability`     | `inventory`  | `inventory.availability.set`    | `item_id, branch_id, is_available, reason, approved_by_user_id`                                                    | نعم           | نعم         | `inventory.availability_changed` |
| 30  | `inventory.stock.getBalances`        | `inventory`  | `inventory.stock.read`          | `warehouse_id`                                                                                                     | لا            | لا          | —                                |
| 31  | `accounting.journal.post`            | `accounting` | `accounting.journal.post`       | `branch_id, period_id, description, lines[]`                                                                       | نعم           | نعم         | `accounting.sale_posted`         |
| 32  | `accounting.expenseCategory.create`  | `accounting` | `accounting.expense.manage`     | `name, account_id`                                                                                                 | نعم           | نعم         | —                                |
| 33  | `accounting.expense.record`          | `accounting` | `accounting.expense.record`     | `branch_id, shift_id, category_id, amount_piasters, paid_from_account_role`                                        | نعم           | نعم         | —                                |
| 34  | `accounting.safe.transfer`           | `accounting` | `accounting.safe.transfer`      | `branch_id, from_account_role, to_account_role, amount_piasters`                                                   | نعم           | نعم         | —                                |
| 35  | `accounting.openingBalance.set`      | `accounting` | `accounting.period.manage`      | `branch_id, account_id, amount_piasters, as_of_date`                                                               | نعم           | نعم         | —                                |
| 36  | `accounting.period.close`            | `accounting` | `accounting.period.close`       | `branch_id, year, month, closed_by_user_id`                                                                        | نعم           | نعم         | —                                |
| 37  | `accounting.reconcile.outbox`        | `accounting` | `accounting.reports.read`       | `branch_id, shift_id`                                                                                              | لا            | لا          | —                                |
| 38  | `accounting.reports.balances`        | `accounting` | `accounting.reports.read`       | `branch_id`                                                                                                        | لا            | لا          | —                                |
| 39  | `accounting.reports.dailyProfitLoss` | `accounting` | `accounting.reports.read`       | `branch_id, from_date, to_date`                                                                                    | لا            | لا          | —                                |
| 40  | `accounting.reports.vat`             | `accounting` | `accounting.reports.read`       | `branch_id, year, month`                                                                                           | لا            | لا          | —                                |
| 41  | `accounting.reports.dailyExport`     | `accounting` | `accounting.reports.export`     | `branch_id, from_date, to_date, format ('csv'\|'xlsx')`                                                            | لا            | لا          | —                                |
| 42  | `pos.shift.open`                     | `pos`        | `pos.shift.open`                | `branch_id, device_id, cashier_user_id, tax_policy_id, opening_float_piasters`                                     | نعم           | نعم         | —                                |
| 43  | `pos.shift.handover`                 | `pos`        | `pos.shift.handover`            | `shift_id, counted_cash_piasters, outgoing_pin, incoming_user_id, incoming_pin`                                    | نعم           | نعم         | `pos.shift_closed`               |
| 44  | `pos.shift.deposit`                  | `pos`        | `pos.shift.deposit`             | `shift_id, to_account_role, amount_piasters`                                                                       | نعم           | نعم         | `pos.shift_deposit_created`      |
| 45  | `pos.shift.reverseDeposit`           | `pos`        | `pos.shift.reverse_deposit`     | `deposit_id, reason, manager_user_id`                                                                              | نعم           | نعم         | `pos.shift_deposit_reversed`     |
| 46  | `pos.shift.tipPayout`                | `pos`        | `pos.shift.tip_payout`          | `shift_id, paid_from_account_role, payment_method, amount_piasters, approved_by_user_id`                           | نعم           | نعم         | `pos.tip_paid_out`               |
| 47  | `pos.zreport.record`                 | `pos`        | `pos.zreport.record`            | `device_id, shift_id, report_date, total_card_piasters, total_wallet_piasters, total_instapay_piasters, reference` | نعم           | نعم         | —                                |
| 48  | `pos.zreport.correct`                | `pos`        | `pos.zreport.correct`           | `zreport_id, total_card_piasters, total_wallet_piasters, total_instapay_piasters, reason, manager_user_id`         | نعم           | نعم         | —                                |
| 49  | `pos.shift.closeBlind`               | `pos`        | `pos.shift.close`               | `shift_id, counted_cash_piasters, counted_denominations_json`                                                      | نعم           | نعم         | `pos.shift_closed`               |
| 50  | `pos.shift.closeWithExceptions`      | `pos`        | `pos.shift.close_exceptions`    | `shift_id, event_ids[], reason, manager_user_id`                                                                   | نعم           | نعم         | `pos.shift_closed`               |
| 51  | `pos.shift.resolveDiscrepancy`       | `pos`        | `pos.shift.resolve_discrepancy` | `shift_id, resolution, approver_user_id`                                                                           | نعم           | نعم         | `pos.shift_discrepancy_resolved` |
| 52  | `pos.order.create`                   | `pos`        | `pos.order.create`              | `branch_id, shift_id, order_type, table_id (optional)`                                                             | نعم           | نعم         | —                                |
| 53  | `pos.order.addItems`                 | `pos`        | `pos.order.edit`                | `order_id, items[]`                                                                                                | نعم           | نعم         | —                                |
| 54  | `pos.order.fireItems`                | `pos`        | `pos.order.fire`                | `order_id, order_item_ids[]`                                                                                       | نعم           | نعم         | `pos.order.items_fired`          |
| 55  | `pos.order.refirePrep`               | `pos`        | `pos.order.refire`              | `order_id, reason, manager_user_id`                                                                                | نعم           | نعم         | `pos.order.items_fired`          |
| 56  | `pos.order.transferTable`            | `pos`        | `pos.order.transfer_table`      | `order_id, target_table_id`                                                                                        | نعم           | نعم         | —                                |
| 57  | `pos.order.mergeTables`              | `pos`        | `pos.order.merge_tables`        | `source_table_id, target_table_id`                                                                                 | نعم           | نعم         | —                                |
| 58  | `pos.order.splitCheck`               | `pos`        | `pos.order.split`               | `order_id, split_kind, allocations[]`                                                                              | نعم           | نعم         | —                                |
| 59  | `pos.order.mergeOrders`              | `pos`        | `pos.order.merge`               | `order_ids[], target_table_id`                                                                                     | نعم           | نعم         | —                                |
| 60  | `pos.order.applyDiscount`            | `pos`        | `pos.order.discount`            | `order_id, discount_type, value, reason, approved_by (optional)`                                                   | نعم           | نعم         | —                                |
| 61  | `pos.order.payAndComplete`           | `pos`        | `pos.order.pay`                 | `order_id, payments[], tip_piasters`                                                                               | نعم           | نعم         | `pos.sale_completed`             |
| 62  | `pos.order.voidItem`                 | `pos`        | `pos.order.void_item`           | `order_id, order_item_id, reason, approved_by_user_id (if after_prep)`                                             | نعم           | نعم         | `pos.order.voided`               |
| 63  | `pos.order.voidOrder`                | `pos`        | `pos.order.void_order`          | `order_id, reason, approved_by_user_id (if after_prep)`                                                            | نعم           | نعم         | `pos.order.voided`               |
| 64  | `pos.order.refund`                   | `pos`        | `pos.order.refund`              | `order_id, amount_piasters, allocations[], restock (0\|1), reason, approved_by_user_id`                            | نعم           | نعم         | `pos.order.refunded`             |
| 65  | `pos.delivery.assignCourier`         | `pos`        | `pos.delivery.assign`           | `order_id, courier_user_id`                                                                                        | نعم           | نعم         | `pos.delivery_assigned`          |
| 66  | `pos.delivery.settleCourier`         | `pos`        | `pos.delivery.settle`           | `shift_id, courier_user_id, settlements[] (payment_id, collected_amount_piasters, tender_method)`                  | نعم           | نعم         | `pos.courier_settled`            |
| 67  | `pos.delivery.recordShortage`        | `pos`        | `pos.delivery.shortage`         | `shift_id, courier_user_id, order_id, amount_piasters, manager_user_id`                                            | نعم           | نعم         | `pos.courier_shortage_recorded`  |
| 68  | `pos.aggregator.reconcile`           | `pos`        | `pos.aggregator.reconcile`      | `branch_id, aggregator_name, gross_piasters, commission_piasters, reference`                                       | نعم           | نعم         | `pos.aggregator_reconciled`      |
| 69  | `pos.item.set86`                     | `pos`        | `inventory.availability.set`    | `item_id, branch_id, is_available, reason, approved_by_user_id`                                                    | نعم           | نعم         | `inventory.availability_changed` |
| 70  | `pos.item.openOrdersImpact`          | `pos`        | `pos.order.read`                | `branch_id, item_id`                                                                                               | لا            | لا          | —                                |
| 71  | `pos.print.reprint`                  | `pos`        | `pos.print.reprint`             | `print_job_id, document_type ('receipt'\|'z_report'), reason`                                                      | نعم           | نعم         | —                                |
| 72  | `kds.ticket.list`                    | `kds`        | `kds.ticket.read`               | `branch_id, station`                                                                                               | لا            | لا          | —                                |
| 73  | `kds.ticket.updateItemStatus`        | `kds`        | `kds.ticket.update`             | `ticket_item_id, status`                                                                                           | نعم           | نعم         | —                                |
| 74  | `kds.ticket.recall`                  | `kds`        | `kds.ticket.recall`             | `ticket_id, reason`                                                                                                | نعم           | نعم         | —                                |

---

## 2. الترسانة التقنية، متطلبات البيئة، `PRAGMA`، وعقود سكربتات التوقيع المؤمنة

### 2.1 متطلبات البيئة، إعداد اتصال SQLite الإلزامي (`PRAGMA`)، وتعريف `package.json`

#### أولاً: متطلبات بيئة التشغيل الإلزامية (`Environment Prerequisites` — بند 0-1)
يجب توفر الأدوات التالية في بيئة البناء والاختبار قبل تشغيل بوابة المرحلة 0:
* `Node.js >= 22.0.0` و`pnpm >= 9.15.0` (عبر `corepack enable`).
* `bash >= 5.0` (أو Git Bash / WSL2 على Windows)، و`git >= 2.40`.
* `sqlite3 >= 3.40` (أداة سطر الأوامر لفحوص البوابة)، و`ripgrep (rg) >= 14.0`، و`curl >= 8.0`.

#### ثانياً: كود تهيئة اتصال SQLite الإلزامي ومتغير `NEXCORE_DB` (`Mandatory Connection PRAGMAs` — البندان 0-5 و4-2)
تقرأ كافة أوامر الـ CLI وسكربتات الترحيل (`pnpm db:migrate`، `pnpm db:rollback`) مسار قاعدة البيانات من متغير البيئة **`NEXCORE_DB`**، وفي حال عدم تعيينه تستخدم المسار الافتراضي خارج المستودع **`~/.nexcore/nexcore.db`**.
ويُعطّل SQLite المفاتيح الأجنبية افتراضياً عند كل اتصال جديد؛ لذا **يُفرَض برمجياً** في `packages/database/src/connection.ts` تشغيل السطر التالي فور فتح أي اتصال بقاعدة البيانات (سواء في التطبيق أو الـ CLI أو الاختبارات):

```typescript
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
```

ويُختبر في البوابة أن `PRAGMA foreign_keys` يرجع `1` وأن محاولة إدخال صف بمفتاح أجنبي غير موجود ترمي خطأ `SQLITE_CONSTRAINT_FOREIGNKEY`.

#### ثالثاً: تعريف سكربتات `package.json` الإلزامية في جذر المشروع (بند 69)

```json
{
  "name": "nexcore-erp",
  "private": true,
  "packageManager": "pnpm@9.15.0",
  "scripts": {
    "typecheck": "turbo run typecheck",
    "lint": "turbo run lint",
    "test": "vitest run",
    "build": "turbo run build",
    "verify": "pnpm typecheck && pnpm lint && pnpm test && pnpm build",
    "db:migrate": "node packages/database/dist/migrate.js",
    "db:rollback": "node packages/database/dist/rollback.js",
    "bench:pos": "node packages/core/dist/bench-pos.js"
  }
}
```

### 2.2 متغير `NEXCORE_ACCEPTANCE_DIR`، مالك سر التوقيع، وعقود السكربتات الأربعة (البنود 0-1 و0-3 و0-4 و68)

1. **تعريف مسار مخرجات القبول (`NEXCORE_ACCEPTANCE_DIR`):**
   يُعرف في بداية كل سكربت بوابة:
   ```bash
   export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
   ```
   وتُستخدم `TMP_DIR=$(mktemp -d)` للملفات المؤقتة بدلاً من `$TMPDIR` لضمان التوافق التام على Windows وLinux.
2. **مالك سر التوقيع (`OPENCODE_REVIEWER_SECRET`) واعتماد `git tag -a` + `HMAC-SHA256` (بند 0-3):**
   * **المالك الحصري للسر:** صاحب المشروع (**Ahmed Shaker — Founder**)، ويُولّد مرة واحدة خارج المستودع في `~/.nexcore_reviewer_secret` (`openssl rand -hex 32 > ~/.nexcore_reviewer_secret && chmod 600 ~/.nexcore_reviewer_secret`) ولا يُمنح للباني (**Antigravity**) أبداً.
   * **آلية التوقيع والتاج:** يكتب المراجع المستقل (**OpenCode**) ملف `signoff.json` متضمناً `signature_hmac_sha256` المحسوب بمفتاح `OPENCODE_REVIEWER_SECRET`، ثم ينشئ تاج Git مُعلّماً **`git tag -a phase-N-accepted -m "Accepted by opencode"`** (دون الحاجة لمفاتيح GPG أو بدائل ملتبسة).
3. **جدول العقود الإلزامية للسكربتات الأربعة (`Gate Scripts Contracts` — بند 0-4):**

| السكربت                               | المعاملات الإلزامية (`CLI Args`)                          | المخرجات وشروط النجاح                                                                                                                                                                    | `Exit Codes`                     | المالك والمسؤول                          |
| :------------------------------------ | :-------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------- | :--------------------------------------- |
| `scripts/verify-manifest.mjs`         | `--phase <N> --manifest feature_list.json --junit <path>` | يقرأ `feature_list.json` و`junit.xml`؛ يفشل فوراً إذا كان الملف غائباً أو وُجد `skipped > 0` أو `failures > 0` أو غاب أي `test_id` خاص بالمرحلة `N`.                                     | `0` (مطابق) / `1` (نقص أو فشل)   | حزمة الفحص (`packages/core`)             |
| `scripts/write-acceptance-result.mjs` | `--phase <N> --junit <path> --out <path>`                 | يتحقق من نظافة `git status --porcelain` ونجاح `verify-manifest.mjs`، ويحسب `junit_sha256` و`feature_list_sha256`، ويكتب `acceptance-result.json`.                                        | `0` (كُتب) / `1` (خطأ)           | سكربت البوابة (`acceptance/phase-N/run`) |
| `scripts/sign-phase.mjs`              | `--phase <N> --result <path> --out <path>`                | يُشغّل بواسطة المراجع فقط؛ يقرأ `~/.nexcore_reviewer_secret`، ويتحقق أن `HEAD == commit_hash`، ويحسب `signature_hmac_sha256`، ويكتب `signoff.json`، وينفذ `git tag -a phase-N-accepted`. | `0` (وُقّع) / `1` (رفض)          | المراجع المستقل (`OpenCode` + المؤسس)    |
| `scripts/verify-signoff.mjs`          | `--phase <N>`                                             | يُستدعى في مطلع بوابة المرحلة `N+1`؛ يتحقق من وجود التاج `phase-N-accepted`، ويعيد حساب `sha256` للملفات، ويتحقق من صحة `signature_hmac_sha256`.                                         | `0` (صحيح) / `1` (مزور أو مفقود) | سكربت البوابة التالية (`Phase N+1`)      |

---

## 3. القوانين الهندسية والمحاسبية والتشغيلية المحدثة

1. **الأموال بالقروش الصحيحة (`INTEGER Piasters`) وتكلفة الخامات بالميللي قرش (`Materialized Projection`):**
   * `stock_movements` هو مصدر الحقيقة الوحيد للمخزون والتكلفة مع `stock_valuations` للتقييم التاريخي.
   * تُحسب `effective_qty = (quantity_base_units * 10000) / yield_factor_bps` كسرياً على مستوى الطلب بدون `Math.ceil` على السطر.
2. **ثبات السياسة الضريبية (`Append-Only` محمي بـ Trigger) ولقطة الضريبة على سطر الطلب (`order_items`):**
   * يُمنع تعديل أو حذف أي صف في `branch_tax_policies` عبر Triggers `trg_tax_policy_no_update` و`trg_tax_policy_no_delete`.
   * يثبت كل سطر في `order_items` وقت البيع قيم: `vat_applicable`, `tax_rate_bps`, `tax_policy_id`, `line_tax_piasters`, و`line_service_piasters` لضمان إعادة حساب أي فاتورة تاريخية بالقرش دون الرجوع للسياسة الحالية.
3. **التقريب النقدي على إجمالي الفاتورة وتوازن المدفوعات في الدفع المختلط (البند 73):**
   * يُطبق التقريب النقدي مرة واحدة فقط على إجمالي الفاتورة في `orders.rounding_piasters`، ويُفرض تطابق المدفوعات مع الفاتورة: `Σ(sale + tip payments) - Σ(refund payments) = orders.total_piasters + orders.tip_piasters`.
   * تُسجل المبالغ المسلمة والباقي للعميل في `order_payments.cash_tendered_piasters` و`change_piasters`، وتدعم الفاتورة حالة `'partially_paid'` مع متابعة `paid_piasters` و`amount_due_piasters`.
4. **معادلة `expected_cash` الدقيقة بالعمود الصحيح وفلتر الوردية والتسامح النسبي (البندان 72 و75):**
   ```text
   expected_cash =
     opening_float_piasters
     + Σ(order_payments.amount_piasters WHERE payment_method='cash' AND payment_kind='sale' AND shift_id = :shift)
     + Σ(courier_settlements.amount_piasters WHERE shift_id = :shift)
     + Σ(order_payments.amount_piasters WHERE payment_method='cash' AND payment_kind='tip' AND shift_id = :shift)
     + Σ(shift_events.amount_piasters WHERE event_type='drawer_topup' AND shift_id = :shift)
     − Σ(tip_payouts.amount_piasters WHERE paid_from_account_role='cash_drawer' AND shift_id = :shift)
     − Σ(order_payments.amount_piasters WHERE payment_method='cash' AND payment_kind='refund' AND shift_id = :shift)
     − Σ(expenses.amount_piasters WHERE paid_from_account_role='cash_drawer' AND shift_id = :shift)
     − Σ(shift_deposits.amount_piasters WHERE shift_id = :shift AND status='posted')
   ```
   * **التسامح النقدي النسبي:** `cash_tolerance = MIN(1000, MAX(300, (expected_cash * 10) / 10000))` (أي 0.1% بحد أدنى 3 ج.م وحد أقصى 10 ج.م).
   * **التسامح الإلكتروني:** `electronic_tolerance = 5` قروش لوسائل (`card`, `wallet`, `instapay`) لمنع تعليق التقفيل بسبب فروق قروش التقريب البنكي، ويُسجل فرق تقرير الماكينة في `z_report_mismatch_piasters` منفصلاً.
   * **معالجة الزيادة والعجز:** تدعم `discrepancy_resolution` القيم: `'auto_within_tolerance'`, `'write_off_to_shop'` (عجز)، `'write_on_to_shop'` (زيادة)، `'charge_to_cashier'` (يتطلب موافقة مدير وقيد على `employee_shortage_receivable` بدون خصم راتب تلقائي)، و`'recount_requested'`.
5. **دورة حياة الـ `COD` وعهدة الطيارين (`driver_custody` & `courier_shortages` — البندان 58 و74):**
   * تبدأ دفعة الـ `COD` بـ `settlement_status = 'pending'`. عند تسليم الطلب للطيار يُسجل في `driver_custody`.
   * الطلبات التي ما زالت في الطريق (`delivery_status = 'out_with_courier'`) **لا تمنع إغلاق الوردية** ولا تدخل في `expected_cash`، بل تنتقل عهدتها للوردية التالية عبر `handover_shift_id`.
   * يمنع حارس `closeBlind` الإغلاق فقط إذا وجد طلب `delivery_status = 'delivered' AND settlement_status = 'pending'`، حيث يجب إما تسويته بـ `pos.delivery.settleCourier` (فيُدرج في `courier_settlements` المحمي بـ `trg_settle_only_cod`) أو تسجيل عجز طيار في `courier_shortages` بموافقة مدير (`pos.delivery.recordShortage`).
   * **حارس إقلاع شجرة الحسابات (`Account System-Role Boot Guard` — بند 1-4):** قبل قبول أي قيد محاسبي أو فتح وردية، يتحقق النظام عند الإقلاع من أن جميع أدوار `system_role` الـ 35 المستخدمة في الملحق B موجودة وفعالة في جدول `accounts`؛ وغياب أي دور منها يوقف الإقلاع فوراً برسالة خطأ صريحة.
   * **اشتقاق `void_stage` برمجياً وحارس `closeBlind` الدقيق:** تُشتق `void_stage` برمجياً من `order_items.sent_to_prep` وحالة `kds_ticket_items.status` ولا تُقبل كمدخل يدوي غير متحقق منه. ويمنع حارس `closeBlind` الإقفال عند وجود صف في `order_payments` مرتبط بـ `orders` (`JOIN orders ON orders.id = order_payments.order_id`) حيث `orders.shift_id = :shift AND order_payments.payment_method = 'cod' AND order_payments.settlement_status = 'pending' AND (orders.status = 'out_with_courier' OR orders.delivery_status = 'delivered')` (أو يتطلب تسويته بـ `settleCourier` الذي يقبل `settlements[]` ويولد `courier_shortages` للفرق تلقائياً، أو نقل عهدة الطلب الذي في الطريق للوردية التالية عبر `handover_shift_id`).
6. **حوكمة `event_outbox` واسترجاع مهام الطباعة (البندان 61 و79):**
   * يمنع `closeBlind` الإغلاق فقط على الأحداث المالية (`pos.sale_completed`, `pos.order.voided`, `accounting.sale_posted`) التي في حالة `'pending'` أو `'processing'` أو `'dead_letter'`، ويوفر أمر المدير `pos.shift.closeWithExceptions` لتحويل الحدث المستعصي إلى `'escalated'` مع تسجيل السبب في `audit_logs`.
   * يعمل فحص دوري كل 60 ثانية يعيد أي حدث `event_outbox` عالق في `'processing'` لأكثر من 5 دقائق إلى `'pending'`، ويعيد أي مهمة في `print_jobs` عالقة في `'printing'` لأكثر من دقيقتين إلى `'queued'`.

---

## 4. فهرس الجداول الـ 61 (المعرفة بالكامل في الملحق E)

تُبنى الجداول الـ **61** التالية وفق تعريف الأعمدة والقيود والـ Triggers والـ Seeds المكتوب حرفياً في **الملحق E** (`15 في core + 19 في inventory + 7 في accounting + 20 في pos/kds`). أي جدول أو عمود غير مذكور في الملحق E يُعد غير موجود:
* **جداول `packages/core` (15 جدولاً — §E.1):** `organizations`, `branches`, `branch_tax_policies`, `devices`, `roles`, `permissions`, `role_permissions`, `users`, `mcp_tokens`, `enabled_modules`, `audit_logs`, `event_outbox`, `sync_outbox`, `backups_log`, `settings`.
* **جداول `modules/inventory` (19 جدولاً — §E.2):** `warehouses`, `suppliers`, `categories`, `items`, `item_variants`, `modifier_groups`, `modifiers`, `item_modifier_groups`, `recipes`, `recipe_lines`, `purchase_invoices`, `purchase_invoice_lines`, `stock_movements`, `stock_valuations`, `negative_stock_alerts`, `item_availability`, `item_availability_log`, `stock_counts`, `stock_count_lines`.
* **جداول `modules/accounting` (7 جداول — §E.3):** `accounts`, `accounting_periods`, `journal_entries`, `journal_lines`, `expense_categories`, `expenses`, `opening_balances`.
* **جداول `modules/pos` و`modules/kds` (20 جدولاً — §E.4):** `shifts`, `shift_events`, `shift_deposits`, `tip_payouts`, `cash_drawer_denominations`, `device_z_reports`, `dining_tables`, `customers`, `orders`, `order_items`, `order_item_modifiers`, `order_payments`, `order_voids`, `driver_custody`, `courier_settlements`, `courier_shortages`, `aggregator_settlements`, `kds_tickets`, `kds_ticket_items`, `print_jobs`.

---

## 5. خارطة الطريق التنفيذية (ملخص المراحل 0–6)

1. **المرحلة 0 (`Bootstrap, Core Tables Migration & Harness` — بند 0-2):** تهيئة الـ Monorepo، ملف `package.json` متضمناً سكربت `verify`، تفعيل `PRAGMA foreign_keys = ON`، ترحيل جداول `core` التأسيسية (`organizations`, `branches`, `branch_tax_policies`, `devices`, `roles`, `permissions`, `role_permissions`, `users`, `audit_logs`, `event_outbox`) مع زراعة الـ Seeds التأسيسية، حسم `ADR-001` و`ADR-002`، بناء `defineAction` والـ CLI والـ MCP، واجتياز البنود الـ 13 في بوابة `C.0`.
2. **المرحلة 1 (`Core, Security, Seeds & DR`):** بناء الـ 15 جدولاً في `core`، زراعة الأدوار الـ 7 والصلاحيات الـ 66، بناء `EventOutboxWorker` (مع `Crash Recovery` كل 60 ثانية وأمر `replay`)، ونظام النسخ الاحتياطي المشفر (`salt`, `nonce`, `runDaily`, `runMonthly`) واجتياز بوابة `C.1`.
3. **المرحلة 2 (`Inventory, Suppliers & Recipes`):** بناء الـ 19 جدولاً في `inventory` والـ Triggers الخاصة بها، وأوامر المشتريات والريسبي وحجز الكميات و`setAvailability`، واجتياز بوابة `C.2`.
4. **المرحلة 3 (`Accounting, 35-Account Seed, Triggers & VAT`):** بناء الـ 7 جداول في `accounting`، وزراعة شجرة الحسابات الـ 35 بالكامل، وتفعيل Triggers منع التعديل، ومحرك القيد والضرائب والتقريب والتصدير، واجتياز بوابة `C.3`.
5. **المرحلة 4 (`POS, COD Custody, Handover & KDS Engine`):** بناء الـ 20 جدولاً في `pos` و`kds` والـ Triggers الخاصة بها، وكافة الأوامر التشغيلية وسيناريو اليوم الكامل، واجتياز بوابة `C.4`.
6. **المرحلة 5 (`Desktop UI, LAN Hub & Thermal PrintWorker`):** بناء واجهة Electron + React، والـ `LAN Hub`، و`PrintWorker`، واجتياز معيار الأداء `< 300ms` في بوابة `C.5`.
7. **المرحلة 6 (`Cloud Sync & Owner Mobile PWA`):** ربط `sync_outbox` بـ Supabase وبناء لوحة موبايل المالك واجتياز بوابة `C.6`.

---

## 6. دستور `AGENTS.md` (يُنسخ حرفياً إلى جذر المشروع في المرحلة 0)

```markdown
# AGENTS.md — NexCore ERP Engineering Constitution (v2.5)

You are building **NexCore**, an Agent-Native, CLI-First, Offline-First Modular ERP (Cafe & Restaurant F&B edition).
The founder is a domain expert and non-coder. Always explain your work in plain Egyptian Arabic while keeping technical terms in English.

## 1. Non-Negotiable Architecture, Schema & Financial Rules
- **100% TypeScript Monorepo & 61-Table DDL Fidelity:**
  - Implement all **61 tables**, **16 SQLite triggers**, and **all seed rows** (35 accounts, 7 roles, 66 permissions) strictly as written in **Appendix E** of `nexcore_master_plan_v2.5.md`.
- **Zero Linter / Type Bypass (`noInlineConfig: true`):**
  - `any`, `@ts-ignore`, `eslint-disable`, `vi.mock`, and `jest.mock` are strictly forbidden across `packages/**`, `modules/**`, and `apps/**`.
- **Cryptographic Gate Sign-Off (`acceptance-result.json` -> Reviewer `signoff.json`):**
  - Gate scripts write `acceptance-result.json` only. Only the independent Reviewer (**OpenCode**) runs `node scripts/sign-phase.mjs` to write `signoff.json` with `signature_hmac_sha256` and create an annotated tag `git tag -a phase-N-accepted`.
```

---

## 7. طريقة التشغيل للمؤسس (خطوة بخطوة)

1. احفظ هذا الملف باسم **`nexcore_master_plan_v2.5.md`** داخل فولدر المشروع `nexcore`.
2. افتح الفولدر في **Antigravity (الباني)** وابعت له:
   > `اقرأ ملف nexcore_master_plan_v2.5.md بالكامل والتزم بالسكيما والـ Triggers والـ Seeds في الملحق E وبوابات الملحق C. ابدأ في تنفيذ المرحلة 0 فقط.`
3. بعد انتهاء **Antigravity**، افتح نفس الفولدر في **[anomalyco/opencode](https://github.com/anomalyco/opencode) (المراجع المستقل)** وابعت له:
   > `أنت المراجع الهندسي المستقل (Auditor). شغّل سكربت acceptance/phase-0/run ليتحقق من الـ 13 بنداً ويصدر acceptance-result.json، ثم افحص النتيجة وشغّل node scripts/sign-phase.mjs --phase 0 --result "$NEXCORE_ACCEPTANCE_DIR/phase-0/acceptance-result.json" --out "$NEXCORE_ACCEPTANCE_DIR/phase-0/signoff.json" لتوقيع signoff.json بمفتاح الـ HMAC الخاص بك وإنشاء تاج git tag -a phase-0-accepted واكتبلي التقرير بالعامية المصرية.`

---

# الملاحق الإلزامية

## الملحق A — سجل القرارات المعمارية والمحاسبية (`ADR Registry`)

| الكود       | القرار المعتمد في `v2.5`                                                                                                                                                                                      | الحالة                             |
| :---------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------- |
| **ADR-001** | **محرك SQLite:** تجربة `node:sqlite` المدمج داخل Electron في المرحلة 0؛ والبديل الموثق `better-sqlite3` مع `electron-rebuild` موحّد في `packages/db`.                                                         | يُحسم ويُوثق في Phase 0 بدون `TBD` |
| **ADR-002** | **طوبولوجيا الأوفلاين:** جهاز واحد لكل فرع (`Local Server`) يفتح ملف SQLite ويملك `last_sequence_number` و`sync_outbox`.                                                                                      | معتمد نهائياً                      |
| **ADR-003** | **ملكية الأحداث، العمال الثلاثة، وفك الارتباط المحاسبي:** جداول POS تستخدم `journal_entry_id` اختيارياً مع `accounting_status` ليتمكن الكاشير من العمل أوفلاين بالكامل دون انتظار وحدة المحاسبة.              | معتمد نهائياً                      |
| **ADR-004** | **أمان القاعدة، تشفير PII، والنسخ:** تشفير الهواتف والرقم القومي للعملاء (`phone_encrypted`, `phone_last4`)، ونسخ مشفرة `AES-256-GCM` بـ `salt` و`nonce` مستقلين لكل ملف، وتوكنات `mcp_tokens` قابلة للإلغاء. | معتمد نهائياً                      |
| **ADR-005** | **الخرائط المعمارية:** توليد `Mermaid` داخلي أوفلاين (`docs/diagrams/phase-X.mmd` و`.html`) كشرط قبول إلزامي.                                                                                                 | معتمد نهائياً                      |
| **ADR-006** | **إثبات `defineAction` في المرحلة 0:** تشغيل الـ CLI والـ MCP معاً في المرحلة 0 على أمر `system.ping`.                                                                                                        | معتمد نهائياً                      |
| **ADR-007** | **دقة تكلفة الخامات:** `stock_movements` هو مصدر الحقيقة، و`avg_cost_milli_piasters` هو Materialized Projection مع `stock_valuations` التاريخي.                                                               | معتمد نهائياً                      |
| **ADR-008** | **السياسة الضريبية المحمية بـ Trigger ولقطة السطر:** جدول `branch_tax_policies` محمي بـ `trg_tax_policy_no_update`، وتثبيت الضريبة والخدمة على كل سطر في `order_items`.                                       | معتمد نهائياً                      |
| **ADR-009** | **التقريب النقدي على إجمالي الفاتورة:** يُطبق مرة واحدة على إجمالي الفاتورة في `orders.rounding_piasters` ويُرحل لـ `rounding_gain_loss`.                                                                     | معتمد نهائياً                      |
| **ADR-010** | **حجز الكميات ودورة الـ 86:** حساب `available_to_sell` مع جدول تاريخ `item_availability_log` وTrigger `trg_manual_86_requires_approval`.                                                                      | معتمد نهائياً                      |

## الملحق B — خريطة الحركة ⬅️ القيد المحاسبي الكاملة (`Complete Accounting Posting Map` — 22 قيداً)

| # | الحركة التشغيلية | الطرف المدين (`Debit` `system_role`) | الطرف الدائن (`Credit` `system_role`) |
| :--- | :--- | :--- | :--- |
| 1 | **قيد الأرصدة الافتتاحية (`openingBalance.set`)** | الأصول (`main_safe` / `inventory_asset` / `bank_card_pos`...) | `owner_capital` + الالتزامات (`supplier_payable`...) |
| 2 | **بيعة مباشرة (نقدي / فيزا / محفظة / إنستاباي / منصة)** | الوعاء المستلم (`cash_drawer` / `bank_card_pos` / `mobile_wallet` / `instapay` / `aggregator_receivable`) + `discounts_allowed` + `rounding_gain_loss` (إن بالنقص) | `sales_revenue_<channel>` (صافي) + `service_charge_revenue` + `delivery_fee_revenue` + `vat_output_payable` + `tips_payable` + `rounding_gain_loss` (إن بالزيادة) |
| 3 | **بيعة دليفري دفع عند الاستلام (`cod_sale`)** | `driver_custody` (بقيمة الفاتورة الإجمالية) + `discounts_allowed` + `rounding_gain_loss` (إن بالنقص) | `sales_revenue_delivery` + `delivery_fee_revenue` + `vat_output_payable` + `tips_payable` + `rounding_gain_loss` (إن بالزيادة) |
| 4 | **خصم مخزون البيعة (`pos.sale_completed`)** | `cogs_food_cost` | `inventory_asset` |
| 5 | **تغذية درج الكاشير من الخزنة (`drawer_topup`)** | `cash_drawer` | `main_safe` |
| 6 | **توريد من الدرج للخزنة (`shift.deposit`)** | `main_safe` / `bank_card_pos` | `cash_drawer` |
| 7 | **عكس توريد خاطئ (`shift.reverseDeposit`)** | `cash_drawer` | `main_safe` / `bank_card_pos` |
| 8 | **صرف إكراميات للموظفين (`shift.tipPayout`)** | `tips_payable` | `cash_drawer` (للنقدي) أو `main_safe` (لغير النقدي) |
| 9 | **شراء خامة بفاتورة مورد (`recordPurchase`)** | `inventory_asset` (الصافي) + `vat_input_receivable` | `supplier_payable` (مع `subledger_entity_type='supplier'`) |
| 10 | **عكس فاتورة شراء (`purchase_reversal`)** | `supplier_payable` | `inventory_asset` + `vat_input_receivable` |
| 11 | **سداد مورد (`purchase.settle`)** | `supplier_payable` | `main_safe` / `bank_card_pos` / `instapay` |
| 12 | **تسجيل هالك مباشر (`recordWaste`)** | `waste_expense` | `inventory_asset` |
| 13 | **إلغاء قبل التحضير (`void_before_prep` لطلب مدفوع مقدماً)** | عكس الإيراد + `vat_output_payable` | الوعاء المالي أو `driver_custody` *(بدون أثر على `cogs_food_cost` أو المخزون)* |
| 14 | **إلغاء بعد التحضير (`void_after_prep`)** | عكس الإيراد + `vat_output_payable` + `waste_expense` | الوعاء المالي (أو `driver_custody` للـ COD) + `cogs_food_cost` |
| 15 | **استرجاع مع إرجاع للمخزن (`refund` بـ `restock = 1`)** | عكس الإيراد + `vat_output_payable` + `inventory_asset` | الوعاء المالي المردود منه (بنفس `payment_method`) + `cogs_food_cost` |
| 16 | **استرجاع مع إعدام/هالك (`refund` بـ `restock = 0`)** | عكس الإيراد + `vat_output_payable` + `waste_expense` | الوعاء المالي المردود منه (بنفس `payment_method`) + `cogs_food_cost` |
| 17 | **فرق جرد مخزني (`reconcile`)** | في العجز: `inventory_waste_adjustment` / في الزيادة: `inventory_asset` | في العجز: `inventory_asset` / في الزيادة: `inventory_waste_adjustment` |
| 18 | **مصروف يومي (`expense.record`)** | حساب الفئة من `expense_categories` (`operating_expense`) | الوعاء المسدد منه (`cash_drawer` / `main_safe` / `instapay` / `mobile_wallet`) |
| 19 | **تحصيل نقدية الدليفري من الطيار (`settleCourier`)** | `cash_drawer` | `driver_custody` |
| 20 | **عجز طيار دليفري معتمد (`recordShortage`)** | `employee_shortage_receivable` (مع `subledger_entity_type='courier'`) | `driver_custody` |
| 21 | **تسوية وتحصيل منصة توصيل (`aggregator.reconcile`)** | `bank_card_pos` أو `main_safe` (الصافي) + `aggregator_commission_expense` | `aggregator_receivable` (الإجمالي) |
| 22 | **عجز / زيادة وردية (`closeBlind` / `resolveDiscrepancy`)** | في العجز: `variance_<method>` أو `employee_shortage_receivable` / في الزيادة: الوعاء المالي | في العجز: الوعاء المالي / في الزيادة: `variance_<method>` أو `shift_over_short` |

## الملحق C — بوابات القبول الآلية لجميع المراحل بأوامر شل نقية 100% (`Phases 0–6 Pure Shell Acceptance Gates`)

> **قاعدة التنفيذ الآلي (البنود 0-1 إلى 0-7، 63، 68، 69، 83):** لتجنب أي التباس في علامات الهروب داخل جداول الماركداون، يعرض كل قسم أدناه جدول البنود ومعرفاتها متبوعاً ببلوك كود ```` ```bash ```` نقي 100% يمثل محتوى سكربت `acceptance/phase-N/run` الحرفي لتلك المرحلة.

### دالة الفحص النصي الصارمة (`scripts/lint-forbidden.sh` — البند 63)
```bash
#!/usr/bin/env bash
set -euo pipefail
command -v rg >/dev/null || { echo "FAIL: rg missing"; exit 2; }
mkdir -p packages modules apps
scan() {
  local pattern="$1"
  local extra_args="${2:-}"
  set +e
  out=$(rg -n --no-heading $extra_args "$pattern" packages modules apps)
  rc=$?
  set -e
  if [ $rc -eq 1 ]; then return 0; fi
  if [ $rc -eq 0 ]; then echo "FAIL: Forbidden pattern $pattern"; echo "$out"; return 1; fi
  echo "ERROR: rg failed with rc=$rc"; return 1
}
scan 'eslint-disable|@ts-ignore|vi\.mock|jest\.mock' || exit 1
scan '@ts-expect-error' "-g !**/*.test-d.ts" || exit 1
```

### C.0 بوابة قبول المرحلة 0 (`acceptance/phase-0/run` — 13 بنداً إلزامياً)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من نظافة شجرة Git وتثبيت الحزم بـ `--frozen-lockfile` | `0` | شجرة نظيفة وتطابق الـ lockfile (`GATE-P0-01`). |
| **2** | فحص الأنواع `pnpm typecheck` | `0` | صفر أخطاء TypeScript (`GATE-P0-02`). |
| **3** | تشغيل `pnpm lint` و`bash scripts/lint-forbidden.sh` | `0` | صفر أخطاء Lint وصفر التفاف أو Mocks (`GATE-P0-03`). |
| **4** | تشغيل اختبارات المرحلة 0 وإخراج تقرير `junit.xml` في `NEXCORE_ACCEPTANCE_DIR` | `0` | نجاح كافة اختبارات Vitest (`P0-T01` إلى `P0-T04`). |
| **5** | تشغيل `nexcore system.ping --json` والتحقق من استجابة JSON | `0` | يرجع JSON سليم يحتوي على `"ok":true` (`P0-T01`). |
| **6** | اختبار `system.ping --dry-run` ثم التشغيل الفعلي على قاعدة مؤقتة (`mktemp -d`) وفحص `audit_logs` | `0` | `--dry-run` يترك `audit_logs` صفر، والتشغيل الفعلي يضيف `+1` صف (`P0-T02`). |
| **7** | تشغيل `system.ping` مرتين بنفس `idempotency_key` | `0` | المرة الأولى `deduplicated:false` والثانية `deduplicated:true` (`P0-T03`). |
| **8** | تشغيل اختبارات نقاط حقن الكراش (`before-commit` و`after-commit-before-outbox`) | `0` | نقاط حقن الكراش المحددة تمر بنجاح على جداول `core` (`P0-T04`). |
| **9** | تشغيل `nexcore mcp serve` على `127.0.0.1` واختبار رفض الطلب بدون توكن وقبوله بالتوكن | `0` | رفض الاتصال بدون توكن وعرض `system.ping` بالتوكن (`GATE-P0-09`). |
| **10** | كلون نظيف: مسح `node_modules` ثم `pnpm install --frozen-lockfile && pnpm verify` | `0` | نجاح الكلون النظيف وأمر `pnpm verify` (`GATE-P0-10`). |
| **11** | تشغيل `scripts/verify-manifest.mjs` لمطابقة `feature_list.json` مع `junit.xml` | `0` | وجود جميع `P0-T01..P0-T04` بحالة `passed` (`GATE-P0-11`). |
| **12** | فحص وجود `docs/diagrams/phase-0.mmd` و`docs/diagrams/phase-0.html` | `0` | وجود خريطة `Mermaid` الداخلية (`GATE-P0-12`). |
| **13** | فحص خلو `ADR-001` و`ADR-002` من `TBD` وكتابة `acceptance-result.json` وفحص نظافة الشجرة | `0` | كتابة `acceptance-result.json` وبقاء شجرة الكود نظيفة (`GATE-P0-13`). |

السكربت التنفيذي الحرفي لبوابة المرحلة 0 (`acceptance/phase-0/run`):
```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

# 1. Clean tree & frozen lockfile
test -z "$(git status --porcelain)"
corepack enable && pnpm install --frozen-lockfile

# 2. Typecheck
pnpm typecheck

# 3. Lint & forbidden patterns
pnpm lint && bash scripts/lint-forbidden.sh

# 4. Run tests with JUnit report
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-0"
pnpm test -- --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-0/junit.xml"

# 5. CLI ping JSON
pnpm --silent nexcore system.ping --json | grep -q '"ok":true'

# 6. Dry-run vs real execution on isolated temp DB
NEXCORE_DB="$TMP_DIR/p0.db" pnpm db:migrate
NEXCORE_DB="$TMP_DIR/p0.db" pnpm --silent nexcore system.ping --json --dry-run | grep -q '"dryRun":true'
test "$(sqlite3 "$TMP_DIR/p0.db" 'SELECT COUNT(*) FROM audit_logs')" -eq 0
NEXCORE_DB="$TMP_DIR/p0.db" pnpm --silent nexcore system.ping --json >/dev/null
test "$(sqlite3 "$TMP_DIR/p0.db" "SELECT COUNT(*) FROM audit_logs WHERE action_name='system.ping'")" -eq 1

# 7. Idempotency check
KEY="ping-$(date +%s)"
NEXCORE_DB="$TMP_DIR/p0.db" pnpm --silent nexcore system.ping --json --idempotency-key="$KEY" | grep -q '"deduplicated":false'
NEXCORE_DB="$TMP_DIR/p0.db" pnpm --silent nexcore system.ping --json --idempotency-key="$KEY" | grep -q '"deduplicated":true'

# 8. Crash recovery injection points
NEXCORE_CRASH_AT=before-commit pnpm vitest run packages/core/test/crash-recovery.test.ts
NEXCORE_CRASH_AT=after-commit-before-outbox pnpm vitest run packages/core/test/crash-recovery.test.ts

# 9. Localhost MCP server auth check
MCP_TEST_TOKEN="tok-$(date +%s)"
pnpm nexcore mcp serve --host 127.0.0.1 --port 3100 --token "$MCP_TEST_TOKEN" &
MCP_PID=$!
MCP_READY=0
for _ in $(seq 1 40); do
  if curl -s -o /dev/null http://127.0.0.1:3100/tools/list; then
    MCP_READY=1
    break
  fi
  sleep 0.25
done
test "$MCP_READY" -eq 1
! curl -sf http://127.0.0.1:3100/tools/list >/dev/null
curl -sf -H "Authorization: Bearer $MCP_TEST_TOKEN" http://127.0.0.1:3100/tools/list | grep -q 'system.ping'
kill "$MCP_PID" 2>/dev/null || true
wait "$MCP_PID" 2>/dev/null || true

# 10. Clean install & pnpm verify
rm -rf node_modules packages/*/node_modules
pnpm install --frozen-lockfile && pnpm verify

# 11. Verify manifest against JUnit XML
node scripts/verify-manifest.mjs --phase 0 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-0/junit.xml"

# 12. Verify offline Mermaid diagrams
test -s docs/diagrams/phase-0.mmd && test -s docs/diagrams/phase-0.html

# 13. Verify ADRs and write acceptance-result.json
test -s docs/adr/ADR-001-sqlite.md && test -s docs/adr/ADR-002-topology.md
! grep -qi 'TBD' docs/adr/ADR-00*.md
node scripts/write-acceptance-result.mjs --phase 0 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-0/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-0/acceptance-result.json"
test -z "$(git status --porcelain)"
```

### C.1 بوابة قبول المرحلة 1 (`acceptance/phase-1/run` — 7 بنود إلزامية)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من توقيع المرحلة 0 (`verify-signoff.mjs`) ونظافة الشجرة وتشغيل `pnpm verify` | `0` | تطابق توقيع `HMAC` وتاج `phase-0-accepted` (`GATE-P1-01`). |
| **2** | اختبار `Argon2id` والقفل التدريجي (5 و10 و15 محاولة) وفشل إدخال FK وهمي (`PRAGMA foreign_keys = ON`) | `0` | نجاح القفل وفكه بـ `core.rbac.override` ورفض FK غير موجود (`P1-T01`). |
| **3** | اختبار زراعة الـ 7 أدوار والـ 66 صلاحية وأن لكل دور تشغيلي صلاحياته، ومنع `ai_agent` من الكتابة | `0` | كل دور من الأدوار الـ 7 له صلاحيات مزروعة، ورفض كتابة `ai_agent` (`P1-T02`). |
| **4** | اختبار `EventOutboxWorker`: ترتيب `sequence_num`، و`dead_letter`، و`replay`، والاسترجاع الدوري | `0` | نجاح `core.outbox.replay` واستعادة `processing` إلى `pending` (`P1-T03`). |
| **5** | اختبار الترحيل والرجوع الفعلي `pnpm db:migrate && pnpm db:rollback && pnpm db:migrate` | `0` | نجاح الرجوع للنسخة السابقة وتسجيل الزمن في `audit_logs` (`P1-T04`). |
| **6** | اختبار تشفير النسخ الاحتياطي (`salt`, `nonce`)، وفشل المفتاح الخاطئ، والاسترجاع الفعلي `core.backup.restore` | `0` | أول 16 بايت لا تساوي `SQLite format 3`، ونجاح الاسترجاع و`auto-prune` (`P1-T05`). |
| **7** | فحص خريطة المرحلة 1 ومطابقة `junit.xml` وكتابة `acceptance-result.json` | `0` | بقاء شجرة الكود نظيفة تماماً (`GATE-P1-07`). |

```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
node scripts/verify-signoff.mjs --phase 0
test -z "$(git status --porcelain)"
pnpm verify && bash scripts/lint-forbidden.sh
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-1"
pnpm test --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-1/junit.xml"
pnpm vitest run packages/core/test/pin-lockout-argon2.test.ts
pnpm vitest run packages/core/test/rbac-seeds-and-mcp-tokens.test.ts
pnpm vitest run packages/core/test/outbox-worker-recovery.test.ts
pnpm db:migrate && pnpm db:rollback && pnpm db:migrate
pnpm vitest run packages/core/test/backup-encryption-restore-prune.test.ts
test -s docs/diagrams/phase-1.mmd && test -s docs/diagrams/phase-1.html
node scripts/verify-manifest.mjs --phase 1 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-1/junit.xml"
node scripts/write-acceptance-result.mjs --phase 1 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-1/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-1/acceptance-result.json"
test -z "$(git status --porcelain)"
```

### C.2 بوابة قبول المرحلة 2 (`acceptance/phase-2/run` — 6 بنود إلزامية)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من توقيع المرحلة 1 ونظافة الشجرة وتشغيل `pnpm verify` | `0` | تطابق توقيع المرحلة 1 ونجاح الفحوصات الأساسية (`GATE-P2-01`). |
| **2** | اختبار دقة الميللي قرش عبر 300 طلب ومنع تكرار الريسبي `UNIQUE(parent_item_id, variant_key)` | `0` | فرق التكلفة المطلق `<= 1000` ميللي قرش (`P2-T01`). |
| **3** | اختبار `recordPurchase` وفصل `vat_input_receivable` ورفض الفاتورة المكررة وسداد المورد | `0` | رفض الفاتورة المكررة لنفس المورد وإثبات الذمة (`P2-T02`). |
| **4** | اختبار `inventory.item.setAvailability` وTrigger موافقة المدير لـ `manual_86` وسجل `item_availability_log` | `0` | رفض `manual_86` بدون مدير وقبوله بدور مدير (`P2-T03`). |
| **5** | اختبار `inventory.stock.reconcile` ولقطة `stock_valuations` وTrigger منع تعديل `stock_movements` | `0` | إعادة بناء الـ Projection وحماية الحركات بـ `ABORT` (`P2-T04`). |
| **6** | تشغيل استرجاع النسخة الفعلي `core.backup.restore` وكتابة `acceptance-result.json` | `0` | نجاح الاسترجاع الفعلي وبقاء الشجرة نظيفة (`GATE-P2-06`). |

```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
node scripts/verify-signoff.mjs --phase 1
test -z "$(git status --porcelain)"
pnpm verify && bash scripts/lint-forbidden.sh
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-2"
pnpm test --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-2/junit.xml"
pnpm vitest run modules/inventory/test/recipe-milli-piasters.test.ts
pnpm vitest run modules/inventory/test/purchase-invoice-unique.test.ts
pnpm vitest run modules/inventory/test/availability-and-86-triggers.test.ts
pnpm vitest run modules/inventory/test/reconcile-and-valuations.test.ts
pnpm vitest run packages/core/test/backup-restore-gate.test.ts
test -s docs/diagrams/phase-2.mmd && test -s docs/diagrams/phase-2.html
node scripts/verify-manifest.mjs --phase 2 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-2/junit.xml"
node scripts/write-acceptance-result.mjs --phase 2 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-2/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-2/acceptance-result.json"
test -z "$(git status --porcelain)"
```

### C.3 بوابة قبول المرحلة 3 (`acceptance/phase-3/run` — 7 بنود إلزامية)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من توقيع المرحلة 2 ونظافة الشجرة وتشغيل `pnpm verify` | `0` | تطابق توقيع المرحلة 2 ونجاح الفحوصات الأساسية (`GATE-P3-01`). |
| **2** | اختبار زراعة الـ 35 حساباً وحارس إقلاع `system_role` وتوازن `openingBalance.set` | `0` | `SELECT COUNT(*) FROM accounts = 35` وتوازن ميزان المراجعة (`P3-T01`). |
| **3** | اختبار الخطوات الـ 5 للضريبة والخدمة (`12768` قرش) وTriggers حماية السياسة والقيود | `0` | إجمالي الضريبة `1568` قرش وفشل `UPDATE/DELETE` بـ `ABORT` (`P3-T02`). |
| **4** | اختبار التقريب النقدي على إجمالي الفاتورة وسقف مصروفات الدرج `drawer_expense_max_piasters` | `0` | ترحيل فرق التقريب لـ `rounding_gain_loss` وشرط المدير للمصروف الكبير (`P3-T03`). |
| **5** | اختبار `period.close` وTrigger `trg_journal_entries_closed_period` وقيد الاسترجاع في الفترة المفتوحة | `0` | رفض `INSERT` قيد في فترة مغلقة وقبول الاسترجاع في المفتوحة (`P3-T04`). |
| **6** | اختبار `dailyExport` (`CSV`/`XLSX`) وتقرير `vat` | `0` | تطابق ملفات التصدير وتقرير الضرائب مع قيود اليومية (`P3-T05`). |
| **7** | تشغيل استرجاع النسخة الفعلي `core.backup.restore` وكتابة `acceptance-result.json` | `0` | نجاح الاسترجاع الفعلي وبقاء الشجرة نظيفة (`GATE-P3-07`). |

```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
node scripts/verify-signoff.mjs --phase 2
test -z "$(git status --porcelain)"
pnpm verify && bash scripts/lint-forbidden.sh
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-3"
pnpm test --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-3/junit.xml"
pnpm vitest run modules/accounting/test/chart-35-seed-and-equity.test.ts
pnpm vitest run modules/accounting/test/vat-service-5step-and-triggers.test.ts
pnpm vitest run modules/accounting/test/rounding-and-drawer-expense-cap.test.ts
pnpm vitest run modules/accounting/test/period-close-and-cross-refund.test.ts
pnpm vitest run modules/accounting/test/daily-export-and-vat-report.test.ts
pnpm vitest run packages/core/test/backup-restore-gate.test.ts
test -s docs/diagrams/phase-3.mmd && test -s docs/diagrams/phase-3.html
node scripts/verify-manifest.mjs --phase 3 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-3/junit.xml"
node scripts/write-acceptance-result.mjs --phase 3 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-3/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-3/acceptance-result.json"
test -z "$(git status --porcelain)"
```

### C.4 بوابة قبول المرحلة 4 (`acceptance/phase-4/run` — 8 بنود إلزامية)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من توقيع المرحلة 3 ونظافة الشجرة وتشغيل `pnpm verify` | `0` | تطابق توقيع المرحلة 3 ونجاح الفحوصات الأساسية (`GATE-P4-01`). |
| **2** | اختبار `fireItems`, `refirePrep` (`superseded`), `pos.item.set86`, والبيع بالسالب، وإلغاء تذكرة KDS | `0` | تحول التذكرة القديمة لـ `superseded` عند `refirePrep` ولـ `voided` عند الإلغاء (`P4-T01`). |
| **3** | اختبار `splitCheck` (`'split_parent'`)، و`mergeOrders` (`'merged'`)، ولقطة الضريبة على السطر، وتوازن الدفع المختلط | `0` | استبعاد الأب من الإيراد وتطابق مجموع المدفوعات مع الفاتورة (`P4-T02`). |
| **4** | اختبار سقف الخصم الفردي من `roles.max_order_discount_bps` والسقف التجميعي للوردية | `0` | رفض تجاوز سقف الكاشير بدون PIN المدير (`P4-T03`). |
| **5** | اختبار اشتقاق `void_stage` آلياً وفرض تطابق `payment_method` في الاسترجاع عبر Trigger ومعامل `restock` | `0` | اشتقاق المرحلة برمجياً ونجاح `trg_refund_same_payment_method` (`P4-T04`). |
| **6** | اختبار `driver_custody`, `settleCourier` (وتوليد `courier_shortages` للفرق)، وحارس `closeBlind` | `0` | فشل تسوية غير الـ `COD` بـ `ABORT` ومنع إغلاق الوردية لـ `COD` مسلم غير مسوى (`P4-T05`). |
| **7** | تشغيل سيناريو اليوم الكامل من الـ CLI ومطابقة `reconcile.outbox` | `0` | تطابق كافة الأرصدة ومعادلات `expected_*` بالقرش (`P4-T06`). |
| **8** | تشغيل استرجاع النسخة الفعلي `core.backup.restore` وكتابة `acceptance-result.json` | `0` | نجاح الاسترجاع الفعلي وبقاء الشجرة نظيفة (`GATE-P4-08`). |

```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
node scripts/verify-signoff.mjs --phase 3
test -z "$(git status --porcelain)"
pnpm verify && bash scripts/lint-forbidden.sh
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-4"
pnpm test --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-4/junit.xml"
pnpm vitest run modules/pos/test/fire-refire-86-and-void-kds.test.ts
pnpm vitest run modules/pos/test/split-merge-and-tax-snapshot.test.ts
pnpm vitest run modules/pos/test/discount-caps-from-seed.test.ts
pnpm vitest run modules/pos/test/void-stages-and-refund-same-method.test.ts
pnpm vitest run modules/pos/test/cod-custody-and-outbox-guards.test.ts
pnpm vitest run modules/pos/test/full-day-e2e-scenario.test.ts
pnpm vitest run packages/core/test/backup-restore-gate.test.ts
test -s docs/diagrams/phase-4.mmd && test -s docs/diagrams/phase-4.html
node scripts/verify-manifest.mjs --phase 4 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-4/junit.xml"
node scripts/write-acceptance-result.mjs --phase 4 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-4/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-4/acceptance-result.json"
test -z "$(git status --porcelain)"
```

### C.5 بوابة قبول المرحلة 5 (`acceptance/phase-5/run` — 4 بنود إلزامية)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من توقيع المرحلة 4 ونظافة الشجرة وتشغيل `pnpm verify` | `0` | تطابق توقيع المرحلة 4 ونجاح الفحوصات الأساسية (`GATE-P5-01`). |
| **2** | تشغيل `pnpm bench:pos` واختبار استرجاع مهام الطباعة العالقة عبر `printing_started_at` | `0` | زمن `payAndComplete` عند `P95 < 300ms` واسترجاع المهام العالقة (`P5-T01`). |
| **3** | اختبار أمان `LAN Hub` (`device_token`) وبث التذاكر والإلغاءات لشاشة `KDS` أوفلاين | `0` | رفض أي اتصال بدون توكن جهاز مسجل (`P5-T02`). |
| **4** | تشغيل استرجاع النسخة الفعلي `core.backup.restore` وكتابة `acceptance-result.json` | `0` | نجاح الاسترجاع الفعلي وبقاء الشجرة نظيفة (`GATE-P5-04`). |

```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
node scripts/verify-signoff.mjs --phase 4
test -z "$(git status --porcelain)"
pnpm verify && bash scripts/lint-forbidden.sh
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-5"
pnpm test --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-5/junit.xml"
pnpm bench:pos && pnpm vitest run apps/desktop/test/print-worker-recovery.test.ts
pnpm vitest run apps/desktop/test/lan-hub-kds-offline.test.ts
pnpm vitest run packages/core/test/backup-restore-gate.test.ts
test -s docs/diagrams/phase-5.mmd && test -s docs/diagrams/phase-5.html
node scripts/verify-manifest.mjs --phase 5 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-5/junit.xml"
node scripts/write-acceptance-result.mjs --phase 5 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-5/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-5/acceptance-result.json"
test -z "$(git status --porcelain)"
```

### C.6 بوابة قبول المرحلة 6 (`acceptance/phase-6/run` — 3 بنود إلزامية)

| # | وظيفة البند الفعلي في السكربت | `exit` | معيار النجاح والمعرف (`test_id` / `GATE_ID`) |
| :--- | :--- | :--- | :--- |
| **1** | التحقق من توقيع المرحلة 5 ونظافة الشجرة وتشغيل `pnpm verify` | `0` | تطابق توقيع المرحلة 5 ونجاح الفحوصات الأساسية (`GATE-P6-01`). |
| **2** | اختبار المزامنة السحابية (`sync_outbox` ⬅️ PostgreSQL/Supabase) بعد انقطاع وعودة الاتصال | `0` | صفر سجلات مكررة وتطابق لوحة المالك (`Owner PWA`) بالقرش (`P6-T01`). |
| **3** | تشغيل استرجاع النسخة الفعلي `core.backup.restore` وكتابة `acceptance-result.json` | `0` | نجاح الاسترجاع النهائي وبقاء الشجرة نظيفة (`GATE-P6-03`). |

```bash
#!/usr/bin/env bash
set -euo pipefail
export NEXCORE_ACCEPTANCE_DIR="${NEXCORE_ACCEPTANCE_DIR:-$HOME/nexcore-acceptance}"
node scripts/verify-signoff.mjs --phase 5
test -z "$(git status --porcelain)"
pnpm verify && bash scripts/lint-forbidden.sh
mkdir -p "$NEXCORE_ACCEPTANCE_DIR/phase-6"
pnpm test --reporter=junit --outputFile="$NEXCORE_ACCEPTANCE_DIR/phase-6/junit.xml"
pnpm vitest run packages/sync-engine/test/cloud-sync-idempotency.test.ts
pnpm vitest run packages/core/test/backup-restore-gate.test.ts
test -s docs/diagrams/phase-6.mmd && test -s docs/diagrams/phase-6.html
node scripts/verify-manifest.mjs --phase 6 --manifest feature_list.json --junit "$NEXCORE_ACCEPTANCE_DIR/phase-6/junit.xml"
node scripts/write-acceptance-result.mjs --phase 6 --junit "$NEXCORE_ACCEPTANCE_DIR/phase-6/junit.xml" --out "$NEXCORE_ACCEPTANCE_DIR/phase-6/acceptance-result.json"
test -z "$(git status --porcelain)"
```

## الملحق D — سياسة النسخ الاحتياطي، التشفير (`salt` + `nonce`)، والجدولة (`Cron`)

* **التشفير والتحقق (`AES-256-GCM`):** لكل نسخة مشفرة يُولد `salt` عشوائي (16 بايت) لاشتقاق المفتاح بـ `Argon2id` من `backup_passphrase` الفرع، و`nonce` عشوائي (12 بايت) يُخزنان في `backups_log` وفي ترويسة الملف المشفر. يُفحص آلياً أن أول 16 بايت من الملف لا تساوي `SQLite format 3` (`encryption_verified = 1`).
* **الجدولة الآلية المنتجة لجميع الأنواع الأربعة:**
  1. كل 15 دقيقة: `core.backup.run --type quarter_hourly_local` (`RPO محلي <= 15m`).
  2. كل ساعة (دقيقة 00): `core.backup.run --type hourly_encrypted` على المسار الخارجي (`RPO خارجي <= 1h` = `3600000ms`).
  3. يومياً الساعة `02:00` صباحاً: `core.backup.runDaily` ينتج نسخة `daily_encrypted`.
  4. أول كل شهر الساعة `03:00` صباحاً: `core.backup.runMonthly` ينتج نسخة `monthly_encrypted`.

---

## الملحق E — السكيما الكاملة (61 جدولاً) + الـ Seeds الإلزامية + الـ Triggers (16 Trigger)

### E.1 سكيما جداول المرحلة 1 — `packages/core` (15 جدولاً)

```sql
CREATE TABLE organizations (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  default_currency TEXT NOT NULL DEFAULT 'EGP',
  created_at TEXT NOT NULL
);

CREATE TABLE branches (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_local_server INTEGER NOT NULL DEFAULT 0 CHECK (is_local_server IN (0, 1)),
  shift_shortage_tolerance_piasters INTEGER NOT NULL DEFAULT 1000 CHECK (shift_shortage_tolerance_piasters >= 0),
  cashier_max_shift_discount_piasters INTEGER NOT NULL DEFAULT 20000 CHECK (cashier_max_shift_discount_piasters >= 0),
  drawer_expense_max_piasters INTEGER NOT NULL DEFAULT 50000 CHECK (drawer_expense_max_piasters >= 0),
  created_at TEXT NOT NULL
);

CREATE TABLE branch_tax_policies (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  tax_rate_bps INTEGER NOT NULL DEFAULT 1400 CHECK (tax_rate_bps >= 0),
  service_charge_bps INTEGER NOT NULL DEFAULT 1200 CHECK (service_charge_bps >= 0),
  service_charge_scope TEXT NOT NULL DEFAULT 'dine_in' CHECK (service_charge_scope IN ('dine_in', 'none')),
  service_base_config TEXT NOT NULL DEFAULT 'net_after_discount' CHECK (service_base_config IN ('net_after_discount', 'gross')),
  price_includes_tax INTEGER NOT NULL DEFAULT 1 CHECK (price_includes_tax IN (0, 1)),
  cash_rounding_step_piasters INTEGER NOT NULL DEFAULT 5 CHECK (cash_rounding_step_piasters IN (1, 5, 10, 25, 50, 100)),
  effective_from TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (branch_id, policy_version)
);

CREATE TABLE devices (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  device_type TEXT NOT NULL CHECK (device_type IN ('server', 'pos', 'kds', 'backoffice')),
  device_token_hash TEXT NOT NULL,
  last_sequence_number INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence_number >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE roles (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('owner', 'manager', 'cashier', 'barista', 'courier', 'accountant', 'ai_agent')),
  name TEXT NOT NULL,
  max_order_discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (max_order_discount_bps BETWEEN 0 AND 10000)
);

CREATE TABLE permissions (
  code TEXT PRIMARY KEY NOT NULL,
  module TEXT NOT NULL CHECK (module IN ('core', 'inventory', 'accounting', 'pos', 'kds')),
  description TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id),
  permission_code TEXT NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT REFERENCES branches(id),
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT,
  pin_code_hash TEXT NOT NULL,
  pin_failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (pin_failed_attempts >= 0),
  pin_locked_until TEXT,
  role_id TEXT NOT NULL REFERENCES roles(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE mcp_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  issued_by_user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE enabled_modules (
  module_id TEXT NOT NULL CHECK (module_id IN ('inventory', 'accounting', 'pos', 'kds')),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  config_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (module_id, branch_id)
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  timestamp TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  actor_id TEXT REFERENCES users(id),
  device_id TEXT REFERENCES devices(id),
  action_name TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  idempotency_key TEXT NOT NULL,
  deduplicated_of_audit_id TEXT REFERENCES audit_logs(id),
  override_by_user_id TEXT REFERENCES users(id),
  CHECK (actor_type <> 'user' OR (actor_id IS NOT NULL AND device_id IS NOT NULL))
);

CREATE TABLE event_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  shift_id TEXT REFERENCES shifts(id), -- يُنشأ جدول shifts قبل event_outbox في الترحيل المعتمد
  sequence_num INTEGER NOT NULL CHECK (sequence_num >= 1),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'dead_letter', 'escalated')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  retry_after TEXT,
  created_at TEXT NOT NULL,
  processed_at TEXT,
  error TEXT,
  UNIQUE (aggregate_id, sequence_num)
);

CREATE TABLE sync_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  action_name TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced', 'failed')),
  created_at TEXT NOT NULL,
  synced_at TEXT,
  error TEXT
);

CREATE TABLE backups_log (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  backup_type TEXT NOT NULL CHECK (backup_type IN ('quarter_hourly_local', 'hourly_encrypted', 'daily_encrypted', 'monthly_encrypted', 'pre_migration')),
  file_path TEXT NOT NULL,
  salt TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  sha256_checksum TEXT NOT NULL,
  row_count_snapshot_json TEXT NOT NULL,
  encryption_verified INTEGER NOT NULL DEFAULT 0 CHECK (encryption_verified IN (0, 1)),
  verified_restore INTEGER NOT NULL DEFAULT 0 CHECK (verified_restore IN (0, 1)),
  restore_device_id TEXT REFERENCES devices(id),
  rpo_ms INTEGER NOT NULL CHECK (rpo_ms <= 3600000),
  rto_ms INTEGER NOT NULL CHECK (rto_ms <= 14400000),
  restore_duration_ms INTEGER,
  pruned_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT NOT NULL,
  branch_id TEXT NOT NULL DEFAULT 'GLOBAL',
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (key, branch_id)
);
```

### E.2 سكيما جداول المرحلة 2 — `modules/inventory` (19 جدولاً)

```sql
CREATE TABLE warehouses (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  is_default_prep_warehouse INTEGER NOT NULL DEFAULT 0 CHECK (is_default_prep_warehouse IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE suppliers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  tax_id TEXT,
  payment_terms TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE items (
  id TEXT PRIMARY KEY NOT NULL,
  sku TEXT NOT NULL UNIQUE,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  item_type TEXT NOT NULL CHECK (item_type IN ('raw_ingredient', 'recipe_item', 'ready_item')),
  base_unit TEXT NOT NULL CHECK (base_unit IN ('gram', 'ml', 'piece')),
  purchase_unit_name TEXT NOT NULL,
  conversion_to_base INTEGER NOT NULL DEFAULT 1 CHECK (conversion_to_base >= 1),
  avg_cost_milli_piasters INTEGER NOT NULL DEFAULT 0 CHECK (avg_cost_milli_piasters >= 0),
  cost_remainder_milli_piasters INTEGER NOT NULL DEFAULT 0,
  sale_price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (sale_price_piasters >= 0),
  reorder_level_base_units INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level_base_units >= 0),
  prep_station TEXT NOT NULL DEFAULT 'none' CHECK (prep_station IN ('bar', 'kitchen', 'none')),
  vat_applicable INTEGER NOT NULL DEFAULT 1 CHECK (vat_applicable IN (0, 1)),
  auto_86_on_zero_stock INTEGER NOT NULL DEFAULT 0 CHECK (auto_86_on_zero_stock IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE item_variants (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id),
  name TEXT NOT NULL,
  price_delta_piasters INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE modifier_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  min_select INTEGER NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select INTEGER NOT NULL DEFAULT 1 CHECK (max_select >= min_select)
);

CREATE TABLE modifiers (
  id TEXT PRIMARY KEY NOT NULL,
  group_id TEXT NOT NULL REFERENCES modifier_groups(id),
  name TEXT NOT NULL,
  modifier_behavior TEXT NOT NULL CHECK (modifier_behavior IN ('add', 'free_note', 'exclude')),
  price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (price_piasters >= 0),
  linked_ingredient_item_id TEXT REFERENCES items(id),
  linked_quantity_base_units INTEGER NOT NULL DEFAULT 0 CHECK (linked_quantity_base_units >= 0)
);

CREATE TABLE item_modifier_groups (
  item_id TEXT NOT NULL REFERENCES items(id),
  group_id TEXT NOT NULL REFERENCES modifier_groups(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, group_id)
);

CREATE TABLE recipes (
  id TEXT PRIMARY KEY NOT NULL,
  parent_item_id TEXT NOT NULL REFERENCES items(id),
  variant_id TEXT REFERENCES item_variants(id),
  variant_key TEXT NOT NULL DEFAULT 'BASE',
  notes TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (parent_item_id, variant_key)
);

CREATE TABLE recipe_lines (
  id TEXT PRIMARY KEY NOT NULL,
  recipe_id TEXT NOT NULL REFERENCES recipes(id),
  parent_item_id TEXT NOT NULL REFERENCES items(id),
  variant_id TEXT REFERENCES item_variants(id),
  modifier_id TEXT REFERENCES modifiers(id),
  ingredient_item_id TEXT NOT NULL REFERENCES items(id),
  quantity_base_units INTEGER NOT NULL CHECK (quantity_base_units > 0),
  yield_factor_bps INTEGER NOT NULL DEFAULT 10000 CHECK (yield_factor_bps BETWEEN 100 AND 10000)
);

CREATE TABLE purchase_invoices (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  invoice_number TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  subtotal_piasters INTEGER NOT NULL CHECK (subtotal_piasters >= 0),
  vat_piasters INTEGER NOT NULL DEFAULT 0 CHECK (vat_piasters >= 0),
  total_piasters INTEGER NOT NULL CHECK (total_piasters = subtotal_piasters + vat_piasters),
  paid_amount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_piasters >= 0),
  status TEXT NOT NULL CHECK (status IN ('posted', 'partially_paid', 'paid', 'reversed')),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (supplier_id, invoice_number)
);

CREATE TABLE purchase_invoice_lines (
  id TEXT PRIMARY KEY NOT NULL,
  purchase_invoice_id TEXT NOT NULL REFERENCES purchase_invoices(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  purchase_qty INTEGER NOT NULL CHECK (purchase_qty > 0),
  quantity_base_units INTEGER NOT NULL CHECK (quantity_base_units > 0),
  unit_cost_milli_piasters INTEGER NOT NULL CHECK (unit_cost_milli_piasters >= 0),
  line_net_piasters INTEGER NOT NULL CHECK (line_net_piasters >= 0),
  line_vat_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_vat_piasters >= 0),
  line_total_piasters INTEGER NOT NULL CHECK (line_total_piasters = line_net_piasters + line_vat_piasters)
);

CREATE TABLE stock_movements (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('opening', 'purchase', 'sale_deduction', 'sale_reversal', 'waste', 'transfer_in', 'transfer_out', 'reconciliation_adjustment')),
  quantity_delta_base_units INTEGER NOT NULL CHECK (quantity_delta_base_units <> 0),
  unit_cost_milli_piasters INTEGER NOT NULL CHECK (unit_cost_milli_piasters >= 0),
  cost_piasters_total INTEGER NOT NULL CHECK (cost_piasters_total >= 0),
  cost_remainder_milli_piasters INTEGER NOT NULL DEFAULT 0,
  cost_basis TEXT NOT NULL CHECK (cost_basis IN ('avg_cost', 'last_known', 'manual')),
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  void_of_movement_id TEXT REFERENCES stock_movements(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  CHECK (actor_type <> 'user' OR created_by IS NOT NULL)
);

CREATE TABLE stock_valuations (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  as_of_date TEXT NOT NULL,
  qty_base_units INTEGER NOT NULL,
  avg_cost_milli_piasters INTEGER NOT NULL CHECK (avg_cost_milli_piasters >= 0),
  total_valuation_piasters INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('reconciliation', 'period_close')),
  journal_entry_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE negative_stock_alerts (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  stock_at_alert_base_units INTEGER NOT NULL CHECK (stock_at_alert_base_units < 0),
  trigger_order_id TEXT NOT NULL,
  is_resolved INTEGER NOT NULL DEFAULT 0 CHECK (is_resolved IN (0, 1)),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE item_availability (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
  reason TEXT CHECK (reason IN ('sold_out', 'manual_86', 'restored')),
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  updated_by TEXT REFERENCES users(id),
  approved_by_user_id TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  UNIQUE (item_id, branch_id),
  CHECK (reason <> 'manual_86' OR approved_by_user_id IS NOT NULL)
);

CREATE TABLE item_availability_log (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  reason TEXT NOT NULL CHECK (reason IN ('sold_out', 'manual_86', 'restored', 'auto_86')),
  previous_reason TEXT,
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'ai_agent', 'system')),
  approved_by_user_id TEXT REFERENCES users(id),
  changed_by TEXT REFERENCES users(id),
  changed_at TEXT NOT NULL
);

CREATE TABLE stock_counts (
  id TEXT PRIMARY KEY NOT NULL,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL CHECK (status IN ('draft', 'reconciled')),
  counted_by TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT REFERENCES users(id),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  reconciled_at TEXT
);

CREATE TABLE stock_count_lines (
  id TEXT PRIMARY KEY NOT NULL,
  stock_count_id TEXT NOT NULL REFERENCES stock_counts(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  system_qty_base_units INTEGER NOT NULL,
  counted_qty_base_units INTEGER NOT NULL,
  variance_qty_base_units INTEGER NOT NULL CHECK (variance_qty_base_units = counted_qty_base_units - system_qty_base_units),
  variance_cost_piasters INTEGER NOT NULL
);
```

### E.3 سكيما جداول المرحلة 3 — `modules/accounting` (7 جداول)

```sql
CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  system_role TEXT UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE accounting_periods (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  year INTEGER NOT NULL CHECK (year >= 2020),
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TEXT,
  closed_by TEXT REFERENCES users(id),
  UNIQUE (branch_id, year, month)
);

CREATE TABLE journal_entries (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  period_id TEXT NOT NULL REFERENCES accounting_periods(id),
  entry_number TEXT NOT NULL UNIQUE,
  entry_date TEXT NOT NULL,
  description TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  reversal_of_entry_id TEXT REFERENCES journal_entries(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE journal_lines (
  id TEXT PRIMARY KEY NOT NULL,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  subledger_entity_type TEXT CHECK (subledger_entity_type IN ('supplier', 'customer', 'courier', 'employee', 'bank', 'tax_authority')),
  subledger_entity_id TEXT,
  debit_piasters INTEGER NOT NULL DEFAULT 0 CHECK (debit_piasters >= 0),
  credit_piasters INTEGER NOT NULL DEFAULT 0 CHECK (credit_piasters >= 0),
  memo TEXT,
  CHECK (NOT (debit_piasters > 0 AND credit_piasters > 0)),
  CHECK (debit_piasters > 0 OR credit_piasters > 0)
);

CREATE TABLE expense_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE expenses (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id), -- يُنشأ جدول shifts قبل expenses في الترحيل المعتمد
  category_id TEXT NOT NULL REFERENCES expense_categories(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  paid_from_account_role TEXT NOT NULL CHECK (paid_from_account_role IN ('cash_drawer', 'main_safe', 'instapay', 'mobile_wallet', 'bank_card_pos')),
  approved_by_user_id TEXT REFERENCES users(id),
  notes TEXT,
  journal_entry_id TEXT REFERENCES journal_entries(id),
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE opening_balances (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  contra_equity_account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters <> 0),
  as_of_date TEXT NOT NULL,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
```

### E.4 سكيما جداول المرحلة 4 و5 — `modules/pos` و`modules/kds` (20 جدولاً)

```sql
CREATE TABLE shifts (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  cashier_user_id TEXT NOT NULL REFERENCES users(id),
  handover_group_id TEXT,
  tax_policy_id TEXT NOT NULL REFERENCES branch_tax_policies(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending_manager_approval', 'closed')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_float_piasters INTEGER NOT NULL DEFAULT 0 CHECK (opening_float_piasters >= 0),
  counted_denominations_json TEXT,
  counted_cash_piasters INTEGER,
  counted_card_piasters INTEGER,
  counted_wallet_piasters INTEGER,
  counted_instapay_piasters INTEGER,
  expected_cash_piasters INTEGER,
  expected_card_piasters INTEGER,
  expected_wallet_piasters INTEGER,
  expected_instapay_piasters INTEGER,
  variance_cash_piasters INTEGER,
  variance_card_piasters INTEGER,
  variance_wallet_piasters INTEGER,
  variance_instapay_piasters INTEGER,
  z_report_matched INTEGER NOT NULL DEFAULT 0 CHECK (z_report_matched IN (0, 1)),
  z_report_mismatch_piasters INTEGER NOT NULL DEFAULT 0,
  variance_pending_approval INTEGER NOT NULL DEFAULT 0 CHECK (variance_pending_approval IN (0, 1)),
  discrepancy_resolution TEXT CHECK (discrepancy_resolution IN ('auto_within_tolerance', 'write_off_to_shop', 'write_on_to_shop', 'charge_to_cashier', 'recount_requested')),
  approver_user_id TEXT REFERENCES users(id),
  approval_requested_at TEXT,
  closed_by_user_id TEXT REFERENCES users(id)
);

CREATE TABLE shift_events (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('open', 'handover', 'deposit', 'drawer_topup', 'tip_payout', 'close', 'reopen')),
  amount_piasters INTEGER NOT NULL DEFAULT 0,
  to_user_id TEXT REFERENCES users(id),
  to_account_role TEXT,
  device_report_ref TEXT,
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE shift_deposits (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  to_account_role TEXT NOT NULL CHECK (to_account_role IN ('main_safe', 'bank_card_pos')),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  journal_entry_id TEXT,
  reversal_entry_id TEXT,
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE tip_payouts (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  paid_from_account_role TEXT NOT NULL CHECK (paid_from_account_role IN ('cash_drawer', 'main_safe')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'wallet', 'instapay')),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  recipient_notes TEXT,
  approved_by_user_id TEXT NOT NULL REFERENCES users(id),
  journal_entry_id TEXT,
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE cash_drawer_denominations (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  denomination_piasters INTEGER NOT NULL CHECK (denomination_piasters > 0),
  count INTEGER NOT NULL CHECK (count >= 0),
  movement TEXT NOT NULL CHECK (movement IN ('in', 'out')),
  created_at TEXT NOT NULL
);

CREATE TABLE device_z_reports (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  report_date TEXT NOT NULL,
  total_card_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_card_piasters >= 0),
  total_wallet_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_wallet_piasters >= 0),
  total_instapay_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_instapay_piasters >= 0),
  reference TEXT NOT NULL,
  correction_reason TEXT,
  corrected_by_user_id TEXT REFERENCES users(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (device_id, reference),
  UNIQUE (device_id, shift_id)
);

CREATE TABLE dining_tables (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  table_code TEXT NOT NULL,
  section_name TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity >= 1),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'occupied')),
  current_order_id TEXT,
  UNIQUE (branch_id, table_code)
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  phone_search_hmac TEXT NOT NULL UNIQUE,
  phone_display TEXT NOT NULL,
  phone_last4 TEXT NOT NULL,
  address TEXT,
  tax_id TEXT,
  national_id_encrypted TEXT,
  email TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  closed_in_shift_id TEXT REFERENCES shifts(id),
  tax_policy_id TEXT NOT NULL REFERENCES branch_tax_policies(id),
  order_number TEXT NOT NULL UNIQUE,
  parent_order_id TEXT REFERENCES orders(id),
  split_group_id TEXT,
  split_kind TEXT CHECK (split_kind IN ('equal', 'custom')),
  merge_group_id TEXT,
  merged_into_order_id TEXT REFERENCES orders(id),
  order_type TEXT NOT NULL CHECK (order_type IN ('dine_in', 'takeaway', 'delivery', 'aggregator')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'on_hold', 'partially_paid', 'split_parent', 'merged', 'out_with_courier', 'completed', 'voided_before_prep', 'voided_after_prep', 'refunded')),
  table_id TEXT REFERENCES dining_tables(id),
  customer_id TEXT REFERENCES customers(id),
  customer_name TEXT,
  customer_phone TEXT,
  delivery_address TEXT,
  delivery_fee_piasters INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_piasters >= 0),
  delivery_status TEXT CHECK (delivery_status IN ('preparing', 'ready', 'out_for_delivery', 'delivered', 'returned', 'rejected')),
  courier_user_id TEXT REFERENCES users(id),
  delivery_paid_by TEXT,
  delivery_paid_at TEXT,
  aggregator_name TEXT,
  subtotal_piasters INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_piasters >= 0),
  discount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (discount_piasters >= 0),
  discount_type TEXT CHECK (discount_type IN ('percent', 'amount')),
  discount_reason TEXT,
  discount_approved_by TEXT REFERENCES users(id),
  service_charge_piasters INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_piasters >= 0),
  tax_piasters INTEGER NOT NULL DEFAULT 0 CHECK (tax_piasters >= 0),
  total_piasters INTEGER NOT NULL DEFAULT 0 CHECK (total_piasters >= 0),
  rounding_piasters INTEGER NOT NULL DEFAULT 0,
  tip_piasters INTEGER NOT NULL DEFAULT 0 CHECK (tip_piasters >= 0),
  paid_piasters INTEGER NOT NULL DEFAULT 0 CHECK (paid_piasters >= 0),
  amount_due_piasters INTEGER NOT NULL DEFAULT 0 CHECK (amount_due_piasters >= 0),
  calculated_food_cost_piasters INTEGER NOT NULL DEFAULT 0 CHECK (calculated_food_cost_piasters >= 0),
  tax_sync_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (tax_sync_status IN ('not_applicable', 'pending_submission', 'submitted', 'failed')),
  voided_at TEXT,
  voided_by_user_id TEXT REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE order_items (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  variant_id TEXT REFERENCES item_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_piasters INTEGER NOT NULL CHECK (unit_price_piasters >= 0),
  modifiers_total_piasters INTEGER NOT NULL DEFAULT 0 CHECK (modifiers_total_piasters >= 0),
  line_total_piasters INTEGER NOT NULL CHECK (line_total_piasters >= 0),
  vat_applicable INTEGER NOT NULL DEFAULT 1 CHECK (vat_applicable IN (0, 1)),
  tax_rate_bps INTEGER NOT NULL DEFAULT 1400 CHECK (tax_rate_bps >= 0),
  tax_policy_id TEXT NOT NULL REFERENCES branch_tax_policies(id),
  line_tax_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_tax_piasters >= 0),
  line_service_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_service_piasters >= 0),
  line_food_cost_milli_piasters INTEGER NOT NULL DEFAULT 0 CHECK (line_food_cost_milli_piasters >= 0),
  notes TEXT,
  round_number INTEGER NOT NULL DEFAULT 1 CHECK (round_number >= 1),
  sent_to_prep INTEGER NOT NULL DEFAULT 0 CHECK (sent_to_prep IN (0, 1)),
  split_allocation_piasters INTEGER,
  paid_by_payment_id TEXT,
  voided_at TEXT,
  void_reason TEXT,
  voided_by TEXT REFERENCES users(id)
);

CREATE TABLE order_item_modifiers (
  id TEXT PRIMARY KEY NOT NULL,
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  modifier_id TEXT NOT NULL REFERENCES modifiers(id),
  price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (price_piasters >= 0)
);

CREATE TABLE order_payments (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  covers_order_id TEXT REFERENCES orders(id),
  split_group_id TEXT,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  original_shift_id TEXT REFERENCES shifts(id),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'wallet', 'instapay', 'cod', 'aggregator_app')),
  payment_kind TEXT NOT NULL DEFAULT 'sale' CHECK (payment_kind IN ('sale', 'tip', 'refund')),
  aggregator_name TEXT,
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  cash_tendered_piasters INTEGER,
  change_piasters INTEGER DEFAULT 0 CHECK (change_piasters >= 0),
  reference_number TEXT,
  cod_collected_at TEXT,
  settlement_status TEXT NOT NULL DEFAULT 'pending' CHECK (settlement_status IN ('pending', 'settled', 'failed')),
  reversal_of_payment_id TEXT REFERENCES order_payments(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  CHECK (payment_kind <> 'refund' OR reversal_of_payment_id IS NOT NULL),
  CHECK (payment_method <> 'cod' OR settlement_status <> 'settled' OR cod_collected_at IS NOT NULL)
);

CREATE TABLE order_voids (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT REFERENCES order_items(id),
  void_type TEXT NOT NULL CHECK (void_type IN ('item', 'order_before_prep', 'order_after_prep', 'refund', 'courier_shortage')),
  void_stage TEXT NOT NULL CHECK (void_stage IN ('before_prep', 'after_prep', 'served')),
  restock INTEGER CHECK (restock IN (0, 1)),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters >= 0),
  reason TEXT NOT NULL,
  notes TEXT,
  performed_by_user_id TEXT NOT NULL REFERENCES users(id),
  approved_by_user_id TEXT REFERENCES users(id),
  reversal_payment_id TEXT REFERENCES order_payments(id),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  CHECK (void_type <> 'refund' OR restock IS NOT NULL),
  CHECK ((void_stage = 'before_prep' AND void_type IN ('item', 'order_before_prep')) OR approved_by_user_id IS NOT NULL)
);

CREATE TABLE driver_custody (
  id TEXT PRIMARY KEY NOT NULL,
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  assigned_at TEXT NOT NULL,
  collected_at TEXT,
  handed_over_at TEXT,
  handover_shift_id TEXT REFERENCES shifts(id)
);

CREATE TABLE courier_settlements (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  payment_id TEXT NOT NULL UNIQUE REFERENCES order_payments(id),
  payment_method_snapshot TEXT NOT NULL CHECK (payment_method_snapshot = 'cod'),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  journal_entry_id TEXT,
  accounting_status TEXT NOT NULL DEFAULT 'pending' CHECK (accounting_status IN ('pending', 'posted', 'failed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  settled_by TEXT NOT NULL REFERENCES users(id),
  settled_at TEXT NOT NULL
);

CREATE TABLE courier_shortages (
  id TEXT PRIMARY KEY NOT NULL,
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  approved_by_user_id TEXT NOT NULL REFERENCES users(id),
  settled_at TEXT,
  settlement_payment_id TEXT REFERENCES order_payments(id),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE aggregator_settlements (
  id TEXT PRIMARY KEY NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  aggregator_name TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  gross_piasters INTEGER NOT NULL CHECK (gross_piasters >= 0),
  commission_piasters INTEGER NOT NULL DEFAULT 0 CHECK (commission_piasters >= 0),
  platform_fee_piasters INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_piasters >= 0),
  net_piasters INTEGER NOT NULL CHECK (net_piasters = gross_piasters - commission_piasters - platform_fee_piasters),
  reference TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'matched', 'disputed')),
  journal_entry_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE kds_tickets (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_number TEXT NOT NULL,
  round_number INTEGER NOT NULL DEFAULT 1,
  order_type TEXT NOT NULL,
  table_code TEXT,
  station TEXT NOT NULL CHECK (station IN ('bar', 'kitchen')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'preparing', 'ready', 'served', 'voided', 'superseded')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  ready_at TEXT,
  UNIQUE (order_id, round_number, station)
);

CREATE TABLE kds_ticket_items (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES kds_tickets(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  station TEXT NOT NULL CHECK (station IN ('bar', 'kitchen')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'firing', 'ready', 'served', 'voided')),
  fired_at TEXT NOT NULL,
  ready_at TEXT,
  UNIQUE (ticket_id, order_item_id)
);

CREATE TABLE print_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT REFERENCES orders(id),
  ticket_id TEXT REFERENCES kds_tickets(id),
  round_number INTEGER NOT NULL DEFAULT 1,
  printer_name TEXT NOT NULL,
  document_type TEXT NOT NULL CHECK (document_type IN ('receipt', 'prep_ticket', 'reprint', 'z_report')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printing', 'printed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  error TEXT,
  source_print_job_id TEXT REFERENCES print_jobs(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES users(id),
  printing_started_at TEXT,
  printed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (order_id, document_type, round_number),
  CHECK (order_id IS NOT NULL OR ticket_id IS NOT NULL)
);
```

### E.5 البيانات التأسيسية الإلزامية (`Mandatory SQL Seeds` — البنود 52 و53 و70)

#### E.5.1 زراعة الأدوار السبعة (`roles`) والـ 66 صلاحية (`permissions` & `role_permissions`)
```sql
INSERT INTO roles (id, code, name, max_order_discount_bps) VALUES
  ('role_owner',      'owner',      'مالك المنشأة',       10000),
  ('role_manager',    'manager',    'مدير الفرع',         10000),
  ('role_cashier',    'cashier',    'كاشير نقطة البيع',     500),
  ('role_barista',    'barista',    'باريستا / شيف مطبخ',    0),
  ('role_courier',    'courier',    'طيار توصيل دليفري',     0),
  ('role_accountant', 'accountant', 'محاسب مالي',            0),
  ('role_ai_agent',   'ai_agent',   'وكيل ذكاء اصطناعي',     0);

INSERT INTO permissions (code, module, description) VALUES
  ('system.ping.exec',            'core',       'تشغيل أمر فحص النظام'),
  ('core.org.manage',             'core',       'إدارة بيانات المنشأة'),
  ('core.branch.manage',          'core',       'إدارة الفروع'),
  ('core.tax.manage',             'core',       'إضافة سياسة ضريبية جديدة للفرع'),
  ('core.device.manage',          'core',       'تسجيل وإدارة الأجهزة'),
  ('core.user.manage',            'core',       'إدارة المستخدمين وأكواد الـ PIN'),
  ('core.auth.login',             'core',       'التحقق من الـ PIN وتسجيل الدخول'),
  ('core.rbac.override',          'core',       'تفويض المدير للعمليات المقيدة وفك القفل'),
  ('core.module.manage',          'core',       'تفعيل وتعطيل الإضافات'),
  ('core.audit.read',             'core',       'استعراض سجل التدقيق'),
  ('core.outbox.manage',          'core',       'إعادة تشغيل أحداث الـ dead_letter'),
  ('core.mcp.manage',             'core',       'إصدار وإلغاء توكنات الـ MCP'),
  ('core.backup.manage',          'core',       'تشغيل النسخ الاحتياطي الدوري واليومي والشهري'),
  ('core.backup.read',            'core',       'التحقق من سلامة النسخ الاحتياطية'),
  ('core.backup.restore',         'core',       'استرجاع قاعدة البيانات من نسخة احتياطية'),
  ('inventory.supplier.manage',   'inventory',  'إضافة وتعديل الموردين'),
  ('inventory.item.manage',       'inventory',  'إضافة وتعديل الخامات والأصناف ومجموعات الإضافات'),
  ('inventory.recipe.manage',     'inventory',  'تحديد وتعديل مقادير الأصناف'),
  ('inventory.stock.manage',      'inventory',  'إدخال الأرصدة الافتتاحية للمخزون'),
  ('inventory.purchase.record',   'inventory',  'تسجيل فواتير المشتريات'),
  ('inventory.purchase.reverse',  'inventory',  'عكس فاتورة مشتريات'),
  ('inventory.purchase.settle',   'inventory',  'سداد فواتير الموردين'),
  ('inventory.waste.record',      'inventory',  'تسجيل الهالك والتالف المخزني'),
  ('inventory.stock.reconcile',   'inventory',  'اعتماد الجرد الفعلي وتسوية الفروق'),
  ('inventory.availability.set',  'inventory',  'حجب وفك حجب الأصناف 86'),
  ('inventory.stock.read',        'inventory',  'استعراض أرصدة المخزون والكميات المتاحة للبيع'),
  ('accounting.journal.post',     'accounting', 'ترحيل قيود اليومية'),
  ('accounting.expense.manage',   'accounting', 'إدارة فئات المصروفات'),
  ('accounting.expense.record',   'accounting', 'تسجيل مصروف يومي'),
  ('accounting.safe.transfer',    'accounting', 'التحويل بين الخزن والبنوك'),
  ('accounting.period.manage',    'accounting', 'إدخال الأرصدة الافتتاحية المالية'),
  ('accounting.period.close',     'accounting', 'إقفال الفترة المحاسبية الشهرية'),
  ('accounting.reports.read',     'accounting', 'قراءة التقارير المالية والضريبية ومطابقة الـ Outbox'),
  ('accounting.reports.export',   'accounting', 'تصدير التقارير اليومية والشهرية CSV/XLSX'),
  ('pos.shift.open',              'pos',        'فتح وردية كاشير'),
  ('pos.shift.handover',          'pos',        'تسليم الوردية بالعد الأعمى'),
  ('pos.shift.deposit',           'pos',        'توريد نقدية من الدرج للخزنة'),
  ('pos.shift.reverse_deposit',   'pos',        'عكس توريد نقدية خاطئ'),
  ('pos.shift.tip_payout',        'pos',        'صرف الإكراميات للموظفين'),
  ('pos.zreport.record',          'pos',        'تسجيل تقرير ماكينة الدفع Z-Report'),
  ('pos.zreport.correct',         'pos',        'تصحيح تقرير Z-Report بموافقة مدير'),
  ('pos.shift.close',             'pos',        'التقفيل الأعمى للوردية'),
  ('pos.shift.close_exceptions',  'pos',        'إغلاق الوردية مع تصعيد أحداث مستعصية'),
  ('pos.shift.resolve_discrepancy','pos',       'اعتماد تسوية عجز أو زيادة الوردية'),
  ('pos.order.create',            'pos',        'فتح طلب صالة أو تيك أواي أو دليفري أو منصة'),
  ('pos.order.edit',              'pos',        'إضافة أصناف للطلب'),
  ('pos.order.fire',              'pos',        'إرسال الأصناف للتحضير في المطبخ/البار'),
  ('pos.order.refire',            'pos',        'إعادة إرسال تذكرة تحضير مفقودة بموافقة مدير'),
  ('pos.order.transfer_table',    'pos',        'نقل طلب بين ترابيزتين'),
  ('pos.order.merge_tables',      'pos',        'دمج ترابيزتين'),
  ('pos.order.split',             'pos',        'تقسيم الشيك'),
  ('pos.order.merge',             'pos',        'دمج طلبات مفتوحة'),
  ('pos.order.discount',          'pos',        'تطبيق خصم على الطلب'),
  ('pos.order.pay',               'pos',        'تحصيل وسداد الطلب'),
  ('pos.order.void_item',         'pos',        'إلغاء صنف من الطلب'),
  ('pos.order.void_order',        'pos',        'إلغاء طلب كامل'),
  ('pos.order.refund',            'pos',        'استرجاع فاتورة مسددة'),
  ('pos.delivery.assign',         'pos',        'تعيين طيار لطلب دليفري'),
  ('pos.delivery.settle',         'pos',        'تحصيل وتسوية عهدة الطيار'),
  ('pos.delivery.shortage',       'pos',        'تسجيل عجز طيار دليفري'),
  ('pos.aggregator.reconcile',    'pos',        'تسوية مستحقات وعمولات منصات التوصيل'),
  ('pos.order.read',              'pos',        'استعراض الطلبات وأثر الأصناف المحجوبة'),
  ('pos.print.reprint',           'pos',        'إعادة طباعة إيصال العميل أو Z-Report'),
  ('kds.ticket.read',             'kds',        'عرض تذاكر شاشة المطبخ والبار'),
  ('kds.ticket.update',           'kds',        'تحديث حالة تحضير الصنف في المطبخ/البار'),
  ('kds.ticket.recall',           'kds',        'استدعاء تذكرة تحضير على الشاشة');

-- منح جميع الصلاحيات للمالك والمدير، وتوزيع الصلاحيات التشغيلية على الكاشير والباريستا والطيار والمحاسب والـ AI Agent (بند 1-1)
INSERT INTO role_permissions (role_id, permission_code)
  SELECT 'role_owner', code FROM permissions;
INSERT INTO role_permissions (role_id, permission_code)
  SELECT 'role_manager', code FROM permissions WHERE code NOT IN ('core.org.manage', 'core.backup.restore');
INSERT INTO role_permissions (role_id, permission_code) VALUES
  -- صلاحيات الكاشير (role_cashier)
  ('role_cashier', 'system.ping.exec'),
  ('role_cashier', 'core.auth.login'),
  ('role_cashier', 'inventory.stock.read'),
  ('role_cashier', 'pos.shift.open'),
  ('role_cashier', 'pos.shift.handover'),
  ('role_cashier', 'pos.shift.deposit'),
  ('role_cashier', 'pos.zreport.record'),
  ('role_cashier', 'pos.shift.close'),
  ('role_cashier', 'pos.order.create'),
  ('role_cashier', 'pos.order.edit'),
  ('role_cashier', 'pos.order.fire'),
  ('role_cashier', 'pos.order.transfer_table'),
  ('role_cashier', 'pos.order.merge_tables'),
  ('role_cashier', 'pos.order.split'),
  ('role_cashier', 'pos.order.merge'),
  ('role_cashier', 'pos.order.discount'),
  ('role_cashier', 'pos.order.pay'),
  ('role_cashier', 'pos.order.void_item'),
  ('role_cashier', 'pos.order.void_order'),
  ('role_cashier', 'pos.delivery.assign'),
  ('role_cashier', 'pos.delivery.settle'),
  ('role_cashier', 'pos.order.read'),
  ('role_cashier', 'pos.print.reprint'),
  -- صلاحيات الباريستا / المطبخ (role_barista)
  ('role_barista', 'system.ping.exec'),
  ('role_barista', 'core.auth.login'),
  ('role_barista', 'inventory.stock.read'),
  ('role_barista', 'inventory.waste.record'),
  ('role_barista', 'kds.ticket.read'),
  ('role_barista', 'kds.ticket.update'),
  ('role_barista', 'kds.ticket.recall'),
  -- صلاحيات طيار الدليفري (role_courier)
  ('role_courier', 'system.ping.exec'),
  ('role_courier', 'core.auth.login'),
  ('role_courier', 'pos.order.read'),
  -- صلاحيات المحاسب (role_accountant)
  ('role_accountant', 'system.ping.exec'),
  ('role_accountant', 'core.auth.login'),
  ('role_accountant', 'core.audit.read'),
  ('role_accountant', 'inventory.supplier.manage'),
  ('role_accountant', 'inventory.purchase.record'),
  ('role_accountant', 'inventory.purchase.settle'),
  ('role_accountant', 'inventory.stock.reconcile'),
  ('role_accountant', 'inventory.stock.read'),
  ('role_accountant', 'accounting.journal.post'),
  ('role_accountant', 'accounting.expense.manage'),
  ('role_accountant', 'accounting.expense.record'),
  ('role_accountant', 'accounting.safe.transfer'),
  ('role_accountant', 'accounting.period.manage'),
  ('role_accountant', 'accounting.period.close'),
  ('role_accountant', 'accounting.reports.read'),
  ('role_accountant', 'accounting.reports.export'),
  ('role_accountant', 'pos.aggregator.reconcile'),
  -- صلاحيات القراءة فقط لـ ai_agent
  ('role_ai_agent', 'system.ping.exec'),
  ('role_ai_agent', 'core.audit.read'),
  ('role_ai_agent', 'core.backup.read'),
  ('role_ai_agent', 'inventory.stock.read'),
  ('role_ai_agent', 'accounting.reports.read'),
  ('role_ai_agent', 'pos.order.read'),
  ('role_ai_agent', 'kds.ticket.read');

-- زراعة المنشأة والفرع الرئيسي والسياسة الضريبية الافتراضية (بند 1-2)
INSERT INTO organizations (id, name, default_currency, created_at) VALUES
  ('org_default', 'NexCore Default Organization', 'EGP', '2026-01-01T00:00:00Z');

INSERT INTO branches (id, organization_id, code, name, is_active, is_local_server, shift_shortage_tolerance_piasters, cashier_max_shift_discount_piasters, drawer_expense_max_piasters, created_at) VALUES
  ('branch_br1', 'org_default', 'BR1', 'الفرع الرئيسي', 1, 1, 1000, 20000, 50000, '2026-01-01T00:00:00Z');

INSERT INTO branch_tax_policies (id, branch_id, policy_version, tax_rate_bps, service_charge_bps, service_charge_scope, service_base_config, price_includes_tax, cash_rounding_step_piasters, effective_from, created_by, created_at) VALUES
  ('tax_policy_br1_v1', 'branch_br1', 1, 1400, 1200, 'dine_in', 'net_after_discount', 1, 5, '2026-01-01T00:00:00Z', 'SYSTEM_SEED', '2026-01-01T00:00:00Z');
```

#### E.5.2 زراعة شجرة الحسابات القياسية الكاملة (35 حساباً — البند 52)
```sql
INSERT INTO accounts (id, code, name, account_type, system_role, is_active) VALUES
  -- الأصول: الخزن والأوعية النقدية والبنكية (5)
  ('acc_1010', '1010', 'درج الكاشير النقدي',                 'asset',     'cash_drawer',                  1),
  ('acc_1020', '1020', 'الخزنة الرئيسية للمحل',              'asset',     'main_safe',                    1),
  ('acc_1030', '1030', 'حساب ماكينات الفيزا البنكية POS',    'asset',     'bank_card_pos',                1),
  ('acc_1040', '1040', 'حساب المحافظ الإلكترونية',            'asset',     'mobile_wallet',                1),
  ('acc_1050', '1050', 'حساب تطبيق إنستاباي InstaPay',       'asset',     'instapay',                     1),
  -- الأصول: الذمم والعهد الوسيطة والمخزون والضرائب (6)
  ('acc_1110', '1110', 'عهدة طياري التوصيل (COD)',           'asset',     'driver_custody',               1),
  ('acc_1120', '1120', 'ذمم منصات التوصيل (طلبات/المنيوز)',   'asset',     'aggregator_receivable',        1),
  ('acc_1130', '1130', 'ذمم عجز الكاشير والطيارين على الموظفين','asset',   'employee_shortage_receivable', 1),
  ('acc_1140', '1140', 'ذمم العملاء',                        'asset',     'customer_receivable',          1),
  ('acc_1210', '1210', 'مخزون الخامات والأصناف الجاهزة',      'asset',     'inventory_asset',              1),
  ('acc_1310', '1310', 'ضريبة القيمة المضافة على المشتريات',  'asset',     'vat_input_receivable',         1),
  -- الالتزامات (4)
  ('acc_2010', '2010', 'ذمم الموردين الدائنة',               'liability', 'supplier_payable',             1),
  ('acc_2020', '2020', 'ضريبة القيمة المضافة على المبيعات',   'liability', 'vat_output_payable',           1),
  ('acc_2030', '2030', 'أمانات إكراميات الموظفين (Tips)',     'liability', 'tips_payable',                 1),
  ('acc_2040', '2040', 'مصروفات مستحقة وأجور مستحقة',        'liability', 'accrued_liabilities',          1),
  -- حقوق الملكية (3)
  ('acc_3010', '3010', 'رأس مال المالك والأرصدة الافتتاحية', 'equity',    'owner_capital',                1),
  ('acc_3020', '3020', 'المسحوبات الشخصية للمالك',           'equity',    'owner_drawings',               1),
  ('acc_3030', '3030', 'الأرباح المبقاة والمدورة',           'equity',    'retained_earnings',            1),
  -- الإيرادات (6)
  ('acc_4010', '4010', 'إيراد مبيعات الصالة (Dine-in)',      'revenue',   'sales_revenue_dine_in',        1),
  ('acc_4020', '4020', 'إيراد مبيعات التيك أواي (Takeaway)', 'revenue',   'sales_revenue_takeaway',       1),
  ('acc_4030', '4030', 'إيراد مبيعات الدليفري المباشر',       'revenue',   'sales_revenue_delivery',       1),
  ('acc_4040', '4040', 'إيراد مبيعات منصات التوصيل',          'revenue',   'sales_revenue_aggregator',     1),
  ('acc_4050', '4050', 'إيراد خدمة الصالة (Service Charge)', 'revenue',   'service_charge_revenue',       1),
  ('acc_4060', '4060', 'إيراد رسوم التوصيل (Delivery Fee)',   'revenue',   'delivery_fee_revenue',         1),
  -- تكلفة المبيعات والخصومات والمصروفات والفروق (11)
  ('acc_5010', '5010', 'تكلفة البضاعة المباعة (Food Cost)',  'expense',   'cogs_food_cost',               1),
  ('acc_5020', '5020', 'مصروف الهالك والتالف والملغى تحضيره', 'expense',   'waste_expense',                1),
  ('acc_5030', '5030', 'تسويات فروق الجرد المخزني',           'expense',   'inventory_waste_adjustment',   1),
  ('acc_5040', '5040', 'الخصومات المسموح بها على المبيعات',  'expense',   'discounts_allowed',            1),
  ('acc_6010', '6010', 'المصروفات التشغيلية والعمومية للفرع', 'expense',   'operating_expense',            1),
  ('acc_6020', '6020', 'عمولات منصات التوصيل',               'expense',   'aggregator_commission_expense',1),
  ('acc_6030', '6030', 'عمولات ومصروفات ماكينات البنوك',      'expense',   'bank_fees_expense',            1),
  ('acc_6040', '6040', 'فروق تقريب الكسور النقدية',          'expense',   'rounding_gain_loss',           1),
  ('acc_6050', '6050', 'تسوية فروق الورديات العامة',         'expense',   'shift_over_short',             1),
  ('acc_6060', '6060', 'فروق عجز/زيادة النقدية بالدرج',       'expense',   'variance_cash',                1),
  ('acc_6070', '6070', 'فروق عجز/زيادة وسائل الدفع الإلكتروني','expense',  'variance_electronic',          1);
```

### E.6 الـ Triggers الإلزامية لحماية قواعد البيانات التراكمية والثوابت (16 Trigger — البنود 0-6 و55 و59 و80)

```sql
-- 1 & 2: حماية سياسات الضرائب من التعديل أو الحذف (Append-Only)
CREATE TRIGGER trg_tax_policy_no_update
BEFORE UPDATE ON branch_tax_policies
BEGIN SELECT RAISE(ABORT, 'branch_tax_policies is append-only'); END;

CREATE TRIGGER trg_tax_policy_no_delete
BEFORE DELETE ON branch_tax_policies
BEGIN SELECT RAISE(ABORT, 'branch_tax_policies is append-only'); END;

-- 3 & 4: حماية حركات المخزون من التعديل أو الحذف (Append-Only)
CREATE TRIGGER trg_stock_movements_no_update
BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

CREATE TRIGGER trg_stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

-- 5 & 6: حماية قيود اليومية من التعديل أو الحذف (Append-Only)
CREATE TRIGGER trg_journal_entries_no_update
BEFORE UPDATE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal_entries is append-only'); END;

CREATE TRIGGER trg_journal_entries_no_delete
BEFORE DELETE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal_entries is append-only'); END;

-- 7 & 8: حماية سطور القيود من التعديل أو الحذف (Append-Only — بند 0-6)
CREATE TRIGGER trg_journal_lines_no_update
BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal_lines is append-only'); END;

CREATE TRIGGER trg_journal_lines_no_delete
BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal_lines is append-only'); END;

-- 9 & 10: حماية سجل التدقيق من التعديل أو الحذف (Append-Only — بند 0-6)
CREATE TRIGGER trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

CREATE TRIGGER trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

-- 11: منع إدراج قيد يومية في فترة محاسبية مغلقة (شروط المرحلة 3)
CREATE TRIGGER trg_journal_entries_closed_period
BEFORE INSERT ON journal_entries
WHEN (SELECT status FROM accounting_periods WHERE id = NEW.period_id) = 'closed'
BEGIN SELECT RAISE(ABORT, 'cannot post journal entry to a closed accounting period'); END;

-- 12: منع تغيير وسيلة الدفع بعد إنشاء الدفعة (البند 45)
CREATE TRIGGER trg_payment_method_immutable
BEFORE UPDATE OF payment_method ON order_payments
WHEN OLD.payment_method <> NEW.payment_method
BEGIN SELECT RAISE(ABORT, 'payment_method is immutable'); END;

-- 13 & 14: منع الحجب اليدوي 86 بدون موافقة مدير فعلي عند الـ INSERT أو الـ UPDATE (البند 50 و55)
CREATE TRIGGER trg_manual_86_requires_approval_insert
BEFORE INSERT ON item_availability
WHEN NEW.reason = 'manual_86'
 AND (NEW.approved_by_user_id IS NULL
      OR (SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = NEW.approved_by_user_id) NOT IN ('owner', 'manager'))
BEGIN SELECT RAISE(ABORT, 'manual_86 requires manager or owner approval'); END;

CREATE TRIGGER trg_manual_86_requires_approval_update
BEFORE UPDATE OF reason, approved_by_user_id ON item_availability
WHEN NEW.reason = 'manual_86'
 AND (NEW.approved_by_user_id IS NULL
      OR (SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = NEW.approved_by_user_id) NOT IN ('owner', 'manager'))
BEGIN SELECT RAISE(ABORT, 'manual_86 requires manager or owner approval'); END;

-- 15: قصر جدول تسويات الطيارين على دفعات COD فقط (البند 59)
CREATE TRIGGER trg_settle_only_cod
BEFORE INSERT ON courier_settlements
WHEN (SELECT payment_method FROM order_payments WHERE id = NEW.payment_id) <> 'cod'
BEGIN SELECT RAISE(ABORT, 'courier_settlements accepts COD only'); END;

-- 16: إلزامية تطابق وسيلة الدفع في الاسترجاع مع الدفعة الأصلية (البند 80)
CREATE TRIGGER trg_refund_same_payment_method
BEFORE INSERT ON order_payments
WHEN NEW.payment_kind = 'refund'
 AND NEW.payment_method <> (SELECT payment_method FROM order_payments WHERE id = NEW.reversal_of_payment_id)
BEGIN SELECT RAISE(ABORT, 'refund payment_method must match original payment_method'); END;
```

---

## 8. جدول العدّ الآلي والتحقق الإحصائي للوثيقة (Automated Document Verification Counts)

تتطابق جميع الأرقام المعلنة في متن الوثيقة مع العدّ الآلي الفعلي لمحتويات هذا الملف:

| المقياس | العدد الفعلي في الوثيقة | التوزيع التفصيلي |
| :--- | :--- | :--- |
| **إجمالي الجداول (`CREATE TABLE`)** | **61 جدولاً** | `15` في `core` + `19` في `inventory` + `7` في `accounting` + `20` في `pos/kds`. |
| **إجمالي الـ Triggers (`CREATE TRIGGER`)** | **16 Trigger** | جميعها مكتوبة نصاً في §E.6. |
| **إجمالي الحسابات المزروعة (`accounts` Seed)** | **35 حساباً** | الأكواد `1010` إلى `6070` مزروعة بالكامل في §E.5.2. |
| **إجمالي الأدوار المزروعة (`roles` Seed)** | **7 أدوار** | `owner`, `manager`, `cashier`, `barista`, `courier`, `accountant`, `ai_agent` في §E.5.1. |
| **إجمالي الصلاحيات المزروعة (`permissions` Seed)** | **66 صلاحية** | تغطي كافة الأوامر في الكتالوج (`>= 40` شرط البند 53) في §E.5.1. |
| **إجمالي الأوامر في الكتالوج (§1.5)** | **74 أمراً** | تشمل كافة أوامر الـ Core والمخازن والمحاسبة والكاشير والدليفري والـ KDS. |
| **إجمالي القيود في خريطة المحاسبة (الملحق B)** | **22 قيداً** | تشمل القيود الـ 18 السابقة + القيود الـ 4 المضافة في البند 85. |
| **إجمالي بنود بوابات القبول (الملحق C)** | **48 بنداً** | `13` (C.0) + `7` (C.1) + `6` (C.2) + `7` (C.3) + `8` (C.4) + `4` (C.5) + `3` (C.6). |
| **عدد الإحالات المبهمة («كما في المواصفة»)** | **0** | مكتفية ذاتياً بنسبة 100%. |
