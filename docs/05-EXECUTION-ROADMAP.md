# خريطة التنفيذ المرجعية — المسار المرقّم الموحد (`Phase 0 → Phase 12`)

> **المبدأ المرجعي:** كل قرار فني ومالي وتصميمي في الخريطة دي بيُقارن بـ **`D:\Brave Downloads\Gits\erpnext`** وبمكتبات الـ Open-Source المعتمدة في [[PROCESS|دستور العمل]]، وبتتنفذ بمسار **«صفر إعادة شغل»** عبر **Antigravity Swarm** (`Neon + Hydrogen` فقط — بدون OpenCode وبدون Claude).

---

## ✅ المراحل المنجزة والمختومة رسمياً (`phase-0-accepted` … `phase-6-accepted`)

- **Phases 0–6:** قاعدة البيانات الـ **61 جدول + 16 SQLite Triggers**، أمان `Argon2id` والـ **7 أدوار و66 صلاحية**، النسخ الاحتياطي المشفر `AES-256-GCM`، المخازن والمشتريات والريسبي بالملي-قرش، المحاسبة الـ 35 حساب وضريبة الـ 5 خطوات وتصدير `XLSX/CSV`، محرك الـ POS والـ KDS وعهدة الـ COD والتقفيل الأعمى (`P95 ~ 21ms`)، `LAN Hub + PrintWorker`، ومحرك السحابة `sync_outbox` + `Owner Mobile PWA` بـ **0 قرش فرق**. *(محفوظة بتاجاتها بدون تعديل).*

---

## 🎯 Phase 7 — إغلاق ما بعد المرحلة 6 + الأمان + التطابق المالي + `Everything-is-a-Plugin` *(قيد التنفيذ الآن)*

> راجع المواصفة التفصيلية الكاملة في [phase-7-plan.md](file:///d:/Brave%20Downloads/NexCore/docs/phases/phase-7-plan.md).

1. **تنظيف الريبو ودستور `Antigravity Swarm`:** حذف النسخ المكررة في الجذر و`Sage/`، تحديث `AGENTS.md` (بما فيها قاعدة المخاطبة للأساس غير البرمجي) و`scripts/sign-phase.mjs`، وإنشاء `docs/PROCESS.md` و`THIRD_PARTY_NOTICES.md`.
2. **تأمين الجلسات والخصوصية في `apps/web-shell` (`P0`):**
   - جلسات حقيقية (`HttpOnly Session Cookie`) + `/api/auth/me` و`logout` على شبكة الواي فاي المحلية `0.0.0.0`.
   - منع الثقة في `body.actor_id` وإزالة افتراضي `user_owner_default` بالكامل، وفرض RBAC صارم على المحاسبة والمشتريات والنسخ الاحتياطي.
   - حماية التقفيل الأعمى (`Blind Close`) بإخفاء المتوقع والعجز عن الكاشير في `/api/shifts`.
   - حماية `POST /api/system/reset` بـ Owner Session + `Argon2id PIN` بدون auto-login + حماية القفل التدريجي 5/10/15 للـ PIN، وحد حجم للـ JSON، وفحص/تدقيق لرفض مقترحات `NexPilot` مع زر الرفض بالإعدادات.
3. **إصلاح الأخطاء الحسابية والذرّية (`P1` — بمطابقة `ERPNext Stock-vs-GL`):**
   - إصلاح الضرب المضاعف للإضافات في `overrideItemPrice`، وإصلاح حماية البيع تحت التكلفة لأصناف الوصفات (`line_food_cost_milli_piasters`) ومقارنة صافي السعر قبل الضريبة.
   - تحويل إنشاء وتعديل الأصناف والمخازن والتصنيفات والفروع والمشتريات والسداد لـ `defineAction` ذرّية مسجّلة في `audit_logs` (صفر SQL مباشر في `server.ts`، ومع قيد GL في نفس المعاملة!).
   - ترحيل قيد عجز النقل (`DR inventory_waste_adjustment / CR inventory_asset`) في نفس معاملة `transfer.confirmReceive` ورفض الأصناف المجهولة.
   - الحفاظ على وضع البدء من الصفر **`Day-1 Blank Company`** عند إعادة تشغيل السيرفر، توحيد شروط الـ `VIP` في `NexCRM` مع HMAC داتابيزي، تصحيح 12% خدمة الصالة في `PosPage`، وتحديث مفتاح مزامنة الأصناف في `stock-sync.ts`.
4. **ترقية `Everything-is-a-Plugin` (`deepseek-harness`) + بوابة `phase-7-accepted`:**
   - `NexCorePluginRuntime` (`ctx.provide/get`, `inject`, `ctx.effect()`, `emit/waterfall/bail`, `CapabilitySeams`) + فحص الاعتماديات العكسية + `scripts/lint-plugin-boundaries.mjs` متعدد السطور + `React ErrorBoundary` للـ UI Slots.
   - تسجيل `P7-T01`..`P7-T06` في `feature_list.json` + `ADR-018` + `docs/diagrams/phase-7.{mmd,html}` + `acceptance/phase-7/run` ← مراجعة مستقلة (`Fresh Neon Reviewer`) ← `docs/reviews/phase-7-review.md` ← تاج **`phase-7-accepted`**.

---

## 🎨 Phase 8 — حزمة التصميم والواجهة الموحّدة `packages/ui` (`NexCore Espresso-Fiori` — [ADR-016](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-016-espresso-fiori-design-system-and-ux.md))

*بناء الواجهة الموحدة مرة واحدة لكل التطبيقات قبل إضافة شاشات `NexPilot` و`ERPNext Layer A` و`NexPulse`:*
- **حزمة `packages/ui` مشتركة:** توكنات `Frappe Espresso` الفاتحة الهادئة (`#f8f8f8` / `#ffffff` / `#171717` / ألوان حالات باستيل فقط) + وضع ليلي تلقائي `[data-theme="dark"]` (`SAP Horizon WCAG 2.2 AA`) + خط `Cairo` للعربي مع `tabular-nums`.
- **تبديل الكثافة (`SAP Fiori Density`):** `Cozy 44px` للتاتش (`NexCash` و`NexKitchen` و`NexPulse`) و`Compact 32px` للإدارة والمحاسبة والمخازن.
- **بيئة ERP احترافية:** `URL Routing + Breadcrumbs` + شريط البحث الشامل **`Awesome Bar (Ctrl+K)`** + جدول **`DataTable + FilterBar`** موحد + نمط المستند (`Connections Pill Bar` + `Activity Timeline` من `audit_logs`) + شاشة **مدير الـ Plugins التفاعلي** (`deepseek-harness`) مع ربط حي لـ `uiSlots` و`ErrorBoundary` + إغلاق Modals بـ `Escape` + اختصارات الكاشير (`F2/F4/F9`) ← بوابة **`phase-8-accepted`**.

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
