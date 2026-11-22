# كتالوج القدرات، التكامل التلقائي، ومصفوفة التحكم والرقابة

> **مبدأ الشفافية الكاملة:** الوثيقة دي بتوضح بالظبط (1) إزاي كل الموديولات بتسمّع في بعض أوتوماتيك بدون أي فجوات، (2) إيه اللي **موقّع رسمياً اليوم (`Phase 0–7`)** vs **خريطة `Phase 8 → Phase 12` المرجعية على مسطرة `ERPNext`**.

---

## 1. إزاي كل الموديولات بتسمّع في بعض أوتوماتيك؟ (`End-to-End Flow`)

أهم سؤال عند أي صاحب بيزنس: **«هل اللي يتباع في الكاشير بيسمّع في المخزن بتاعه وفي الحسابات وفي ملف العميل أوتوماتيك؟»**  
**الإجابة: نعم — في نفس اللحظة وداخل معاملة قاعدة بيانات واحدة (`Atomic SQLite Transaction`)؛ يعني يا إما الكل يتسجل صح سوا، يا إما العملية كلها تترفض من غير ما تسيب نص حركة معلّقة!** *(معيار مستوفى وموقّع بالكامل في `phase-7-accepted` للمشتريات وعجز التحويلات أسوةً بنموذج `Stock-vs-GL Parity` في `ERPNext`)*

```mermaid
flowchart LR
  Sale["1. بيعة في NexCash (POS)\npos.order.payAndComplete"] --> Stock["2. خصم فوري في NexStock\nstock_movements (sale_deduction)\nمن مخزن الفرع بالقطعة أو بالريسبي"]
  Sale --> GL["3. قيد محاسبي تلقائي في NexBooks\nإيراد + ضريبة VAT + خصم + تقريب\n+ قيد COGS مقابل inventory_asset"]
  Sale --> Shift["4. تحديث وردية الكاشير\nexpected_cash / card / wallet / instapay\n+ driver_custody لو COD"]
  Sale --> CRM["5. تحديث ملف العميل في NexCRM\nسجل الفواتير + إجمالي الصرف + نقاط الولاء"]
  Stock --> Sync["6. المزامنة السحابية\nsync_outbox (Idempotent — 0 تكرار)"]
  GL --> Sync
  Shift --> Sync
  Sync --> Pulse["7. موبايل المالك (NexPulse)\nمبيعات + ضريبة + أرصدة كل الفروع\nبتطابق 0 قرش فرق"]
```

### تفاصيل الربط لكل عملية أساسية:

| العملية | بتسمّع في `NexStock` (المخزن) | بتسمّع في `NexBooks` (المحاسبة) | بتسمّع في `NexCash` / `NexCRM` / `NexPulse` |
| :--- | :--- | :--- | :--- |
| **بيعة كاشير (`payAndComplete`)** ✅ | خصم فوري `sale_deduction` من مخزن الفرع (`ready_item` بالقطعة أو خامات `recipe_item` بدقة الملي-قرش). | قيد مبيعات (إيراد + ضريبة + خصم + تقريب + وسيلة الدفع) + قيد تكلفة (`COGS` مدين / `inventory_asset` دائن). | تحديث متوقع الدرج/الكارت/المحفظة/إنستاباي + معاينة/طباعة الريسيت + تحديث سجل العميل ونقاطه في `NexCRM` + تحديث لوحة المالك. |
| **مرتجع عميل (`refund`)** ✅ | لو `restock = 1`: يرجّع القطعة للمخزن (`sale_reversal`). لو `restock = 0`: يسجّلها هالك (`waste_expense`). | يعكس الإيراد والضريبة والتكلفة أوتوماتيك. | ممنوع الرد إلا بنفس وسيلة الدفع الأصلية (`trg_refund_same_payment_method`) + تحديث الوردية والعميل. |
| **فاتورة شراء مورد والسداد** ✅ *(`Phase 7` موقّع)* | يزوّد رصيد المخزن ويعيد حساب متوسط التكلفة (`avg_cost_milli_piasters`). | قيد شراء ذرّي في نفس المعاملة (`inventory_asset` + `vat_input_receivable` مقابل `supplier_payable`) + قيد سداد المورد بدون تكرار. | يظهر فوراً في شاشة المشتريات ورصيد الفرع وتقرير ضريبة المدخلات. |
| **جرد مخزن (`stock.reconcile`)** ⚠️ | يضبط الكمية الفعلية ويسجل فرق الجرد وحفظ لقطة تقييم (`stock_valuations`). | يتم إثبات أثر فرق الجرد في سجل حركات المخزون وتقييمه (`Phase 10`: شاشة تسوية وقيد مباشر + تقرير `Stock vs GL Parity`). | يظهر في تقارير الجرد والمخزون للمالك. |
| **تحويل بين الفروع (`stock.transfer`)** ✅ *(`Phase 7` موقّع)* | خطوة 1: خروج `transfer_out` من المخزن المرسِل (`in_transit`). خطوة 2: استلام `transfer_in` في الفرع المستقبِل. | عند وجود عجز أثناء النقل، يُسجّل في **نفس المعاملة** قيد هالك (`DR inventory_waste_adjustment / CR inventory_asset`) لتطابق المخزن مع الحسابات بـ `0` فرق. | يحدّث مصفوفة أرصدة الفروع لحظياً في `NexStock` و`NexPulse`. |

