# دستور المسار المحمي (`Protected Track SOP`)

> **يُقرأ هذا الملف فقط عند دخول المسار المحمي (`Protected Track`) وفق شجرة القرار في [`AGENTS.md`](../../AGENTS.md).**  
> **البوصلة التجارية:** [`OWNER_VISION.md`](../../OWNER_VISION.md) · **إعدادات المواصفات:** [`openspec/config.yaml`](../../openspec/config.yaml).

---

## 1. الأدوار والنماذج داخل Antigravity Swarm (`Neon` + `Hydrogen` فقط)

| الدور | الموديل المعتمد | المساحة (`Workspace`) | المسؤولية والحدود |
| :--- | :--- | :--- | :--- |
| **Coordinator & Planner** | `Gemini 4 Neon` | Root Workspace | يكتب مقترح المرحلة داخل `openspec/changes/phase-N-.../` بمقارنة مباشرة مع `ERPNext`، يقود بوابة `Clarify` مع المؤسس، يوزّع ملفات غير متقاطعة على عمّال البناء، ويدمج الكود — لا ينفّذ `scripts/sign-phase.mjs`. |
| **Builder Workers** | `Gemini 4 Hydrogen (High)` | `workspace: "share"` | ينفّذ الكود والاختبارات (`PN-T01`..`PN-Txx` في `feature_list.json`) واختبارات `Playwright E2E` و`ADR` في `docs/architecture/adr/` وبوابة `acceptance/phase-N/run` — لا ينفّذ `scripts/sign-phase.mjs`. |
| **Fresh Independent Reviewer** | `Gemini 4 Neon (XHigh)` | `inherit` *(بدون `fork` نهائياً)* | يبدأ بذاكرة فارغة تماماً، يراجع `git diff phase-(N-1)-accepted..HEAD` على محورين، يشغّل `pnpm gate:full` و`bash acceptance/phase-N/run` حياً، يكتب `docs/history/reviews/phase-N-review.md`، وعند `0 P0/P1` يوقّع `sign-phase.mjs`. |

---

## 2. خطوات المسار المحمي بالترتيب (معيار الإنجاز لكل خطوة)

1. **الاستطلاع ومطابقة `ERPNext`:**
   - اقرأ `OWNER_VISION.md` و`PROJECT_STATUS.md` والمواصفات ذات الصلة في `openspec/specs/`.
   - افحص الملفات المرجعية في `D:\Brave Downloads\Gits\erpnext` للتحقق من المعادلات والقيود المحاسبية والمخزنية (Clean-Room 100% TypeScript بدون نسخ أي سطر GPLv3).
   - **معيار الإنجاز:** جدول مطابقة واضح للمعادلات والقيود قبل كتابة المواصفة.
2. **بوابة التوضيح (`Clarify Gate`):**
   - اطرح على المؤسس **3 إلى 5 أسئلة حاسمة بالعربية المصرية البسيطة** لإغلاق أي غموض تجاري أو محاسبي أو أمني أو في تجربة المستخدم.
   - إذا عدّل المؤسس أي اتجاه في المنتج أو البيزنس، حدّث `OWNER_VISION.md` أولاً.
   - **معيار الإنجاز:** موافقة المؤسس الصريحة على الإجابات وتثبيتها داخل `openspec/changes/phase-N-.../`.
3. **مواصفة التغيير (`OpenSpec Change`):**
   - أنشئ `openspec/changes/phase-N-.../` (`proposal.md`، `design.md`، `tasks.md`، وملفات دلتا `specs/`).
   - حدّد ملكية ملفات غير متقاطعة لكل عامل بناء وأرقام اختبارات `PN-T01..PN-Txx`.
   - **معيار الإنجاز:** مواصفة كاملة قابلة للتنفيذ دون افتراضات مخفية.
4. **البناء المتوازي (`Swarm Build`):**
   - أطلق عمّال `Hydrogen` في `workspace: "share"` لتنفيذ الكود، اختبارات الوحدة والتكامل، توسيع اختبارات **`Playwright E2E`** (شاملة اليوم الذهبي المحاسبي عند تعديل المحاسبة/المخزون)، والـ `ADR`، و`acceptance/phase-N/run`.
   - *ملاحظة أرشيفية:* مجلد `docs/history/diagrams/` ساكن كأرشيف للمراحل المختومة `0..12` فقط؛ لا تنشئ رسوميات `.mmd/.html` جديدة من المرحلة `13` فصاعداً.
   - **معيار الإنجاز:** دمج نظيف على `HEAD` بدون تعارض.
