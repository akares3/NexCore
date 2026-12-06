# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 14 (V1.0) → V1.1 → V2`)

> **المبدأ المرجعي:** كل قرار فني ومالي وتصميمي يُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** ويُنفّذ بمسار **«صفر إعادة شغل»** عبر **OpenSpec + Clarify + Goldfish Pre-Code Review + Antigravity Swarm** ([PROCESS.md](./PROCESS.md)).  
> **البوصلة الحاكمة:** [`OWNER_VISION.md`](../../OWNER_VISION.md) (`NexCore Business OS` — `Everything-is-a-Plugin`).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-11-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**.
- **Phase 7 (`phase-7-accepted`):** جلسات `HttpOnly` محمية وRBAC صارم و`Blind Close` و`Owner-PIN Reset`، ذرّية المشتريات وقيد عجز التحويل وبقاء `Day-1 Blank Company`، ونواة `packages/plugin-harness` ([phase-7-review.md](../history/reviews/phase-7-review.md) · [ADR-018](./adr/ADR-018-phase7-harness-security-and-webshell.md)).
- **Phase 8 (`phase-8-accepted`):** حزمة التصميم `packages/ui` (`Espresso-Fiori` + Dark Mode WCAG 2.2 AA + `Ctrl+K` + `DataTable/FilterBar` + `Connections & Timeline`) + `NexCRM` الخفيف ([phase-8-review.md](../history/reviews/phase-8-review.md) · [ADR-019](./adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md)).
- **Phase 9 (`phase-9-accepted`):** نظام تشغيل البيزنس `NexCore Business OS` (`OS App Launcher` + متجر الإضافات + `Developer PIN Gate` + مدير الإضافات الدائم + فك ربط `NexCRM`) ومحرك `NexPilot` (`JSON-RPC 2.0 MCP` + ربط بضغطة زر + استوديو المطور) ([phase-9-review.md](../history/reviews/phase-9-review.md) · [ADR-015](./adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-020](./adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) · [phase-9.html](../history/diagrams/phase-9.html)).
- **Phase 10 (`phase-10-accepted` — `d8768ba`):** إضافة **`NexReports`** الثامنة (الـ 6 تقارير الديناميكية + تصدير `CSV/XLSX` + منشئ التقارير المخصصة بالـ `Developer PIN`) + معاينة `Dry-Run Ledger Preview` + تبويبات وقدرات `ERPNext Layer A` + لوحة الموبايل الحية للمالك فقط **`/pulse`** + فحص واسترجاع النسخ الاحتياطية المشفرة **`Verify & Restore`** ([phase-10-review.md](../history/reviews/phase-10-review.md) · [ADR-021](./adr/ADR-021-nexreports-erpnext-layer-a-and-pulse.md) · [phase-10.html](../history/diagrams/phase-10.html)).
- **Phase 11 (`phase-11-accepted` — `2559afa`):** جاهزية الـ `V1.0` الكاملة — فك الـ 5 مناطق الثابتة للإضافات + فتحات `UI Slots` الحية (`<PluginSlotHost />`) + الترخيص التجاري الأوفلاين (`Ed25519 + Machine ID` بفترة سماح 7 أيام وتفعيل حصري للمالك) + شات `NexPilot` العربي المدمج بـ 4 تبويبات ومحركات `ACP` (`OpenCode`/`Antigravity`) و`Ollama` وأزرار سريعة قابلة للتخصيص وكارت اعتماد `Owner PIN` + الطباعة الحرارية الإنتاجية (`TCP 9100` و`USB Windows Print Spooler` مع عزل الفروع) + حزمة `Supabase` السحابية المعزولة (`fail-fast` + `supabase/schema.sql`) + [DESIGN.md](./DESIGN.md) + فحوصات `scan:dead` و`weigh:dist` و`Mutation Checks` (`5/5`) ([phase-11-review.md](../history/reviews/phase-11-review.md) · [ADR-022](./adr/ADR-022-v1-readiness-decoupling-licensing-chat-hardware.md) · [phase-11.html](../history/diagrams/phase-11.html)).

---

## 🛡️ جولة التثبيت الشاملة قبل المرحلة 10 (`Pre-Phase 10 Hardening — ✅ مُنجزة`)