### ملحوظة هندسية مهمة للمقاسات والألوان في التجزئة (`SKU-per-Variant`):
في محلات الملابس والأحذية والمستحضرات، التاجر محتاج يعرف رصيد **تيشيرت أسود مقاس L** منفصل عن **تيشيرت أسود مقاس M**.
- لأن جدول `stock_movements` المحمي في النواة بيتتبع الرصيد على مستوى `(warehouse_id, item_id)`، في وضع التجزئة (`Retail Mode`) كل مقاس/لون بيتسجل كـ `item` برقم **`sku` و`barcode` مستقلين** (مع بطاقة لون `color_hex` واضحة ومرتبطين بنفس التصنيف/المنتج الأب في العرض).
- النتيجة: سحبة باركود واحدة في `NexCash` بتخصم **المقاس واللون الصحيحين بالقطعة الواحدة** من مخزن الفرع الصحيح بدون أي تعديل يكسر سكيما الـ 61 جدول!

---

## 2. حالة الجاهزية الصادقة: الموقّع رسمياً (`Phase 0–7`) vs المخطط (`Phase 8 → 12`)

### ✅ موقّع ومختوم رسمياً (`phase-0-accepted` … `phase-7-accepted`)
- **قاعدة البيانات والحماية:** 61 جدول SQLite (WAL + `PRAGMA foreign_keys = ON`) + **16 Trigger** تمنع التعديل أو الحذف في القيود المحاسبية وحركات المخزون والسياسات الضريبية.
- **الأمان والصلاحيات:** تشفير `Argon2id` لأرقام الـ PIN، قفل تدريجي بعد المحاولات الخاطئة (`5 / 10 / 15`)، **7 أدوار** و**66 صلاحية**، جلسات **`HttpOnly` صارمة + RBAC حقيقي** على `0.0.0.0` (عزل `Blind Close`، حماية `/api/system/reset` بـ Owner PIN، إزالة `user_owner_default`، ومنع تخطي/تزوير `override_by_user_id` و`approved_by`)، وسجل رقابة (`audit_logs`) غير قابل للمسح.
- **المالية والمخزون والإضافات (`Phase 7` المختومة بتقرير [phase-7-review.md](./reviews/phase-7-review.md)):** تعديل سعر أصناف بإضافات بدون ضرب مضاعف، حماية البيع تحت التكلفة لأصناف الوصفات وصافي السعر قبل الضريبة، ذرّية المشتريات والسداد مع قيد الـ GL، قيد عجز التحويل بين الفروع، حفظ وضع `Day-1 Blank Company` بعد الريستارت، ومعمارية `Everything-is-a-Plugin` (`deepseek-harness`) + `lint-plugin-boundaries.mjs` + `React ErrorBoundary`.

