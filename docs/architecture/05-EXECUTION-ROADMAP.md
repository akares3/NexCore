# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 14 → Phase 15 (.exe) → Post-.exe`)

> **المبدأ المرجعي:** كل قرار محاسبي ومخزني وتصميمي يُطابَق عميقاً مع **`D:\Brave Downloads\Gits\erpnext`** ويُنفّذ بنظام **المسارين** ([AGENTS.md](../../AGENTS.md) · [PROCESS.md](./PROCESS.md)).  
> **البوصلة الحاكمة:** [`OWNER_VISION.md`](../../OWNER_VISION.md) · **المؤجلات لما بعد `.exe`:** [`ROADMAP-AND-BACKLOG.md`](../business/ROADMAP-AND-BACKLOG.md).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-14-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**.
- **Phase 7 (`phase-7-accepted`):** جلسات `HttpOnly` محمية وRBAC صارم و`Blind Close` و`Owner-PIN Reset`، ذرّية المشتريات وقيد عجز التحويل وبقاء `Day-1 Blank Company`، ونواة `packages/plugin-harness` ([phase-7-review.md](../history/reviews/phase-7-review.md) · [ADR-018](./adr/ADR-018-phase7-harness-security-and-webshell.md)).
- **Phase 8 (`phase-8-accepted`):** حزمة التصميم `packages/ui` (`Espresso-Fiori` + Dark Mode WCAG 2.2 AA + `Ctrl+K` + `DataTable/FilterBar` + `Connections & Timeline`) + `NexCRM` الخفيف ([phase-8-review.md](../history/reviews/phase-8-review.md) · [ADR-019](./adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md)).
- **Phase 9 (`phase-9-accepted`):** نظام تشغيل البيزنس `NexCore Business OS` (`OS App Launcher` + متجر الإضافات + `Developer PIN Gate` + مدير الإضافات الدائم + فك ربط `NexCRM`) ومحرك `NexPilot` ([phase-9-review.md](../history/reviews/phase-9-review.md) · [ADR-015](./adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-020](./adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md)).
- **Phase 10 (`phase-10-accepted` — `d8768ba`):** إضافة **`NexReports`** الثامنة + معاينة `Dry-Run Ledger Preview` + تبويبات `ERPNext Layer A` + لوحة الموبايل الحية للمالك فقط **`/pulse`** + **`Verify & Restore`** ([phase-10-review.md](../history/reviews/phase-10-review.md) · [ADR-021](./adr/ADR-021-nexreports-erpnext-layer-a-and-pulse.md)).
- **Phase 11 (`phase-11-accepted` — `2559afa`):** فك الـ 5 مناطق الثابتة للإضافات + فتحات `UI Slots` + الترخيص التجاري الأوفلاين `Ed25519 + Machine ID` + شات `NexPilot` المدمج + الطباعة الحرارية (`TCP 9100`/`USB Spooler`) + حزمة `Supabase` المعزولة + [DESIGN.md](./DESIGN.md) وبوابة الجودة (`Mutation Checks` 5/5) ([phase-11-review.md](../history/reviews/phase-11-review.md) · [ADR-022](./adr/ADR-022-v1-readiness-decoupling-licensing-chat-hardware.md)).
- **Phase 12 (`phase-12-accepted` — `605bfdf` — 0 تعديل DDL):** التثبيت الجراحي لعيوب الفحص الميداني + ضوابط النقدية وفصل المهام + الطباعة المزدوجة (`CP1256`/`CP864`) + `DailyBackupScheduler` + المزامنة الصادقة + `Auto-Lock` وتغيير `0000` + **`Hybrid NexPilot`** الآمن لكل مستخدم (`159` إجراءً موحداً) ([phase-12-review.md](../history/reviews/phase-12-review.md) · [ADR-023](./adr/ADR-023-phase12-surgical-hardening-ops-and-hybrid-nexpilot.md)).
- **Phase 13-Core (`phase-13-accepted` — `bbdb697` — ترحيلات `v2.6` إضافية دون لمس الـ 16 Trigger):** الـ 6 أساسات المحاسبية والمخزنية بمطابقة عميقة مع `ERPNext` — هرم شجرة الحسابات، مراكز التكلفة بمركز افتراضي للفرع، دورة المستند (`Draft/Submit/Cancel/Amend`) بقيود وحركات عكسية، البيع والشراء الآجل وتخصيص الدفعات (`payment_entries`)، تحويلات المخازن الرسمية + `1220 stock_in_transit` + متوسط التكلفة المتحرك لكل مخزن، السنوات المالية وإقفال `3030` وإعادة الفتح عبر `Owner PIN`، ونظام التفويض المرن بيد المالك (`198` إجراءً موحداً) ([phase-13-review.md](../history/reviews/phase-13-review.md) · [ADR-024](./adr/ADR-024-phase13-core-erpnext-foundations.md)).
- **Phase 14 (`phase-14-accepted` — `8ad18c2` — ترحيلات `v2.7` إضافية دون لمس الـ 16 Trigger):** الإضافة الرسمية التاسعة **`NexCustody`** + ترقيات `NexBooks` للعمل بدون `POS` ولا `NexStock` (مصروفات إدارية بلا وردية، أي حساب نقدية/بنك/عهدة، فواتير موردين غير مخزنية وسجل الأصول الثابتة `1500..1540`، والحد الفاصل لليوم التشغيلي `03:30`) + الوضع اليدوي الصافي للإضافات (`Manual Mode`، `231` إجراءً موحداً) ([phase-14-review.md](../history/reviews/phase-14-review.md) · [ADR-025](./adr/ADR-025-phase14-nexcustody-non-pos-erp.md)).

