# NexCore ERP — الحالة الحية ونقطة الانطلاق الفورية (`PROJECT_STATUS`)

> **المصدر الحي الوحيد للحالة الراهنة وآخر مرحلة مختومة والخطوة القادمة.**  
> تاريخ التحديث: `2026-11-29` · المطور: **NexSolutions** · قواعد التواصل والعمل: [AGENTS.md](./AGENTS.md) · البوصلة: [OWNER_VISION.md](./OWNER_VISION.md)

---

## 1. أين نقف الآن بالضبط؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-9-accepted`** (التاجات المختومة والمتسلسلة: `phase-0-accepted` → `phase-9-accepted` على الكوميت `9a1fcf4` — تقرير المراجع [phase-9-review.md](./docs/history/reviews/phase-9-review.md)).
- **جولات التثبيت المكتملة بعد `Phase 9` (قبل بدء `Phase 10`):**
  1. **حزمتا الهوية البصرية والتكافؤ (`Pre-Phase 10 Hardening & Espresso Refresh`):** الشريط الأيسر الرفيع الثابت `52px`، اللوجوهات الرسمية، دعم `AR/EN` كامل بثبات التخطيط، محرك قوالب الطباعة العربية المرن، وحارس التكافؤ الآلي `lint:parity`.
  2. **جولة إغلاق الثغرات المحاسبية + `Everything-is-a-Plugin` الحقيقي + توحيد التوثيق:**
     - **الجرد المستمر الحقيقي (`0 قرش فرق`):** `recordWaste` يرحّل ذرّياً (`5020` / `1210`)، `stock.opening` + `demo-seed` يرحّل (`1210` / `3010`) بدون أي رصيد سالب في `1210`، `stock.reconcile` يرحّل فروقات الجرد (`5030` / `1210`)، و`accounting.period.close` يدعم خيار ترحيل الأرباح والخسائر إلى الأرباح المبقاة (`3030`) مع حماية تقارير الشهر المقفول ومنع الحركات المخزنية داخل فترة مغلقة.
     - **وضوح أرقام `NexPilot` واختبارات الضغط:** تثبيت الأرقام المدعومة وتوضيح الأرقام المؤقتة (`preview_ids_are_ephemeral` + `confirmed_entity_id`)، واختبارات ضغط آلية (50 عملية متوازية، دفع مختلط بـ 4 وسائل ومرتجع جزئي وتقسيم شيك بكسور، عجز الورديات على `1130`/`6060`، وإعادة تشغيل `Outbox` بصفر تكرار).
     - **معمارية `Everything-is-a-Plugin` الفعلية:** تفكيك السيرفر لـ 7 إضافات رسمية فوق `NexCorePluginRuntime`، قفل حقيقي `403 PLUGIN_DISABLED` على السيرفر والـ `MCP` (قراءة وكتابة مع بقاء قيود `NexBooks` التاريخية مقروءة)، توصيل الـ 5 مقابس (`Capability Seams`) فعلياً، ربط الأحداث (`Hooks`) بدون تلزّق مباشر، سجل واجهات `ClientPluginRegistry` بالتحميل عند الطلب (`React.lazy`)، و5 باقات مرنة (`retail`, `fnb`, `services`, `contracting`, `furniture` + توافق `hybrid`).
     - **توحيد التوثيق وحوكمة `OpenSpec`:** فصل أدوار الملفات الـ 5 الجذرية، تنظيم `docs/` لـ 3 فولدرات (`business` / `architecture` / `history`)، وترقية دورة العمل ببوابتَي **`Clarify`** و**`Goldfish Pre-Code Review`**.
  3. **جولة التحصين الشامل وإغلاق ملاحظات التشغيل الحية (`Pre-Phase 10 Deep Security, GL & UAT Hardening`):**
     - **الأمان وعزل الفروع والإضافات:** تثبيت `Developer PIN` وفك التداخل في سجل المراجعة ومطابقة صلاحيات الـ `MCP` (`tools/list` حسب إضافات الفرع)، وعزل كل مسارات القراءة والكتابة على الفروع والباقات المعطّلة (`403 PLUGIN_DISABLED`).
     - **تطابق التحويلات والمشتريات وأوامر البيع (`0 قرش فرق`):** قيود جاري الفروع المتوازنة (`acc_3010`) عبر الفروع، قيود المشتريات والسداد والعكس مع منع عكس المسدّد، تفعيل `Auto-86` لأصناف الجرد الفوري، منع تجاوز المرتجع أو إعادة التسكين التراكمي، وتجميع قيود الدفع الجزئي بالكامل.
     - **حل فجوات الكاشير والمطبخ ولوحة المالك (`UAT-1`..`UAT-6`) و`AR/EN`:** ربط الكاشير بالمطبخ (`POS ↔ KDS`) تلقائياً ويدوياً مع أسماء وكميات الأصناف والتحديث كل 3 ثوانٍ، دعم إعادة الطباعة برقم الطلب وتذكرة المطبخ، زر `+ إضافة دفعة`، إخفاء PIN المدير ضمن حد الكاشير وعدم إلغاء الفاتورة تلقائياً، إظهار مبيعات طرق الدفع وصافي نقدية الوردية المفتوحة، وحساب الـ 5 خطوات في السلة ومعالجة المرتجعات بدون أرقام عشرية عائمة.