### 🔜 المراحل القادمة بالترتيب (`Phase 8 → Phase 12` — مسار «صفر إعادة شغل»)
- **`Phase 8` — حزمة التصميم الموحدة `packages/ui` (`NexCore Espresso-Fiori` — [ADR-016](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md)):** إعادة بناء الواجهة مرة واحدة بتوكنات موحّدة (وضع نهاري هادئ + وضع ليلي تلقائي `WCAG 2.2 AA`)، تبديل كثافة `Cozy 44px` للّمس / `Compact 32px` للإدارة، `URL Routing + Breadcrumbs`، **`Ctrl+K Awesome Bar`**، جدول `DataTable + FilterBar`، **`Connections` + `Activity Timeline`**، مدير الـ Plugins التفاعلي، وفلاتر ذكية + كارت زمني خفيف لـ `NexCRM` بإلهام `Twenty` (بدون تعقيد B2B).
- **`Phase 9` — `NexPilot` المتكامل ([ADR-015](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md)):** تكامل كود **`t3code`** (تشغيل CLI Agents باشتراكات العميل وفك Windows shims و`ACP/MCP`) + **`codegraph`** (`StdioTransport JSON-RPC 2.0` والربط بضغطة زر مع 15+ أداة) + **`ponytail`** (حزمة `nexcore-erp` Skills) + **Strict Universal PIN Gate** و**Branch-Scoped Tokens** داخل واجهة `Espresso-Fiori`.
- **`Phase 10` — قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` ([ADR-017](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-017-erpnext-inspired-erp-core-expansion.md)):** إظهار الوصفات والـ Modifiers، خريطة الطاولات + Split/Merge، عهدة الطيارين وتسوية Aggregators، القيود اليدوية والأرصدة الافتتاحية و`Audit Log Viewer`، تقارير `Balance Sheet / GL Detail / AR-AP Aging / Gross Profit / Stock-vs-GL Parity`، **`Ledger Preview`** قبل الحفظ، `Hold Cart`، لوحة الموبايل `/pulse` باعتماد المقترحات بـ PIN، وفحص واسترجاع النسخ الاحتياطية.
- **`Phase 11` — التغليف للإنتاج ([ADR-014](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-014-desktop-electron-and-thermal-printer.md)):** تطبيق Windows **`Electron`** بدبل كليك (بنمط `t3code`) + ناقلا الطباعة الحرارية `80mm/58mm` (`TCP 9100` و`USB Windows Spooler`) + حزمة **`Supabase`** الإنتاجية (`fail-fast` + `schema.sql`).
- **`Phase 12` — ما بعد الإطلاق (`v2.6 Layer B` + `minimind`):** جولة تنقيح داخليات السيستم وملاحظات المؤسس + الترقية التوسعية للمستندات والمشتريات و`FEFO` والولاء وإقفال السنة + تدريب وربط النموذج الأوفلاين المخصص بمرجع `minimind`.

---

## 3. مصفوفة التحكم والرقابة في نقطة البيع وأمان الـ AI (`Anti-Theft & AI Matrix`)

| نقطة الضعف في المحلات التقليدية                                 | كيف يمنعها `NexCore` / `NexCash` / `NexPilot`                                                                                                                 | الحالة        |
| :-------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------ |
| الكاشير يعدّ الدرج على الرقم اللي ظاهر على الشاشة ويسرق الزيادة | **تقفيل أعمى (`pos.shift.closeBlind`)** + حجب المتوقع والعجز من `/api/shifts` عن دور الكاشير على الشبكة.                                                    | ✅ جاهز ومقسّم (`Phase 7`) |
| الكاشير يعمل خصم كبير لصاحبه                                    | **سقف خصم للفاتورة (`max_order_discount_bps`) + سقف تراكمي للوردية** + إغلاق ثغرة خصم الوصفات (`line_food_cost`)؛ أي زيادة تطلب `PIN` المدير فوراً.         | ✅ في **`Phase 7`** |
| الكاشير يرجّع فاتورة فيزا كاش وياخد الفلوس من الدرج             | **Trigger في SQLite (`trg_refund_same_payment_method`)** يمنع أي مرتجع بوسيلة دفع مختلفة عن الأصلية.                                                          | ✅ موقّع (`Phase 4`) |
| الكاشير يمسح فاتورة قديمة أو يعدّل قيد محاسبي                   | **16 Trigger (Append-Only)** تمنع أي `UPDATE` أو `DELETE` على `journal_entries`, `journal_lines`, `stock_movements`, `branch_tax_policies` والفترات المقفولة. | ✅ موقّع (`Phase 0–3`) |
| الكاشير يصرف فلوس كتير من الدرج تحت بند «مصروفات»               | سقف مصروف للدرج يتطلب موافقة مدير/مالك مع قيد محاسبي فوري.                                                                                                    | ✅ موقّع (`Phase 3`) |
| الكاشير يغيّر سعر الصنف يدوياً أو يبيع تحت التكلفة              | **قفل تعديل السعر ومنع البيع أقل من `avg_cost`** بصافي ما قبل الضريبة + إصلاح حساب الإضافات + منع التعديل المباشر من API.                                      | ✅ في **`Phase 7`** |
| بضاعة تخرج من المخزن الرئيسي ومتوصلش الفرع                      | **تحويل مخزني بخطوتين (`dispatch → confirmReceive`)** + قيد عجز ذرّي تلقائي (`inventory_waste_adjustment` / `inventory_asset`).                                | ✅ في **`Phase 7`** |
| محاولات تخمين PIN المدير أو الدخول بدون جلسة على الواي فاي     | تشفير `Argon2id` + قفل تدريجي 5/10/15 على كل مسارات الدخول + جلسات `HttpOnly` محمية بـ RBAC صارم.                                                              | ✅ في **`Phase 7`** |
| **AI Agent يحاول تعديل المخزون أو الأسعار أو العملاء مباشرة**   | **بوابة `Strict Universal PIN Gate` + نطاق الفروع (`ADR-015`):** `role_ai_agent` ممنوع من أي كتابة (`403 RBAC_DENIED`)؛ أي تعديل يخرج كمسودة `Dry-Run` مقيّدة بنطاق التوكن ولا تتنفذ إلا بموافقة + `PIN` المالك/المدير. | 🔄 التأسيس في `Phase 7` / الكامل في **`Phase 9`** |
