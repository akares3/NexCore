# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 12 (V1.0) → V2`)

> **المبدأ المرجعي:** كل قرار فني ومالي وتصميمي يُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** ويُنفّذ بمسار **«صفر إعادة شغل»** عبر **OpenSpec + Clarify + Goldfish Pre-Code Review + Antigravity Swarm** ([PROCESS.md](./PROCESS.md)).  
> **البوصلة الحاكمة:** [`OWNER_VISION.md`](../../OWNER_VISION.md) (`NexCore Business OS` — `Everything-is-a-Plugin`).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-10-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**.
- **Phase 7 (`phase-7-accepted`):** جلسات `HttpOnly` محمية وRBAC صارم و`Blind Close` و`Owner-PIN Reset`، ذرّية المشتريات وقيد عجز التحويل وبقاء `Day-1 Blank Company`، ونواة `packages/plugin-harness` ([phase-7-review.md](../history/reviews/phase-7-review.md) · [ADR-018](./adr/ADR-018-phase7-harness-security-and-webshell.md)).
- **Phase 8 (`phase-8-accepted`):** حزمة التصميم `packages/ui` (`Espresso-Fiori` + Dark Mode WCAG 2.2 AA + `Ctrl+K` + `DataTable/FilterBar` + `Connections & Timeline`) + `NexCRM` الخفيف ([phase-8-review.md](../history/reviews/phase-8-review.md) · [ADR-019](./adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md)).
- **Phase 9 (`phase-9-accepted`):** نظام تشغيل البيزنس `NexCore Business OS` (`OS App Launcher` + متجر الإضافات + `Developer PIN Gate` + مدير الإضافات الدائم + فك ربط `NexCRM`) ومحرك `NexPilot` (`JSON-RPC 2.0 MCP` + ربط بضغطة زر + استوديو المطور) ([phase-9-review.md](../history/reviews/phase-9-review.md) · [ADR-015](./adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-020](./adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) · [phase-9.html](../history/diagrams/phase-9.html)).
- **Phase 10 (`phase-10-accepted` — `d8768ba`):** إضافة **`NexReports`** الثامنة (الـ 6 تقارير الديناميكية + تصدير `CSV/XLSX` + منشئ التقارير المخصصة بالـ `Developer PIN`) + معاينة `Dry-Run Ledger Preview` + تبويبات وقدرات `ERPNext Layer A` (الوصفات والـ Modifiers، خريطة الطاولات وعهدة المناديب داخل `NexKitchen`، القيود اليدوية وتحويل الخزنة والأرصدة الافتتاحية بـ `Owner PIN`، `Z-Report` مع حفظ التقفيل الأعمى + تسليم الوردية + الإكراميات، `Hold F4`، تنبيه 18 ساعة، مسح الباركود الصوتي، وسجل التدقيق المعزول) + لوحة الموبايل الحية للمالك فقط **`/pulse`** + فحص واسترجاع النسخ الاحتياطية المشفرة **`Verify & Restore`** ([phase-10-review.md](../history/reviews/phase-10-review.md) · [ADR-021](./adr/ADR-021-nexreports-erpnext-layer-a-and-pulse.md) · [phase-10.html](../history/diagrams/phase-10.html)).

---

## 🛡️ جولة التثبيت الشاملة قبل المرحلة 10 (`Pre-Phase 10 Hardening — ✅ مُنجزة`)

1. **الهوية البصرية والتكافؤ (`Espresso Refresh & Parity`):** الشريط الأيسر الثابت `52px`، اللوجوهات الرسمية، دعم `AR/EN` كامل، النصوص المختصرة (`1–3` كلمات)، محرك قوالب الطباعة العربية، وحارس التكافؤ الآلي `lint:parity`.
2. **الجرد المستمر الحقيقي واختبارات الضغط (`Stock-vs-GL Parity = 0`):**
   - `recordWaste` (`5020/1210`), `stock.opening` + `demo-seed` (`1210/3010` بـ 0 قرش فرق وبلا رصيد سالب), `stock.reconcile` (`5030/1210`), وخيار إقفال الفترة للأرباح المبقاة (`3030`) دون تصفير تقارير الشهر، مع حظر الحركات المخزنية داخل فترات مغلقة.
   - تثبيت/توضيح أرقام معاينة `NexPilot` (`confirmed_entity_id`) + اختبارات ضغط 50 عملية متوازية ودفع مختلط بـ 4 وسائل وعجز الورديات (`1130`/`6060`) وإعادة تشغيل `Outbox`.
3. **تفعيل `Everything-is-a-Plugin` الحقيقي وتوحيد التوثيق:**
   - تشغيل `NexCorePluginRuntime` بـ 8 إضافات سيرفر رسمية، قفل `403 PLUGIN_DISABLED` على السيرفر والـ `MCP`، الـ 5 مقابس (`Capability Seams`)، الأحداث (`Hooks`)، سجل الواجهة `ClientPluginRegistry` (`React.lazy`)، باقات مرنة، وتنظيم التوثيق في 3 مجلدات + بوابتَي `Clarify` و`Goldfish Pre-Code Review`.

