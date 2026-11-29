# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 12`)

> **المبدأ المرجعي:** كل قرار فني ومالي وتصميمي يُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** ويُنفّذ بمسار **«صفر إعادة شغل»** عبر **OpenSpec + Clarify + Goldfish Pre-Code Review + Antigravity Swarm** ([PROCESS.md](./PROCESS.md)).  
> **البوصلة الحاكمة:** [`OWNER_VISION.md`](../../OWNER_VISION.md) (`NexCore Business OS` — `Everything-is-a-Plugin`).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-9-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**.
- **Phase 7 (`phase-7-accepted`):** جلسات `HttpOnly` محمية وRBAC صارم و`Blind Close` و`Owner-PIN Reset`، ذرّية المشتريات وقيد عجز التحويل وبقاء `Day-1 Blank Company`، ونواة `packages/plugin-harness` ([phase-7-review.md](../history/reviews/phase-7-review.md) · [ADR-018](./adr/ADR-018-phase7-harness-security-and-webshell.md)).
- **Phase 8 (`phase-8-accepted`):** حزمة التصميم `packages/ui` (`Espresso-Fiori` + Dark Mode WCAG 2.2 AA + `Ctrl+K` + `DataTable/FilterBar` + `Connections & Timeline`) + `NexCRM` الخفيف ([phase-8-review.md](../history/reviews/phase-8-review.md) · [ADR-019](./adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md)).
- **Phase 9 (`phase-9-accepted`):** نظام تشغيل البيزنس `NexCore Business OS` (`OS App Launcher` + متجر الإضافات + `Developer PIN Gate` + مدير الإضافات الدائم + فك ربط `NexCRM`) ومحرك `NexPilot` (`JSON-RPC 2.0 MCP` + ربط بضغطة زر + استوديو المطور) ([phase-9-review.md](../history/reviews/phase-9-review.md) · [ADR-015](./adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-020](./adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) · [phase-9.html](../history/diagrams/phase-9.html)).

---

## 🛡️ جولة التثبيت الشاملة قبل المرحلة 10 (`Pre-Phase 10 Hardening — ✅ مُنجزة`)

1. **الهوية البصرية والتكافؤ (`Espresso Refresh & Parity`):** الشريط الأيسر الثابت `52px`، اللوجوهات الرسمية، دعم `AR/EN` كامل، النصوص المختصرة (`1–3` كلمات)، محرك قوالب الطباعة العربية، وحارس التكافؤ الآلي `lint:parity`.
2. **الجرد المستمر الحقيقي واختبارات الضغط (`Stock-vs-GL Parity = 0`):**
   - `recordWaste` (`5020/1210`), `stock.opening` + `demo-seed` (`1210/3010` بـ 0 قرش فرق وبلا رصيد سالب), `stock.reconcile` (`5030/1210`), وخيار إقفال الفترة للأرباح المبقاة (`3030`) دون تصفير تقارير الشهر، مع حظر الحركات المخزنية داخل فترات مغلقة.
   - تثبيت/توضيح أرقام معاينة `NexPilot` (`confirmed_entity_id`) + اختبارات ضغط 50 عملية متوازية ودفع مختلط بـ 4 وسائل وعجز الورديات (`1130`/`6060`) وإعادة تشغيل `Outbox`.
3. **تفعيل `Everything-is-a-Plugin` الحقيقي وتوحيد التوثيق:**
   - تشغيل `NexCorePluginRuntime` بـ 7 إضافات سيرفر مستقلة، قفل `403 PLUGIN_DISABLED` على السيرفر والـ `MCP`، الـ 5 مقابس (`Capability Seams`)، الأحداث (`Hooks`)، سجل الواجهة `ClientPluginRegistry` (`React.lazy`)، 5 باقات مرنة، وتنظيم التوثيق في 3 مجلدات + بوابتَي `Clarify` و`Goldfish Pre-Code Review`.

---

## 📊 Phase 10 *(المرحلة النشطة التالية)* — قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` ([ADR-017](./adr/ADR-017-erpnext-inspired-erp-core-expansion.md))

- **فتح شاشات القدرات الجاهزة في الباك إند:** إدارة الوصفات والـ Modifiers بالملي-قرش، خريطة الطاولات + Split/Merge (`NexKitchen`)، عهدة الطيارين وتسوية `Aggregators`، القيود اليدوية وتحويل الخزنة والأرصدة الافتتاحية، تسليم الوردية والـ `Z-Report`، وعارض سجل التدقيق (`Audit Log Viewer`).
- **تقارير `ERPNext` المالية والمخزنية (قراءة فقط + تصدير CSV/XLSX):** `Balance Sheet`، `GL Detail`، `AR/AP Aging`، `Gross Profit by Item`، `Stock Ledger`، `Stock-vs-GL Parity`، و`POS Register`.
- **تحسينات التشغيل و`NexPulse`:** `Ledger Preview` قبل الحفظ + `Hold/Park Cart` + جرد `scan_mode` + استضافة `/pulse` حياً مع أيقونات PWA + زر **فحص واسترجاع النسخة الاحتياطية (`Verify & Restore`)** بالـ PIN ← بوابة **`phase-10-accepted`**.

---

## 🖥️ Phase 11 — تطبيق Windows بدبل كليك + الطابعة الحرارية + `Supabase` ([ADR-014](./adr/ADR-014-desktop-electron-and-thermal-printer.md))

- غلاف `Electron` إنتاجي لـ Windows (`apps/desktop`) بدبل كليك.
- توصيل مقبس `printTransport` الإنتاجي (`TCP 9100` و`USB Windows Print Spooler` `80mm / 58mm`).
- توصيل مقبس `cloudSyncTransport` الإنتاجي لـ `Supabase` (`fail-fast` + `supabase/schema.sql`) ← بوابة **`phase-11-accepted`**.

---

## 🔧 Phase 12 — ما بعد الإطلاق (الإضافات القطاعية + ترقية الترخيص + `v2.6 Layer B` + `minimind`)

- بناء الإضافات القطاعية الكاملة: `NexCustody` (بمرجعية `D:\Brave Downloads\TheBridgeACC`)، `NexContracting`، `NexFurniture` — تصب جميعها في الدفتر الموحد عبر `accounting.journal.postFromPlugin`.
- ترقية مقبس `pluginEntitlement` إلى بصمة الجهاز المشفرة (`Ed25519 + Machine ID`) / التفعيل عن بُعد، وتحميل شاشات React مخصصة عبر `client_entry`.
- ترقية النواة الإضافية (`v2.6 Layer B` — Additive Forward-Only Migrations) + ربط النموذج الأوفلاين المخصص عبر مقبس `nexpilotProvider` بمرجع `minimind` ← بوابة **`phase-12-accepted`**.
