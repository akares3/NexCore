# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 12`)

> **المبدأ المرجعي:** كل قرار فني ومالي وتصميمي في الخريطة دي بيُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** وبمكتبات الـ Open-Source المعتمدة في [[PROCESS|دستور العمل]]، وبتتنفذ بمسار **«صفر إعادة شغل»** عبر **Antigravity Swarm** (`Neon + Hydrogen` فقط — بدون OpenCode وبدون Claude).

---

> **البوصلة الحاكمة:** كل مرحلة تُراجَع أولاً على [`OWNER_VISION.md`](../OWNER_VISION.md) (نظام تشغيل بيزنس `Everything-is-a-Plugin` — مش كاشير فقط).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-9-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى (`P95 ~ 21ms`)، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**. *(محفوظة بتاجاتها بدون تعديل).*
- **Phase 7 (`phase-7-accepted` على الكوميت `8c0cb83` عبر `antigravity-reviewer`):** إغلاق حوكمة `Antigravity Swarm` + `OpenSpec` + `Understand-Anything`، جلسات `HttpOnly` محمية وRBAC صارم و`Blind Close` و`Owner-PIN Reset` ومنع تزوير `override_by_user_id`/`approved_by`، إصلاح خصم الوصفات وإضافات الأسعار وذرّية المشتريات وقيد عجز التحويل وبقاء وضع `Day-1 Blank Company`، وترقية `Everything-is-a-Plugin` (`deepseek-harness`) + `React ErrorBoundary` ([phase-7-plan.md](./phases/phase-7-plan.md) · [phase-7-review.md](./reviews/phase-7-review.md) · [ADR-018](./adr/ADR-018-phase7-harness-security-and-webshell.md)).

---

- **Phase 8 (`phase-8-accepted` على الكوميت `88c6dfa` عبر `antigravity-reviewer`):** ✅ مختومة — حزمة `packages/ui` (`Espresso-Fiori`) + `NexCRM` الخفيف ([phase-8-plan.md](./phases/phase-8-plan.md) · [phase-8-review.md](./reviews/phase-8-review.md) · [ADR-019](./adr/ADR-019-phase8-ui-package-and-nexcrm-ux.md)).
- **Phase 9 (`phase-9-accepted` على الكوميت `9a1fcf4` عبر `antigravity-reviewer`):** ✅ مختومة — نظام تشغيل البيزنس `NexCore Business OS` (`OS App Launcher` + متجر الإضافات + قفل المطور `Developer PIN Gate` + مدير الإضافات الدائم + فك ربط `NexCRM`) ومحرك `NexPilot` (`JSON-RPC 2.0 MCP` + ربط بضغطة زر + استوديو المطور) ([phase-9-plan.md](./phases/phase-9-plan.md) · [phase-9-review.md](./reviews/phase-9-review.md) · [ADR-020](./adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md)).

---

## 🎨 Phase 8 (مُنجزة ✅) — حزمة التصميم والواجهة الموحّدة `packages/ui` (`NexCore Espresso-Fiori` + `NexCRM Twenty UX`)

*بناء الواجهة الموحدة مرة واحدة لكل التطبيقات قبل إضافة شاشات `NexPilot` و`ERPNext Layer A` و`NexPulse`:*
- **حزمة `packages/ui` مشتركة ([ADR-016](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md)):** توكنات `Frappe Espresso` الفاتحة الهادئة (`#f8f8f8` / `#ffffff` / `#171717` / ألوان حالات باستيل فقط) + وضع ليلي تلقائي `[data-theme="dark"]` (`SAP Horizon WCAG 2.2 AA`) + خط `Cairo` للعربي مع `tabular-nums`.
- **تبديل الكثافة (`SAP Fiori Density`):** `Cozy 44px` للتاتش (`NexCash` و`NexKitchen` و`NexPulse`) و`Compact 32px` للإدارة والمحاسبة والمخازن.
- **بيئة ERP احترافية و`NexCRM` خفيف (بإلهام `Twenty` النظيف بدون تعقيد B2B):** `URL Routing + Breadcrumbs` + شريط البحث الشامل **`Awesome Bar (Ctrl+K)`** + جدول **`DataTable + FilterBar`** موحد + نمط المستند (`Connections Pill Bar` + `Activity Timeline` من `audit_logs`) + **فلاتر ذكية لعملاء `NexCRM` وكارت جانبي بخط زمني للطلبات والولاء والواتساب** + شاشة **مدير الـ Plugins التفاعلي** (`deepseek-harness`) + إغلاق Modals بـ `Escape` + اختصارات الكاشير (`F2/F4/F9`) ← بوابة **`phase-8-accepted`**.

---

## 🤖 Phase 9 (مُنجزة وموقّعة ✅ — `phase-9-accepted`) — `NexCore Business OS` + `NexPilot` ([phase-9-plan.md](./phases/phase-9-plan.md) · [phase-9-review.md](./reviews/phase-9-review.md) · [ADR-015](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-020](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) · [phase-9.html](./diagrams/phase-9.html))