---

## 🚀 Phase 11 *(المرحلة النشطة التالية — جاهزية `V1.0` الكاملة قبل تغليف الويندوز، بدون لمس الـ 61 جدول)*

- **تنظيف آمن وفك الـ 5 مناطق الثابتة للإضافات:**
  - توحيد `resolveBranch` في `@nexcore/core`، حذف الملف المهجور `PluginErrorBoundary.tsx`، إغلاق ملاحظات `P2` المتبقية من `Phase 10`، وإضافة `--list` إلى `cli.ts`.
  - فك الارتباط اليدوي في الـ 5 مناطق (`server.ts`، `action-entitlement-guard.ts`، الباقات الجاهزة، شاشات الواجهة `Launcher/Layout/App/uxHelpers/descriptors`، وفتحات الامتداد بين الإضافات `UI Slots`) بدون تكسير الملفات المستقرة.
- **الترخيص التجاري أوفلاين (`Ed25519 + Machine ID`):** ترقية مقبس `pluginEntitlement` لدعم أكواد تفعيل مشفرة أوفلاين مرتبطة ببصمة جهاز العميل بجانب `Developer PIN` (بدون سيرفر تراخيص).
- **واجهة شات `NexPilot` المدمجة (نمط `OpenMausBot` Apache-2.0 النظيف Clean-Room):**
  - 4 تبويبات في `PilotPage.tsx`: `المساعد الذكي` (شات `RTL` بالبث المباشر + محادثات محفوظة محلياً لكل فرع بدون لمس الـ 61 جدول + قائمة اختيار المحرك والموديل + 4 أزرار بداية سريعة + **كارت اعتماد `Owner PIN` مدمج داخل الشات**) + `المقترحات` + `الإعدادات (Config)` (نقل كروت الفحص والربط وتنبيه تنظيف مؤقتات `Antigravity`) + `إنشاء إضافة` (`Developer PIN`).
  - المحركات المدمجة في `Phase 11`: محرك **`ACP` الموحد (`OpenCode` + `Antigravity`)** + **`Ollama`** محلياً — مع الحفاظ الصارم على توكن `role_ai_agent` القرائي المعزول بالفرع + `Dry-Run + Owner PIN`.
- **الطباعة الحرارية والمزامنة السحابية ([ADR-014](./adr/ADR-014-desktop-electron-and-thermal-printer.md)):**
  - توصيل مقبس `printTransport` الإنتاجي (`TCP 9100` و`USB Windows Print Spooler` `80mm / 58mm`).
  - توصيل مقبس `cloudSyncTransport` الإنتاجي لـ `Supabase` (`fail-fast` + `supabase/schema.sql`).
- **بوابة الجودة وتجربة الاستخدام:** كتابة `docs/architecture/DESIGN.md`، مراجعة `Zero AI-Slop` لكل الشاشات و`/pulse`، فحص الوزن والكود الميت (`scan` و`weigh dist` بدون حذف تلقائي)، واختبارات `Mutation Checks` على الاختبارات المالية والأمنية الحرجة ← بوابة **`phase-11-accepted`**.

---

## 🖥️ Phase 12 *(آخر مرحلة في `V1.0`)* — تطبيق Windows دبل كليك (`Electron .exe`) ([ADR-014](./adr/ADR-014-desktop-electron-and-thermal-printer.md))

- غلاف `Electron` إنتاجي لـ Windows (`apps/desktop`) يعمل بـ Double-Click مباشر بدون شاشة طرفية.
- استبدال واجهة `apps/desktop/src/ui` التجريبية القديمة (`cashier-app.ts` / `index.html`) بواجهة `apps/web-shell` الحقيقية، مع لمسة انتقالات `Navigation API` داخل `Electron` فقط ← بوابة **`phase-12-accepted`** وإطلاق **`V1.0`**.

---

## 🔧 ما بعد الإطلاق (`V2`) — بالترتيب المعتمد

1. **الأولوية الأولى (`Phase 13 / V2.1` — `v2.6 Layer B`):** توسعات النواة الإضافية (`Additive Forward-Only Migrations` بدون المساس بالـ 16 Trigger): `FEFO`، الكوبونات والخصومات، أوامر الشراء والاستلام (`PO/GRN`)، مراكز التكلفة، شؤون العاملين الخفيفة (`Light HR`)، وتجهيز الفاتورة الإلكترونية المصرية (`ETA`).
2. **الإضافات القطاعية الكاملة:** `NexCustody` (بمرجعية `D:\Brave Downloads\TheBridgeACC`)، `NexContracting`، `NexFurniture` — تصب جميعها في الدفتر الموحد عبر `accounting.journal.postFromPlugin` مع تحميل شاشات React مخصصة عبر `client_entry` و`UI Slots` + التفعيل عن بُعد (`Remote Provisioning`).
3. **توسعات الذكاء الاصطناعي المحلية:** دمج شات `Claude` و`Codex` داخل `NexPilot` + تشغيل النماذج المحلية الأوفلاين بالكامل (`OpenVINO` / `Cactus` / `minimind` عبر مقبس `nexpilotProvider`).
