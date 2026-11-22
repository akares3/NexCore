# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 12`)

> **المبدأ المرجعي:** كل قرار فني ومالي وتصميمي في الخريطة دي بيُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** وبمكتبات الـ Open-Source المعتمدة في [[PROCESS|دستور العمل]]، وبتتنفذ بمسار **«صفر إعادة شغل»** عبر **Antigravity Swarm** (`Neon + Hydrogen` فقط — بدون OpenCode وبدون Claude).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-7-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى (`P95 ~ 21ms`)، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**. *(محفوظة بتاجاتها بدون تعديل).*
- **Phase 7 (`phase-7-accepted` على الكوميت `8c0cb83` عبر `antigravity-reviewer`):** إغلاق حوكمة `Antigravity Swarm` + `OpenSpec` + `Understand-Anything`، جلسات `HttpOnly` محمية وRBAC صارم و`Blind Close` و`Owner-PIN Reset` ومنع تزوير `override_by_user_id`/`approved_by`، إصلاح خصم الوصفات وإضافات الأسعار وذرّية المشتريات وقيد عجز التحويل وبقاء وضع `Day-1 Blank Company`، وترقية `Everything-is-a-Plugin` (`deepseek-harness`) + `React ErrorBoundary` ([phase-7-plan.md](./phases/phase-7-plan.md) · [phase-7-review.md](./reviews/phase-7-review.md) · [ADR-018](./adr/ADR-018-phase7-harness-security-and-webshell.md)).

---

## 🎨 Phase 8 — حزمة التصميم والواجهة الموحّدة `packages/ui` (`NexCore Espresso-Fiori` + `NexCRM Twenty UX` — *(المرحلة النشطة القادمة)*)

*بناء الواجهة الموحدة مرة واحدة لكل التطبيقات قبل إضافة شاشات `NexPilot` و`ERPNext Layer A` و`NexPulse`:*
- **حزمة `packages/ui` مشتركة ([ADR-016](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md)):** توكنات `Frappe Espresso` الفاتحة الهادئة (`#f8f8f8` / `#ffffff` / `#171717` / ألوان حالات باستيل فقط) + وضع ليلي تلقائي `[data-theme="dark"]` (`SAP Horizon WCAG 2.2 AA`) + خط `Cairo` للعربي مع `tabular-nums`.
- **تبديل الكثافة (`SAP Fiori Density`):** `Cozy 44px` للتاتش (`NexCash` و`NexKitchen` و`NexPulse`) و`Compact 32px` للإدارة والمحاسبة والمخازن.
- **بيئة ERP احترافية و`NexCRM` خفيف (بإلهام `Twenty` النظيف بدون تعقيد B2B):** `URL Routing + Breadcrumbs` + شريط البحث الشامل **`Awesome Bar (Ctrl+K)`** + جدول **`DataTable + FilterBar`** موحد + نمط المستند (`Connections Pill Bar` + `Activity Timeline` من `audit_logs`) + **فلاتر ذكية لعملاء `NexCRM` وكارت جانبي بخط زمني للطلبات والولاء والواتساب** + شاشة **مدير الـ Plugins التفاعلي** (`deepseek-harness`) + إغلاق Modals بـ `Escape` + اختصارات الكاشير (`F2/F4/F9`) ← بوابة **`phase-8-accepted`**.

---

## 🤖 Phase 9 — `NexPilot` المتكامل ([ADR-015](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) — كود `t3code` + `codegraph` + `ponytail`)

- **محرك `packages/nexpilot` (Pure TypeScript MIT بدون `effect-ts`):** تكييف كود **`t3code`** لفك Windows `.cmd` shims واكتشاف وتشغيل CLI Agents الجهاز (`Claude Code`, `Codex`, `Gemini CLI`, `OpenCode`, `Antigravity`, `Ollama`) باشتراكات العميل الحالية وإنهاء نظيف لـ `processGroup` + فتحة `NexPilotProvider` Seam.
- **سيرفر MCP قياسي (`JSON-RPC 2.0` عبر `stdio` وHTTP):** مكيّف من **`codegraph`** (`StdioTransport` + watchdogs) يكشف أدوات القراءة + `nexpilot.proposal.create/list` مع **توكنات مقيدة بنطاق الفروع** و**Strict Universal PIN Gate**.
- **الربط بضغطة زر + حزمة `Skills`:** تكييف محرك **`codegraph/src/installer/targets/*`** وهياكل **`ponytail`** لتقديم زرار **«ربط تلقائي / فصل»** داخل شاشة `NexPilot` (ياخد Backup ← يثبّت حزمة `nexcore-erp` Skills ← يصدر Token ← يسجّل MCP في 15+ أداة بدون لمس JSON) ← بوابة **`phase-9-accepted`**.

