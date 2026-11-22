# خطة التنفيذ العملية — الحالة الفعلية + السبرنت النهائي + ما بعد الإطلاق

> **المبادئ الهندسية الثابتة عبر كل المراحل:**
> - التاجات السبعة التأسيسية (`phase-0-accepted` … `phase-6-accepted`) وكوميتاتها تظل محفوظة بدون تعديل، ويبقى جدول الـ **61 جدول + 16 Trigger + 35 حساب + 7 أدوار + 66 صلاحية** كما هو.
> - نجاح كل اختبارات النظام (`pnpm verify && bash scripts/lint-forbidden.sh`) مع إضافة اختبارات آلية حقيقية لكل ميزة جديدة.
> - الالتزام الصارم بـ `TypeScript strict` و`noInlineConfig: true` (صفر `any` / `@ts-ignore` / `eslint-disable` / `vi.mock`).

---

## ✅ المرحلة المنجزة 1 — النواة المرنة ومخازن الفروع و`NexCRM` و`Dry-Run Gate` (`76909d1`)

1. **`packages/plugin-harness` (`@nexcore/plugin-harness`):** ✅
   - عقد تسجيل الـ Plugins (`PluginRegistry`) المرتبط بجدول `enabled_modules`.
   - بوابة `Dry-Run Proposal Gate` (محاكاة `dryRun: true` ← حالة `pending_approval` ← تنفيذ فعلي بعد `Argon2id PIN` المالك/المدير).
   - حارس حدود الكود الآلي ([lint-plugin-boundaries.mjs](file:///d:/Brave%20Downloads/NexCore/scripts/lint-plugin-boundaries.mjs)) لمنع أي SQL مباشر على جداول النواة المحمية.
2. **توسعة `NexStock` لتعدد الفروع والمخازن:** ✅
   - تحويل البضاعة بين الفروع بخطوتين (`inventory.transfer.dispatch` ← `inventory.transfer.confirmReceive`) + `inventory.stock.branchMatrix` + مزامنة أرصدة الفروع في `packages/sync-engine`.
3. **ضوابط التجزئة في `NexCash` + أوامر `NexCRM`:** ✅
   - `pos.item.lookupByBarcode` + قفل تعديل السعر ومنع البيع تحت التكلفة بـ `PIN` المدير (`pos.order.overrideItemPrice`).
   - `crm.customer.upsert` و`crm.customer.lookup` (بحث بآخر 4 أرقام، سجل فواتير، `VIP`, نقاط ولاء، وواتساب).

---

## ✅ المرحلة المنجزة 2 — إعادة بناء الواجهة الكاملة (`12 شاشة React + Tailwind`) و~80% من المحطة 3 (`631b253`)

1. **واجهة عربية `RTL` احترافية حديثة (`apps/web-shell/client/`):** ✅
   - مبنية بـ **React 18 + Vite 5 + Tailwind CSS 3 + Lucide React + خطوط `@fontsource/cairo` أوفلاين بالكامل**.
   - **12 شاشة متكاملة:** تسجيل الدخول بالـ `PIN`، لوحة التحكم بالرسوم البيانية ومقترحات `NexPilot`، الكاشير `NexCash`، الفواتير والمرتجعات، الورديات والتقفيل الأعمى، الكتالوج (إنشاء/تعديل الأصناف والتصنيفات والألوان والباركود)، المخزون وتحويلات الفروع، المشتريات والموردين بضريبة المدخلات وسدادها، العملاء `NexCRM`، شاشة المطبخ `KDS`، المحاسبة `NexBooks`، والإعدادات.
2. **جاهزية البدء من الصفر (`Day-1 Blank Company`) وتصدير التقارير الحقيقي:** ✅
   - إعداد الفروع والمخازن والموظفين والأصناف والموردين وفواتير المشتريات والمصروفات وتقفيل الشهر من الواجهة بدون سطر أوامر.
   - تحميل فوري لملفات **Excel (`XLSX`) و`CSV` حقيقية** + أخذ نسخ احتياطية مشفّرة `AES-256-GCM` + زر التبديل الحي بين `Demo` و`Day-1 Blank`.
   - متختبرة آلياً (**29 ملف اختبار / 38 اختبار ناجح**) + فحص بصري حي في المتصفح بصفر أخطاء.

---

## 🚀 السبرنت النهائي لتقفيل المنتج (التنفيذ بالترتيب — 3 حزم متكاملة)

### الحزمة أ — `NexPilot` Agent Harness (`نمط OpenMausBot`) + MCP القياسي + حزمة `Skills` بضغطة زر ([ADR-015](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-015-nexpilot-agent-harness-mcp-and-skills.md))

**الهدف:** تحويل `NexPilot` لمساعد ذكاء اصطناعي محلي شغّال على أدوات العميل المتسطبة (بدون اشتراكات إضافية)، مع ربط بضغطة زر لأي عميل AI خارجي بأمان كامل.

1. **محرك اكتشاف وتشغيل الـ Agents المحلي (`packages/nexpilot`):**
   - واجهة `NexPilotProviderAdapter` الموحدة: في V1 تدعم **الـ CLI Agents المتسطبة على الجهاز فقط** (`Claude Code`, `Codex`, `Gemini CLI`, `OpenCode`, `Antigravity CLI`, `Ollama`) مع فحص التسطيب وحالة تسجيل الدخول (`ready` | `needs_login` | `not_installed`) وعزل متغيرات البيئة عن الأسرار.
   - ترك فتحة معمارية مطابقة لنفس العقد لنموذج أوفلاين مخصص يُضاف في مرحلة ما بعد الإطلاق.
2. **ترقية سيرفر الـ MCP القياسي ([mcp-server.ts](file:///d:/Brave%20Downloads/NexCore/packages/core/src/mcp-server.ts) + [cli.ts](file:///d:/Brave%20Downloads/NexCore/packages/core/src/cli.ts)):**
   - دعم **`JSON-RPC 2.0`** القياسي (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`) عبر **`stdio`** (`nexcore mcp stdio`) وعبر HTTP المحلي بجانب الـ endpoints الحالية.
   - كشف كل أدوات القراءة والتحليل + أدوات المقترحات الآمنة (`nexpilot.proposal.create`, `nexpilot.proposal.list`).
   - **سياسة الأمان الصارمة (`Strict Universal PIN Gate + Branch Scoping`):**
     - كل Token يتصدر بنطاق فروع محدد (`branch_id` واحد أو `all_branches`) + وسم العميل + إلغاء منفرد (`core.mcpToken.revoke`).
     - القراءة فورية ضمن النطاق؛ وأي تعديل في النظام يتحول إجبارياً إلى `Dry-Run Proposal` مستني موافقة + `Argon2id PIN`.
3. **حزمة `nexcore-erp` Skills وخدمة الربط بضغطة زر (`Zero-Tech Auto-Connect`):**
   - إنشاء حزمة Skill رسمية (`SKILL.md` + Playbooks لمهام المحاسبة والمخازن والـ POS والـ CRM).
   - محرك `AgentAutoConnector`: عند ضغطة **«ربط تلقائي»** جنب أي أداة متسطبة (`Claude Code`, `Claude Desktop`, `Antigravity`, `Codex`, `Gemini CLI`, `OpenCode`, `Cursor`):
     1. يأخد نسخة احتياطية (Backup) مؤرخة لملفات إعدادات الأداة قبل أي تعديل.
     2. يثبت حزمة `nexcore-erp` Skill في مسار المهارات الخاص بها.
     3. يصدر لها `mcp_token` مخصص بنطاق الفروع المختار ويسجل سيرفر الـ MCP في ملف إعداداتها.
     4. وعند **«فصل»**: يمسح الربط بنظافة ويلغي الـ Token فوراً.
4. **شاشة `NexPilot` الداخلية في `apps/web-shell`:**
   - واجهة محادثة عربية `RTL` محترمة: اختيار الـ CLI Agent المكتشف على الجهاز + كروت أسئلة سريعة + لوحة «توصيل الأدوات الخارجية بضغطة زر» (مع تحديد نطاق فرع واحد أو كل الفروع) + قائمة اعتماد/رفض الـ `Dry-Run Proposals` بالـ `PIN`.
5. **اختبارات آلية شاملة:** اختبارات على temp directories حقيقية (بدون `vi.mock`) لـ Scanner، و`JSON-RPC 2.0`، وعزل الفروع بالـ Tokens، وبوابة الـ PIN الصارمة، والربط/الفصل بالـ Backup.

---

### الحزمة ب — تقفيل ما تبقى من المحطة 3 (`NexPulse` PWA + `Verify & Restore`)

**الهدف:** إعطاء المالك تجربة موبايل كاملة أوفلاين/أونلاين + استرجاع النسخ الاحتياطية من الواجهة بدون سطر أوامر.

1. **`NexPulse` PWA (`apps/owner-pwa` + مسار `/pulse` في `apps/web-shell`):**
   - إنشاء أيقونات PWA محلية حقيقية (`192×192` و`512×512`) في `apps/owner-pwa/public/` وتحديث `manifest.webmanifest` (بدون CDN).
   - تطوير واجهة `NexPulse` لعرض: المبيعات والورديات والضريبة + **مصفوفة أرصدة المخازن عبر الفروع وتنبيهات النواقص** (بمطابقة `0` قرش و`0` قطعة فرق) + **استعراض واعتماد/رفض مقترحات `NexPilot` بالـ `PIN` من الموبايل**.
   - تركيب `NexPulse` على مسار **`/pulse`** داخل `apps/web-shell` للعمل الفوري على شبكة الواي فاي المحلية للفرع مع بقائه جاهزاً للنشر المستقل مع السحابة.
2. **فحص واسترجاع النسخ الاحتياطية من الواجهة (`Verify & Restore`):**
   - إضافة REST endpoints في `apps/web-shell/src/server.ts` لفحص سلامة النسخة الاحتياطية المشفّرة (`AES-256-GCM`) واسترجاعها بحماية `Argon2id PIN` المالك.
   - أزرار واضحة في `SettingsPage.tsx` مع اختبارات آلية كاملة لرحلة (نسخ احتياطي ← فحص ← تعديل ← استرجاع).

---

### الحزمة ج — تقفيل المحطة 4 (تطبيق Windows بدبل كليك + الطابعة الحرارية + حزمة `Supabase` — [ADR-014](file:///d:/Brave%20Downloads/NexCore/docs/adr/ADR-014-desktop-electron-and-thermal-printer.md))

**الهدف:** تسليم نسخة إنتاج جاهزة للتحميل والتشغيل الفعلي عند أول عميل في القاهرة.

1. **غلاف `Electron` حقيقي لـ Windows (`apps/desktop`):**
   - تشغيل نافذة سطح المكتب بدبل كليك مع إقلاع تلقائي للسيرفر المحلي وواجهة `apps/web-shell` + إغلاق نظيف عند الخروج.
   - إعداد `electron-builder` لإنتاج Windows NSIS Installer / Portable `.exe` + بقاء كل اختبارات `pnpm verify` `Node-only` بدون تشغيل GUI.
2. **ناقلو الطباعة الحرارية الإنتاجيان (`80mm / 58mm`):**
   - `TcpThermalPrintTransport` لطباعة شبكة الـ `LAN` (`TCP Port 9100`) مع timeout وإعادة محاولة بدون تكرار الريسيت.
   - `WindowsSpoolerPrintTransport` لطباعة طابعات الـ `USB` الحرارية المتعرّفة على Windows، وربط الاختيار من شاشة إعدادات الفرع.
3. **حزمة إنتاج `Supabase` (`packages/sync-engine`):**
   - دالة تهيئة تقرأ `NEXCORE_SUPABASE_URL` و`NEXCORE_SUPABASE_KEY` من متغيرات البيئة فقط + اختبار `fail-fast` عند غيابها (صفر مفاتيح في الكود).
   - ملف **`packages/sync-engine/supabase/schema.sql`** الجاهز للنسخ واللصق في لوحة `Supabase` لإنشاء جداول السحابة المفهرسة بـ `UNIQUE(idempotency_key)` + دليل إعداد أول عميل.

---

## 🔧 مرحلة ما بعد الإطلاق (بعد إغلاق السبرنت النهائي)

1. **جولة مراجعة وتصليح داخليات السيستم وملاحظات المؤسس:** فحص شامل لكل مسارات الاستخدام اليومية وتنقيح أي ملاحظات أو bugs يحددها المؤسس في النسخة الكاملة.
2. **تدريب وربط النموذج الأوفلاين المخصص لـ `NexCore`:** إضافة مزوّد نموذج محلي مدرب على بيانات ومنطق NexCore داخل نفس واجهة `NexPilotProviderAdapter` بدون أي تغيير في الواجهة أو النواة.
3. **Plugins إضافية عند طلب السوق:** ملصقات الباركود (`Barcode Labels`)، الإيصال الإلكتروني المصري (`ETA e-Receipt`)، وعمولات البيّاعين.
