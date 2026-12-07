# NexCore ERP — الحالة الحية ونقطة الانطلاق الفورية (`PROJECT_STATUS`)

> **المصدر الحي الوحيد للحالة الراهنة وآخر مرحلة مختومة والخطوة القادمة.**  
> تاريخ التحديث: `2026-12-07` · المطور: **NexSolutions** · قواعد التواصل والعمل: [AGENTS.md](./AGENTS.md) · البوصلة: [OWNER_VISION.md](./OWNER_VISION.md)

---

## 1. أين نقف الآن بالضبط؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-12-accepted`** (التاجات المختومة والمتسلسلة: `phase-0-accepted` → `phase-12-accepted` على الكوميت `605bfdf` — تقرير المراجع [phase-12-review.md](./docs/history/reviews/phase-12-review.md) · [ADR-023](./docs/architecture/adr/ADR-023-phase12-surgical-hardening-ops-and-hybrid-nexpilot.md) · [phase-12.html](./docs/history/diagrams/phase-12.html)).
- **ما تم تسليمه وتوقيعه في `Phase 12` (`التثبيت الجراحي + Hybrid NexPilot + جاهزية التشغيل الحقيقي — 51 ملف اختبار / 123+ اختبار / 159 Action موحّد / 5/5 Mutation Checks`):**
  1. **إغلاق عيوب المحاسبة والمخزون والنقدية والـ KDS والـ CRM (`P12-01..P12-14`, `P12-CRM-1..2`):** مطابقة ضريبة `posRegister` مع `acc_2020`، توحيد `computeLowStockSummary()` و`computeStockVsGlParity()` وفصل `cloud_sync_parity`، تشديد عدّ الفئات وفصل المهام وسقف العجز القابل للتعديل (`500 ج.م`) وحد الدرج (`5,000 ج.م`) ومنع الورديات المزدوجة، إغلاق ثغرة الدفع الجزئي (`1140`) و`Auto-Fire` للمطبخ والوصفات وقفل حسابات الـ `Control` اليدوية، بحث وفلترة `NexCRM` عبر SQL بلا سقف 500 + تعديل العميل و`tax_id`، تطابق `cli.ts --list === lint:parity` (`159` أداة)، و`Demo Seed` نظيف 100% عبر `defineAction` (`Stock-vs-GL Variance = 0`).
  2. **التشغيل الحقيقي وجاهزية الميدان:** تشغيل `ThermalPrintWorker` بملفات طابعة متعددة (`receipt` / `kitchen` / `bar` + عربي `CP1256`/`CP864` + اختبار لكل محطة + صدق `browser_preview`)، `DailyBackupScheduler` القابل للتعديل بالكامل مع فصل `.backup-master.key` تحت `<NEXCORE_HOME>/keys/`، مزامنة أوفلاين صادقة (`OfflineOnlyCloudSyncTransport`)، وتفعيل الترخيص الإنتاجي تلقائياً (`requireLicense` في الإنتاج فقط) مع `Auto-Lock` لحفظ السلة وتغيير إلزامي لـ `0000` في وضع التشغيل الفعلي.
  3. **معمارية `Hybrid NexPilot` الآمنة لكل مستخدم:** إصلاح `OpenCode run` وحارس نصوص المساعدة، المالك افتراضياً مع **`2 Toggles` مستقلين + `access_level` (`read_only` / `read_and_propose`)** لكل موظف، مفتاح `Direct HTTP API` مشفر `AES-256-GCM`، طابور أولوية 5 خانات (`P0 > P1 > P2 > P3` + `429 QUEUE_FULL`)، تقاطع صلاحيات فعّال، سحب توكنات `/mcp` فور الخروج أو القفل أو التبديل مع جسر `mcp http-bridge` بلا قاعدة بيانات محلية، وعزل الجلسات والذاكرة (`<= 4KB`) مع شطب الأرقام المالية وحقن الشخصية من السيرفر فقط.
  4. **تحديثات إصلاحية تشغيلية فوق `phase-12-accepted` (0 تعديل DDL — بدون مساس بالتاجات المختومة — `6fe10b9`، `66c67ae`، `c1f781d`):** السماح بمجلد النسخ الاحتياطي المجاور للقاعدة النشطة (`.nexcore-demo/backups` — `A-04`)، استبعاد ضريبة المرتجع الكامل والجزئي من `order_vat_total` في `posRegister` ليطابق `gl_vat` بالقرش (`A-08`)، رفض أي `branch_id` غير موجود بـ `404 BRANCH_NOT_FOUND` عبر كل القنوات (`A-03`)، ربط `DailyBackupScheduler` بـ `dbRef.current` وتحصين `tick()` و`printPollTimer` واستعادة القاعدة القديمة عند قفل الملف (`409 DB_RESET_LOCKED`/`DB_RESTORE_LOCKED`)، إصلاح `OpenCode` (عدم إرسال `--model opencode/default`، جلب `opencode models`، تنظيف `ANSI`، مهلة خمول متجددة `180s` مع حفظ الرد وملاحظة خفيفة عند القطع وإنهاء السكون المعلّق على Windows)، منع القفل المزدوج (`Auto-Lock` + `401`)، وترقية شات `PilotPage` (ارتفاع ثابت، عارض `Markdown` آمن، نبض مع عدّاد ثواني `ث`/`s`، وزر إعادة المحاولة).