---

## 📊 Phase 10 — قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` ([ADR-017](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-017-erpnext-inspired-erp-core-expansion.md))

- **فتح شاشات الـ 81 Action الجاهزة في الباك إند (على واجهة `packages/ui`):** إدارة الوصفات والـ Modifiers بحساب الملي-قرش، خريطة الطاولات + Split/Merge (`NexKitchen`)، عهدة الطيارين وتسوية `Aggregators`، القيود اليدوية وتحويل الخزنة والأرصدة الافتتاحية، تسليم الوردية والـ `Z-Report`، و**عارض سجل التدقيق (`Audit Log Viewer`)**.
- **تقارير `ERPNext` المالية والمخزنية (قراءة فقط + تصدير CSV/XLSX):** `Balance Sheet`، `GL Detail`، `AR/AP Aging`، `Gross Profit by Item`، `Stock Ledger`، و`Stock-vs-GL Parity` (مطابقة مستمرة `0` فرق)، و`POS Register`.
- **تحسينات التشغيل:** **`Ledger Preview`** (معاينة القيد وحركة المخزن عبر `dryRun: true` قبل الحفظ) + `Hold/Park Cart` + تحذير الوردية القديمة + جرد `scan_mode` + حارس منع التكرار.
- **تقفيل `NexPulse` و`DR`:** أيقونات PWA محلية (`192×192`, `512×512`) + استضافة `/pulse` حياً داخل السيرفر المحلي باعتماد مقترحات `NexPilot` بالـ PIN + زر **فحص واسترجاع النسخة الاحتياطية (`Verify & Restore`)** بالـ PIN ← بوابة **`phase-10-accepted`**.

---

## 🖥️ Phase 11 — تطبيق Windows بدبل كليك + الطابعة الحرارية + `Supabase` ([ADR-014](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-014-desktop-electron-and-thermal-printer.md))

- **غلاف `Electron` إنتاجي لـ Windows (`apps/desktop`):** مبني بنمط `t3code` desktop وتصميم `packages/ui` لتشغيل السيرفر المحلي والواجهة بدبل كليك (`NSIS Installer / Portable .exe`) مع إبقاء اختبارات الـ Gate `Node-only`.
- **الطباعة الحرارية الإنتاجية (`80mm / 58mm`):** ناقل `TCP 9100` للشبكة + ناقل `Windows Print Spooler` لطابعات USB مع منع طباعة الريسيت المكرر.
- **حزمة إنتاج `Supabase`:** قراءة `NEXCORE_SUPABASE_URL` / `NEXCORE_SUPABASE_KEY` من البيئة فقط مع اختبار `fail-fast` + ملف `supabase/schema.sql` (`UNIQUE(idempotency_key)`) + دليل تشغيل أول عميل Pilot ← بوابة **`phase-11-accepted`**.

---

## 🔧 Phase 12 — ما بعد الإطلاق (`v2.6 Layer B` + تنقيح الداخليات + `minimind`)

- **جولة مراجعة وتصليح داخليات السيستم وملاحظات المؤسس** على المنتج المتكامل (واختبارات `e2e` المسجّلة).
- **ترقية النواة الإضافية (`v2.6 Layer B` — Additive Forward-Only Migrations):** دورة `Draft → Submitted → Cancelled / Amend`، دورة المشتريات الكاملة (`MR → PO → GRN → Invoice` + 3-Way Matching + `Reorder Rules` + `Landed Cost`)، تتبع `Batch/Expiry FEFO`، الوصفات الفرعية للمطبخ المركزي، العروض والكوبونات ودفتر الولاء، `Period Closing Voucher` + `Cost Centers` + `Cash Flow` + تسوية البنك، جداول SQL حقيقية للتحويلات والمقترحات، `Light HR` + أدوار مخصصة + `Multi-UOM` + `ETA e-Receipt`.
- **تدريب وربط النموذج الأوفلاين المخصص لـ `NexCore`** بمرجع **`minimind`** داخل فتحة `NexPilotProvider` Seam ← بوابة **`phase-12-accepted`**.
