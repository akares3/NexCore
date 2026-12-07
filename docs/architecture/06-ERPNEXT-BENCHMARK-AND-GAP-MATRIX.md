# مصفوفة المقارنة والتحليل المعماري مع ERPNext و Twenty و SAP Design System و Odoo

> **الغرض من الوثيقة:** توثيق نتائج الفحص المعماري Clean-Room لمستودع **ERPNext** (`D:\Brave Downloads\Gits\erpnext`) و**Twenty CRM** (`D:\Brave Downloads\Gits\twenty`) و**SAP Design System (Fiori / Horizon)** وموديولات **Odoo**، ومقارنتها بنظام **NexCore** (**61 جدول**، **16 Trigger**، **35 حساب**، **159 Action**، موقّع حتى **`phase-12-accepted`**).
> *(كل القرارات Clean-Room TypeScript 100% بدون أي نسخ من رخص GPLv3 أو AGPLv3.)*

---

## 1. أين يتفوق NexCore بالفعل؟ (المزايا التنافسية المحفوظة)

1. **سلامة مالية محمية داخل قاعدة البيانات (`16 SQLite Triggers`):** تمنع فيزيائياً أي `UPDATE/DELETE` على القيود وحركات المخزون وسجل التدقيق والفترات المغلقة.
2. **دقة حسابية مطلقة بدون `Floating-Point Drift`:** العملة بالقرش الصحيح (`INTEGER piasters`) وتكلفة الوصفات بالـ `milli-piasters` مع ترحيل الكسور.
3. **جرد مستمر حقيقي (`Perpetual Inventory — 0 قرش فرق`):** كل حركة مخزنية (`opening` ← `1210/3010`، `recordWaste` ← `5020/1210`، `reconcile` ← `5030/1210`، مشتريات، عجز تحويلات، مبيعات ومرتجعات) تنشئ قيداً محاسبياً ذرّياً متوازناً وتمنع الكتابة داخل الفترات المغلقة.
4. **معمارية `Everything-is-a-Plugin` حقيقية وأوفلاين فائق السرعة:** `NexCorePluginRuntime` + قفل فعلي `403 PLUGIN_DISABLED` على السيرفر والـ `MCP` + تحميل عند الطلب `React.lazy` + `SQLite WAL` سريع جداً (نجاح 50 عملية بيع متوازية بدون أي قفل أو مخزون سالب).
5. **حوكمة `Agent-Native` آمنة (`Dry-Run + Owner PIN` + `Developer PIN`):** كل الأوامر موحدة بين الويب والـ CLI والـ MCP مع استحالة التعديل المباشر من الـ AI.

---

## 2. مصفوفة الفجوات والدمج المعتمد (`Gap & Integration Matrix`)

### أولاً: واجهة المستخدم وتجربة الاستخدام (`UI/UX` — [ADR-016](./adr/ADR-016-espresso-fiori-design-system-and-ux.md))

| الميزة / النمط المرجعي | المصدر المرجعي | حالة NexCore اليوم |
| :--- | :--- | :--- |
| **هوية `ERPNext Espresso` + شريط أيسر ثابت `52px` + وضع ليلي WCAG 2.2 AA** | Frappe `Espresso` + SAP Horizon | ✅ مُنجزة وموقّعة (`Phase 8` + `Pre-Phase 10`) |
| **دعم لغتين `AR/EN` كامل + نصوص مختصرة (`1–3` كلمات) + كثافة `Cozy/Compact`** | SAP Fiori + ERPNext Desk | ✅ مُنجزة ومثبتة |
| **شريط البحث الشامل `Ctrl+K` + `URL Routing` + `Connections & Timeline`** | Frappe Desk + ERPNext Form View | ✅ مُنجزة وموقّعة (`Phase 8`) |
| **تجربة عملاء `NexCRM` خفيفة (فلاتر ذكية + خط زمني بدون تعقيد B2B)** | `Twenty` (Clean-Room UX) | ✅ مُنجزة ومفصولة عن `NexCash` (`Phase 8–9`) |
| **سجل واجهات `ClientPluginRegistry` + `React.lazy` + `PluginErrorBoundary`** | `deepseek-harness` (MIT) | ✅ مُنجزة ومفعّلة بالكامل (`Pre-Phase 10`) |

