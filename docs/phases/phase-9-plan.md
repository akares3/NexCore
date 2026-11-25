# خطة المرحلة 9 (`Phase 9`) — نظام تشغيل البيزنس `NexCore Business OS` + محرك الذكاء الاصطناعي `NexPilot`

- **خط الأساس الموقّع والمحمي (`Verified Baseline`):** `phase-8-accepted` (`88c6dfa`) ← حماية مطلقة للمراحل `Phase 0 → Phase 8` (61 جدول SQLite + 16 Trigger + 35 حساب + 7 أدوار + 66 صلاحية).
- **المرجع المعماري والحوكمة:** [`OWNER_VISION.md`](../../OWNER_VISION.md) · [`ADR-015`](../adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [`ADR-020`](../adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md) · [`openspec/changes/archive/phase-9-business-os-and-nexpilot/`](../../openspec/changes/archive/phase-9-business-os-and-nexpilot/proposal.md)
- **المراجع مفتوحة المصدر (`Clean-Room Pure TS — MIT Only`):** `deepseek-harness` (`plugin-manager`, `creation-recommendations`), `t3code`, `codegraph`, `ponytail` — موثقة في [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md) (صفر نسخ من `GPLv3`/`AGPLv3`).

---

> ### How to execute this plan (`1 WP per session` — تعليمات التشغيل)
> 1. **Never execute more than ONE Work Package (`WP`) per session/turn.** Wait until all tests and checks for the current `WP` pass 100% before starting the next `WP`.
> 2. **Copy-paste starter prompt for each turn:**  
>    *"Read `OWNER_VISION.md`, `AGENTS.md`, and `docs/phases/phase-9-plan.md`. Implement ONLY **`WP 9.X`** strictly within its listed files and interfaces. Run every listed verification command and confirm zero failures across `Phase 0–8` and `Phase 9` tests before replying."*
> 3. **Hard Guardrails (any agent):**
>    - After each WP run `pnpm docs:sync` then `pnpm docs:check` so docs never lag behind the work.
>    - **DO NOT** modify `packages/database/**`, `scripts/sign-phase.mjs`, or any signed `Phase 0..8` SQLite triggers/tables/seed rows.
>    - **DO NOT** use `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `vi.mock`, or `jest.mock`.
>    - **DO NOT** run `node scripts/sign-phase.mjs` — only the Fresh Independent Reviewer runs it after `WP 9.6`.
>    - **Windows & Offline:** Always use `path.join()` / `path.resolve()`, zero `/` path assumptions, zero external CDN/network fetches.
>    - **Money Precision:** Every financial amount in `accounting.journal.postFromPlugin` MUST be `INTEGER` `piasters` (`SUM(debit) === SUM(credit) > 0`). Never use floats.

---

## الملخص التنفيذي للمؤسس ("من القشرة" — بيزنس وأمان وتجربة مستخدم)

1. **التحول من "برنامج كاشير" إلى "نظام تشغيل بيزنس (`Business OS Launcher`)":**
   - شاشة البداية تصبح **شبكة أيقونات الإضافات المفعّلة للعميل فقط** + **كتالوج ومتجر إضافات** يعرض قدرات المنصة كلها (بما فيها الإضافات القطاعية القادمة في `Phase 12`: `NexCustody` للعهد والخزائن، `NexContracting` للمقاولات، `NexFurniture` للموبيليا بحالة *«متاح قريباً / للطلب عبر المطور»*).
   - فك ارتباط `NexCRM` عن `NexCash` لكي تعمل شركات الخدمات والمقاولات والمصانع بدون ظهور الكاشير أو المطبخ أو الورديات نهائياً عند تعطيلها.
2. **حماية حق المطور (`Developer PIN Gate` القابل للترقية):**
   - كل عمليات تفعيل/تعطيل/تثبيت/إزالة/استعادة الإضافات مقفولة بـ **`Developer PIN` سري منفصل تماماً عن `Owner PIN`** (مستحيل تغييره أو كشفه من شاشة المالك).
   - مبني خلف بوابة `PluginEntitlementProvider` القابلة للاستبدال لاحقاً في `Phase 12` بكود مشفر مرتبط ببصمة الجهاز (`Ed25519 + Machine ID`) أو التفعيل عن بُعد.
3. **`Everything-is-a-Plugin` حقيقي + الجسر المالي الموحد:**
   - مدير إضافات دائم يقرأ إضافات خارجية من `<NEXCORE_HOME>/plugins/<id>/` مع `Install / Enable / Disable / Undo / Restore` ومخزن بيانات معزول لكل بلجن، بينما كل قيد مالي يصب متوازناً بالقرش في `NexBooks`.
4. **محرك `NexPilot` بوجهين (`Owner Copilot` + `Developer Dynamic Plugin Creator`):**
   - **لصاحب المكان:** مسح الوكلاء المحليين (`claude`, `codex`, `gemini`, `opencode`, `agy`, `ollama`) + سيرفر `MCP JSON-RPC 2.0` + ربط بضغطة زر (`nexcore-erp Skills`) + بوابة `Dry-Run + Owner PIN`.
   - **للمطور (`Developer PIN`):** توليد بلجن قياسي جديد (`PluginCreationCard` بنمط `creation-recommendations`) بواجهة `Schema-Driven UI` آمنة (مع فتحة `client_entry` لشاشات React المخصصة في `Phase 12`) + فحص أمان وحدود + اختبار تلقائي + تركيب فوري على شاشة `NexCore` الرئيسية.

---

## خريطة حزم العمل (`Work Packages WP 9.1 → WP 9.6`)

### `WP 9.1` — نواة `Business OS` + فك ربط الكاشير + بوابة `Developer PIN`
- **الهدف:** فك تبعية `NexCRM` عن `NexCash`، إضافة بيانات الكتالوج (`coming_soon` للإضافات القطاعية)، وإغلاق عمليات المتجر بـ `Developer PIN` خلف واجهة قابلة للترقية (`PluginEntitlementProvider`).
- **الملفات المستهدفة:**
  - تعديل [`packages/plugin-harness/src/types.ts`](../../packages/plugin-harness/src/types.ts):
    - توسيع `PluginVertical` بإضافة `'custody' | 'contracting' | 'manufacturing' | 'custom'` وتوسيع `PluginUiSlotKind` بإضافة `'launcher_tile'`.
    - إضافة `PluginAvailability = 'installed' | 'builtin' | 'coming_soon'` وخصائص اختيارية في `NexCorePluginManifest`: `availability`, `icon`, `ui_schema?: PluginUiSchema`, `client_entry?: string` (فتحة Phase 12 لـ React).
    - تعريف واجهة `PluginEntitlementProvider` (`id`, `verifyEntitlement(ctx)`).
  - تعديل [`packages/plugin-harness/src/plugin-runtime.ts`](../../packages/plugin-harness/src/plugin-runtime.ts):
    - إضافة `'pluginEntitlement'` إلى `DEFAULT_CAPABILITY_SEAMS`.
  - إنشاء `packages/plugin-harness/src/developer-gate.ts`:
    - تنفيذ `LocalDeveloperPinProvider` (يستخدم `hashPinOrPassword` / `verifyPinOrPassword` من [`packages/core/src/security.ts`](../../packages/core/src/security.ts) عبر `Argon2id`)، ويحفظ البصمة في `path.join(nexcoreHome, 'developer-gate.json')` أو `process.env.NEXCORE_DEV_PIN_HASH` (مع إرجاع `false` ومنع كشف البصمة عبر أي API).
    - تنفيذ قفل محاولات خاطئة `5/10/15` مستقل تماماً عن `Owner PIN`.
  - تعديل [`packages/plugin-harness/src/plugin-registry.ts`](../../packages/plugin-harness/src/plugin-registry.ts) و[`packages/plugin-harness/src/index.ts`](../../packages/plugin-harness/src/index.ts) و[`apps/web-shell/src/server.ts`](../../apps/web-shell/src/server.ts):
    - إزالة `'nexcore.plugin.nexcash'` من `requires` الخاصة بـ `nexcore.plugin.nexcrm`.
    - إضافة بطاقات الكتالوج القادمة (`availability: 'coming_soon'`): `nexcore.plugin.nexcustody`، `nexcore.plugin.nexcontracting`، `nexcore.plugin.nexfurniture`.
    - فرض التحقق من `developer_pin` على مسارات `/api/plugins/toggle` و`/api/plugins/preset` وأي تثبيت/إزالة عبر HTTP (`403 DEVELOPER_PIN_REQUIRED` عند غيابه أو تمرير `Owner PIN` فقط)، مع بقاء اختبارات `Phase 7/8` الداخلية غير مكسورة عبر خيار سياق داخلي غير متاح عبر HTTP.
- **الاختبارات والتحقق:**
  - إضافة اختبارات `P9-T01` (تعطيل `NexCash` مع بقاء `NexCRM` و`NexBooks` فعالين) و`P9-T02` (رفض `Owner PIN` على متجر الإضافات بكود `403 DEVELOPER_PIN_REQUIRED` والنجاح فقط بـ `Developer PIN`).
  - تشغيل: `pnpm typecheck && pnpm lint && pnpm test`.

### `WP 9.2` — مدير الإضافات الدائم + الجسر المالي الموحد (اقتباس `deepseek-harness` MIT)
- **الهدف:** دعم تركيب/تشغيل/تعطيل/تراجع (`Undo`)/استعادة (`Restore`) إضافات خارجية من مجلد `<NEXCORE_HOME>/plugins/<id>/` مع مخزن بيانات معزول وجسر قيد محاسبي متوازن في `NexBooks`.
- **الملفات المستهدفة:**
  - إنشاء `packages/plugin-harness/src/plugin-manager.ts` وتصديره في [`packages/plugin-harness/src/index.ts`](../../packages/plugin-harness/src/index.ts):
    - تعريف `ExternalPluginManifest` (`id`, `brand_name`, `title_ar`, `description_ar`, `version`, `icon`, `ui_schema`, `client_entry?`).
    - تحقق صارم من المسارات باستخدام `path.resolve()` لمنع `path traversal` وأي مسارات مطلقة خارج `<NEXCORE_HOME>/plugins/`.
    - دوال `installExternalPlugin`, `uninstallExternalPlugin` (ينقلها إلى `.removed/<id>` لدعم `Undo`), `restoreExternalPlugin`, `listCatalogWithStatus`, و`readPluginStore` / `writePluginStore` (مخزن JSON/SQLite معزول داخل مجلد البلجن — صفر وصول لجداول الـ 61).
  - تعديل [`modules/accounting/src/actions/`](../../modules/accounting/src/index.ts) (أو ملف actions المحاسبة المناسب داخل `modules/accounting/src/`):
    - تسجيل Action `accounting.journal.postFromPlugin` (`defineAction`): يتحقق إن البلجن مفعل، وإن السطور تحتوي على `account_code` موجود في الـ 35 حساباً، وإن `debit_piasters` و`credit_piasters` أعداد صحيحة `Number.isInteger >= 0` بحيث `SUM(debit) === SUM(credit) > 0`، وإن `idempotency_key` غير مكرر، ويسجل `source_plugin_id` في `audit_logs`.
  - تحديث [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md) لتوثيق اقتباس نمط `plugin-manager` و`creation-recommendations` النظيف من `deepseek-harness` (MIT).
- **الاختبارات والتحقق:**
  - إضافة اختبار `P9-T03` (تثبيت بلجن خارجي من مجلد `plugins/` ← ترحيل قيد مالي متوازن بالقرش عبر `accounting.journal.postFromPlugin` + رفض أي قيد غير متوازن أو بـ float ← `Undo` ينقله ويخفيه ← `Restore` يعيده).
  - تشغيل: `pnpm typecheck && pnpm lint && pnpm lint:boundaries && pnpm test`.

### `WP 9.3` — شاشة `NexCore OS Launcher` + متجر الإضافات + عارض `Schema-Driven UI` (`web-shell`)
- **الهدف:** بدء الواجهة بشاشة **`NexCore` الرئيسية (`OS App Launcher`)**، تطوير **متجر وكتالوج الإضافات** المقفل بـ `Developer PIN`، رسم شاشات الإضافات الخارجية عبر `Schema-Driven UI`، وإخفاء أي إضافة معطّلة تماماً من الـ `Launcher` والقائمة الجانبية و`Ctrl+K`.
- **الملفات المستهدفة:**
  - تعديل [`packages/ui/src/router.ts`](../../packages/ui/src/router.ts): إضافة مسارات `'launcher'` (`/`) و`'plugins'` (`/plugins`) و`'plugin'` (`/plugin/:pluginId`) مع تحديث `ROUTE_LABELS_AR` و`Breadcrumbs`.
  - تعديل [`apps/web-shell/client/src/lib/types.ts`](../../apps/web-shell/client/src/lib/types.ts) و`apps/web-shell/client/src/lib/api.ts` و[`apps/web-shell/src/server.ts`](../../apps/web-shell/src/server.ts):
    - مسارات API لقراءة الكتالوج الشامل (المثبتة + المتاحة + `coming_soon` + `.removed/` للـ Restore) وتنفيذ `install` / `uninstall` / `restore` / `store` / `postFromPlugin` محمية بجلسة `HttpOnly` + `Developer PIN` لعمليات التعديل.
  - إنشاء `apps/web-shell/client/src/pages/LauncherPage.tsx`: شبكة أيقونات `Espresso-Fiori` للإضافات المفعّلة فقط + كارت دخول سريع لـ **«متجر وكتالوج NexCore»**.
  - إنشاء `apps/web-shell/client/src/pages/PluginsStorePage.tsx`: تبويبا **«المثبتة والمفعّلة»** و**«كتالوج NexCore الشامل»** (يعرض الإضافات القطاعية القادمة بحالة *«متاح قريباً / للطلب عبر المطور»*) مع نافذة `Developer PIN` لأي تفعيل/تعطيل/تثبيت/تراجع/استعادة.
  - إنشاء `apps/web-shell/client/src/components/DynamicPluginView.tsx`: يرسم شاشة البلجن من `PluginUiSchema` (كروت KPI + جدول `DataTable` + فلاتر + نموذج إضافة سجل + زر ترحيل قيد لـ `NexBooks`) داخل `PluginErrorBoundary`.
  - تعديل [`apps/web-shell/client/src/App.tsx`](../../apps/web-shell/client/src/App.tsx) و[`apps/web-shell/client/src/components/Layout.tsx`](../../apps/web-shell/client/src/components/Layout.tsx) و[`apps/web-shell/client/src/pages/SettingsPage.tsx`](../../apps/web-shell/client/src/pages/SettingsPage.tsx):
    - بناء القائمة الجانبية وعناصر `AwesomeBar (Ctrl+K)` ديناميكياً من الإضافات المفعّلة فقط (تعطيل `NexCash` يُخفي `/pos` و`/shifts` تماماً ويمنع فتحهما مع بقاء `/customers` و`/accounting` و`/plugins`).
- **الاختبارات والتحقق:**
  - إضافة اختبار `P9-T04` (اختفاء `NexCash` بالكامل من الـ `Launcher` والقائمة و`Ctrl+K` عند تعطيله، وعرض وفتح شاشة بلجن خارجي مرسومة بـ `Schema-Driven UI`).
  - تشغيل: `pnpm --filter @nexcore/web-shell build && pnpm typecheck && pnpm lint && pnpm test`.

### `WP 9.4` — محرك `NexPilot`: مسح الوكلاء المحليين + سيرفر `MCP JSON-RPC 2.0` (`ADR-015`)
- **الهدف:** بناء الحزمة الجديدة `packages/nexpilot` (Pure TS، مقتبسة نظيفاً من `t3code` و`codegraph` MIT) وترقية `mcp-server` و`cli` إلى معيار `JSON-RPC 2.0` مع عزل التوكنات حسب الفرع.
- **الملفات المستهدفة:**
  - إنشاء حزمة `packages/nexpilot/` (`package.json`, `tsconfig.json`, `src/index.ts`):
    - `src/provider-adapter.ts`: عقد `NexPilotProviderAdapter` (`id`, `displayName`, `kind`, `detect()`, `checkAuthStatus()`, `runTurn(request)`) + تسجيل فتحة `local-trained-model` الفارغة لمرحلة ما بعد الإطلاق (`Phase 12`).
    - `src/local-agent-scanner.ts`: مسح متوافق مع Windows (`where` + `.cmd` shims عبر `path.join()`) لـ `claude`, `codex`, `gemini`, `opencode`, `agy`, `ollama` وإرجاع الحالة (`ready | needs_login | not_installed`) مع بيئة `subprocess` معقمة تماماً (ممنوع تمرير أسرار النواة أو مسار قاعدة البيانات).
  - تعديل [`packages/core/src/mcp-server.ts`](../../packages/core/src/mcp-server.ts) و[`packages/core/src/cli.ts`](../../packages/core/src/cli.ts):
    - دعم `JSON-RPC 2.0` الكامل (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`) عبر `nexcore mcp stdio` و`nexcore mcp serve` مع الحفاظ على مسارات REST الخلفية متوافقة (`backward-compatible`).
    - توسيع التحقق من `mcp_tokens` لدعم عزل `branch_id` أو `all_branches` + إلغاء فردي (`core.mcpToken.revoke`).
    - ضمان استمرار رفض أي كتابة مباشرة من `ai_agent` بكود `403 RBAC_DENIED` وتمرير كل اقتراح كتابة عبر `nexpilot.proposal.create` (`Dry-Run` + `ROLLBACK` + تنفيذ فقط بعد `Owner/Manager PIN`).
