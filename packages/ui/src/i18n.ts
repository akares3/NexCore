export type LanguageCode = 'ar' | 'en';

export const LANGUAGE_STORAGE_KEY = 'nexcore.lang';

export interface BilingualText {
  readonly ar: string;
  readonly en: string;
}

/**
 * Exhaustive offline bilingual UI dictionary enforcing Strict UX Microcopy:
 * - Action buttons: 1-3 words max
 * - Zero explanatory sentences inside buttons, badges, or placeholders
 * - Zero code jargon or mixed Arabic+English clutter
 */
export const UI_STRINGS = {
  // Brand & Shell
  brandName: { ar: 'NexCore', en: 'NexCore' },
  brandTagline: { ar: 'NexSolutions', en: 'NexSolutions' },
  searchPlaceholder: { ar: 'بحث...', en: 'Search...' },
  searchTriggerLabel: { ar: 'بحث سريع', en: 'Search' },
  expandSidebar: { ar: 'توسيع القائمة', en: 'Expand menu' },
  collapseSidebar: { ar: 'طي القائمة', en: 'Collapse menu' },
  openMenu: { ar: 'فتح القائمة', en: 'Open menu' },
  closeMenu: { ar: 'إغلاق', en: 'Close' },
  activeBranch: { ar: 'الفرع النشط', en: 'Active branch' },
  language: { ar: 'اللغة', en: 'Language' },
  arabic: { ar: 'العربية', en: 'العربية' },
  english: { ar: 'English', en: 'English' },
  theme: { ar: 'المظهر', en: 'Theme' },
  themeSystem: { ar: 'تلقائي', en: 'System' },
  themeLight: { ar: 'فاتح', en: 'Light' },
  themeDark: { ar: 'داكن', en: 'Dark' },
  density: { ar: 'الكثافة', en: 'Density' },
  densityAuto: { ar: 'تلقائي', en: 'Auto' },
  densityCozy: { ar: 'مريح', en: 'Cozy' },
  densityCompact: { ar: 'مضغوط', en: 'Compact' },
  modeDemo: { ar: 'وضع تجريبي', en: 'Demo' },
  modeLive: { ar: 'بيانات حية', en: 'Live' },
  shiftOpen: { ar: 'وردية مفتوحة', en: 'Shift Open' },
  shiftClosed: { ar: 'وردية مغلقة', en: 'Shift Closed' },
  logout: { ar: 'خروج', en: 'Sign Out' },
  refresh: { ar: 'تحديث', en: 'Refresh' },
  save: { ar: 'حفظ', en: 'Save' },
  saveChanges: { ar: 'حفظ التعديلات', en: 'Save Changes' },
  cancel: { ar: 'إلغاء', en: 'Cancel' },
  confirm: { ar: 'تأكيد', en: 'Confirm' },
  edit: { ar: 'تعديل', en: 'Edit' },
  add: { ar: 'إضافة', en: 'Add' },
  create: { ar: 'إنشاء', en: 'Create' },
  delete: { ar: 'حذف', en: 'Delete' },
  enable: { ar: 'تفعيل', en: 'Enable' },
  disable: { ar: 'تعطيل', en: 'Disable' },
  active: { ar: 'نشط', en: 'Active' },
  inactive: { ar: 'متوقف', en: 'Inactive' },
  open: { ar: 'فتح', en: 'Open' },
  print: { ar: 'طباعة', en: 'Print' },
  exportCsv: { ar: 'تصدير CSV', en: 'Export CSV' },
  exportExcel: { ar: 'تصدير Excel', en: 'Export Excel' },
  all: { ar: 'الكل', en: 'All' },
  loading: { ar: 'جاري التحميل...', en: 'Loading...' },
  noData: { ar: 'لا توجد بيانات', en: 'No records' },
  status: { ar: 'الحالة', en: 'Status' },
  actions: { ar: 'إجراءات', en: 'Actions' },
  notes: { ar: 'ملاحظات', en: 'Notes' },
  date: { ar: 'التاريخ', en: 'Date' },
  total: { ar: 'الإجمالي', en: 'Total' },
  currencyEgp: { ar: 'ج.م', en: 'EGP' },

  // Navigation Groups
  navGroupHome: { ar: 'الرئيسية', en: 'Workspace' },
  navGroupSales: { ar: 'المبيعات', en: 'Sales' },
  navGroupInventory: { ar: 'المخزون', en: 'Inventory' },
  navGroupFinance: { ar: 'المالية والعملاء', en: 'CRM & Finance' },
  navGroupAi: { ar: 'الذكاء الاصطناعي', en: 'AI' },
  navGroupExtensions: { ar: 'تطبيقات مضافة', en: 'Extensions' },
  navGroupSystem: { ar: 'النظام', en: 'System' },

  // Navigation Routes (Strict 1-2 words, zero mixed clutter)
  routeLauncher: { ar: 'التطبيقات', en: 'Apps' },
  routeDashboard: { ar: 'نظرة عامة', en: 'Overview' },
  routePos: { ar: 'الكاشير', en: 'POS' },
  routeOrders: { ar: 'الفواتير', en: 'Invoices' },
  routeShifts: { ar: 'الورديات', en: 'Shifts' },
  routeKds: { ar: 'المطبخ', en: 'Kitchen' },
  routeCatalog: { ar: 'الأصناف', en: 'Items' },
  routeStock: { ar: 'المخازن', en: 'Stock' },
  routePurchases: { ar: 'المشتريات', en: 'Purchases' },
  routeCustomers: { ar: 'العملاء', en: 'Customers' },
  routeAccounting: { ar: 'الحسابات', en: 'Accounting' },
  routeCustody: { ar: 'العهد', en: 'Custody' },
  routeReports: { ar: 'التقارير', en: 'Reports' },
  routePlugins: { ar: 'متجر الإضافات', en: 'App Store' },
  routePilot: { ar: 'NexPilot', en: 'NexPilot' },
  routeSettings: { ar: 'الإعدادات', en: 'Settings' },
  routePlugin: { ar: 'تطبيق مضاف', en: 'Extension' },

  // Login Screen
  loginTitle: { ar: 'تسجيل الدخول', en: 'Sign In' },
  loginSubtitle: { ar: 'أدخل رمز PIN للمتابعة', en: 'Enter your PIN to continue' },
  loginUserLabel: { ar: 'المستخدم', en: 'User' },
  loginAutoDetect: { ar: 'تعرّف تلقائي', en: 'Auto-detect' },
  loginPinLabel: { ar: 'رمز PIN', en: 'PIN Code' },
  loginSubmit: { ar: 'دخول', en: 'Sign In' },
  loginVerifying: { ar: 'جاري التحقق...', en: 'Verifying...' },
  loginClear: { ar: 'مسح', en: 'Clear' },
  loginDemoPinsTitle: { ar: 'رموز التجربة', en: 'Demo PINs' },
  loginBlankPinTitle: { ar: 'رمز المالك الافتراضي', en: 'Default Owner PIN' },
  loginFeatureOffline: { ar: 'عمل محلي بالكامل بدون إنترنت', en: '100% offline local operation' },
  loginFeatureLedger: { ar: 'ربط فوري بين الكاشير والمخزن والحسابات', en: 'Real-time POS, stock, and ledger sync' },
  loginFeatureSecurity: { ar: 'حماية الأسعار وتقفيل الورديات الأعمى', en: 'Price locks and blind shift closing' },
  loginRoleCashier: { ar: 'كاشير', en: 'Cashier' },
  loginRoleManager: { ar: 'مدير', en: 'Manager' },
  loginRoleOwner: { ar: 'مالك', en: 'Owner' },
  loginRoleBarista: { ar: 'باريستا', en: 'Barista' },

  // Launcher Page
  launcherTitle: { ar: 'مساحة العمل', en: 'Workspace' },
  launcherActiveApps: { ar: 'التطبيقات المفعّلة', en: 'Active Apps' },
  launcherStoreBtn: { ar: 'متجر الإضافات', en: 'App Store' },
  launcherOpenApp: { ar: 'فتح', en: 'Open' },
  launcherReady: { ar: 'جاهز', en: 'Ready' },
  launcherExternal: { ar: 'إضافة', en: 'Plugin' },
  launcherDescPulse: {
    ar: 'المؤشرات الحية والمبيعات والنواقص وتطابق الدفتر',
    en: 'Live KPIs, sales pulse, alerts, and ledger parity',
  },
  launcherDescPos: { ar: 'البيع السريع والمدفوعات والتوصيل', en: 'Fast checkout, split payments, and delivery' },
  launcherDescShifts: { ar: 'فتح الورديات والتقفيل الأعمى', en: 'Shift management and blind cash count' },
  launcherDescKds: { ar: 'متابعة طلبات المطبخ والبار', en: 'Live kitchen and bar order board' },
  launcherDescCatalog: { ar: 'المنتجات والأسعار والتصنيفات', en: 'Products, pricing, and categories' },
  launcherDescStock: { ar: 'أرصدة الفروع والتحويلات والجرد', en: 'Branch balances, transfers, and stocktakes' },
  launcherDescPurchases: { ar: 'الموردون وفواتير الشراء والذمم', en: 'Suppliers, purchase invoices, and payables' },
  launcherDescCustomers: { ar: 'العملاء والولاء وأرصدة الآجل', en: 'Customer profiles, loyalty, and credit' },
  launcherDescAccounting: { ar: 'الحسابات والقيود والتقارير المالية', en: 'Accounts, journals, and financial reports' },
  launcherDescCustody: { ar: 'الخزائن والعهد والسلف والإيراد اليومي والتصفية', en: 'Safes, personal custody, advances, and daily revenue' },
  launcherDescReports: { ar: 'التقارير الديناميكية وتحليلات الربح والمخزون', en: 'Dynamic filtered reports and margin insights' },
  launcherDescPilot: { ar: 'ربط المساعد الذكي ومقترحات المالك', en: 'AI assistant setup and owner approvals' },
  launcherDescSettings: { ar: 'الفروع والفريق والطباعة والنسخ', en: 'Branches, staff, printing, and backups' },

  // POS & Printing
  posBarcodePlaceholder: { ar: 'باركود أو اسم الصنف...', en: 'Barcode or item...' },
  posOrderTakeaway: { ar: 'تيك أواي', en: 'Takeaway' },
  posOrderDineIn: { ar: 'صالة', en: 'Dine-In' },
  posOrderDelivery: { ar: 'دليفري', en: 'Delivery' },
  posPayCash: { ar: 'نقدي', en: 'Cash' },
  posPayCard: { ar: 'فيزا', en: 'Card' },
  posPayInstapay: { ar: 'إنستاباي', en: 'InstaPay' },
  posPayWallet: { ar: 'محفظة', en: 'Wallet' },
  posPaySplit: { ar: 'دفع مجزأ', en: 'Split Pay' },
  posCompleteSale: { ar: 'إتمام البيع', en: 'Complete Sale' },
  posHoldCart: { ar: 'تعليق', en: 'Hold' },
  posHeldCarts: { ar: 'معلّقة', en: 'Held' },
  posClearCart: { ar: 'إفراغ', en: 'Clear' },
  posAutoPrint: { ar: 'طباعة فورية', en: 'Auto-Print' },
  posReprintCustomer: { ar: 'إيصال عميل', en: 'Receipt' },
  posReprintKitchen: { ar: 'بون مطبخ', en: 'Kitchen Slip' },
  posReprintDelivery: { ar: 'إيصال دليفري', en: 'Delivery Slip' },
  posReprintA4: { ar: 'فاتورة A4', en: 'A4 Invoice' },
  posSendWhatsapp: { ar: 'واتساب', en: 'WhatsApp' },
  posTendered: { ar: 'المدفوع', en: 'Tendered' },
  posChange: { ar: 'الباقي', en: 'Change' },
  posRemaining: { ar: 'المتبقي', en: 'Remaining' },
  posDeliveryPhone: { ar: 'هاتف العميل', en: 'Phone' },
  posDeliveryName: { ar: 'اسم العميل', en: 'Customer Name' },
  posDeliveryAddress: { ar: 'العنوان', en: 'Address' },
  posDeliveryFee: { ar: 'رسوم التوصيل', en: 'Delivery Fee' },
  posOpenShiftFirst: { ar: 'افتح وردية أولاً', en: 'Open Shift First' },
  posEmptyCart: { ar: 'السلة فارغة', en: 'Cart is empty' },
  posDiscount: { ar: 'خصم', en: 'Discount' },
  posTax: { ar: 'الضريبة', en: 'VAT' },
  posSubtotal: { ar: 'المجموع', en: 'Subtotal' },
  posLastInvoice: { ar: 'آخر فاتورة', en: 'Last Invoice' },

  // Plugins Store & Pilot
  storeTitle: { ar: 'متجر الإضافات', en: 'App Store' },
  storeSubtitle: { ar: 'تفعيل وإدارة وحدات النظام', en: 'Manage active modules and extensions' },
  storeTabAll: { ar: 'الكل', en: 'All' },
  storeTabInstalled: { ar: 'مثبّتة', en: 'Installed' },
  storeTabComingSoon: { ar: 'قريباً', en: 'Upcoming' },
  storeDevPinBtn: { ar: 'رمز المطور', en: 'Developer PIN' },
  storeDisableWithDeps: { ar: 'تعطيل مع التابعين', en: 'Disable All' },
  pilotTitle: { ar: 'NexPilot', en: 'NexPilot' },
  pilotSubtitle: { ar: 'ربط المساعدين ومراجعة المقترحات', en: 'Connect AI assistants and review proposals' },
  pilotTabCopilot: { ar: 'المساعد الذكي', en: 'AI Assistants' },
  pilotTabProposals: { ar: 'المقترحات', en: 'Proposals' },
  pilotTabConfig: { ar: 'الإعدادات', en: 'Config' },
  pilotTabStudio: { ar: 'إنشاء إضافة', en: 'Plugin Studio' },
  pilotConnect: { ar: 'ربط تلقائي', en: 'Connect' },
  pilotDisconnect: { ar: 'فصل الربط', en: 'Disconnect' },
  pilotApprove: { ar: 'اعتماد', en: 'Approve' },
  pilotReject: { ar: 'رفض', en: 'Reject' },
  licenseActivate: { ar: 'تفعيل الترخيص', en: 'Activate' },
  testPrintBtn: { ar: 'طباعة اختبارية', en: 'Test Print' },
  retryBtn: { ar: 'إعادة المحاولة', en: 'Retry' },
  syncNowBtn: { ar: 'مزامنة الآن', en: 'Sync Now' },

  // Settings & Print Templates
  settingsTitle: { ar: 'الإعدادات', en: 'Settings' },
  settingsTabBranches: { ar: 'الفروع والمخازن', en: 'Branches' },
  settingsTabStaff: { ar: 'الفريق', en: 'Team' },
  settingsTabPrinting: { ar: 'الطباعة والقوالب', en: 'Print Templates' },
  settingsTabPlugins: { ar: 'الإضافات', en: 'Plugins' },
  settingsTabBackups: { ar: 'النسخ الاحتياطي', en: 'Backups' },
  settingsTabSystem: { ar: 'بيانات الشركة', en: 'Company' },
  settingsEditBranch: { ar: 'تعديل الفرع', en: 'Edit Branch' },
  settingsEditWarehouse: { ar: 'تعديل المخزن', en: 'Edit Warehouse' },
  settingsEditUser: { ar: 'تعديل الموظف', en: 'Edit Staff' },
  settingsResetPin: { ar: 'تغيير PIN', en: 'Reset PIN' },
  settingsLetterhead: { ar: 'ترويسة الفروع', en: 'Branch Letterhead' },
  settingsTemplates: { ar: 'قوالب الطباعة', en: 'Print Templates' },
  settingsAddTemplate: { ar: 'قالب جديد', en: 'New Template' },
  settingsPrintPreview: { ar: 'معاينة وطباعة', en: 'Preview & Print' },

  // Dashboard / Orders / Shifts / Stock / Purchases / Customers / Accounting
  dashboardTitle: { ar: 'نظرة عامة', en: 'Overview' },
  ordersTitle: { ar: 'الفواتير والمرتجعات', en: 'Invoices & Returns' },
  shiftsTitle: { ar: 'الورديات والتقفيل', en: 'Shifts & Closing' },
  kdsTitle: { ar: 'شاشة المطبخ', en: 'Kitchen Display' },
  catalogTitle: { ar: 'الأصناف والتصنيفات', en: 'Items & Categories' },
  stockTitle: { ar: 'المخازن والتحويلات', en: 'Stock & Transfers' },
  purchasesTitle: { ar: 'الموردون والمشتريات', en: 'Suppliers & Purchases' },
  customersTitle: { ar: 'العملاء والولاء', en: 'Customers & Loyalty' },
  accountingTitle: { ar: 'الحسابات والضرائب', en: 'Accounting & VAT' },
  reportsTitle: { ar: 'مركز التقارير', en: 'NexReports' },
  printDailyClose: { ar: 'طباعة إغلاق اليوم', en: 'Print Daily Close' },
  previewLedger: { ar: 'معاينة القيد', en: 'Preview Ledger' },
  auditLogTab: { ar: 'سجل الرقابة', en: 'Audit Log' },
  verifyBackup: { ar: 'فحص النسخة', en: 'Verify Backup' },
  restoreBackup: { ar: 'استرجاع النسخة', en: 'Restore Backup' },
  recipesTab: { ar: 'الوصفات', en: 'Recipes' },
  floorPlanTab: { ar: 'خريطة الطاولات', en: 'Floor Plan' },
  deliveryCodTab: { ar: 'المناديب والتطبيقات', en: 'Couriers & Apps' },
  zReportBtn: { ar: 'تقرير Z', en: 'Z-Report' },
  autoFillRemaining: { ar: 'ملء المتبقي', en: 'Fill Remaining' },
  scanModeLabel: { ar: 'مسح باركود', en: 'Scan Mode' },
  createCustomReport: { ar: 'تقرير مخصص', en: 'Custom Report' },

  // Phase 12 Security, Operations & Hybrid NexPilot
  lockScreenBtn: { ar: 'قفل الشاشة', en: 'Lock Screen' },
  unlockScreenBtn: { ar: 'فتح الشاشة', en: 'Unlock' },
  lockScreenTitle: { ar: 'الشاشة مقفولة', en: 'Screen Locked' },
  lockScreenSubtitle: { ar: 'أدخل رمز PIN لمتابعة العمل بدون فقدان الفاتورة', en: 'Enter PIN to resume without losing cart state' },
  changePinTitle: { ar: 'تغيير الرمز الافتراضي', en: 'Change Default PIN' },
  changePinSubtitle: { ar: 'يجب تغيير الرمز 0000 قبل التشغيل الفعلي', en: 'Replace default 0000 PIN before live use' },
  currentPinLabel: { ar: 'الرمز الحالي', en: 'Current PIN' },
  newPinLabel: { ar: 'الرمز الجديد', en: 'New PIN' },
  confirmPinLabel: { ar: 'تأكيد الرمز', en: 'Confirm PIN' },
  saveChangesBtn: { ar: 'حفظ التعديلات', en: 'Save' },
  editCustomerBtn: { ar: 'تعديل العميل', en: 'Edit Customer' },
  taxIdLabel: { ar: 'الرقم الضريبي', en: 'Tax ID' },
  autoLockLabel: { ar: 'القفل التلقائي', en: 'Auto-Lock' },
  backupScheduleLabel: { ar: 'جدول النسخ', en: 'Backup Schedule' },
  shiftControlsLabel: { ar: 'ضوابط الدرج', en: 'Cash Controls' },
  pilotAccessLabel: { ar: 'صلاحيات المساعد', en: 'Pilot Access' },
  pilotDirectApiLabel: { ar: 'مفتاح API مباشر', en: 'Direct API' },
  pilotMemoryLabel: { ar: 'ذاكرة المستخدم', en: 'User Memory' },

  // Phase 14 NexCustody & Non-POS Accounting
  custodyTitle: { ar: 'العهد والخزائن', en: 'Safes & Custody' },
  custodyTabOverview: { ar: 'ملخص السيولة', en: 'Liquidity' },
  custodyTabWallets: { ar: 'الخزائن والعهد', en: 'Wallets' },
  custodyTabSpend: { ar: 'الصرف والسلف', en: 'Spend' },
  custodyTabRevenues: { ar: 'الإيراد اليومي', en: 'Daily Revenue' },
  custodyTabSettlement: { ar: 'تصفية العهدة', en: 'Settlement' },
  accountingTabBills: { ar: 'فواتير الموردين', en: 'Supplier Bills' },
  accountingTabAssets: { ar: 'الأصول الثابتة', en: 'Fixed Assets' },
} as const satisfies Record<string, BilingualText>;

export type TranslationKey = keyof typeof UI_STRINGS;

export function t(key: TranslationKey, lang: LanguageCode = 'ar'): string {
  return UI_STRINGS[key][lang];
}

export function readLanguagePreference(): LanguageCode {
  if (typeof window === 'undefined') return 'ar';
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (raw === 'ar' || raw === 'en') {
      return raw;
    }
  } catch {
    // Ignore storage access failures in restricted contexts
  }
  return 'ar';
}

export function saveLanguagePreference(lang: LanguageCode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch {
    // Ignore storage access failures
  }
}

export function applyLanguageDocumentAttribute(lang: LanguageCode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('lang', lang);
  document.documentElement.setAttribute('data-lang', lang);
}