### ثانياً: القدرات التشغيلية والمحاسبية والمخزنية ([ADR-017](./adr/ADR-017-erpnext-inspired-erp-core-expansion.md))

| الميزة المستخرجة | المرجع في ERPNext / Odoo | الحالة والتوقيت |
| :--- | :--- | :--- |
| **الجرد المستمر الحقيقي (`opening`, `recordWaste`, `reconcile`, `purchases`, `transfers`) + منع الحركات في فترة مغلقة** | `stock_entry.py` + `stock_controller.py` | ✅ **مُنجزة ومختبرة آلياً بـ `0` فرق (`Phase 7` + `Pre-Phase 10`)** |
| **قفل الفترة + خيار سند إقفال الأرباح والخسائر للأرباح المبقاة (`3030`) دون تصفير تقارير الشهر** | `period_closing_voucher.py` | ✅ **مُنجزة (`accounting.period.close` مع `close_to_retained_earnings: true`)** |
| **واجهات القدرات الجاهزة في الباك-إند + `Ledger Preview` + تقارير `NexReports Layer A` (`Balance Sheet`, `GL Detail`, `AR/AP Aging`, `Gross Profit`, `Stock-vs-GL Parity`, `POS Register` + منشئ التقارير بالـ `Developer PIN`)** | ERPNext Reports + `ledger_preview.js` | ✅ **مُنجزة وموقّعة (`phase-10-accepted` — `ADR-021`)** |
| **جاهزية `V1.0` الكاملة: فك ربط الـ 5 مناطق + `UI Slots` + ترخيص `Ed25519 + Machine ID` + شات `NexPilot` المدمج (`ACP` + `Ollama`) + طابعة حرارية `TCP 9100 / USB Spooler` + `Supabase` + `DESIGN.md` وبوابة الجودة** | `OpenMausBot` (Apache-2.0) + `t3code` + ESC/POS | ✅ **مُنجزة وموقّعة (`phase-11-accepted` — `ADR-022`)** |
| **التثبيت الجراحي لعيوب الفحص الميداني + `Hybrid NexPilot` الآمن لكل مستخدم + الطباعة المزدوجة وجدولة النسخ و`Auto-Lock` (0 تعديل DDL)** | ERPNext + Twenty CRM + Field Audit | ✅ **مُنجزة وموقّعة (`phase-12-accepted` — `ADR-023`)** |
| **دورة `Draft → Submitted → Amend` + `1220 stock_in_transit` + `PO/GRN/LCV` + `FEFO` + `AR/AP Allocations` + `Cost Centers` + إضافات `Bucket B` + تطويرات `NexCRM`** | ERPNext Buying / Stock / Accounts + Twenty CRM | 🔜 **`Phase 13` *(المرحلة النشطة التالية على 4 موجات `13A..13D` — `v2.6` Additive Migrations)*** |
| **تغليف برنامج Windows الواحد دبل كليك (`NexCore-Setup.exe`: `Primary Hub` + `Terminal`) + ربط موبايل `/pulse` على `Supabase Auth JWT`** | `t3code` desktop + Electron (`ADR-014`) | 🔜 **`Phase 14` *(التغليف النهائي لمرة واحدة بعد اختبار كل السيستم بـ `pnpm start`)*** |
| **الفاتورة والإيصال الإلكتروني المصري (`ETA`) + `Auto-Update`، تليها الإضافات القطاعية (`NexCustody`، `NexContracting`، `NexFurniture`)** | Egypt ETA + Vertical Plugins | 🔜 **`V1.1` ثم `V2`** |

---

## 3. ما استبعدناه عمداً (سياسة منع التضخم — `Anti-Bloat Policy`)
- ❌ **مرفوض في V1 و`v2.6`:** التصنيع الثقيل (`Workstations`, `Job Cards`, `Plant Floor`, `Routing`)، التصنيع لدى الغير، السنترال (`Telephony`)، الأسهم والمساهمين، والصيانة الصناعية الثقيلة.
- ⏳ **مؤجّل لما بعد التوسع الإقليمي:** تعدد العملات وإعادة تقييم فروق العملة (`Multi-Currency FX Revaluation`).
