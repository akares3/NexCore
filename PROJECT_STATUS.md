# الحالة الحية للمشروع (`PROJECT_STATUS.md`)

> **آخر تحديث:** `2026-12-10` · **الأساس المختوم:** `phase-0-accepted` → `phase-12-accepted` (`605bfdf`) · **البوصلة:** [`OWNER_VISION.md`](./OWNER_VISION.md) · **الموجّه الهندسي:** [`AGENTS.md`](./AGENTS.md).

---

## 1. أين نقف الآن؟ (`Current Verified Snapshot`)

- **آخر مرحلة موقّعة ومختومة رسمياً:** **`phase-12-accepted`** (`605bfdf` — [تقرير المراجع](./docs/history/reviews/phase-12-review.md) · [ADR-023](./docs/architecture/adr/ADR-023-phase12-surgical-hardening-ops-and-hybrid-nexpilot.md)).
- **النواة المحمية السليمة (0 تعديل DDL):** `61` جدول SQLite · `16` Trigger · `35` حساباً · `7` أدوار · `66` صلاحية · `8` إضافات رسمية · `159` إجراءً موحداً (`Web = CLI = MCP`) · `5/5` اختبارات طفرات محاسبية.
- **ما أُنجز بعد `phase-12-accepted` في المسار السريع (`Fast Track`):**
  - إصلاحات تشغيلية وحماية (`6fe10b9` → `4787b7a`): مجلد النسخ الاحتياطي المجاور للقاعدة النشطة، تطابق ضريبة المرتجع الكامل والجزئي في `posRegister`، رفض `branch_id` غير موجود، تحصين `DailyBackupScheduler` و`EPERM` reset/restore، إصلاح `OpenCode` ومنع القفل المزدوج `Auto-Lock`، وترقية واجهة شات `NexPilot`.
  - **المحطة الأولى (`2026-12-10`):** توحيد حوكمة المسارين (`Fast Track` / `Protected Track`) وتنظيف الوثائق وحذف `docs/business/understand/` و`nexcore-map.html` + إنشاء [`ROADMAP-AND-BACKLOG.md`](./docs/business/ROADMAP-AND-BACKLOG.md) + إضافة أمري الفحص `pnpm gate:fast` و`pnpm gate:full` + بناء حزمة اختبارات **`Playwright E2E`** الحية (`5` اختبارات تغطي الدخول و`Auto-Lock` والنسخ الاحتياطي و`NexPilot` و**اليوم الذهبي المحاسبي** و**تعدد المخازن والفروع والوصفات والهالك والتحويلات والجرد** بـ `0` قرش فرق) + دليل التجربة اليدوية بالعربي [`GOLDEN-ACCOUNTING-DAY-GUIDE.md`](./docs/business/GOLDEN-ACCOUNTING-DAY-GUIDE.md).
- **وضع `NexPilot`:** مُجمّد في حالته المستقرة الحالية حتى ما بعد إطلاق `NexCore-Setup.exe`.

---

## 2. الخطوة القادمة مباشرة (`Next Step`)

1. **تجربة المؤسس اليدوية:** تطبيق خطوات [`GOLDEN-ACCOUNTING-DAY-GUIDE.md`](./docs/business/GOLDEN-ACCOUNTING-DAY-GUIDE.md) على المتصفح الحي ومقارنة الأرقام بالقرش.
2. **المحطة الثانية — `Phase 13-Core` *(المسار المحمي — `Protected Track`)*:**
   - فتح شات جديد مستقل بمطابقة محاسبية عميقة مع `D:\Brave Downloads\Gits\erpnext` لتنفيذ الـ **6 أساسات المحاسبية والمخزنية فقط** (`v2.6` ترحيلات أمامية إضافية دون المساس بالـ 16 Trigger):
     1. هرم شجرة الحسابات (`parent_account_id` + `is_group`).
     2. عمود مركز التكلفة الاختياري (`cost_centers` + `cost_center_id`).
     3. دورة المستند الكاملة (`Draft → Submitted → Cancelled / Amend`) بقيود وحركات عكسية آلية.
     4. البيع والشراء الآجل وتخصيص الدفعات (`AR/AP Payment Allocations`).
     5. جدول تحويلات المخازن الرسمي (`stock_transfers`) + `1220 stock_in_transit` + متوسط التكلفة المتحرك لكل مخزن.
     6. السنوات المالية (`fiscal_years`) وإقفال `3030` وإعادة فتح الفترة بأمان عبر `Owner PIN`.
3. **المحطة الثالثة:** وقفة النظافة والمراجعة الميدانية + مقارنة بيانات وخصائص `E:\02_Projects\Active\NexCash` + يوم التشغيل الموازي (`Shadow Day`).
4. **المحطة الرابعة (`Phase 14`):** تغليف مثبّت Windows الواحد **`NexCore-Setup.exe`** + ربط `/pulse` السحابي، والنزول الفعلي للكافيه والمطعم.