- **المرحلة النشطة القادمة (`Phase 10`):** قدرات وتقارير **`ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore`** ([`ADR-017`](./docs/architecture/adr/ADR-017-erpnext-inspired-erp-core-expansion.md))، تليها `Phase 11 → Phase 12`.

---

## 2. ماذا يعمل فعلياً في السيستم اليوم؟ (`Verified Capabilities`)

| الوحدة / الإضافة | الحالة | ما تم تثبيته والتحقق منه آلياً |
| :--- | :---: | :--- |
| **NexCore Kernel** (`packages/database`, `packages/core`) | ✅ موقّع (`Phase 0–3, 7`) | **61 جدول SQLite (WAL)** + **16 Trigger** + **35 حساب** + **7 أدوار / 66 صلاحية** + `Argon2id` PIN + قفل `5/10/15` + نسخ احتياطي `AES-256-GCM` + `defineAction` + حارس قفل الإضافات `403 PLUGIN_DISABLED`. |
| **Espresso-Fiori UI & Client Registry** (`packages/ui`, `apps/web-shell/client`) | ✅ موقّع (`Phase 8`) + محدث | هوية **ERPNext Espresso** (`52px` شريط أيسر ثابت + وضع ليلي WCAG 2.2 AA + خط Cairo أوفلاين + `AR/EN` كامل) + `Ctrl+K` + `ClientPluginRegistry` بالتحميل عند الطلب (`React.lazy`) بدون استيراد ثابت لصفحات القطاعات. |
| **NexBooks** (`modules/accounting`) | ✅ موقّع (`Phase 3, 7`) + محدث | قيود مزدوجة بالقرش، ضريبة `VAT`، مصروفات بحد للدرج، إقفال فترة مع خيار الترحيل للأرباح المبقاة (`3030`) دون تصفير تقارير الشهر، وتصدير `XLSX/CSV` أوفلاين. |
| **NexStock** (`modules/inventory`) | ✅ موقّع (`Phase 2, 7`) + محدث | **جرد مستمر حقيقي (`0 قرش فرق`):** `opening` (`1210/3010`), `recordWaste` (`5020/1210`), `reconcile` (`5030/1210`), مشتريات وسداد ذرّي، تحويلات بخطوتين مع قيد عجز، وحظر الحركات في فترات مغلقة. |
| **NexCash & NexKitchen** (`modules/pos`) | ✅ موقّع (`Phase 4, 7, 8`) | كاشير سريع بالكيبورد واللمس، تعدد دفع بـ 4 وسائل + `COD`، مرتجع بنفس الوسيلة، تقفيل أعمى، حماية تعديل السعر والبيع تحت التكلفة بالـ PIN، صالة `12%` + `KDS`، ونجاح اختبار ضغط 50 عملية متوازية. |
| **NexCRM** (`packages/plugin-harness`) | ✅ موقّع (`Phase 7–9`) + محدث | بحث بآخر 4 أرقام موبايل، `VIP` موحّد، فلاتر ذكية، خط زمني، مفكوك الارتباط تماماً عن `NexCash` ويستمع لحدث إتمام البيع عبر `Hooks` المحرك فقط عند تفعيله. |
| **Plugin Runtime & OS Launcher** (`packages/plugin-harness`, `apps/web-shell`) | ✅ موقّع (`Phase 7, 9`) + محدث | تشغيل فعلي عبر `NexCorePluginRuntime` + 7 إضافات سيرفر مستقلة + الـ 5 مقابس (`Capability Seams`) + قفل حقيقي `403 PLUGIN_DISABLED` على السيرفر والـ `MCP` + `Developer PIN Gate` + 5 باقات مرنة + `OS Launcher` وكتالوج المتجر. |
| **NexPulse & Sync** (`packages/sync-engine`, `apps/owner-pwa`) | ✅ موقّع (`Phase 6, 8`) | مزامنة بـ `idempotency_key` (`0` تكرار) ولوحة مالك بـ `0 قرش فرق`. *(الاستضافة الحية `/pulse` وأيقونات PWA في `Phase 10`).* |
| **NexPilot AI & Creator Studio** (`packages/nexpilot`, `packages/core`) | ✅ موقّع (`Phase 9`) + محدث | ماسح أدوات CLI على Windows + سيرفر `MCP JSON-RPC 2.0` (`stdio` و`/mcp`) + ربط بضغطة زر (`Skills`) + بوابة `Dry-Run + Owner PIN` مع تثبيت وتوضيح الأرقام (`confirmed_entity_id`) + استوديو المطور المقفول بـ `Developer PIN`. |

