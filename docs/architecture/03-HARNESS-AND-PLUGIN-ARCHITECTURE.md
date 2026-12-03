# معمارية النواة المحمية + نظام `Everything-is-a-Plugin` الحقيقي ومعمارية `NexPilot`

> **القاعدة الذهبية للتوازن المعماري:**  
> النواة المالية والأمنية (**61 جدول SQLite + 16 Trigger + 35 حساب + `defineAction` + 66 صلاحية + سجل الرقابة + الدفتر الموحد `NexBooks`**) **ثابتة ومحمية وغير قابلة للاستبدال**. وكل نشاط تشغيلي (`NexCash`, `NexStock`, `NexCRM`, `NexKitchen`, `NexPulse`, `NexPilot`, `NexReports`, والإضافات القطاعية القادمة `NexCustody`, `NexContracting`, `NexFurniture`) يعمل كـ **إضافة حقيقية معزولة** فوق **`NexCorePluginRuntime`** (بإلهام Clean-Room من `deepseek-harness` MIT، بدون YAML أو HMR أو تثبيت حزم npm وقت التشغيل).

---

## 1. الطبقات الثلاث الفعلية (`Protected Kernel → Plugin Runtime → Modular Plugins`)

```mermaid
flowchart TD
  subgraph L3["الطبقة 3: الإضافات المستقلة (Server Plugins + Lazy Client Registry)"]
    P1["NexCash Plugin\n/api/orders, /api/shifts + Lazy POS UI"]
    P2["NexStock Plugin\n/api/items, /purchases, /transfers + Perpetual GL"]
    P3["NexBooks Plugin\n/api/accounting/* (Unified Ledger 35 Accounts)"]
    P4["NexCRM Plugin\n/api/customers + Hook(pos.order.completed)"]
    P5["NexKitchen Plugin\n/api/kds/tickets + Hook(pos.order.firedToKitchen)"]
    P6["NexPulse & NexPilot & NexReports\n/api/pulse/*, /api/nexpilot/*, /api/reports/*"]
  end

  subgraph L2["الطبقة 2: محرك التشغيل والـ 5 مقابس (NexCorePluginRuntime + Capability Seams)"]
    R1["PluginRouteRegistry + 403 PLUGIN_DISABLED\nقفل حقيقي على السيرفر والـ MCP والـ CLI"]
    R2["5 Capability Seams (runtime.resolveProvider)\nsessionStore · pluginEntitlement · cloudSyncTransport · printTransport · nexpilotProvider"]
    R3["Typed Runtime Hooks (ctx.emit / ctx.on)\nربط بدون تلزّق مباشر بين الكاشير والعملاء والمطبخ"]
    R4["ClientPluginRegistry + React.lazy + ErrorBoundary\nلا يُحمَّل في المتصفح إلا كود الإضافات المفعّلة"]
    R5["Developer PIN Gate + Persistent Plugin Manager\n5 باقات مرنة (retail/fnb/services/contracting/furniture)"]
  end

  subgraph L1["الطبقة 1: النواة المالية والأمنية المحمية (Protected Kernel — خط أحمر)"]
    K1["packages/database\n61 جدول + 16 Trigger + WAL + FK ON"]
    K2["packages/core\ndefineAction + ActionPluginGuard + RBAC 66 + Argon2id + Audit + Backup + MCP"]
    K3["modules/accounting + modules/inventory + modules/pos\nالجرد المستمر (0 قرش فرق) + إقفال 3030 + ضريبة VAT"]
  end

  P1 & P2 & P3 & P4 & P5 & P6 --> R1
  R1 --> R2 & R3
  R4 --> R1
  R1 --> K2
  K2 --> K1 & K3
  K3 --> K1
```

---

## 2. كيف تعمل معمارية `Everything-is-a-Plugin` فعلياً اليوم؟

1. **محرك `NexCorePluginRuntime` كقلب للتشغيل (`packages/plugin-harness/src/plugin-runtime.ts` + `apps/web-shell/src/plugins/`):**
   - نواة السيرفر (`apps/web-shell/src/server.ts`) رشيقة وتقتصر على الملفات الساكنة، الجلسات، `/api/bootstrap`، `/api/action`، النسخ الاحتياطي، وإدارة المتجر المقفولة بـ `Developer PIN`.
   - الإضافات الرسمية الثماني (`nexbooks`, `nexstock`, `nexcash`, `nexcrm`, `nexkitchen`, `nexpulse`, `nexpilot`, `nexreports`) مسجّلة كوحدات مستقلة عبر `runtime.use(...)` بترتيب اعتمادي (`inject`) وتنظيف عكسي (`ctx.effect`).
2. **القفل الحقيقي على مستوى السيرفر والـ `MCP` (`403 PLUGIN_DISABLED`):**
   - عبر واجهة حارس معكوسة في النواة (`registerActionPluginGuard` في `packages/core/src/define-action.ts` — بدون أي اعتماد دائري بين الحزم) وخريطة صريحة كاملة في `packages/plugin-harness/src/action-entitlement-guard.ts`:
     - عند تعطيل أي إضافة لفرع معيّن، تُرفض كل مساراتها على السيرفر وأوامرها على `/api/action` والـ `MCP` (قراءة وكتابة ومقترحات `NexPilot`) بكود **`403 PLUGIN_DISABLED`**.
     - تبقى كل القيود المحاسبية التاريخية لتلك الإضافة سليمة ومقروءة 100% داخل الدفتر الموحد **`NexBooks`**.
     - يظل `NexCRM` (`crm.*`) مفصولاً تماماً عن `NexCash` (`pos.*`)، وإعداد الفروع (`inventory.branch.setup`) داخل النواة.
