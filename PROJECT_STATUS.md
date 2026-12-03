# NexCore ERP — الحالة الحية ونقطة الانطلاق الفورية (`PROJECT_STATUS`)

> **المصدر الحي الوحيد للحالة الراهنة وآخر مرحلة مختومة والخطوة القادمة.**  
> تاريخ التحديث: `2026-12-03` · المطور: **NexSolutions** · قواعد التواصل والعمل: [AGENTS.md](./AGENTS.md) · البوصلة: [OWNER_VISION.md](./OWNER_VISION.md)

---

## 1. أين نقف الآن بالضبط؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-10-accepted`** (التاجات المختومة والمتسلسلة: `phase-0-accepted` → `phase-10-accepted` على الكوميت `d8768ba` — تقرير المراجع [phase-10-review.md](./docs/history/reviews/phase-10-review.md)).
- **ما تم تسليمه وتوقيعه في `Phase 10` (`ERPNext Layer A + NexReports + NexPulse /pulse + Verify & Restore`):**
  1. **إضافة `NexReports` الرسمية الثامنة (`nexcore.plugin.nexreports`):** مركز تقارير أوفلاين بالكامل (`/reports`) يضم 6 تقارير ديناميكية بفلاتر تفاعلية وتصدير `CSV/XLSX` وطباعة (`Balance Sheet`, `GL Detail`, `AR/AP Aging`, `Gross Profit`, `Stock Ledger + Stock-vs-GL Parity acc_1210`, `POS Register`) + منشئ تقارير مخصصة بالـ `Developer PIN` عبر `NexPilot` بقوالب JSON آمنة (صفر SQL مباشر وحصر مسار الحفظ `reports_dir`).
  2. **قدرات وتبويبات `ERPNext Layer A` بدون لمس الـ 61 جدول:** معاينة القيد قبل الحفظ (`accounting.ledgerPreview` عبر `Dry-Run` متراجع)، القيود اليدوية وتحويل الخزنة (`owner`/`accountant`) والأرصدة الافتتاحية (`owner` + `Owner PIN`)، سجل الرقابة المعزول للفروع (`core.audit.list`)، الوصفات والـ Modifiers بالملي-قرش، خريطة الطاولات + Split/Merge وعهدة الطيارين وتسوية الـ Aggregators (`NexKitchen`)، `تقرير Z` مع حفظ التقفيل الأعمى + تسليم الوردية + الإكراميات، `Hold Cart (F4)` (بحد 10 سلات ومسح عند إغلاق الوردية) + تنبيه 18 ساعة + Auto-Fill الباقي + Barcode Scan Mode + تحذير تكرار الفواتير/التحويلات.
  3. **تطبيق الموبايل الحي للمالك (`NexPulse /pulse`) + فحص واسترجاع النسخ الاحتياطية:** استضافة `/pulse` للمالك فقط بتحويل `AR/EN` وعرض كل الفروع واعتماد مقترحات `NexPilot` بـ `Owner PIN` + فحص سلامة وتشفير النسخ (`core.backup.verify`) واسترجاع ذرّي (`409` عند وردية مفتوحة، `Owner PIN`، نسخة أمان `pre_migration`، استبدال ذرّي، ومسح كل الجلسات فوراً).
- **جولات التثبيت المكتملة قبل `Phase 10`:** (`9a1fcf4` → `d552bf8`) تشمل الجرد المستمر الحقيقي (`0 قرش فرق`)، معمارية `Everything-is-a-Plugin` (`NexCorePluginRuntime` + `ClientPluginRegistry`)، وحزمة الـ UAT (`46` ملف اختبار / `95` اختبار ناجح / `129` Action موحّد).
- **المرحلة النشطة القادمة (`Phase 11` — جاهزية الـ V1.0 الكاملة قبل التغليف):** تنظيف آمن وفك الـ 5 مناطق الثابتة للإضافات + `UI Slots` + ترخيص أوفلاين ببصمة الجهاز (`Ed25519 + Machine ID`) + واجهة شات `NexPilot` المدمجة (`ACP: OpenCode + Antigravity` + `Ollama` + تبويب `Config` + كروت اعتماد `Owner PIN`) + الطابعة الحرارية (`TCP 9100` / `USB Spooler`) + المزامنة السحابية `Supabase` + بوابة الجودة (`DESIGN.md` / `Zero AI-Slop` / فحص الوزن / `Mutation Checks`) — وتليها **`Phase 12`** (تغليف برنامج Windows `Electron .exe` النهائي كآخر مرحلة في `V1.0`).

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

## 3. خريطة التطوير القادمة (`Phase 11 → Phase 12 → V2`)

1. **`Phase 11` *(المرحلة النشطة التالية — جاهزية `V1.0` الكاملة بدون لمس الـ 61 جدول)*:**
   - **تنظيف وفك ربط الإضافات:** توحيد `resolveBranch`، حذف `PluginErrorBoundary.tsx` المهجور، إغلاق ملاحظات `P2` من المرحلة 10، `--list` في الـ CLI، وفك الـ 5 مناطق الثابتة للإضافات + فتحات `UI Slots`.
   - **الترخيص التجاري أوفلاين (`Ed25519 + Machine ID`):** عبر مقبس `pluginEntitlement` بجانب `Developer PIN` (أوفلاين 100%).
   - **واجهة شات `NexPilot` المدمجة (نمط `OpenMausBot` Apache-2.0 النظيف):** 4 تبويبات (`المساعد الذكي` + `المقترحات` + `الإعدادات Config` + `إنشاء إضافة`)، محرك **`ACP` الموحد (`OpenCode` + `Antigravity`) + `Ollama`**، بث مباشر، محادثات محلية لكل فرع، وكارت اعتماد `Owner PIN` مدمج داخل الشات بنفس أمان `role_ai_agent`.
   - **العتاد والسحابة وبوابة الجودة:** الطابعة الحرارية (`TCP 9100` / `USB Spooler`) + `Supabase` ([`ADR-014`](./docs/architecture/adr/ADR-014-desktop-electron-and-thermal-printer.md)) + `docs/architecture/DESIGN.md` + فحص `Zero AI-Slop` + فحص الوزن (`scan/weigh`) + `Mutation Checks`.
2. **`Phase 12` *(آخر مرحلة في `V1.0` — تغليف برنامج Windows `.exe`)*:** غلاف `Electron` إنتاجي بدبل كليك، استبدال واجهة `apps/desktop` التجريبية بالـ `Web Shell` الحقيقي، وتحسين انتقالات `Navigation API` داخل `Electron` فقط ([`ADR-014`](./docs/architecture/adr/ADR-014-desktop-electron-and-thermal-printer.md)).
3. **ما بعد الإطلاق (`V2`):**
   - **الأولوية الأولى (`Phase 13 / V2.1` — `v2.6 Layer B`):** توسعة النواة بـ Additive Forward-Only Migrations (`FEFO`، الكوبونات، `PO/GRN`، مراكز التكلفة، `Light HR`، و`ETA`).
   - **بعدها:** الإضافات القطاعية الكاملة (`NexCustody` بمرجعية `TheBridgeACC`، `NexContracting`، `NexFurniture`)، ثم دمج شات `Claude`/`Codex` والموديلات المحلية الأوفلاين (`OpenVINO`/`Cactus`/`minimind`).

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
