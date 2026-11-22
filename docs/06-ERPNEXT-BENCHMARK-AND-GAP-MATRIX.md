# مصفوفة المقارنة والتحليل المعماري مع ERPNext و Twenty و SAP Design System و Odoo

> **الغرض من الوثيقة:** توثيق نتائج الفحص المعماري لمستودع **ERPNext** (`D:\Brave Downloads\Gits\erpnext`)، ومستودع **Twenty CRM** (`D:\Brave Downloads\Gits\twenty` — مرجع UX خفيف للعملاء بدون نسخ AGPLv3)، وبوابة **SAP Design System (Fiori / Horizon)** وموديولات **Odoo Restaurant/ERP**، ومقارنتها بنظام **NexCore** (**61 جدول**، **16 Trigger**، **81+ Action**، موقّع حتى **`phase-7-accepted`**) لتحديد ما ندمجه الآن، وما نؤجله لـ `v2.6`، وما نرفضه للحفاظ على خفة وسرعة النظام.
>
> *(ملاحظة تقنية: كل قرارات المقارنة استُخرجت مباشرة من الكود المفتوح المصدر بقاعدة Clean-Room 100% بدون أي نسخ مباشر من رخص GPLv3 أو AGPLv3.)*

---

## 1. أين يتفوق NexCore بالفعل؟ (المزايا التنافسية المحفوظة)

قبل استيراد أي ميزة من الخارج، نثبّت نقاط التفوق التي يمتلكها **NexCore** ولا يجوز المساس بها أبداً:

1. **سلامة مالية محمية على مستوى قاعدة البيانات (`16 SQLite Triggers`):** في ERPNext وOdoo الحماية في طبقة التطبيق فقط (`Python`)، بينما في NexCore الداتابيز تمنع فيزيائياً أي `UPDATE/DELETE` على القيود وحركات المخزون وسجل التدقيق والفترات المقفولة.
2. **دقة حسابية مطلقة بدون `Floating-Point Drift`:** العملة مخزنة بالقرش الصحيح (`INTEGER piasters`) وتكلفة خامات الوصفات بالـ **`milli-piasters`** مع ترحيل الكسور (`cost_remainder_milli_piasters`)، مما يلغي مشاكل فروق التقريب المزمنة في أنظمة الـ `float`.
3. **توطين حقيقي للسوق المصري والـ F&B:** ضريبة القيمة المضافة الـ 5 خطوات + 12% خدمة صالة + التقفيل الأعمى (`Blind Shift Close`) + فئات العملة المصرية + عهدة طياري الدليفري (`Courier COD`) + تسوية شركات التوصيل (`Aggregators`) + `InstaPay` والمحافظ الإلكترونية.
4. **أوفلاين حقيقي فائق السرعة (`SQLite WAL` ~ `21ms` P95):** يعمل الفرع بلا إنترنت 100% بملف واحد وتصدير `CSV/XLSX` أوفلاين ونسخ احتياطي مشفّر `AES-256-GCM`.
5. **معمارية `Agent-Native` آمنة (`Dry-Run Proposal Gate` + `PIN`):** جميع الـ 81 Action موحدة بين الـ CLI والويب والـ MCP مع استحالة تعديل الـ AI للدفاتر بدون موافقة بشرية.

---

## 2. مصفوفة الفجوات والدمج المعتمد (`Gap & Integration Matrix`)

### أولاً: واجهة المستخدم وتجربة الاستخدام (`UI/UX` — [ADR-016](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md))