- **الاختبارات والتحقق:**
  - إضافة اختبارات `P9-T05` (`JSON-RPC 2.0` عبر `stdio` وHTTP + عزل الفروع في `mcp_token` + إلغاء التوكن) و`P9-T06` (رفض الكتابة المباشرة لـ `ai_agent` بـ `403` + نجاح دورة `Dry-Run` ← `Owner PIN` ← تسجيل `actor_type = 'user'`).
  - تشغيل: `pnpm typecheck && pnpm lint && pnpm test`.

### `WP 9.5` — الربط بضغطة زر (`Skills Auto-Connector`) + استوديو المطور لتوليد الإضافات (`Creator Action Card`)
- **الهدف:** شحن حزمة مهارات `nexcore-erp` وأداة الربط/الفصل التلقائي بضغطة زر (`ponytail` MIT) + تنفيذ استوديو المطور داخل `NexPilot` (مقفول بـ `Developer PIN`) لتوليد بلجن قياسي مفحوص ومربوط بشاشة `Launcher`.
- **الملفات المستهدفة:**
  - إنشاء `packages/nexpilot/src/skills/nexcore-erp/SKILL.md` + 4 ملفات playbooks (`daily-brief.md`, `branch-restock.md`, `vat-margin-audit.md`, `vip-crm-followup.md`).
  - إنشاء `packages/nexpilot/src/auto-connector.ts`: `AgentAutoConnector` (`connectAgent(agent, scope)` و`disconnectAgent(agent)`) يأخذ نسخة احتياطية مؤرخة لملفات الإعدادات قبل أي تعديل، يثبت حزمة المهارات، يصدر `mcp_token` معزول، وعند الفصل يزيل تعريف `nexcore-erp` ويلغي التوكن فوراً.
  - إنشاء `packages/nexpilot/src/plugin-creator.ts`:
    - مقفول إلزامياً بـ `Developer PIN`.
    - بنمط `creation-recommendations` من `deepseek-harness`: يفحص الكتالوج لمنع التكرار ← يبني `PluginCreationCard` (المعرف، الاسم، الأيقونة، حقول `PluginUiSchema`، وربط الحساب المحاسبي الاختياري) ← عند الاعتماد يكتب الحزمة داخل `<NEXCORE_HOME>/plugins/<id>/` (`plugin.manifest.json` + اختبار قبول آلي) ← يمررها على فاحص الحدود والأمان (`boundary-guard`) ← يثبتها عبر `PluginManager` مع دعم `Undo` و`Restore`.
  - إنشاء `apps/web-shell/client/src/pages/PilotPage.tsx` وربطها في مسار `/pilot` (أو تبويب `NexPilot` مع رابط سريع من الـ `Launcher`):
    - **تبويب «مساعد المالك»:** عرض الوكلاء المكتشفين + أزرار **«ربط تلقائي» / «فصل»** + شاشة اعتماد/رفض مقترحات `Dry-Run` بالـ `Owner PIN`.
    - **تبويب «استوديو المطور»:** مقفول بـ `Developer PIN` لإنشاء ومعاينة وتركيب بطاقات الإضافات الجديدة (`Create / Undo / Restore`).