3. **المقابس الخمسة (`Capability Seams`) المفعّلة فعلياً عبر `runtime.resolveProvider(...)`:**
   - `sessionStore`: إدارة جلسات `HttpOnly` ومعدل محاولات الدخول (`InMemorySessionStore`).
   - `pluginEntitlement`: بوابة `Developer PIN` القابلة للترقية في `Phase 12` إلى بصمة الجهاز (`Ed25519 + Machine ID`) / التفعيل عن بُعد.
   - `cloudSyncTransport`: ناقل المزامنة السحابية لـ `NexPulse` (جاهز لتوصيل `Supabase` في `Phase 11`).
   - `printTransport`: مزوّد إعدادات وقوالب الطباعة (جاهز لناقل `TCP 9100` و`Windows Print Spooler` في `Phase 11`).
   - `nexpilotProvider`: سجل مزوّدي الذكاء الاصطناعي المحليين + فتحة `LocalTrainedModelAdapter` لـ `Phase 12`.
4. **الأحداث المفصولة (`Typed Runtime Hooks`):**
   - بعد إتمام عمليات الكاشير الملتزمة (`pos.order.payAndComplete` / `pos.order.fireItems`) يبث المحرك أحداث `pos.order.completed` و`pos.order.firedToKitchen`.
   - يستمع `NexCRM` و`NexKitchen` لهذه الأحداث **فقط عند تفعيلهما للفرع** بدون أي اعتماد مباشر من الكاشير عليهما وبدون المساس بذرّية معاملات SQLite.
5. **سجل واجهات الإضافات (`ClientPluginRegistry`) والتحميل عند الطلب (`React.lazy`):**
   - `apps/web-shell/client/src/plugins/registry.ts` يجمع الإضافات الرسمية الثماني (شاملة `NexReports` عبر `/reports`) + فتحات `Phase 12` (`NexCustody`, `NexContracting`, `NexFurniture`) + الإضافات المولّدة عبر `DynamicPluginView`.
   - `App.tsx` خالٍ تماماً من الاستيراد الثابت لصفحات القطاعات؛ كل شاشة قطاع تُحمَّل عند الطلب فقط داخل `<Suspense>` و`<PluginErrorBoundary>`، ويُقسمها Vite إلى حزم مستقلة بحيث لا يُحمَّل كود أي إضافة معطّلة في المتصفح.
6. **باقات التشغيل المرنة (`Profiles / Vertical Presets`):**
   - 5 باقات جاهزة وقابلة للتخصيص في أي وقت (`retail`, `fnb`, `services`, `contracting`, `furniture` + توافق `hybrid`) تُحفظ على مستوى الفرع بشكل مستقل عن الكاشير وتبدّل الإضافات بترتيب تعطيل عكسي آمن.

---

## 3. الحماية المزدوجة ضد أخطاء الـ AI ومعمارية `NexPilot` ([ADR-015](./adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md) · [ADR-020](./adr/ADR-020-nexcore-business-os-plugin-manager-and-developer-gate.md))

### 🛡️ طبقة التشغيل (`Runtime — Strict Universal PIN Gate`)
1. **دور `ai_agent` للقراءة فقط:** أي محاولة كتابة مباشرة من `ai_agent` تُرفض فوراً بـ `403 RBAC_DENIED`.
2. **معاينة `Dry-Run + ROLLBACK` بوضوح كامل للأرقام:**
   - أي اقتراح تعديل يُشغَّل بـ `dryRun: true` ثم يتراجع (`ROLLBACK`) ويُحفظ بانتظار موافقة المالك/المدير بالـ `PIN`.
   - الأوامر التي تقبل `id` مسبقاً تُثبّت الرقم بأمان بين المعاينة والتنفيذ الفعلي؛ وباقي الأوامر تُعلَّم بوضوح `preview_ids_are_ephemeral: true` مع إرجاع **`confirmed_entity_id`** صراحةً بعد اعتماد الـ `PIN`.
3. **استوديو المطور (`Dynamic Plugin Creator`):** مقفول بـ `Developer PIN`، يفحص التكرار، يولّد واجهة `Schema-Driven UI` معزولة، يمرّرها على `scanPluginDirectory`، ويدعم `Install / Undo / Restore` والجسر المالي الموحد `accounting.journal.postFromPlugin`.

### 🛡️ طبقة البناء والتطوير (`Build-Time Guardrails`)
- `pnpm lint:boundaries` (`scripts/lint-plugin-boundaries.mjs`): يمنع أي SQL كتابة مباشر على جداول النواة المحمية.
- `pnpm lint:parity` (`scripts/lint-agent-parity.mjs`): يفحص السيرفر وكل ملفات إضافات السيرفر لضمان مرور كل العمليات عبر `defineAction` وتطابقها مع `CLI` و`MCP` و`Skills`.
- `bash scripts/lint-forbidden.sh`: يمنع `any` و`@ts-ignore` و`@ts-expect-error` و`eslint-disable` و`vi.mock` و`jest.mock`.

---

## 4. طبقة الهوية البصرية الموحّدة (`ERPNext Espresso-Fiori` — [ADR-016](./adr/ADR-016-espresso-fiori-design-system-and-ux.md))
- شريط أيسر رفيع بالأيقونات ثابت دائماً على اليسار (`52px`) + شريط علوي رشيق (`48px`) + دعم كامل للغتين `AR/EN` بدون قلب التخطيط + نصوص مهنية مختصرة (`1–3` كلمات للأزرار) + وضع ليلي تلقائي `WCAG 2.2 AA` + كثافة `Cozy` للكاشير و`Compact` للمحاسبة والمخازن + بحث فوري `Ctrl+K` يعرض اختصارات الإضافات المفعّلة فقط.