| الميزة / النمط المرجعي | المصدر المرجعي | وضع NexCore قبل التعديل | قرار الدمج في NexCore | المرحلة |
| :--- | :--- | :--- | :--- | :--- |
| **هوية بصرية محايدة وهادئة (`#f8f8f8` Sidebar + `#171717` Primary + `#ededed` Borders)** | ERPNext / Frappe `Espresso` (`css/espresso/colors.css`) | Sidebar كحلي غامق `slate-900` + أزرق/بنفسجي فاقع `indigo-600` | اعتماد **NexCore Espresso-Fiori** عبر حزمة مشتركة `packages/ui` بواجهة فاتحة هادئة وأزرار فحمية وألوان حالات باستيل فقط | **Phase 8 (`packages/ui`)** |
| **الوضع الليلي التلقائي (`Dark Mode`) وتوحيد التوكنات عبر كل التطبيقات** | Frappe Espresso (`--surface-*`, `--ink-*`, `--outline-*`) + SAP Horizon (`WCAG 2.2 AA`) | Light Mode فقط؛ 3 واجهات منفصلة (`web-shell`, `desktop`, `owner-pwa`) بدون توكنات مشتركة | طبقة توكنات CSS موحدة في `packages/ui` تغذي الـ 3 تطبيقات بوضع ليلي تلقائي | **Phase 8 (`packages/ui`)** |
| **تبديل الكثافة (`Cozy 44px` vs `Compact 32px`)** | SAP Design System (`sapUiSizeCozy` / `sapUiSizeCompact`) | كثافة واحدة لكل الشاشات | `Cozy` أوتوماتيك لشاشات التاتش (`NexCash` و`NexKitchen`) و`Compact` لشاشات المحاسبة والمخازن | **Phase 8 (`packages/ui`)** |
| **شريط البحث الشامل (`Awesome Bar — Ctrl+K`)** | Frappe Desk (`Ctrl+G / Cmd+K`) | غير موجود (0 اختصارات كيبورد) | إضافة شريط `Ctrl+K` للبحث الفوري والانتقال والإنشاء السريع في الهيدر | **Phase 8 (`packages/ui`)** |
| **الروابط الحقيقية ومسار التصفح (`URL Routing + Breadcrumbs`)** | ERPNext / SAP Fiori | تنقل بـ `useState` يضيع مع الـ Refresh | Routing حقيقي + Breadcrumbs + إمكانية فتح رابط أي فاتورة أو قيد مباشرة | **Phase 8 (`packages/ui`)** |
| **شاشة المستند (`Connections Pill Bar` + `Activity Timeline`)** | ERPNext Form View (`links[]` + Timeline) | عرض بسيط بدون روابط سريعة بين المستندات | شريط `Connections` يربط الفاتورة بحركة المخزن والقيد والسداد + `Activity Timeline` من `audit_logs` | **Phase 8 (`packages/ui`)** |
| **جدول بيانات موحد (`List Report + Filter Bar + Sort`)** | SAP Fiori List Report + ERPNext List View | جداول بسيطة بدون فرز أو فلاتر مركبة | مكون `DataTable` + `FilterBar` موحد لكل شاشات القوائم | **Phase 8 (`packages/ui`)** |
| **تجربة عملاء سريعة (`Smart Filters + Customer Timeline Drawer`)** | **Twenty CRM** (`D:\Brave Downloads\Gits\twenty` — Clean-Room UI) | جدول عملاء بسيط وبحث مبدئي | فلاتر سريعة (`VIP` / غايبين / آجل) + كارت جانبي للطلبات والنقاط والواتساب (مع رفض تعقيد B2B Deals/Pipelines) | **Phase 8 (`packages/ui`)** |
| **حقن الـ Plugins الفعلي + `ErrorBoundary` لكل Slot** | معمارية `docs/03` + `deepseek-harness` | المسارات مكتوبة بشكل ثابت بدون `ErrorBoundary` | `PluginErrorBoundary` وربط `ui_slots` أُنجزا في **`Phase 7` (موقّع)** ← واجهة مدير الـ Plugins الكاملة في **`Phase 8`** | **Phase 7 ✅ → Phase 8** |

---

### ثانياً: القدرات التشغيلية والمحاسبية والمخزنية (`Domain & ERP Core` — [ADR-017](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-017-erpnext-inspired-erp-core-expansion.md))