1. **الهوية البصرية والتكافؤ (`Espresso Refresh & Parity`):** الشريط الأيسر الثابت `52px`، اللوجوهات الرسمية، دعم `AR/EN` كامل، النصوص المختصرة (`1–3` كلمات)، محرك قوالب الطباعة العربية، وحارس التكافؤ الآلي `lint:parity`.
2. **الجرد المستمر الحقيقي واختبارات الضغط (`Stock-vs-GL Parity = 0`):**
   - `recordWaste` (`5020/1210`), `stock.opening` + `demo-seed` (`1210/3010` بـ 0 قرش فرق وبلا رصيد سالب), `stock.reconcile` (`5030/1210`), وخيار إقفال الفترة للأرباح المبقاة (`3030`) دون تصفير تقارير الشهر، مع حظر الحركات المخزنية داخل فترات مغلقة.
   - تثبيت/توضيح أرقام معاينة `NexPilot` (`confirmed_entity_id`) + اختبارات ضغط 50 عملية متوازية ودفع مختلط بـ 4 وسائل وعجز الورديات (`1130`/`6060`) وإعادة تشغيل `Outbox`.
3. **تفعيل `Everything-is-a-Plugin` الحقيقي وتوحيد التوثيق:**
   - تشغيل `NexCorePluginRuntime` بـ 8 إضافات سيرفر رسمية، قفل `403 PLUGIN_DISABLED` على السيرفر والـ `MCP`، الـ 5 مقابس (`Capability Seams`)، الأحداث (`Hooks`)، سجل الواجهة `ClientPluginRegistry` (`React.lazy`)، باقات مرنة، وتنظيم التوثيق في 3 مجلدات + بوابتَي `Clarify` و`Goldfish Pre-Code Review`.

---

## 🚀 Phase 12 *(المرحلة النشطة الآن — 0 تعديل DDL)* — التثبيت الجراحي + `Hybrid NexPilot` + جاهزية الطباعة والنسخ والمزامنة

- إغلاق كل عيوب الكود المثبتة في الفحص الميداني (`P12-01..P12-14` + `P12-CRM-1..2`) دون المساس بالـ 61 جدولاً أو الـ 16 Trigger أو الـ 35 حساباً (مع حفظ ربط توكن المستخدم مؤقتاً في `settings` لحين ترحيل `13A`).
- **ضوابط النقدية والمحاسبة والمخزون والـ KDS والـ CRM:** فصل المهام (`approver !== actor`) + سقف عجز افتراضي `500 ج.م` وحد درج `5,000 ج.م` قابلين للتعديل، فحص تطابق عدّ الفئات، سد ثغرة الدفع الجزئي، مطابقة ضريبة `posRegister` مع `acc_2020` وتوحيد `low_stock` و`stock_gl_parity`، قفل حسابات الـ Control ضد القيد اليدوي، إرسال المطبخ التلقائي (`Auto-Fire`) ومنع بيع وصفة بلا وصفة، إزالة حد الـ 500 في `NexCRM` وإضافة التعديل و`tax_id`، `Auto-Lock` للشاشة المشتركة مع حفظ السلة، توحيد عقود `MCP`/`CLI`، و`Demo Seed` نظيف 100% عبر `defineAction`.
- **التشغيل الحقيقي:** تشغيل `ThermalPrintWorker` بملفَي طابعة (`receipt` + `kitchen/bar`) ودعم عربي `CP1256/CP864`، `Daily Backup Scheduler` مرن وقابل للتعديل بالكامل من الإعدادات + فصل `.backup-master.key` + مسار نسخ خارجي اختياري، إزالة خداع `InMemoryCloudSyncTransport` في الأوفلاين، وتفعيل `requireLicense: true` للإنتاج فقط.
- **`Hybrid NexPilot` الآمن لكل مستخدم:** إصلاح `OpenCode` + حارس نصوص المساعدة، المالك افتراضياً مع `2 Toggles` لكل موظف (`CLI Agent` محلي على الـ Terminal عبر HTTP `/mcp` أو مفتاح `Direct HTTP API` المحفوظ مشفّراً من المالك)، طابور أولوية 5 خانات + Fallback، تقاطع الصلاحيات الحقيقي، سد ثغرات `Blind Close` وتكلفة الأصناف، عزل الشات والذاكرة (`<= 4KB`) لكل `(فرع + مستخدم)`، وشخصية مصرية مختصرة من السيرفر فقط.

