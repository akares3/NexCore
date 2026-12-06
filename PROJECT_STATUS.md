# NexCore ERP — الحالة الحية ونقطة الانطلاق الفورية (`PROJECT_STATUS`)

> **المصدر الحي الوحيد للحالة الراهنة وآخر مرحلة مختومة والخطوة القادمة.**  
> تاريخ التحديث: `2026-12-06` · المطور: **NexSolutions** · قواعد التواصل والعمل: [AGENTS.md](./AGENTS.md) · البوصلة: [OWNER_VISION.md](./OWNER_VISION.md)

---

## 1. أين نقف الآن بالضبط؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-11-accepted`** (التاجات المختومة والمتسلسلة: `phase-0-accepted` → `phase-11-accepted` على الكوميت `2559afa` — تقرير المراجع [phase-11-review.md](./docs/history/reviews/phase-11-review.md) · [ADR-022](./docs/architecture/adr/ADR-022-v1-readiness-decoupling-licensing-chat-hardware.md) · [phase-11.html](./docs/history/diagrams/phase-11.html)).
- **ما تم تسليمه وتوقيعه في `Phase 11` (`جاهزية الـ V1.0 الكاملة — 48 ملف اختبار / 106 اختبارات / 145 Action موحّد / 5/5 Mutation Checks`):**
  1. **فك الـ 5 مناطق الثابتة للإضافات وفتحات `UI Slots` الحية:** توحيد `resolveBranch*` في `@nexcore/core`، حذف الملف المهجور `PluginErrorBoundary.tsx`، إضافة `--list` للـ CLI، إغلاق ملاحظات `P2-1..P2-3` من المرحلة 10، تحويل ربط الـ Actions والباقات و`bootstrap.enrich` وقوائم الواجهة إلى بيانات الإضافات ديناميكياً، وتفعيل `<PluginSlotHost />` + `ClientSlotRegistry` ببطاقات حية معزولة داخل `PluginErrorBoundary`.
  2. **الترخيص التجاري الأوفلاين (`Ed25519 + Machine ID`):** بصمة جهاز ثابتة (`NC-XXXX-XXXX-XXXX-XXXX`)، كود ترخيص أوفلاين دائم أو محدد المدة بفترة سماح **7 أيام**، وتجميد الإضافات التجارية فقط (`403 LICENSE_EXPIRED` / MCP `-32003`) مع بقاء `NexBooks` والبيانات التاريخية والنسخ الاحتياطي مفتوحة دائماً، مع تفعيل حصري للمالك (`owner`) وحماية مسارات `NEXCORE_HOME`.
  3. **واجهة شات `NexPilot` العربية المدمجة (`OpenMausBot` Clean-Room):** 4 تبويبات في `PilotPage` (`المساعد الذكي` + `المقترحات` + `الإعدادات Config` + `إنشاء إضافة`)، بث مباشر `SSE` لمحركات `ACP` (`OpenCode` + `Antigravity`) و`Ollama`، حفظ محادثات محلي معزول لكل فرع تحت `<NEXCORE_HOME>/pilot-chats/` بدون لمس الـ 61 جدول، أزرار بداية سريعة قابلة للتخصيص والزيادة، كارت اعتماد `Owner PIN` مدمج جوه الشات بضمان `role_ai_agent` + `Dry-Run`، وفحص مؤقتات `Antigravity` على Windows.
  4. **الطباعة الحرارية الإنتاجية والمزامنة السحابية `Supabase`:** طابور طباعة ESC/POS (`80mm`/`58mm`) عبر `TCP 9100` و`USB Windows Print Spooler` (معزول ضد حقن الأوامر وتسريب المتغيرات + عزل الفروع + طباعة غير معطّلة للكاشير مع إعادة محاولة وزر اختبار طباعة)، وتوصيل `Supabase` عبر متغيرات السيرفر فقط (`fail-fast` عند الخطأ، وتشغيل أوفلاين صامت عند عدم الربط + `supabase/schema.sql` بـ `UNIQUE(idempotency_key)` + RLS).
  5. **بوابة الجودة والهوية:** [DESIGN.md](./docs/architecture/DESIGN.md)، تدقيق `Zero AI-Slop` والثنائية اللغوية `AR/EN` بثبات الشريط الأيسر `52px`، وأدوات `pnpm scan:dead` (`0` ملفات ميتة) و`pnpm weigh:dist` (`3.77 MB`) و`pnpm test:mutation` (`5/5` مقتولة).