| الميزة المستخرجة                                                                                                                                                                                               | المرجع في كود ERPNext / Odoo                                                                 | وضع NexCore اليوم                                             | قرار الدمج والتوقيت                                                    |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- | :------------------------------------------------------------ | :--------------------------------------------------------------------- |
| **ذرّية المخزن مع الحسابات (`Stock-vs-GL Parity`) وقفل الجلسات (`HttpOnly Session Auth`)** | `erpnext/controllers/stock_controller.py` + `frappe/auth.py` | فجوات أمان وذرّية مرصودة | **Phase 7 ✅ *(موقّع رسمياً — `phase-7-accepted`)*** *(0 تعديل في السكيما)* |
| **واجهات القدرات الجاهزة في الباك-إند** (الوصفات والـ Modifiers، خريطة الطاولات + Split/Merge، عهدة الطيارين + تسوية Aggregators، القيود اليدوية + تحويل الخزنة + الأرصدة الافتتاحية، `Audit Log Viewer`)      | Odoo Restaurant Floor Plan + ERPNext BOM & Journal UI                                        | الـ Actions والجدول مبنيين في الباك-إند لكن مختفيين من الـ UI | **Phase 10 (`Layer A`)** *(0 تعديل في السكيما)* |
| **معاينة القيد المحاسبي وحركة المخزن قبل الحفظ (`Ledger Preview`)**                                                                                                                                            | `erpnext/public/js/utils/ledger_preview.js` + `stock_controller.py`                          | محرك `dryRun: true` موجود لكن غير ظاهر كمعاينة في الشاشات     | **Phase 10 (`Layer A`)** *(0 تعديل في السكيما)* |
| **التقارير المالية والمخزنية الأساسية** (`Balance Sheet`، `General Ledger Detail`، `AR/AP Aging`، `Gross Profit by Item`، `Stock Ledger`، `Stock vs GL Parity`، `POS Register`)                                | `erpnext/accounts/report/*` + `erpnext/stock/report/*`                                       | عندنا `Trial Balance` + `P&L` + `VAT` فقط                     | **Phase 10 (`Layer A`)** *(استعلامات قراءة فقط على الـ 61 جدول)* |
| **تحسينات تشغيل الـ POS والمخزن** (`Hold/Park Cart`، تحذير الوردية المفتوحة القديمة، إكمال المتبقي في الدفع المقسم، وضع الجرد بالباركود `scan_mode`، حارس منع التكرار `draft_link_guard`، اختصارات `F2/F4/F9`) | `erpnext/selling/page/point_of_sale/*` + `stock_reconciliation.json` + `draft_link_guard.js` | غير موجودة في الواجهة                                         | **Phase 10 (`Layer A`)** *(0 تعديل في السكيما)* |
| **دورة حياة المستند (`Draft → Submitted → Cancelled / Amend`)**                                                                                                                                                | `docstatus: 0/1/2` + `StatusUpdater` + `AccountsController`                                  | الترحيل فوري (`posted`) بدون مسودة أو سلسلة تعديل             | **`Phase 12 (v2.6)` — ترقية النواة (Additive Migration)** |
| **دورة المشتريات الكاملة (`Material Request → PO → GRN → Purchase Invoice` + 3-Way Matching + `Reorder Rules` + `Landed Cost`)**                                                                               | `erpnext/buying/doctype/*` + `purchase_receipt` + `landed_cost_voucher`                      | فاتورة شراء مباشرة فقط                                        | **`Phase 12 (v2.6)` — ترقية النواة** |
| **تتبع التشغيلات وتواريخ الصلاحية (`Batch / Expiry — FEFO`)**                                                                                                                                                  | `erpnext/stock/doctype/batch` + `batch_item_expiry_status`                                   | غير موجود                                                     | **`Phase 12 (v2.6)` — ترقية النواة (أساسي للـ F&B)** |
| **الوصفات الفرعية وتجهيز المطبخ المركزي (`Multi-Level Sub-Recipes / Batch Prep`)**                                                                                                                             | `erpnext/manufacturing/doctype/bom/bom.py` (`exploded_items`, `process_loss`)                | وصفة مستوى واحد فقط                                           | **`Phase 12 (v2.6)` — ترقية النواة (أساسي للـ F&B)** |
| **محرك العروض والكوبونات ودفتر استبدال النقاط (`Pricing Rules + Coupons + Loyalty Ledger`)**                                                                                                                   | `pricing_rule`, `coupon_code`, `loyalty_program`, `loyalty_point_entry`                      | نقاط ولاء محسوبة نظرياً بدون استبدال محاسبي أو كوبونات        | **`Phase 12 (v2.6)` — ترقية النواة** |
| **شجرة حسابات هرمية + إقفال السنة المالية (`Period Closing Voucher`) + مراكز التكلفة (`Cost Centers`) + تسوية البنك + التدفقات النقدية**                                                                       | `period_closing_voucher`, `accounting_dimension`, `bank_reconciliation_tool`, `cash_flow`    | 35 حساب مسطح + قفل شهري فقط                                   | **`Phase 12 (v2.6)` — ترقية النواة** |
| **نقل التحويلات والمقترحات من `settings` JSON إلى جداول SQL حقيقية**                                                                                                                                           | جداول `Stock Entry` علائقية مفهرسة                                                           | مخزّنة مؤقتاً كـ JSON في `settings` لحماية الـ 61 جدول        | **`Phase 12 (v2.6)` — ترقية النواة** |
| **الحضور والرواتب الخفيفة (`Light HR`) + أدوار مخصصة (`Custom Roles`) + وحدات قياس متعددة (`Multi-UOM`) + الإيصال الإلكتروني (`ETA e-Receipt`)**                                                               | Odoo HR/Attendance + ERPNext `uom_conversion_detail` + Regional Tax                          | 7 أدوار مقفولة + 2-level UOM + عمود `tax_sync_status` فقط     | **`Phase 12 (v2.6)` — ترقية النواة / Plugins** |

---

## 3. ما استبعدناه عمداً من ERPNext (حماية ضد التضخم — `Anti-Bloat Policy`)

للحفاظ على **NexCore** خفيفاً وسريعاً وسهل التشغيل في المحلات والمطاعم بدون الحاجة لفريق استشاريين:
- ❌ **مرفوض في V1 و`v2.6`:** التصنيع الثقيل (`Workstations`, `Job Cards`, `Plant Floor`, `Routing`)، التصنيع لدى الغير (`Subcontracting`)، إدارة المشاريع (`Projects & Timesheets`)، السنترال والمكالمات (`Telephony`)، الأسهم والمساهمين (`Shareholding`)، وإدارة الصيانة الصناعية الثقيلة.
- ⏳ **مؤجّل لما بعد التوسع الإقليمي:** تعدد العملات وإعادة تقييم فروق العملة (`Multi-Currency FX Revaluation`) — نبدأ بـ `EGP` صلبة 100% أولاً.