---

## 🏗️ Phase 13 *(4 موجات مستقلة `13A → 13B → 13C → 13D` — `v2.6` Additive Migrations)* — نواة الـ ERP الكاملة + إضافات `Bucket B` + تطويرات `NexCRM`

1. **`Wave 13A` (أساس `v2.6` والحوكمة والأبعاد):** ترحيل أمامي إضافي `003-v26-erp-core.ts` (`user_version = 3` + 14 حساباً إضافياً منها `1220 stock_in_transit` + Triggers `17–20`)، دورة حياة المستند ومحرك الموافقات، مراكز التكلفة، السنوات المالية وإعادة فتح الفترة، متوسط التكلفة لكل مخزن (`Per-Warehouse WAC`)، ونقل `subject_user_id`/`auth_session_id` إلى `mcp_tokens`.
2. **`Wave 13B` (المدفوعات والخزينة والـ `NexCRM`):** دفتر الأستاذ المساعد للمدفوعات والتخصيص والدفعات المقدمة (`AR/AP`)، البيع الآجل وتسوية الدفع الجزئي، أعمار الديون التاريخية (`Aging as-of-date`)، مطابقة البنك والكارت، التدفقات النقدية، وتطويرات `NexCRM` (الأفراد/الشركات، الملاحظات والمهام، دفتر نقاط الولاء، واستيراد `CSV/XLSX`).
3. **`Wave 13C` (المشتريات الثلاثية + `Landed Cost` + `FEFO`):** `PO → GRN → Purchase Invoice` (3-Way Match + إشعار مدين)، `Landed Cost Voucher`، الباتش والصلاحية الاختيارية (`FEFO`)، جداول حقيقية للتحويلات والمقترحات، وفحص ثبات اللقطات المالية تمهيداً لـ `ETA`.
4. **`Wave 13D` (إضافات `Bucket B` الاختيارية بـ `Everything-is-a-Plugin`):** 6 إضافات قابلة للتشغيل والإطفاء تصب مالياً عبر `accounting.journal.postFromPlugin` (`treasury-pdc` الشيكات المؤجلة، `pricing` العروض والكوبونات وحد الائتمان، `hr-lite` الرواتب الخفيفة، `b2b-sales` مبيعات الجملة، `batch-prep` التجميع الخفيف، و`assets` الأصول الثابتة والإهلاك).

---

## 📦 Phase 14 *(التغليف النهائي لمرة واحدة — إطلاق `V1.0`)* — مثبّت Windows `NexCore-Setup.exe` + ربط `/pulse` السحابي ([ADR-014](./adr/ADR-014-desktop-electron-and-thermal-printer.md))

- تغليف `apps/desktop` (`Electron` + `Web Shell` الحقيقي بلمسة `Navigation API`) في مثبّت Windows واحد **`NexCore-Setup.exe`** بوضعَي تشغيل: **`Primary Hub`** و**`Terminal`** (بجسر طباعة USB محلي وربط `CLI Agent` عبر Hub HTTP `/mcp` بلا قاعدة بيانات محلية + Firewall/QR/mDNS/Auto-Lock/Recovery Key).
- ربط موبايل المالك `/pulse` على `Supabase Auth JWT` وتفعيل `requireLicense: true` في نسخة الإنتاج.

---

## 🔧 ما بعد الإطلاق (`V1.1 → V2`) — بالترتيب المعتمد

1. **`V1.1` *(أول تحديث بعد `.exe`)*:** إضافة الفاتورة والإيصال الإلكتروني المصري **`nexcore.plugin.eta`** + التحديث التلقائي **`Auto-Update`**.
2. **`V2` — الإضافات القطاعية الكاملة والذكاء الأوفلاين:** `NexCustody` (بمرجعية `D:\Brave Downloads\TheBridgeACC`)، `NexContracting`، `NexFurniture` (بشاشات React مخصصة عبر `client_entry` و`UI Slots` + `Remote Provisioning`)، وتشغيل النماذج المحلية الأوفلاين بالكامل (`OpenVINO` / `Cactus` / `minimind` عبر مقبس `nexpilotProvider`).