- **ملاحظات `P2` غير مانعة للمتابعة في `Phase 12`:** (1) استثناء التوكنات الاصطناعية `mcp_token:static` / `mcp_token:local_stdio` في `resolvePrinterActorScope` عند استخدامها المباشر، و(2) مطابقة عدّاد `cli.ts --list` (`144`) مع `lint:parity` (`145`).
- **المرحلة النشطة القادمة (`Phase 12` — 0 تعديل DDL):** التثبيت الجراحي لعيوب الفحص الميداني (ضوابط النقدية وفصل المهام والـ `Auto-Lock`، مطابقة الضريبة والمخزون بالقرش، الدفع الجزئي، KDS والوصفات، إصلاح `NexCRM` والـ `MCP` والـ `CLI`، و`Demo Seed` نظيف 100% عبر `defineAction`) + جاهزية التشغيل الفعلي (الطباعة الحرارية المزدوجة `receipt`+`kitchen/bar`، جدولة النسخ الاحتياطي المرنة وفصل المفتاح، صدق المزامنة الأوفلاين، والترخيص الإنتاجي) + معمارية **`Hybrid NexPilot`** الكاملة لكل مستخدم (`2 Toggles` تفويض + تقاطع الصلاحيات وسد ثغرات `Blind Close` والتكلفة). تليها **`Phase 13` (موجات `13A → 13D` لنواة `v2.6` + إضافات `Bucket B` + `NexCRM`)** ثم التغليف النهائي لمرة واحدة في **`Phase 14` (`NexCore-Setup.exe` + `/pulse` سحابي)** ثم **`V1.1` (`ETA`)** و**`V2`**.

---

## 2. ماذا يعمل فعلياً في السيستم اليوم؟ (`Verified Capabilities`)

| الوحدة / الإضافة | الحالة | ما تم تثبيته والتحقق منه آلياً |
| :--- | :---: | :--- |
| **NexCore Kernel** (`packages/database`, `packages/core`) | ✅ موقّع (`Phase 0–3, 7, 10`) | **61 جدول SQLite (WAL)** + **16 Trigger** + **35 حساب** + **7 أدوار / 66 صلاحية** + `Argon2id` PIN + قفل `5/10/15` + نسخ احتياطي `AES-256-GCM` مع فحص معمق واسترجاع آمن (`Verify & Restore`) + `defineAction` + سجل رقابة معزول الفروع. |
| **Espresso-Fiori UI & Client Registry** (`packages/ui`, `apps/web-shell/client`) | ✅ موقّع (`Phase 8, 10`) | هوية **ERPNext Espresso** (`52px` شريط أيسر ثابت + وضع ليلي WCAG 2.2 AA + خط Cairo أوفلاين + `AR/EN` كامل) + `Ctrl+K` + `ClientPluginRegistry` (`React.lazy` لـ 8 إضافات رسمية + `/reports` + تبويبات `Layer A`). |
| **NexBooks & NexReports** (`modules/accounting`, `packages/plugin-harness`) | ✅ موقّع (`Phase 3, 7, 10`) | قيود مزدوجة بالقرش، ضريبة `VAT`، معاينة `Dry-Run Ledger Preview`، قيود يدوية وتحويل خزنة وأرصدة افتتاحية (`Owner PIN`)، وتقارير `NexReports` الستة + منشئ التقارير بالـ `Developer PIN` وتصدير `XLSX/CSV` أوفلاين. |
| **NexStock** (`modules/inventory`) | ✅ موقّع (`Phase 2, 7, 10`) | **جرد مستمر (`0 قرش فرق`):** `opening`, `recordWaste`, `reconcile` بوضع الباركود الصوتي، مشتريات وسداد وتحويلات ذرّية، تحذير تكرار الفواتير/التحويلات، وإدارة الوصفات والـ Modifiers بالملي-قرش. |
| **NexCash & NexKitchen** (`modules/pos`) | ✅ موقّع (`Phase 4, 7, 8, 10`) | كاشير سريع (`Hold F4` بحد 10، تنبيه 18ساعة، تعبئة المتبقي)، `Z-Report` مع حفظ التقفيل الأعمى + تسليم ثنائي + إكراميات، خريطة طاولات + Split/Merge وعهدة المناديب والـ Aggregators (`NexKitchen`). |
| **NexCRM** (`packages/plugin-harness`) | ✅ موقّع (`Phase 7–9`) | بحث بآخر 4 أرقام موبايل، `VIP` موحّد، فلاتر ذكية، خط زمني، مفكوك الارتباط تماماً عن `NexCash` ويستمع لحدث إتمام البيع عبر `Hooks` المحرك فقط عند تفعيله. |
| **Plugin Runtime & OS Launcher** (`packages/plugin-harness`, `apps/web-shell`) | ✅ موقّع (`Phase 7, 9, 10`) | تشغيل فعلي عبر `NexCorePluginRuntime` + **8 إضافات سيرفر رسمية** + الـ 5 مقابس + قفل حقيقي `403 PLUGIN_DISABLED` على السيرفر والـ `MCP` + `Developer PIN Gate` + باقات مرنة + `OS Launcher` وكتالوج المتجر (`129 Action`). |
| **NexPulse & Sync** (`packages/sync-engine`, `apps/owner-pwa`) | ✅ موقّع (`Phase 6, 8, 10`) | مزامنة بـ `idempotency_key` (`0` تكرار) + استضافة حية `/pulse` للمالك فقط (بأيقونات أوفلاين و`AR/EN` واعتماد مقترحات `NexPilot` بـ `Owner PIN`) بتطابق `0 قرش فرق` عبر الفروع. |
| **NexPilot AI & Creator Studio** (`packages/nexpilot`, `packages/core`) | ✅ موقّع (`Phase 9, 10`) | ماسح أدوات CLI على Windows + سيرفر `MCP JSON-RPC 2.0` + ربط بضغطة زر + بوابة `Dry-Run + PIN` محصّنة ضد تجاوز الصلاحيات المالية + استوديو المطور وباني تقارير `NexReports` المقفول بـ `Developer PIN`. |

