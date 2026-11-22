# خطة المرحلة 8 (`Phase 8`) — حزمة التصميم والواجهة الموحدة `@nexcore/ui` (`Espresso-Fiori`) وتحديث `NexCRM` الخفيف

- **المرجع الأساسي:** `phase-7-accepted` (`8c0cb83`) حتى `HEAD`
- **تاريخ المقترح:** 2026-11-22
- **المرجع المعماري:** [`ADR-016`](../adr/ADR-016-espresso-fiori-design-system-and-ux.md) · [`openspec/changes/phase-8-espresso-fiori-ui/`](../../openspec/changes/phase-8-espresso-fiori-ui/proposal.md)
- **المراجع التصميمية (Clean-Room 100%):**
  - `ERPNext` / Frappe `Espresso` + `SAP Fiori Horizon` (ألوان هادئة، وضع ليلي تلقائي، تبديل كثافة `Cozy`/`Compact`، `Ctrl+K` Awesome Bar، جداول موحدة، `Connections & Timeline` للمستندات — مرجع تصميمي فقط بدون نسخ أي كود GPLv3).
  - `Twenty` (`NexCRM` UX — فلاتر ذكية وكارت خط زمني بسيط بدون أي تعقيد B2B Deals/Pipelines وبدون نسخ كود AGPLv3).

---

## 1. أهداف المرحلة 8
تحويل واجهات المنظومة الثلاث (`apps/web-shell`، `apps/owner-pwa`، `apps/desktop/src/ui`) إلى هوية واحدة هادئة ومريحة للعين (`NexCore Espresso-Fiori`) عبر حزمة مشتركة جديدة **`packages/ui` (`@nexcore/ui`)**، مع ترقية تجربة الاستخدام اليومية للكاشير والإدارة وعملاء `NexCRM` بدون المساس بأي جدول من الـ **61 جدول** أو الـ **16 Trigger** أو إضعاف أي قفل أمان/PIN من المراحل المختومة `Phase 0 → Phase 7`.

---

## 2. نطاق التسليم

### أ) حزمة التصميم والواجهة المشتركة (`packages/ui`)
1. **هوية `Espresso-Fiori` الفاتحة الهادئة + وضع ليلي تلقائي (`WCAG 2.2 AA`):**
   - استبدال السايدبار الغامق والأزرار الزرقاء الصارخة بخلفية فاتحة هادئة (`#f8f8f8` / `#ffffff`) وأزرار أساسية فحمية (`#171717`)، مع تخصيص الألوان لحالات التنبيه والنجاح والأخطاء فقط.
   - تبديل تلقائي أو يدوي للوضع الليلي (`Light` / `Dark` / `System`) مع تباين مريح ومطابق لمعايير الوضوح، وخط **`Cairo`** الأوفلاين مع أرقام منضبطة (`tabular-nums`).
2. **تبديل الكثافة (`Cozy` للتاتش vs `Compact` للإدارة):**
   - وضع `Cozy` (أزرار ومساحات لمس لا تقل عن `44px`) يشتغل تلقائياً في شاشات **الكاشير (`NexCash`)** و**المطبخ (`NexKitchen`)** والموبايل.
   - وضع `Compact` (`32px`) في شاشات الحسابات والمخزون والمشتريات والعملاء لعرض صفوف أكثر وضوحاً على شاشة الكمبيوتر.
3. **مكونات مؤسسية موحدة (`Enterprise UI Kit`):**
   - `DataTable` و`FilterBar` موحدين (بحث، فلترة، ترتيب أعمدة، حالات تحميل وفراغ واضحة).
   - `AwesomeBar` (`Ctrl+K`) للبحث السريع في الشاشات والأصناف والعملاء والفواتير والأوامر السريعة.
   - `ConnectionsBar` و`ActivityTimeline` + `Breadcrumbs` + `Drawer` و`Modal` مع إغلاق بـ `Escape` وحفظ تركيز لوحة المفاتيح (`Focus Trap`).

### ب) ترقية شاشات `apps/web-shell` وتوحيد التطبيقين الآخرين
1. **روابط صفحات حقيقية (`URL Routing`) + `Breadcrumbs`:**
   - الانتقال بالمتصفح برقم المستند أو التبويب (`/orders/ord_1`، `/purchases/pur_1`، `/customers/cust_1`، `/settings/plugins`) مع عمل أزرار الرجوع والتحديث (`Refresh`) بسلاسة.
2. **روابط المستندات والخط الزمني (`Connections & Timeline`) المحمي بالصلاحيات:**
   - مسار قراءة جديد `GET /api/documents/:docType/:docId/context` محمي بجلسة `HttpOnly` وبنفس صلاحيات كل دور (`401` لغير المسجل، و`403` لو كاشير حاول فتح تفاصيل فاتورة شراء أو قيد محاسبي).
   - يظهر في الفواتير والمشتريات والتحويلات شريط الوثائق المرتبطة (مثلاً القيد المحاسبي / حركة المخزن / المورد) وسجل الأحداث الزمني من `audit_logs`.
3. **اختصارات الكاشير (`NexCash`) وتعليق الفاتورة محلياً:**
   - `F2` للتركيز على الباركود، `F4` لتعليق/استرجاع سلة مؤقتاً محلياً على الجهاز (`Hold/Park`)، `F9` لإتمام الدفع، و`Esc` للمسح أو الإغلاق — مع بقاء كل أقفال `PIN` المدير/المالك دون أي تغيير.