5. **بوابة الفحص الشاملة (`pnpm gate:full`):**
   - شغّل `pnpm gate:full` (يشغّل `pnpm gate:fast` + `test:mutation` + `weigh:dist` + `Playwright E2E` + `verify-signoff`).
   - **معيار الإنجاز:** خروج `0` لكل الفحوصات بلا استثناء.
6. **المراجعة المستقلة بذاكرة فارغة (`Two-Axis Fresh Review` — بدون `fork`):**
   - **المحور 1 — الأمان والمعايير (`Claude-BugHunter` Checklist):**
     - جلسات `HttpOnly` + `RBAC` + عزل الفروع + `403 PLUGIN_DISABLED` (سيرفر و`MCP`) + عدم تخطي `Owner PIN` أو `Developer PIN` + حماية `Blind Close`.
     - كل قراءة وكتابة عبر `defineAction` (`pnpm lint:parity` و`pnpm lint:boundaries`).
     - ذرّية المعاملات المالية والمخزنية (`Stock-vs-GL = 0` بالقرش) وحماية الفترات المغلقة.
     - صفر `any` / `@ts-ignore` / `@ts-expect-error` / `eslint-disable` / `vi.mock` / `jest.mock`.
     - نصوص واجهة مختصرة (`1–3` كلمات للأزرار) و`AR/EN` كامل بثبات الشريط الأيسر `52px`.
   - **المحور 2 — المطابقة والقبول (`Spec & ERPNext Parity`):**
     - مطابقة كل متطلب في `openspec/changes/phase-N-.../` ومعادلات `ERPNext` بالقرش.
     - تطابق `PN-T01..PN-Txx` في `feature_list.json` مع نتائج التشغيل الحي لـ `bash acceptance/phase-N/run`.
   - **معيار الإنجاز:**
     - وجود أي `P0` أو `P1` ⇒ `VERDICT: REJECTED` ← معالجة ← إعادة مراجعة.
     - `0` معوّقات (`P0/P1`) ⇒ كتابة `docs/history/reviews/phase-N-review.md` بـ `VERDICT: ACCEPTED`.
7. **التوقيع والأرشفة (`Sign-Off & Archive`):**
   - يشغّل المراجع المستقل حصراً:
     `node scripts/sign-phase.mjs --phase N --signer antigravity-reviewer`
     لإصدار `signoff.json` ووسم `phase-N-accepted`.
   - أرشف `openspec/changes/phase-N-.../` داخل `openspec/changes/archive/`، وحدّث `openspec/specs/` و`PROJECT_STATUS.md`، وشغّل `pnpm docs:check` للتأكد من خروج `0`.

---

## 3. مصفوفة المستودعات المرجعية المعتمدة (`D:\Brave Downloads\Gits`)

| المستودع | الترخيص | الاستخدام المعتمد في NexCore |
| :--- | :--- | :--- |
| **`erpnext`** | GPLv3 | مرجع دومين ومعادلات محاسبية ومخزنية وواجهة `Espresso` (Clean-Room TypeScript 100% بدون نسخ أي سطر). |
| **`twenty`** | AGPLv3 *(النواة)* / MIT *(UI & Skills)* | مرجع تجربة عملاء `NexCRM` Clean-Room (نواة AGPLv3 محظور نسخها). |
| **`Playwright`** | Apache-2.0 | بوابة الاختبار الحي الرسمية للمتصفح وتطبيق `Electron` داخل `pnpm gate:full`. |
| **`OpenSpec`** | MIT | هيكل المواصفات الحية (`openspec/specs/`) وتغييرات المسار المحمي (`openspec/changes/`). |
| **`deepseek-harness`** | MIT | معمارية `Everything-is-a-Plugin` (`NexCorePluginRuntime`, `CapabilitySeams`, Hooks). |
| **`OpenMausBot`** | Apache-2.0 *(خارج `enterprise/` فقط)* | مرجع `ACP` وشات `NexPilot` (ممنوع نسخ `enterprise/`). |
| **`t3code`** | MIT | تشغيل وكلاء CLI على Windows + نمط تغليف `Electron`. |
| **`codegraph`** | MIT | `StdioTransport` JSON-RPC 2.0 + `Auto-Connector`. |
| **`ponytail`** | MIT | حزم `Skills` لـ `NexPilot`. |
| **`Claude-BugHunter`** | MIT / CC-BY-4.0 | قائمة الفحص الأمني للمراجع المستقل. |
| **`CLI-Anything`** | Apache-2.0 | خرج `CLI` موحّد للوكلاء. |
