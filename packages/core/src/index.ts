export {
  extractConfirmedEntityId,
  prepareProposalPayloadWithStableId,
} from './proposal-utils.js';
export type { PreparedProposalPayload } from './proposal-utils.js';
export {
  CrashInjectionError,
  PHASE13_DELEGATABLE_CAPABILITIES,
  assertActionPluginEntitlement,
  assertOwnerOrDelegatedCapability,
  defineAction,
  executeRegisteredAction,
  hasDelegatedCapability,
  isActionVisibleForBranch,
  listRegisteredActions,
  registerActionPluginGuard,
  registerActionVisibilityFilter,
  resolveCrashPointFromEnv,
} from './define-action.js';
export type {
  ActionDefinition,
  ActionExecutionOptions,
  ActionExecutionResult,
  ActionPluginGuardContext,
  ActionPluginGuardFn,
  ActionTransactionContext,
  ActionVisibilityFilterFn,
  CrashPoint,
  DefinedAction,
  Phase13DelegatableCapability,
  RegisteredActionMetadata,
} from './define-action.js';
export {
  EventOutboxWorker,
  enqueueOutboxEvent,
  processPendingOutboxEvents,
  recoverStuckOutboxEvents,
  replayDeadLetterEvents,
} from './outbox-recovery.js';
export type {
  OutboxEventHandler,
  OutboxEventInput,
  OutboxRow,
  OutboxWorkerTickResult,
  ReplayDeadLetterOptions,
  ReplayDeadLetterResult,
} from './outbox-recovery.js';
export {
  assertPathWithinAllowedRoots,
  clearUserPinLockoutMirror,
  computeLockoutPolicy,
  getEffectiveUserLockoutState,
  hashPinOrPassword,
  recordFailedPinAttemptInMirror,
  sha256Hex,
  verifyDbUserPinWithLockout,
  verifyPinOrPassword,
} from './security.js';
export type { LockoutDecision, LockoutTier } from './security.js';
export {
  autoPruneBackups,
  createEncryptedBackup,
  defaultBackupDirectory,
  resolveBackupKeysDir,
  resolveBackupPassphrase,
  restoreEncryptedBackup,
  verifyBackupDeep,
  verifyBackupFile,
} from './backup-engine.js';
export type {
  BackupRecordResult,
  BackupType,
  CreateBackupOptions,
  DeepVerifyBackupResult,
  RestoreBackupOptions,
  RestoreBackupResult,
  VerifyBackupResult,
} from './backup-engine.js';
export {
  BACKUP_SCHEDULER_STATE_KEY,
  BACKUP_SCHEDULE_SETTINGS_KEY,
  DEFAULT_BACKUP_SCHEDULE,
  DailyBackupScheduler,
  getBackupSchedulerStatus,
  readBackupScheduleConfig,
  saveBackupScheduleConfig,
} from './backup-scheduler.js';
export type {
  BackupScheduleConfig,
  BackupSchedulerRuntimeStatus,
  BackupSchedulerTickResult,
  DailyBackupSchedulerOptions,
} from './backup-scheduler.js';
export { systemPingAction } from './actions/system-ping.js';
export type { SystemPingInput, SystemPingOutput } from './actions/system-ping.js';
export {
  coreAuditListAction,
  coreAuthVerifyPinAction,
  coreBackupGetScheduleAction,
  coreBackupListAction,
  coreBackupRestoreAction,
  coreBackupRunAction,
  coreBackupRunDailyAction,
  coreBackupRunMonthlyAction,
  coreBackupSaveScheduleAction,
  coreBackupVerifyAction,
  coreBranchCreateAction,
  coreBranchUpdateAction,
  coreDeviceRegisterAction,
  coreMcpTokenIssueAction,
  coreMcpTokenListAction,
  coreMcpTokenRevokeAction,
  coreModuleToggleAction,
  coreOrgSetupAction,
  coreOutboxReplayAction,
  corePrintTemplateListAction,
  corePrintTemplateSaveAction,
  coreRbacOverrideAction,
  coreSecurityGetAutoLockAction,
  coreSecuritySaveAutoLockAction,
  coreShiftControlsGetAction,
  coreShiftControlsSaveAction,
  coreTaxPolicyCreateAction,
  coreUserChangeOwnPinAction,
  coreUserCreateAction,
  coreUserUpdateAction,
  ensureAiAgentServiceAccount,
  readBranchShiftControls,
  readSecurityAutoLockConfig,
  revokeMcpTokensForSessionOrUser,
} from './actions/core-actions.js';
export { coreDocumentContextAction } from './actions/document-context.js';
export {
  corePermissionGrantAction,
  corePermissionListDelegatedAction,
  corePermissionRevokeAction,
} from './actions/delegation-actions.js';
export type {
  DelegatedPermissionEntry,
  PermissionGrantInput,
  PermissionGrantOutput,
  PermissionListDelegatedInput,
  PermissionListDelegatedOutput,
  PermissionRevokeInput,
  PermissionRevokeOutput,
} from './actions/delegation-actions.js';
export type {
  DocumentConnection,
  DocumentContextInput,
  DocumentContextOutput,
  DocumentContextTone,
  DocumentContextType,
  DocumentTimelineItem,
} from './actions/document-context.js';
export type {
  AuditListInput,
  AuditListOutput,
  AuditLogEntry,
  BackupListEntry,
  BackupListInput,
  BackupListOutput,
  BackupRestoreInput,
  BackupRunInput,
  BackupScheduleOutput,
  BackupScheduleSaveInput,
  BackupVerifyInput,
  BranchCreateInput,
  BranchCreateOutput,
  BranchShiftControlsConfig,
  ChangeOwnPinInput,
  ChangeOwnPinOutput,
  DeviceRegisterInput,
  DeviceRegisterOutput,
  McpTokenIssueInput,
  McpTokenIssueOutput,
  McpTokenRevokeInput,
  McpTokenRevokeOutput,
  McpTokenSummary,
  ModuleToggleInput,
  ModuleToggleOutput,
  OrgSetupInput,
  OrgSetupOutput,
  OutboxReplayInput,
  RbacOverrideInput,
  RbacOverrideOutput,
  ScheduledBackupInput,
  SecurityAutoLockConfig,
  TaxPolicyCreateInput,
  TaxPolicyCreateOutput,
  UserCreateInput,
  UserCreateOutput,
  VerifyPinInput,
  VerifyPinOutput,
} from './actions/core-actions.js';
export {
  authenticateMcpToken,
  createJsonRpcStreamFramer,
  createMcpHttpServer,
  handleMcpJsonRpcRequest,
  startMcpHttpBridge,
  startMcpServer,
  startMcpStdioServer,
} from './mcp-server.js';
export type {
  JsonRpcRequestObject,
  JsonRpcResponseObject,
  McpHttpBridgeOptions,
  McpServeOptions,
  McpStdioOptions,
  McpTokenAuthResult,
} from './mcp-server.js';
export { runCli } from './cli.js';
export {
  assertBranchExists,
  resolveBranchDeviceId,
  resolveBranchForWarehouse,
  resolveBranchIdFromPayload,
  resolveEffectiveBranchId,
  resolveRequestedOrDefaultBranchId,
} from './branch-resolver.js';
export {
  buildTestPrintPayload,
  encodeTextForEscPos,
  formatEscPosDocument,
  getColumnsForPaperWidth,
} from './printing/escpos-formatter.js';
export type {
  EscPosArabicCodepage,
  EscPosFormatOptions,
  EscPosPaperWidth,
  EscPosPrintableJob,
  PrintHardwareConfig,
  PrintTransportMode,
  PrinterEndpointProfile,
  TestPrintPayload,
} from './printing/escpos-formatter.js';
export {
  InMemoryPrintTransport,
  TcpThermalPrintTransport,
  WINDOWS_PRINTER_NAME_REGEX,
  WindowsSpoolerPrintTransport,
  assertValidWindowsPrinterName,
  createPrintTransportForConfig,
  resolveHardwarePrintConfig,
  resolveProfileForPrintJob,
  saveHardwarePrintConfig,
} from './printing/transports.js';
export type {
  PrintJobRow,
  PrintTransport,
  RecordedPrintDelivery,
  SpoolerCommandRunner,
  TcpThermalPrintTransportOptions,
  WindowsSpoolerPrintTransportOptions,
} from './printing/transports.js';
export {
  ThermalPrintWorker,
  recoverStuckPrintJobs,
} from './printing/print-worker.js';
export type {
  PrintWorkerTickResult,
  ResolvedPrintJobRoute,
  ThermalPrintRunResult,
  ThermalPrintWorkerOptions,
} from './printing/print-worker.js';
export {
  corePrinterGetHardwareConfigAction,
  corePrinterQueueListAction,
  corePrinterRetryFailedAction,
  corePrinterSaveHardwareConfigAction,
  corePrinterTestPrintAction,
  dispatchQueuedPrintJob,
} from './actions/print-actions.js';
export type {
  PrinterGetHardwareConfigInput,
  PrinterQueueJobEntry,
  PrinterQueueListInput,
  PrinterQueueListOutput,
  PrinterRetryFailedInput,
  PrinterRetryFailedOutput,
  PrinterSaveHardwareConfigInput,
  PrinterTestPrintInput,
  PrinterTestPrintOutput,
} from './actions/print-actions.js';
export {
  buildMultiSheetXlsxBuffer,
  executeOnboardingImport,
  generateOnboardingTemplateXlsx,
  parseOnboardingWorkbook,
  previewOnboardingImport,
} from './onboarding/excel-importer.js';
export type {
  ExecuteOnboardingOptions,
  MultiSheetSpec,
  OnboardingCategoryRow,
  OnboardingCellValue,
  OnboardingCustomerRow,
  OnboardingDataset,
  OnboardingImportResult,
  OnboardingItemRow,
  OnboardingModifierRow,
  OnboardingOpeningCashRow,
  OnboardingOpeningStockRow,
  OnboardingPreviewResult,
  OnboardingRawIngredientRow,
  OnboardingRecipeRow,
  OnboardingSectionCount,
  OnboardingSupplierRow,
  OnboardingTableRow,
} from './onboarding/excel-importer.js';
export {
  coreOnboardingImportAction,
  coreOnboardingPreviewAction,
  coreOnboardingTemplateAction,
} from './actions/onboarding-actions.js';
export type {
  OnboardingImportInput,
  OnboardingPreviewInput,
  OnboardingTemplateOutput,
} from './actions/onboarding-actions.js';