- **المرحلة النشطة القادمة (`Phase 13` — على 4 موجات مستقلة `13A → 13B → 13C → 13D` — `v2.6` Additive Migrations):** استكمال نواة الـ ERP الكاملة (`Bucket A`: دورة المستند والموافقات، `1220 stock_in_transit`، متوسط التكلفة لكل مخزن، `AR/AP Allocations`، `PO/GRN/LCV`، `FEFO`، مراكز التكلفة، السنوات المالية، مطابقة البنك، والتدفقات النقدية) + الإضافات الاختيارية (`Bucket B`) + تطويرات `NexCRM` Clean-Room من `Twenty CRM`، تليها **`Phase 14` (`NexCore-Setup.exe` + `/pulse` سحابي)** ثم **`V1.1` (`ETA`)** و**`V2`**.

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
| **Plugin Runtime & OS Launcher** (`packages/plugin-harness`, `apps/web-shell`) | ✅ موقّع (`Phase 7, 9, 10, 11, 12`) | تشغيل فعلي عبر `NexCorePluginRuntime` + **8 إضافات سيرفر رسمية** + الـ 5 مقابس + قفل حقيقي `403 PLUGIN_DISABLED` على السيرفر والـ `MCP` + `Developer PIN Gate` + باقات مرنة + `OS Launcher` وكتالوج المتجر (**`159 Action`** متطابقة 1:1). |
| **NexPulse & Sync** (`packages/sync-engine`, `apps/owner-pwa`) | ✅ موقّع (`Phase 6, 8, 10`) | مزامنة بـ `idempotency_key` (`0` تكرار) + استضافة حية `/pulse` للمالك فقط (بأيقونات أوفلاين و`AR/EN` واعتماد مقترحات `NexPilot` بـ `Owner PIN`) بتطابق `0 قرش فرق` عبر الفروع. |
| **NexPilot AI & Creator Studio** (`packages/nexpilot`, `packages/core`) | ✅ موقّع (`Phase 9, 10`) | ماسح أدوات CLI على Windows + سيرفر `MCP JSON-RPC 2.0` + ربط بضغطة زر + بوابة `Dry-Run + PIN` محصّنة ضد تجاوز الصلاحيات المالية + استوديو المطور وباني تقارير `NexReports` المقفول بـ `Developer PIN`. |

---

## 3. خريطة التطوير القادمة (`Phase 13 → Phase 14 (V1.0) → V1.1 → V2`)

1. **`Phase 12` *(تم التوقيع والختم `phase-12-accepted` — `605bfdf` — 0 تعديل DDL)*:** إغلاق كل عيوب الفحص الميداني والتشغيل الحقيقي + `Hybrid NexPilot` + `Auto-Lock` + `Demo Seed` نظيف 100% عبر `defineAction` (`Stock-vs-GL = 0`).
2. **`Phase 13` *(المرحلة النشطة القادمة على 4 موجات مستقلة `13A → 13B → 13C → 13D` — `v2.6` Additive Migrations)*:** استكمال نواة الـ ERP الكاملة (`Bucket A`: دورة المستند والموافقات، `1220 stock_in_transit`، متوسط التكلفة لكل مخزن، `AR/AP Allocations`، `PO/GRN/LCV`، `FEFO`، مراكز التكلفة، السنوات المالية، مطابقة البنك، التدفقات النقدية) + الإضافات الاختيارية (`Bucket B`: `PDC`، `Pricing/Coupons`، `Light HR`، `B2B Sales`، `Repack`، `Fixed Assets`) + تطويرات `NexCRM` (Clean-Room من `Twenty CRM`).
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
├── feature_list.json            ← سجل اختبارات القبول الرسمية المختومة (P0..P12)
├── THIRD_PARTY_NOTICES.md       ← إشعارات التراخيص القانونية
├── nexcore_master_plan_v2.5.md  ← مرجع الـ 61 جدول و16 Trigger
├── packages/ · modules/ · apps/ ← كود المنصة (100% TypeScript)
├── scripts/ · acceptance/       ← الحماية، التكافؤ، الحدود، والتوقيع التشفيري
└── docs/
    ├── 00-INDEX.md              ← فهرس التوثيق الشامل (Obsidian)
    ├── business/                ← العرض التجاري، الكتالوج، pitch-deck، وخريطة nexcore-map + understand/
    ├── architecture/            ← PROCESS.md، المعمارية، التشغيل، خارطة الطريق، مصفوفة ERPNext، وadr/
    └── history/                 ← أرشيف المراحل المختومة 0..12 (phases/ · reviews/ · diagrams/)
```