---

## 3. خريطة التطوير القادمة (`Phase 10 → Phase 12`)

1. **`Phase 10` *(المرحلة التالية الآن)*:** قدرات وتقارير `ERPNext Layer A` + `NexPulse /pulse` + `Verify & Restore` (تُدار عبر `openspec/changes/phase-10-...` ببوابتَي `Clarify` و`Goldfish Pre-Code Review`).
2. **`Phase 11`:** تطبيق Windows دبل كليك (`Electron`) + الطابعة الحرارية (`TCP 9100` / `USB Spooler`) + `Supabase`.
3. **`Phase 12`:** الإضافات القطاعية (`NexCustody` بمرجعية `TheBridgeACC`، `NexContracting`، `NexFurniture`) + ترقية ترخيص المطور (`Ed25519 + Machine ID` / Remote) + `v2.6 Layer B` + `minimind`.

---

## 4. خريطة المجلدات الموحدة (`Repository Map`)

```text
NexCore/
├── OWNER_VISION.md              ← بوصلة المؤسس وقراراته التجارية والأمنية فقط
├── AGENTS.md                    ← الدستور الهندسي الوحيد للـ AI Agents
├── README.md                    ← بطاقة تعريف وأوامر التشغيل والفحص فقط
├── PROJECT_STATUS.md            ← الوضع الحي الوحيد (هذا الملف)
├── openspec/                    ← المواصفات الحية (specs/) وخطط المراحل النشطة (changes/)
├── feature_list.json            ← سجل اختبارات القبول الرسمية المختومة
├── THIRD_PARTY_NOTICES.md       ← إشعارات التراخيص القانونية
├── nexcore_master_plan_v2.5.md  ← مرجع الـ 61 جدول و16 Trigger
├── packages/ · modules/ · apps/ ← كود المنصة (100% TypeScript)
├── scripts/ · acceptance/       ← الحماية، التكافؤ، الحدود، والتوقيع التشفيري
└── docs/
    ├── 00-INDEX.md              ← فهرس التوثيق الشامل (Obsidian)
    ├── business/                ← العرض التجاري، الكتالوج، pitch-deck، وخريطة nexcore-map + understand/
    ├── architecture/            ← PROCESS.md، المعمارية، التشغيل، خارطة الطريق، مصفوفة ERPNext، وadr/
    └── history/                 ← أرشيف المراحل المختومة 0..9 (phases/ · reviews/ · diagrams/)
```