- **الاختبارات والتحقق:**
  - إضافة اختبارات `P9-T07` (ربط/فصل تلقائي مع Backup وإلغاء التوكن) و`P9-T08` (توليد بلجن قياسي عبر `PluginCreationCard` بـ `Developer PIN` ← فحص حدود ← ظهور فوري في `Launcher` ← قيد مالي متوازن ← `Undo` و`Restore`).
  - تشغيل: `pnpm verify && pnpm lint:boundaries`.

### `WP 9.6` — التوثيق والرسوم الأوفلاين وبوابة القبول الرسمية (`acceptance/phase-9/run`)
- **الهدف:** إغلاق المرحلة التاسعة وفق دستور `docs/PROCESS.md` وتجهيزها للمراجع المستقل بدون لمس `scripts/sign-phase.mjs`.
- **الملفات المستهدفة:**
  - إنشاء `docs/adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md`.
  - إنشاء `docs/diagrams/phase-9.mmd` و`docs/diagrams/phase-9.html` (100% أوفلاين، بدون أي روابط CDN أو خطوط خارجية).
  - إضافة اختبارات `P9-T01` .. `P9-T08` إلى [`feature_list.json`](../../feature_list.json) بدون تعديل أي اختبار من `Phase 0..8`.
  - إنشاء `acceptance/phase-9/run`: يشغّل `verify-signoff --phase 8`، `pnpm verify`، `pnpm docs:sync && pnpm docs:check`، `bash scripts/lint-forbidden.sh`، `node scripts/lint-plugin-boundaries.mjs`، اختبارات `Phase 0..8` (صفر تراجع)، اختبارات `Phase 9` (`P9-T01..P9-T08`)، فحص خلو البيلد من أي روابط إنترنت خارجية، ويكتب `acceptance-result.json`.
- **تنبيه الحوكمة الصارم:**
  - **ممنوع** على أي Builder أو المنسق تشغيل `node scripts/sign-phase.mjs`. التوقيع وإنشاء تاج `phase-9-accepted` يتم حصراً بواسطة **المراجع المستقل (`Fresh Independent Reviewer` — `Gemini 4 Neon XHigh` بدون `fork`)** بعد المراجعة على `HEAD` نظيف.
