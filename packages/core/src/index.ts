export {
  CrashInjectionError,
  defineAction,
  executeRegisteredAction,
  listRegisteredActions,
  resolveCrashPointFromEnv,
} from './define-action.js';
export type {
  ActionDefinition,
  ActionExecutionOptions,
  ActionExecutionResult,
  ActionTransactionContext,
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
  computeLockoutPolicy,
  hashPinOrPassword,
  sha256Hex,
  verifyPinOrPassword,
} from './security.js';
export type { LockoutDecision, LockoutTier } from './security.js';
export {
  autoPruneBackups,
  createEncryptedBackup,
  defaultBackupDirectory,
  resolveBackupPassphrase,
  restoreEncryptedBackup,
  verifyBackupFile,
} from './backup-engine.js';
export type {
  BackupRecordResult,
  BackupType,
  CreateBackupOptions,
  RestoreBackupOptions,
  RestoreBackupResult,
  VerifyBackupResult,
} from './backup-engine.js';
export { systemPingAction } from './actions/system-ping.js';
export type { SystemPingInput, SystemPingOutput } from './actions/system-ping.js';
export {
  coreAuditListAction,
  coreAuthVerifyPinAction,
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
export type {
  AuditListInput,
  AuditListOutput,
  AuditLogEntry,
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