4. **مدير الإضافات التفاعلي (`SettingsPage`):**
   - عرض الإضافات واعتمادياتها (`requires`)، وتنبيه واضح عند محاولة إطفاء إضافة يعتمد عليها نظام نشط، مع عزل كل شاشة إضافة بـ `PluginErrorBoundary`.
5. **توحيد `apps/owner-pwa` و`apps/desktop/src/ui/index.html`:**
   - تطبيق نفس ألوان `Espresso-Fiori` الفاتحة والوضع الليلي وكثافة `Cozy` وخط `Cairo` بدون أي اتصال خارجي بالإنترنت.

### ج) تطوير شاشة العملاء `NexCRM` بأسلوب `Twenty` الخفيف
1. **فلاتر ذكية بضغطة واحدة:**
   - `الكل` · `عملاء VIP` · `غائبين > 30 يوم` · `لهم رصيد آجل` (مُحسَّب في استعلام مجمّع واحد بدون `N+1` وبنفس جداول المرحلة السابعة).
2. **كارت جانبي بخط زمني للعميل (`Timeline Drawer`):**
   - يعرض ملخص الطلبات، نقاط الولاء، الرصيد الآجل، الخط الزمني للطلبات والمرتجعات وسجل النشاط، وزر تواصل واتساب مباشر بالعربي — مع **منع** أي تعقيدات مبيعات شركات (`Deals / Pipelines / Kanban / IMAP`).

---

## 3. توزيع العمل على عمّال `Antigravity Swarm` (`Gemini 4 Hydrogen High`)
| العامل | المجلدات المملوكة حصراً | المهام الأساسية |
| :--- | :--- | :--- |
| **`p8-ui-kit`** | `packages/ui/**` | بناء حزمة `@nexcore/ui` (التوكنز، الثيم/الكثافة، الراوتر، المكونات الموحدة، واختبارات الوحدة). |
| **`p8-shell-api`** | `apps/web-shell/src/server.ts`, `apps/owner-pwa/**`, `apps/desktop/src/ui/**`, `apps/web-shell/test/phase8-*.test.ts` | مسار `/api/documents/:docType/:docId/context` المحمي، إضافة الرصيد الآجل في `/api/customers`، وتوحيد واجهات `owner-pwa` و`desktop`. |
| **`p8-client-ux`** | `apps/web-shell/client/**`, `apps/web-shell/package.json`, `apps/web-shell/tailwind.config.cjs` | ترقية الـ 12 شاشة لاستخدام `@nexcore/ui`، الراوتنج، `Ctrl+K`، اختصارات الكاشير، مدير الإضافات، و`NexCRM` Smart Filters & Timeline. |
| **`p8-gate-docs`** | `feature_list.json`, `acceptance/phase-8/run`, `docs/adr/ADR-019*`, `docs/diagrams/phase-8*` | تسجيل اختبارات `P8-T01`..`P8-T06`، سجل القرار `ADR-019`، الرسم المعماري الأوفلاين، وبوابة القبول. |

---

## 4. اختبارات القبول المطلوبة (`feature_list.json` — Phase 8)
| Test ID | التحقق المطلوب |
| :--- | :--- |
| **`P8-T01`** | حزمة `@nexcore/ui`: توكنز `Espresso-Fiori` الفاتح/الليلي (`WCAG 2.2 AA`)، تبديل كثافة `Cozy`/`Compact`، الراوتر و`Breadcrumbs`، `DataTable`/`FilterBar`، وبحث `AwesomeBar (Ctrl+K)`. |
| **`P8-T02`** | مسار `/api/documents/:docType/:docId/context` بأمان الجلسات والصلاحيات (`401`/`403` للكاشير على المشتريات والقيود وإخفاء روابط القيد)، + دعم روابط المتصفح العميقة بعد Refresh. |
| **`P8-T03`** | تحديث `/api/customers` بالرصيد الآجل في استعلام واحد بدون `N+1`، وفلاتر `NexCRM` الأربعة (`الكل`/`VIP`/`غائبين > 30 يوم`/`آجل`) وكارت Timeline الجانبي بدون تعقيد B2B. |
| **`P8-T04`** | اختصارات الكاشير (`F2`/`F4` تعليق السلة محلياً/`F9`/`Esc`) وحماية التركيز والإغلاق بـ `Escape` في النوافذ، مع الحفاظ التام على أقفال `PIN` المدير/المالك. |
| **`P8-T05`** | مدير الإضافات التفاعلي بالاعتماديات والعزل عبر `PluginErrorBoundary`، وتوحيد واجهتي `owner-pwa` و`desktop` على توكنز `Espresso-Fiori` أوفلاين. |
| **`P8-T06`** | بناء حزمة الإنتاج الأوفلاين (`vite build`) خالية من أي روابط خارجية أو CDN + اجتياز كل اختبارات `Phase 0..7` بدون أي تراجع. |

---

## 5. بوابة القبول والختم (`phase-8-accepted`)
- استيفاء `pnpm verify` + `bash scripts/lint-forbidden.sh` + `node scripts/lint-plugin-boundaries.mjs` + `node scripts/verify-signoff.mjs --phase 7`.
- مراجعة مستقلة على محورين عبر **`Gemini 4 Neon (XHigh)`** (محادثة فاضية بدون `fork`) وحفظ تقريره في `docs/reviews/phase-8-review.md`.
- عند `0 Blockers` وتشغيل `bash acceptance/phase-8/run` بنجاح: التوقيع التشفيري `node scripts/sign-phase.mjs --phase 8 --signer antigravity-reviewer`، ثم أرشفة التغيير في `openspec/changes/archive/` وتحديث `openspec/specs/` و`PROJECT_STATUS.md`.