---

## 3. خريطة التطوير القادمة (`Phase 12 → Phase 13 → Phase 14 (V1.0) → V1.1 → V2`)

1. **`Phase 12` *(المرحلة النشطة الآن — 0 تعديل على الـ 61 جدول والـ 16 Trigger والـ 35 حساباً)*:** التثبيت الجراحي لعيوب الكود والتشغيل (`P12-01..P12-14` + `P12-CRM-1..2`) + معمارية **`Hybrid NexPilot`** الكاملة والآمنة لكل مستخدم + تشغيل الطباعة المزدوجة وجدولة النسخ الاحتياطي المرنة والمزامنة الصادقة + `Demo Seed` نظيف 100% عبر `defineAction` (`Stock-vs-GL = 0`).
2. **`Phase 13` *(على 4 موجات مستقلة `13A → 13B → 13C → 13D` — `v2.6` Additive Migrations)*:** استكمال نواة الـ ERP الكاملة (`Bucket A`: دورة المستند والموافقات، `1220 stock_in_transit`، متوسط التكلفة لكل مخزن، `AR/AP Allocations`، `PO/GRN/LCV`، `FEFO`، مراكز التكلفة، السنوات المالية، مطابقة البنك، التدفقات النقدية) + الإضافات الاختيارية (`Bucket B`: `PDC`، `Pricing/Coupons`، `Light HR`، `B2B Sales`، `Repack`، `Fixed Assets`) + تطويرات `NexCRM` (Clean-Room من `Twenty CRM`).
3. **`Phase 14` *(التغليف النهائي لمرة واحدة بعد اختبار كل السيستم بـ `pnpm start`)*:** مثبّت Windows الواحد **`NexCore-Setup.exe`** (`Primary Hub` + `Terminal` بجسر USB وربط `CLI Agent` محلي + Firewall/QR/mDNS/Auto-Lock/Recovery Key) + ربط موبايل المالك `/pulse` على `Supabase Auth JWT` ([`ADR-014`](./docs/architecture/adr/ADR-014-desktop-electron-and-thermal-printer.md)).
4. **`V1.1` *(أول تحديث بعد `.exe`)*:** الفاتورة والإيصال الإلكتروني المصري **`ETA`** (`nexcore.plugin.eta`) + `Auto-Update`.
5. **`V2`:** الإضافات القطاعية الكاملة (`NexCustody` بمرجعية `TheBridgeACC`، `NexContracting`، `NexFurniture`) + النماذج المحلية الأوفلاين (`OpenVINO`/`Cactus`/`minimind`).

---

## 4. خريطة المجلدات الموحدة (`Repository Map`)

```text
NexCore/
├── OWNER_VISION.md              ← بوصلة المؤسس وقراراته التجارية والأمنية فقط
├── AGENTS.md                    ← الدستور الهندسي الوحيد للـ AI Agents
├── README.md                    ← بطاقة تعريف وأوامر التشغيل والفحص فقط
├── PROJECT_STATUS.md            ← الوضع الحي الوحيد (هذا الملف)
├── openspec/                    ← المواصفات الحية (specs/) وأرشيف التغييرات (changes/archive/)
├── feature_list.json            ← سجل اختبارات القبول الرسمية المختومة (P0..P10)
├── THIRD_PARTY_NOTICES.md       ← إشعارات التراخيص القانونية
├── nexcore_master_plan_v2.5.md  ← مرجع الـ 61 جدول و16 Trigger
├── packages/ · modules/ · apps/ ← كود المنصة (100% TypeScript)
├── scripts/ · acceptance/       ← الحماية، التكافؤ، الحدود، والتوقيع التشفيري
└── docs/
    ├── 00-INDEX.md              ← فهرس التوثيق الشامل (Obsidian)
    ├── business/                ← العرض التجاري، الكتالوج، pitch-deck، وخريطة nexcore-map + understand/
    ├── architecture/            ← PROCESS.md، المعمارية، التشغيل، خارطة الطريق، مصفوفة ERPNext، وadr/
    └── history/                 ← أرشيف المراحل المختومة 0..10 (phases/ · reviews/ · diagrams/)
```