---

## 🚀 المحطات الأربع المعتمدة نحو إطلاق `NexCore-Setup.exe`

1. **المحطة الأولى *(مُنجزة — المسار السريع، 0 تعديل DDL، 0 تعديل على `NexPilot`)*:**
   - توحيد نظام المسارين (`Fast Track` / `Protected Track`) بدون تكرار، إضافة أمري `pnpm gate:fast` و`pnpm gate:full`، وبناء حزمة **`Playwright E2E`** الحية متضمّنة **اليوم الذهبي المحاسبي** + دليل التجربة اليدوية للمؤسس ([GOLDEN-ACCOUNTING-DAY-GUIDE.md](../business/GOLDEN-ACCOUNTING-DAY-GUIDE.md)).
2. **المحطة الثانية — `Phase 13-Core` *(مُنجزة ومختومة `phase-13-accepted` — `bbdb697`)*:**
   - الـ **6 أساسات المحاسبية والمخزنية** بمطابقة عميقة مع `ERPNext` + نظام التفويض المرن بيد المالك.
3. **المحطة الثالثة *(مُنجزة — وقفة النظافة والاستيراد ويوم التشغيل الموازي)*:**
   - نظافة تشغيل `POS` و`KDS` والطباعة والوردية، استكمال واجهة `NexBooks`، أداة استيراد Excel الأوفلاين، ويوم التشغيل الموازي (`Shadow Day`).
4. **المحطة الرابعة — `Phase 14` *(مُنجزة ومختومة `phase-14-accepted` — `8ad18c2`)*:**
   - الإضافة الرسمية التاسعة **`NexCustody`** + ترقيات `NexBooks` بدون `POS` + الوضع اليدوي الصافي للإضافات + التحقق الكامل بدون `POS` مع `0` قرش فرق.
5. **المحطة الخامسة — `Phase 15` *(التغليف النهائي لمرة واحدة — مؤجلة لما بعد التجربة الحية)*:**
   - بناء مثبّت Windows الواحد **`NexCore-Setup.exe`** (`Primary Hub` + `Terminal` + طابعة USB + Firewall/QR/mDNS/Auto-Lock/Recovery Key) وربط موبايل المالك `/pulse` على `Supabase Auth JWT` ([ADR-014](./adr/ADR-014-desktop-electron-and-thermal-printer.md))، واختباره بحزمة `Playwright` على `Electron`.

---

## 🔧 ما بعد الإطلاق (`Post-.exe`)

تُحفظ كل التطويرات والإضافات المؤجلة لما بعد إطلاق `.exe` (`NexPilot v2`، توسعات `ERP` الأمامية، إضافات `Wave 13D` الاختيارية، `V1.1 ETA + Auto-Update`، وإضافات `V2` القطاعية والأفكار المستقبلية) في [`docs/business/ROADMAP-AND-BACKLOG.md`](../business/ROADMAP-AND-BACKLOG.md).