**الجزء الأول — نظام تشغيل البيزنس (`WP 9.1 → 9.3` ✅ موقّع):**
- شاشة **`NexCore Launcher`** (أيقونات الإضافات المفعّلة فقط) + **متجر وكتالوج الإضافات** (يعرض القطاعية القادمة: `NexCustody` العهد والخزائن بمرجعية `TheBridgeACC`، `NexContracting` المقاولات، `NexFurniture` الموبيليا كـ «متاح قريباً»).
- فك ربط `NexCRM` عن `NexCash`، وإخفاء أي إضافة معطّلة كلياً من الواجهة و`Ctrl+K`.
- **`Developer PIN Gate`** سري منفصل عن `Owner PIN` خلف بوابة `PluginEntitlementProvider` قابلة للترقية (كود تفعيل مرتبط بالجهاز / تفعيل عن بُعد في `Phase 12`) مع حظر كامل لأي التفاف عبر `/api/action` أو `ProposalGate` أو `MCP` أو إنشاء فروع `fnb/hybrid`.
- **مدير إضافات دائم** (`Install / Undo / Restore` من `<NEXCORE_HOME>/plugins/` مع حماية حالة الأحرف على ويندوز وإيقاف عابر للفروع عند الحذف) بنمط `deepseek-harness` + **جسر القيد المالي الموحد** `accounting.journal.postFromPlugin` + واجهة هجينة `Schema-Driven UI` مع فتحة `client_entry` لـ `Phase 12`.

**الجزء الثاني — `NexPilot` (`WP 9.4 → 9.5` ✅ موقّع):**
- **محرك `packages/nexpilot` (Pure TypeScript MIT بدون `effect-ts`):** تكييف كود **`t3code`** لفك Windows `.cmd` shims واكتشاف وتشغيل CLI Agents الجهاز (`Claude Code`, `Codex`, `Gemini CLI`, `OpenCode`, `Antigravity`, `Ollama`) باشتراكات العميل الحالية وعزل متغيرات الأسرار + فتحة `LocalTrainedModelAdapter` Seam لـ `Phase 12`.
- **سيرفر MCP قياسي (`JSON-RPC 2.0` عبر `stdio` وHTTP بسقف `1 MiB`):** مكيّف من **`codegraph`** يكشف أدوات القراءة + `nexpilot.proposal.propose/create/list` مع **توكنات مقيدة بنطاق الفروع وعزل صلاحيات المدير والمالك** و**Strict Universal PIN Gate**.
- **الربط بضغطة زر + حزمة `Skills`:** محرك `AgentAutoConnector` مع هياكل `nexcore-erp` (`SKILL.md` + 4 Playbooks) لتقديم **«ربط تلقائي / فصل»** داخل شاشة `NexPilot` (ياخد Backup `.bak` ← يثبّت المهارات ← يصدر Token ← يسجّل MCP في JSON وTOML، وعند الفصل يلغي التوكن بـ `401`).
- **استوديو المطور (`Dynamic Plugin Creator` — مقفول بـ `Developer PIN`):** بطاقة إنشاء بلجن (`Duplicate Check -> Scaffold -> scanPluginDirectory -> Self-Check -> Install / Undo / Restore`).

**الإغلاق (`WP 9.6` ✅ مختوم):** `ADR-020` + خريطة [`phase-9.html`](./diagrams/phase-9.html) + [`acceptance/phase-9/run`](../acceptance/phase-9/run) + `P9-T01..P9-T08` + `pnpm docs:check` + تقرير [phase-9-review.md](./reviews/phase-9-review.md) ← بوابة **`phase-9-accepted`** (`9a1fcf4`).

---

## 📊 Phase 10 *(المرحلة النشطة التالية)* — قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` ([ADR-017](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-017-erpnext-inspired-erp-core-expansion.md))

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

## 🔧 Phase 12 — ما بعد الإطلاق (إضافات قطاعية + ترقية الترخيص + `v2.6 Layer B` + `minimind`)

- **أول الإضافات القطاعية الكاملة:** `NexCustody` (عهد وخزائن وتسويات موردين — مرجع `D:\Brave Downloads\TheBridgeACC`)، `NexContracting` (مشاريع/مستخلصات/مقاولي باطن)، `NexFurniture` (خامات/أوامر تشغيل/تسليمات) — كلها تصب في الدفتر الموحد.
- **ترقية بوابة المطور:** من `Developer PIN` المحلي إلى كود تفعيل مشفر مرتبط ببصمة الجهاز (`Ed25519 + Machine ID`) و/أو تفعيل عن بُعد، وتحميل شاشات React مخصصة عبر `client_entry`.
- **جولة مراجعة وتصليح داخليات السيستم وملاحظات المؤسس** على المنتج المتكامل (واختبارات `e2e` المسجّلة).
- **ترقية النواة الإضافية (`v2.6 Layer B` — Additive Forward-Only Migrations):** دورة `Draft → Submitted → Cancelled / Amend`، دورة المشتريات الكاملة (`MR → PO → GRN → Invoice` + 3-Way Matching + `Reorder Rules` + `Landed Cost`)، تتبع `Batch/Expiry FEFO`، الوصفات الفرعية للمطبخ المركزي، العروض والكوبونات ودفتر الولاء، `Period Closing Voucher` + `Cost Centers` + `Cash Flow` + تسوية البنك، جداول SQL حقيقية للتحويلات والمقترحات، `Light HR` + أدوار مخصصة + `Multi-UOM` + `ETA e-Receipt`.
- **تدريب وربط النموذج الأوفلاين المخصص لـ `NexCore`** بمرجع **`minimind`** داخل فتحة `NexPilotProvider` Seam ← بوابة **`phase-12-accepted`**.
