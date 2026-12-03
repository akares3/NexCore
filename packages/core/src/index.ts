export {
  extractConfirmedEntityId,
  prepareProposalPayloadWithStableId,
} from './proposal-utils.js';
export type { PreparedProposalPayload } from './proposal-utils.js';
export {
  CrashInjectionError,
  assertActionPluginEntitlement,
  defineAction,
  executeRegisteredAction,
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
export { systemPingAction } from './actions/system-ping.js';
export type { SystemPingInput, SystemPingOutput } from './actions/system-ping.js';
export {
  coreAuditListAction,
  coreAuthVerifyPinAction,
  coreBackupListAction,
  coreBackupRestoreAction,
  coreBackupRunAction,
  coreBackupRunDailyAction,
  coreBackupRunMonthlyAction,
  coreBackupVerifyAction,
  coreBranchCreateAction,
  coreDeviceRegisterAction,
  coreMcpTokenIssueAction,
  coreMcpTokenListAction,
  coreMcpTokenRevokeAction,
  coreModuleToggleAction,
  coreOrgSetupAction,
  coreOutboxReplayAction,
  coreRbacOverrideAction,
  coreTaxPolicyCreateAction,
  coreUserCreateAction,
} from './actions/core-actions.js';
export { coreDocumentContextAction } from './actions/document-context.js';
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
  BackupVerifyInput,
  BranchCreateInput,
  BranchCreateOutput,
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
  startMcpServer,
  startMcpStdioServer,
} from './mcp-server.js';
export type {
  JsonRpcRequestObject,
  JsonRpcResponseObject,
  McpServeOptions,
  McpStdioOptions,
  McpTokenAuthResult,
} from './mcp-server.js';
export { runCli } from './cli.js';
export {
  resolveBranchDeviceId,
  resolveBranchForWarehouse,
  resolveBranchIdFromPayload,
  resolveEffectiveBranchId,
} from './branch-resolver.js';
export {
  buildTestPrintPayload,
  formatEscPosDocument,
  getColumnsForPaperWidth,
} from './printing/escpos-formatter.js';
export type {
  EscPosFormatOptions,
  EscPosPaperWidth,
  EscPosPrintableJob,
  PrintHardwareConfig,
  PrintTransportMode,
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
