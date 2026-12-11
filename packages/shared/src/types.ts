export type ConnectionMode = "global" | "rule" | "direct";
export type SubscriptionState = "active" | "expired" | "exhausted" | "paused";
export type RuntimeStatus = "idle" | "connecting" | "connected" | "disconnecting" | "error";
export type PlatformTarget = "macos" | "windows" | "android" | "ios";
export type ReleaseChannel = "stable" | "beta";
export type ReleaseStatus = "draft" | "published" | "archived";
export type ReleaseArtifactType = "dmg" | "app" | "exe" | "setup.exe" | "zip" | "apk" | "ipa" | "external";
export type UpdateDeliveryMode = "desktop_installer_download" | "desktop_full_replace" | "apk_download" | "external_download" | "none";
export type RuntimeComponentArchitecture = "x64" | "arm64";
export type RuntimeComponentKind = "xray" | "geoip" | "geosite";
export type RuntimeComponentSource = "uploaded" | "github_remote" | "custom_remote";
export type RuntimeComponentClientDeliveryStatus =
  | "ready"
  | "disabled"
  | "pending_validation"
  | "unreachable"
  | "save_failed"
  | "missing_hash"
  | "metadata_mismatch"
  | "missing_file"
  | "invalid_url";
export type RuntimeComponentValidationStatus =
  | "ready"
  | "disabled"
  | "pending_validation"
  | "invalid_url"
  | "unreachable"
  | "save_failed"
  | "missing_file"
  | "metadata_mismatch";
export type RuntimeDownloadFailureReason =
  | "download_failed"
  | "http_error"
  | "hash_mismatch"
  | "archive_entry_missing"
  | "filesystem_write_failed"
  | "permission_denied"
  | "unknown";
export type UserRole = "user" | "admin";
export type UserStatus = "active" | "disabled";
export type PlanScope = "personal" | "team";
export type TeamStatus = "active" | "disabled";
export type TeamMemberRole = "owner" | "member";
export type AnnouncementLevel = "info" | "warning" | "success";
export type AnnouncementDisplayMode = "passive" | "modal_confirm" | "modal_countdown";
export type SubscriptionSourceAction = "created" | "renewed" | "plan_changed" | "adjusted";
export type NodeProbeStatus = "unknown" | "healthy" | "degraded" | "offline";
export type SubscriptionOwnerType = "user" | "team";
export type MeteringStatus = "ok" | "degraded";
export type SessionLeaseStatus = "active" | "expired" | "revoked" | "evicted";
export type SessionEvictedReason = "concurrency_limit";
export type SupportTicketStatus = "open" | "waiting_admin" | "waiting_user" | "closed";
export type SupportTicketSource = "desktop";
export type SupportTicketAuthorRole = "user" | "admin" | "system";
export type SessionReasonCode =
  | "admin_paused_connection"
  | "node_access_revoked"
  | "subscription_expired"
  | "subscription_exhausted"
  | "subscription_paused"
  | "connection_taken_over"
  | "auth_invalid"
  | "session_invalid"
  | "session_expired"
  | "account_disabled"
  | "team_access_revoked"
  | "runtime_credentials_rotated";
export type ClientRuntimeEventType =
  | "session_revoked"
  | "subscription_updated"
  | "node_access_updated"
  | "announcement_updated"
  | "policy_updated"
  | "announcement_read_state_updated"
  | "ticket_updated"
  | "ticket_read_state_updated"
  | "support_unread_updated"
  | "version_updated"
  | "runtime_component_updated"
  | "release_center_updated"
  | "image_bed_updated"
  | "account_updated"
  | "sync_queue_updated"
  | "keepalive";
export type XuiPanelStatus = "online" | "offline" | "degraded";
export type ClientRoutingRuleAction = "proxy" | "direct";
export type ClientRoutingRuleMatchType = "domain" | "keyword";

export interface ClientRoutingRuleDto {
  id: string;
  userId: string;
  name: string | null;
  value: string;
  matchType: ClientRoutingRuleMatchType;
  action: ClientRoutingRuleAction;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateClientRoutingRuleInputDto {
  name?: string | null;
  value: string;
  action: ClientRoutingRuleAction;
  enabled?: boolean;
}

export interface UpdateClientRoutingRuleInputDto {
  name?: string | null;
  value?: string;
  action?: ClientRoutingRuleAction;
  enabled?: boolean;
}

export interface ClientRoutingRuleTestResultDto {
  input: string;
  normalizedValue: string;
  matchType: ClientRoutingRuleMatchType;
  action: ClientRoutingRuleAction;
  matchedRule: ClientRoutingRuleDto | null;
  message: string;
  reconnectRequired: boolean;
  testHost?: string;
  elapsedMs?: number | null;
}

export interface UserProfileDto {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  lastSeenAt: string;
}

export interface UpdateCurrentAdminSecurityInputDto {
  currentPassword: string;
  email: string;
  newPassword?: string;
}

export interface SubscriptionStatusDto {
  id?: string;
  ownerType: SubscriptionOwnerType;
  planId: string;
  planName: string;
  totalTrafficGb: number;
  usedTrafficGb: number;
  remainingTrafficGb: number;
  expireAt: string;
  state: SubscriptionState;
  renewable: boolean;
  lastSyncedAt: string;
  teamId?: string | null;
  teamName?: string | null;
  memberUsedTrafficGb?: number | null;
  /** 每月流量重置日（1–31）；为空表示总流量不按月重置。旧版后台不返回。 */
  trafficResetDay?: number | null;
  /** 下次自动重置已用流量的时间。 */
  nextTrafficResetAt?: string | null;
  meteringStatus: MeteringStatus;
  meteringMessage?: string | null;
  stateReasonCode?: SessionReasonCode | null;
  stateReasonMessage?: string | null;
}

export interface NodeSummaryDto {
  /** Public TCP endpoint for probes executed on the client device. */
  serverHost?: string;
  serverPort?: number;
  id: string;
  name: string;
  countryCode: string | null;
  region: string;
  provider: string;
  tags: string[];
  isActive?: boolean;
  recommended: boolean;
  latencyMs: number;
  protocol: "vless";
  security: "reality";
}

export interface ClientNodeProbeResultDto {
  nodeId: string;
  status: "healthy" | "offline";
  latencyMs: number | null;
  checkedAt: string;
  error: string | null;
}

export interface StrategyGroupDto {
  id: string;
  name: string;
  description: string;
  defaultNodeId: string;
}

export interface PolicyBundleDto {
  defaultMode: ConnectionMode;
  modes: ConnectionMode[];
  features: {
    blockAds: boolean;
    chinaDirect: boolean;
    aiServicesProxy: boolean;
  };
  customRoutingRules: ClientRoutingRuleDto[];
}

export interface AnnouncementDto {
  id: string;
  title: string;
  body: string;
  level: AnnouncementLevel;
  publishedAt: string;
  displayMode: AnnouncementDisplayMode;
  countdownSeconds: number;
  passiveSeenAt: string | null;
  acknowledgedAt: string | null;
  isUnread: boolean;
}

export interface ClientVersionDto {
  currentVersion: string;
  minimumVersion: string;
  forceUpgrade: boolean;
  changelog: string[];
  downloadUrl?: string | null;
}

export interface AdminReleaseArtifactDto {
  updaterSignature?: string | null;
  sourceUrl?: string | null;
  id: string;
  releaseId: string;
  source: "uploaded" | "external";
  type: ReleaseArtifactType;
  deliveryMode: UpdateDeliveryMode;
  downloadUrl: string;
  originDownloadUrl?: string | null;
  /** 安装包的 GitHub 加速镜像与直连地址（仅在更新检查里下发），客户端测速后选用，服务器地址兜底。 */
  mirrorDownloadUrls?: string[];
  finalUrlPreview?: string | null;
  defaultMirrorPrefix: string | null;
  allowClientMirror: boolean;
  fileName: string | null;
  fileSizeBytes: string | null;
  fileHash: string | null;
  /** Build number read from the CI file name (ChordV_1.1.10_build42.dmg); null when absent. */
  buildNumber?: number | null;
  isPrimary: boolean;
  isFullPackage: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminReleaseRecordDto {
  id: string;
  platform: PlatformTarget;
  channel: ReleaseChannel;
  version: string;
  displayTitle: string;
  changelog: string[];
  minimumVersion: string;
  forceUpgrade: boolean;
  status: ReleaseStatus;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  artifacts: AdminReleaseArtifactDto[];
}


export interface AdminDownloadMirrorConfigDto {
  defaultMirrorPrefix: string | null;
  allowClientMirror: boolean;
  /** Whether the backend routes its OWN update downloads through the mirror. */
  useMirrorForSystemUpdate: boolean;
  updatedAt: string | null;
}

export interface UpdateAdminDownloadMirrorConfigInputDto {
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  useMirrorForSystemUpdate?: boolean;
}

export interface AdminRuntimeComponentRecordDto {
  id: string;
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  kind: RuntimeComponentKind;
  source: RuntimeComponentSource;
  originUrl: string;
  defaultMirrorPrefix: string | null;
  allowClientMirror: boolean;
  fileName: string;
  archiveEntryName: string | null;
  expectedHash: string | null;
  fileSizeBytes?: string | null;
  fileHash?: string | null;
  enabled: boolean;
  clientDeliverable?: boolean;
  clientDeliveryStatus?: RuntimeComponentClientDeliveryStatus;
  clientDeliveryMessage?: string;
  finalUrlPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRuntimeComponentValidationDto {
  componentId: string;
  status: RuntimeComponentValidationStatus;
  message: string;
  finalUrlPreview: string;
  httpStatus?: number | null;
  actualFileSizeBytes?: string | null;
  actualFileHash?: string | null;
}

export interface AdminRuntimeComponentFailureReportDto {
  id: string;
  componentId: string | null;
  componentLabel: string;
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  kind: RuntimeComponentKind;
  reason: RuntimeDownloadFailureReason | string;
  message: string | null;
  effectiveUrl: string | null;
  appVersion: string | null;
  userId: string | null;
  createdAt: string;
}

export interface ClientRuntimeComponentDownloadCandidateDto {
  label: "client_mirror" | "default_mirror" | "origin";
  url: string;
}

export interface ClientRuntimeComponentPlanItemDto {
  id: string;
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  kind: RuntimeComponentKind;
  fileName: string;
  fileSizeBytes?: string | null;
  archiveEntryName?: string | null;
  expectedHash?: string | null;
  /**
   * SHA-256 of the downloadable Xray archive (not of the extracted executable, which
   * is what expectedHash would be checked against). Only sent to clients that asked
   * for it with xrayArchiveSha256; only then may Xray candidates include public mirrors.
   */
  archiveSha256?: string | null;
  versionLabel?: string | null;
  updatedAt: string;
  allowClientMirror: boolean;
  originUrl: string;
  defaultMirrorPrefix?: string | null;
  resolvedUrl: string;
  candidates: ClientRuntimeComponentDownloadCandidateDto[];
}

export interface ClientRuntimeComponentsPlanDto {
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  components: ClientRuntimeComponentPlanItemDto[];
}

export interface ClientUpdateCheckDto {
  currentVersion: string;
  /** Build number of the running client; old clients omit it and keep version-only comparison. */
  currentBuild?: number | null;
  platform: PlatformTarget;
  channel: ReleaseChannel;
  artifactType?: ReleaseArtifactType | null;
  clientMirrorPrefix?: string | null;
}

/** One published client release as shown in the update center's history. */
export interface ClientReleaseHistoryItemDto {
  version: string;
  build?: number | null;
  releaseChannel: ReleaseChannel;
  title: string;
  changelog: string[];
  publishedAt: string | null;
}

export interface ClientUpdateCheckResultDto {
  hasUpdate: boolean;
  forceUpgrade: boolean;
  blockedByMinimumVersion?: boolean;
  forcedByRelease?: boolean;
  updateRequirement?: "optional" | "required_minimum" | "required_release";
  currentVersion: string;
  latestVersion: string;
  minimumVersion: string;
  platform: PlatformTarget;
  /** Channel the client subscribed to. */
  channel: ReleaseChannel;
  /** Channel of the offered release; beta builds are never required updates. */
  releaseChannel?: ReleaseChannel;
  /** Build number of the offered installer, when known. */
  latestBuild?: number | null;
  changelog: string[];
  deliveryMode: UpdateDeliveryMode;
  downloadUrl?: string | null;
  fileName?: string | null;
  fileSizeBytes?: string | null;
  fileHash?: string | null;
  recommendedArtifact?: AdminReleaseArtifactDto | null;
  publishedAt?: string | null;
}

export interface ClientBootstrapDto {
  user: UserProfileDto;
  subscription: SubscriptionStatusDto;
  policies: PolicyBundleDto;
  announcements: AnnouncementDto[];
  supportTickets: {
    totalCount: number;
    unreadCount: number;
  };
  version: ClientVersionDto;
  team?: ClientTeamSummaryDto | null;
}

export interface ConnectRequestDto {
  nodeId: string;
  mode: ConnectionMode;
  strategyGroupId?: string;
}

export interface RuntimeOutboundDto {
  protocol: "vless";
  server: string;
  port: number;
  uuid: string;
  flow: string;
  realityPublicKey: string;
  shortId: string;
  serverName: string;
  fingerprint: string;
  spiderX: string;
  mldsa65Verify?: string | null;
}

export interface GeneratedRuntimeConfigDto {
  sessionId: string;
  leaseId: string;
  leaseExpiresAt: string;
  leaseHeartbeatIntervalSeconds: number;
  leaseGraceSeconds: number;
  /**
   * How long the client keeps its connection while heartbeats fail WITHOUT an
   * answer from the control plane (no route, timeout, 5xx), and how long the
   * control plane keeps the silent lease resumable. Absent from control planes
   * that predate it; the client then falls back to leaseGraceSeconds.
   */
  leaseOfflineHoldSeconds?: number;
  node: NodeSummaryDto;
  mode: ConnectionMode;
  localHttpPort: number;
  localSocksPort: number;
  routingProfile: string;
  generatedAt: string;
  features: {
    blockAds: boolean;
    chinaDirect: boolean;
    aiServicesProxy: boolean;
  };
  customRoutingRules: ClientRoutingRuleDto[];
  outbound: RuntimeOutboundDto;
}

export interface UserSubscriptionSummaryDto {
  id: string;
  ownerType: SubscriptionOwnerType;
  planId: string;
  planName: string;
  remainingTrafficGb: number;
  expireAt: string;
  state: SubscriptionState;
  stateReasonCode?: SessionReasonCode | null;
  stateReasonMessage?: string | null;
  teamId?: string | null;
  teamName?: string | null;
}

export interface AdminUserRecordDto extends UserProfileDto {
  accountType: "personal" | "team";
  teamId: string | null;
  teamName: string | null;
  maxConcurrentSessionsOverride: number | null;
  subscriptionCount: number;
  activeSubscriptionCount: number;
  currentSubscription: UserSubscriptionSummaryDto | null;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  panelSyncSummary?: AdminPanelSyncSummaryDto | null;
  message?: string | null;
  /** 各平台最近一次上报的客户端版本，按最近活跃时间倒序；旧版后台接口不返回该字段。 */
  clientVersions?: AdminUserClientVersionDto[];
}

/** 已登录客户端在检查更新时上报的版本，每个平台保留最新一条。 */
export interface AdminUserClientVersionDto {
  platform: PlatformTarget;
  version: string;
  build: number | null;
  /** 检查更新时请求的更新通道（用户是否接收测试版更新），不代表已安装包的发布通道。 */
  channel: ReleaseChannel;
  lastSeenAt: string;
}

/**
 * 用户在线状态：
 * - connected：客户端正在使用节点（有活跃连接且近期仍在心跳）；
 * - online：客户端已打开并登录，但没有连接节点；
 * - offline：客户端未打开或已超过判定窗口没有消息。
 */
export type AdminPresenceState = "connected" | "online" | "offline";

/** 一条正在使用中的节点连接（一台设备一条）。 */
export interface AdminPresenceSessionDto {
  /** 仅用作列表键，不在界面展示。 */
  sessionId: string;
  /**
   * 连接来源：client 为 ChordV 客户端（有租约与心跳）；subscription_link 为订阅链接导入的第三方客户端
   * （小火箭、v2rayN 等），由节点 Xray 的在线统计得出，没有连接模式与客户端版本。缺省按 client。
   */
  via?: "client" | "subscription_link";
  /** 订阅链接连接的在线来源 IP 数。 */
  onlineIpCount?: number;
  connectedAt: string;
  lastHeartbeatAt: string;
  /** 建立连接时选择的模式；旧连接没有记录时为 null。 */
  connectionMode: ConnectionMode | null;
  node: {
    id: string;
    name: string;
    region: string;
    countryCode: string | null;
    provider: string;
    protocol: string;
    security: string;
  };
  subscription: {
    id: string;
    ownerType: "user" | "team";
    teamName: string | null;
    planName: string;
    state: SubscriptionState;
    usedTrafficGb: number;
    totalTrafficGb: number;
    remainingTrafficGb: number;
    expireAt: string;
  } | null;
}

export interface AdminUserPresenceDto {
  userId: string;
  displayName: string;
  email: string;
  teamId: string | null;
  teamName: string | null;
  state: AdminPresenceState;
  /** 本次连续在线的开始时间（客户端打开时间）；离线时为 null。 */
  onlineSince: string | null;
  /** 最近一次确认客户端在线的时间；在线时接近当前时间。从未记录时为 null。 */
  lastOnlineAt: string | null;
  /** 最近使用的客户端版本与平台。 */
  client: AdminUserClientVersionDto | null;
  /** 正在使用的节点连接，按连接时间先后排列；未连接时为空。 */
  sessions: AdminPresenceSessionDto[];
}

export interface AdminPresenceSnapshotDto {
  generatedAt: string;
  /** 节点连接超过这么久没有心跳就不再算“已连接”。 */
  connectedWindowSeconds: number;
  /** 客户端超过这么久没有消息就不再算“在线”。 */
  onlineWindowSeconds: number;
  counts: {
    /** 在线总人数（含已连接）。 */
    online: number;
    connected: number;
    /** 在线但未连接节点。 */
    idle: number;
  };
  /** 已连接在前，其次在线，最后离线（按最近在线时间倒序）；从未有在线记录的用户不在列表中。 */
  users: AdminUserPresenceDto[];
}

export interface AdminPlanRecordDto {
  id: string;
  name: string;
  scope: PlanScope;
  totalTrafficGb: number;
  renewable: boolean;
  maxConcurrentSessions: number;
  isActive: boolean;
  subscriptionCount: number;
  createdAt: string;
  updatedAt: string;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message?: string | null;
}

export interface AdminSubscriptionRecordDto {
  id: string;
  ownerType: SubscriptionOwnerType;
  userId: string | null;
  userEmail: string | null;
  userDisplayName: string | null;
  teamId: string | null;
  teamName: string | null;
  planId: string;
  planName: string;
  totalTrafficGb: number;
  usedTrafficGb: number;
  remainingTrafficGb: number;
  expireAt: string;
  state: SubscriptionState;
  renewable: boolean;
  sourceAction: SubscriptionSourceAction;
  lastSyncedAt: string;
  /** 每月流量重置日（1–31，北京时间 0 点）；为空表示不自动重置。 */
  trafficResetDay?: number | null;
  /** 下次自动重置的时间；不自动重置时为空。 */
  nextTrafficResetAt?: string | null;
  /** 最近一次按重置日自动重置的时间。 */
  lastTrafficAutoResetAt?: string | null;
  nodeCount: number;
  hasNodeAccess: boolean;
  stateReasonCode?: SessionReasonCode | null;
  stateReasonMessage?: string | null;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  panelSyncSummary?: AdminPanelSyncSummaryDto | null;
  message?: string | null;
}

export interface SubscriptionNodeAccessDto {
  subscriptionId: string;
  nodeIds: string[];
  nodes: NodeSummaryDto[];
  revokedSessionCount?: number;
  reasonCode?: SessionReasonCode | null;
  reasonMessage?: string | null;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message?: string | null;
}

export interface UpdateSubscriptionNodeAccessInputDto {
  nodeIds: string[];
}

export interface AdminNodeRecordDto extends NodeSummaryDto {
  /** Client-reported TCP observations in the last 15 minutes, one per account. */
  clientProbeSummary?: { samples: number; healthy: number; averageLatencyMs: number | null; checkedAt: string } | null;
  statsLastSyncedAt: string | null;
  controlMode?: NodeControlMode;
  controlStatus?: string;
  // Agent-native onboarding state: null on legacy nodes.
  registrationStatus?: "pending_register" | "agent_ready" | null;
  agentLastSeenAt?: string | null;
  agentConfigRevision?: string;
  agent?: AdminNodeAgentDto | null;
  serverName: string;
  serverHost: string;
  serverPort: number;
  shortId: string;
  spiderX: string;
  // Reality parameters as deployed by ENSURE_INBOUND; empty strings while the
  // node is still a placeholder. Optional for legacy fixtures — the API always
  // sets them.
  realityPublicKey?: string;
  flow?: string;
  fingerprint?: string;
  // The revision whose inbound report was last written back into the node;
  // "0" until the first deployment completes. The admin deploy flow polls
  // until this reaches the queued command's targetRevision.
  inboundAppliedRevision?: string;
  mldsa65Verify?: string | null;
  probeStatus: NodeProbeStatus;
  probeLatencyMs: number | null;
  probeCheckedAt: string | null;
  probeError: string | null;
  /**
   * Reachability from mainland China, measured by the domestic probe (a
   * server inside China doing a plain TCP handshake to serverHost:serverPort).
   * "unknown" also covers results older than the staleness window. A reachable
   * port does not prove the Reality handshake works; it only shows the IP and
   * port are not blocked. Optional for legacy fixtures; the API always sets it.
   */
  domesticStatus?: DomesticReachabilityStatus;
  domesticLatencyMs?: number | null;
  domesticCheckedAt?: string | null;
  /** Consecutive failed rounds; "blocked" needs DOMESTIC_BLOCK_STREAK of them. */
  domesticFailStreak?: number;
  domesticError?: string | null;
  message?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type DomesticReachabilityStatus = "unknown" | "reachable" | "blocked";

export interface AdminDomesticProbeStateDto {
  configured: boolean;
  tokenPrefix: string | null;
  tokenCreatedAt: string | null;
  lastReportAt: string | null;
  /** True when the last round was discarded because the probe itself looked unhealthy. */
  lastRoundIgnored: boolean;
  lastRoundReason: string | null;
}

export interface AdminDomesticProbeTokenDto extends AdminDomesticProbeStateDto {
  /** Shown once; only its hash is stored. */
  token: string;
}

export type AdminLeaseRevocationJobStatus = "pending" | "running" | "failed" | "completed";

export interface AdminLeaseRevocationJobDto {
  id: string;
  reason: string;
  status: AdminLeaseRevocationJobStatus;
  subscriptionId: string | null;
  userId: string | null;
  nodeId: string | null;
  nodeName: string | null;
  attempts: number;
  nextRunAt: string;
  lockedAt: string | null;
  lastError: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// Agent 命令队列：direct 轨的供给/禁用/删除命令（面板同步队列的替代）。
// subscriptionId/userId 由命令 payload 的 bindingId 反查绑定得到，可能为空
// （例如入站部署命令 ENSURE_INBOUND 不属于任何绑定）。
export interface AdminNodeCommandJobDto {
  id: string;
  nodeId: string;
  nodeName: string | null;
  commandType: NodeAgentCommandType;
  status: NodeAgentJobStatus;
  attempts: number;
  targetRevision: string;
  subscriptionId: string | null;
  userId: string | null;
  lastError: string | null;
  nextRunAt: string;
  completedAt: string | null;
  createdAt: string;
  // Retry-exhausted (cancelled) commands only. retryable: the server can
  // re-order a FRESH command from the binding's current state (never the stale
  // row); dismissible: the operator may mark the failure as handled.
  retryable: boolean;
  dismissible: boolean;
}

// Per-target aggregates of outstanding agent commands, computed server-side
// (not from the paginated detail list) so a node/subscription is never shown
// as synced because its commands fell off the first page.
export interface AdminNodeCommandSummaryDto {
  pending: number;
  running: number;
  failed: number;
  total: number;
  lastError: string | null;
}

export interface AdminNodeCommandSummaryEntryDto extends AdminNodeCommandSummaryDto {
  key: string;
}

export interface AdminNodeCommandSummariesDto {
  nodes: AdminNodeCommandSummaryEntryDto[];
  subscriptions: AdminNodeCommandSummaryEntryDto[];
  users: AdminNodeCommandSummaryEntryDto[];
  teams: AdminNodeCommandSummaryEntryDto[];
}

// Detail list is paginated; summaries are exact. Consumers decide a target is
// synced from the summaries, never from the page.
export interface AdminNodeCommandQueueDto {
  jobs: AdminNodeCommandJobDto[];
  summaries: AdminNodeCommandSummariesDto;
}

export interface AdminAnnouncementRecordDto {
  id: string;
  title: string;
  body: string;
  level: AnnouncementLevel;
  publishedAt: string;
  isActive: boolean;
  displayMode: AnnouncementDisplayMode;
  countdownSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export type AdminPolicyRecordDto = PolicyBundleDto;

export interface ClientTeamSummaryDto {
  id: string;
  name: string;
  status: TeamStatus;
  role: TeamMemberRole;
}

export interface AdminTeamSubscriptionSummaryDto {
  id: string;
  planId: string;
  planName: string;
  totalTrafficGb: number;
  usedTrafficGb: number;
  remainingTrafficGb: number;
  expireAt: string;
  state: SubscriptionState;
  stateReasonCode?: SessionReasonCode | null;
  stateReasonMessage?: string | null;
}

export interface AdminTeamMemberRecordDto {
  id: string;
  teamId: string;
  userId: string;
  email: string;
  displayName: string;
  role: TeamMemberRole;
  usedTrafficGb: number;
  createdAt: string;
}

export interface AdminTeamUsageRecordDto {
  id: string;
  teamId: string;
  userId: string;
  userDisplayName: string;
  userEmail: string;
  subscriptionId: string;
  usedTrafficGb: number;
  recordedAt: string;
  recordCount?: number;
  nodeId?: string | null;
  nodeName?: string | null;
  nodeRegion?: string | null;
  memberTotalUsedTrafficGb?: number;
  nodeBreakdown?: AdminTeamUsageNodeSummaryDto[];
}

export interface AdminTeamUsageNodeSummaryDto {
  nodeId: string;
  nodeName: string;
  nodeRegion: string;
  usedTrafficGb: number;
  recordCount: number;
  lastRecordedAt: string;
}

export interface AdminTeamRecordDto {
  id: string;
  name: string;
  ownerUserId: string;
  ownerDisplayName: string;
  ownerEmail: string;
  status: TeamStatus;
  memberCount: number;
  currentSubscription: AdminTeamSubscriptionSummaryDto | null;
  members: AdminTeamMemberRecordDto[];
  usage: AdminTeamUsageRecordDto[];
  createdAt: string;
  updatedAt: string;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  panelSyncSummary?: AdminPanelSyncSummaryDto | null;
  message?: string | null;
}

export interface AdminPanelSyncSummaryDto {
  pending: number;
  running: number;
  failed: number;
  total: number;
  lastError: string | null;
}

export interface DeleteTeamMemberResultDto {
  ok: true;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message?: string | null;
}

export interface DashboardSnapshotDto {
  users: number;
  teams: number;
  activeSubscriptions: number;
  activeNodes: number;
  announcements: number;
  activePlans: number;
  openTickets: number;
  waitingAdminTickets: number;
  closedTickets: number;
  /** 已启用新工单系统（Achord Connect）：自建工单转为只读存档，“待回复”不再是待处理事项。 */
  legacyTicketsReadOnly?: boolean;
}

export interface AdminSnapshotDto {
  dashboard: DashboardSnapshotDto;
  users: AdminUserRecordDto[];
  plans: AdminPlanRecordDto[];
  subscriptions: AdminSubscriptionRecordDto[];
  teams: AdminTeamRecordDto[];
  nodes: AdminNodeRecordDto[];
  leaseRevocationJobs: AdminLeaseRevocationJobDto[];
  nodeCommandQueue: AdminNodeCommandQueueDto;
  announcements: AdminAnnouncementRecordDto[];
  policy: AdminPolicyRecordDto;
  releases: AdminReleaseRecordDto[];
}

export interface AdminImageBedConfigDto {
  baseUrl: string;
  uploadFolder: string | null;
  uploadChannel: string | null;
  channelName: string | null;
  hasToken: boolean;
  tokenPreview: string | null;
  tokenSource: "database" | "environment" | "none";
  updatedAt: string | null;
}

export interface AdminUploadLimitsDto {
  releaseArtifactMaxBytes: number;
  runtimeComponentMaxBytes: number;
  supportTicketAttachmentMaxBytes: number;
}

export interface UpdateAdminImageBedConfigInputDto {
  baseUrl?: string;
  apiToken?: string | null;
  uploadFolder?: string | null;
  uploadChannel?: string | null;
  channelName?: string | null;
}

export interface UploadedSupportTicketAttachmentInputDto {
  body?: string | null;
}

export interface UploadedSupportTicketAttachmentReferenceInputDto {
  uploadToken: string;
  url: string;
  providerFileId?: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: string | null;
}

export interface AdminImageBedFileDto {
  name: string;
  url: string;
  mimeType: string | null;
  fileSizeBytes: string | null;
  uploadedAt: string | null;
  channel: string | null;
}

export interface AdminImageBedFileListDto {
  files: AdminImageBedFileDto[];
  directories: string[];
  totalCount: number;
  returnedCount: number;
  indexLastUpdated: string | null;
}

export interface DeleteAdminImageBedFileResultDto {
  success: boolean;
  fileId: string | null;
  deleted: string[];
  failed: string[];
}

export interface ClientPingDto {
  ok: boolean;
  serverTime: string;
}

export interface SupportTicketAttachmentDto {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: string | null;
  createdAt: string;
}

export type SupportTicketAttachmentUploadStatus = "none" | "uploaded" | "failed";

export interface ClientSupportTicketMessageDto {
  id: string;
  ticketId: string;
  authorRole: SupportTicketAuthorRole;
  authorDisplayName: string | null;
  body: string;
  attachments: SupportTicketAttachmentDto[];
  createdAt: string;
}

export interface ClientSupportTicketSummaryDto {
  id: string;
  title: string;
  status: SupportTicketStatus;
  source: SupportTicketSource;
  subscriptionId: string | null;
  teamId: string | null;
  teamName: string | null;
  lastMessageAt: string;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview: string | null;
  hasUnreadMessages: boolean;
  unreadCount: number;
  lastReadAt: string | null;
}

export interface ClientSupportTicketDetailDto extends ClientSupportTicketSummaryDto {
  messages: ClientSupportTicketMessageDto[];
  attachmentUploadStatus?: SupportTicketAttachmentUploadStatus;
  attachmentUploadError?: string | null;
}

export interface AdminSupportTicketMessageDto {
  id: string;
  ticketId: string;
  authorRole: SupportTicketAuthorRole;
  authorUserId: string | null;
  authorDisplayName: string | null;
  authorEmail: string | null;
  body: string;
  attachments: SupportTicketAttachmentDto[];
  createdAt: string;
}

export interface AdminSupportTicketSummaryDto {
  id: string;
  title: string;
  status: SupportTicketStatus;
  source: SupportTicketSource;
  ownerType: "personal" | "team";
  userId: string;
  userEmail: string;
  userDisplayName: string;
  subscriptionId: string | null;
  teamId: string | null;
  teamName: string | null;
  lastMessageAt: string;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview: string | null;
}

export interface AdminSupportTicketDetailDto extends AdminSupportTicketSummaryDto {
  messages: AdminSupportTicketMessageDto[];
  attachmentUploadStatus?: SupportTicketAttachmentUploadStatus;
  attachmentUploadError?: string | null;
}

export interface AuthSessionDto {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
  user: UserProfileDto;
}

export type AdminSecurityUpdateResultDto =
  | AuthSessionDto
  | {
      ok: true;
      sessionRefreshRequired: true;
      message: string;
    };

export interface CreateUserInputDto {
  email: string;
  password: string;
  displayName: string;
  role: UserRole;
  maxConcurrentSessionsOverride?: number | null;
}

export interface UpdateUserInputDto {
  displayName?: string;
  role?: UserRole;
  status?: UserStatus;
  password?: string;
  maxConcurrentSessionsOverride?: number | null;
}

export interface CreatePlanInputDto {
  name: string;
  scope: PlanScope;
  totalTrafficGb: number;
  renewable: boolean;
  maxConcurrentSessions?: number;
  isActive?: boolean;
}

export interface UpdatePlanInputDto {
  name?: string;
  scope?: PlanScope;
  totalTrafficGb?: number;
  renewable?: boolean;
  maxConcurrentSessions?: number;
  isActive?: boolean;
}

export interface UpdatePlanSecurityInputDto {
  maxConcurrentSessions: number;
}

export interface UpdateUserSecurityInputDto {
  maxConcurrentSessionsOverride?: number | null;
}

export interface SessionHeartbeatInputDto {
  sessionId: string;
}

export interface CreateClientSupportTicketInputDto {
  title: string;
  body: string;
}

export interface ReplyClientSupportTicketInputDto {
  body?: string;
  attachment?: UploadedSupportTicketAttachmentReferenceInputDto | null;
}

export interface MarkClientAnnouncementsReadInputDto {
  announcementIds: string[];
  action: "seen" | "ack";
}

export interface SessionLeaseStatusDto {
  sessionId: string;
  status: SessionLeaseStatus;
  leaseExpiresAt: string;
  evictedReason?: SessionEvictedReason | null;
  reasonCode?: SessionReasonCode | null;
  reasonMessage?: string | null;
  detailReason?: string | null;
}

export interface ClientRuntimeEventDto {
  type: ClientRuntimeEventType;
  occurredAt: string;
  sessionId?: string | null;
  subscriptionId?: string | null;
  nodeId?: string | null;
  announcementId?: string | null;
  ticketId?: string | null;
  ticketStatus?: SupportTicketStatus | null;
  platform?: PlatformTarget | null;
  channel?: ReleaseChannel | null;
  latestVersion?: string | null;
  reasonCode?: SessionReasonCode | null;
  reasonMessage?: string | null;
  subscriptionState?: SubscriptionState | null;
  state?: SubscriptionState | null;
  reconnectRecommended?: boolean | null;
  /** support_unread_updated：新工单系统（Achord Connect）里该用户全部工单的未读总数。 */
  supportUnreadCount?: number | null;
}

/**
 * 新工单系统（Achord Connect）接入约定。
 * 客户端不接触 Client Secret：由后台用 launchMode "native" 创建一次性票据，客户端在应用内独立窗口顶层打开 launchUrl。
 */
export interface ClientSupportLaunchDto {
  /** 一次性地址，60 秒内有效、只能打开一次；票据在 URL 片段里。 */
  launchUrl: string;
  expiresAt: string;
  /** 工单系统的站点来源（如 https://support.achord.cn），客户端据此判断哪些链接留在工单窗口内。 */
  supportOrigin: string;
}

/** 客户端打开工单时上报的连接状态（只是状态枚举；节点、模式、时长由后台按会话记录补齐）。 */
export type ClientSupportConnectionState = "connected" | "connecting" | "disconnecting" | "disconnected" | "error";

/** 最近错误：只含稳定的错误编号与发生时间，不含任何原始错误文本。 */
export interface ClientSupportRecentErrorDto {
  code: string;
  at: string;
}

/**
 * 打开工单时客户端附带的诊断信息（全部可选，旧版客户端不传）。后台逐项校验，某一项不合格只丢弃该项，不影响打开工单；
 * 连接详情与套餐由后台按数据库补齐，不采用客户端的值。
 */
export interface ClientSupportLaunchContextDto {
  appVersion?: string;
  os?: string;
  timezone?: string;
  locale?: string;
  updateChannel?: string;
  connectionState?: ClientSupportConnectionState;
  connectionErrorCode?: string;
  /** 当前连接的会话 ID，只用于后台查找本机的会话记录，不会转发给工单系统。 */
  sessionId?: string;
  lineStatus?: string;
  recentErrors?: ClientSupportRecentErrorDto[];
  components?: string;
}

export interface ClientSupportLaunchInputDto {
  context?: ClientSupportLaunchContextDto;
}

export interface ClientSupportStatusDto {
  /** 后台是否已配置并启用新工单系统；未启用时客户端提示“工单系统暂未开放”。 */
  enabled: boolean;
  unreadCount: number;
  supportOrigin: string | null;
}

/** 后台“工单系统接入”设置。两个密钥只写不读：接口只返回是否已设置，永不返回密钥本身。 */
export interface AdminSupportIntegrationConfigDto {
  /** 工单系统地址（HTTPS 站点来源，如 https://support.achord.cn）；未设置为 null。 */
  baseUrl: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  hasWebhookSecret: boolean;
  enabled: boolean;
  /** 需要填到 Achord Connect 连接配置里的 Webhook 地址，由本站主地址推算。 */
  webhookUrl: string;
  updatedAt: string | null;
  /** 联系人资料字段（打开工单时附带的诊断信息）最近一次被工单系统接受或拒绝的情况；旧版后台不返回。 */
  contactAttributes?: AdminSupportContactAttributesStatusDto;
}

/**
 * accepted：最近一次附带资料字段的请求被接受；rejected：工单系统尚未声明这些字段（或类型不符），
 * 这段时间内打开工单暂不附带；unknown：本次启动后还没有附带过。只记录在后台进程内存中。
 */
export interface AdminSupportContactAttributesStatusDto {
  status: "unknown" | "accepted" | "rejected";
  /** 被拒绝时工单系统返回的错误码，例如 UNDECLARED_PROFILE_ATTRIBUTE。 */
  code: string | null;
  checkedAt: string | null;
}

/**
 * 保存“工单系统接入”设置。字段省略表示保持不变；
 * 两个密钥传非空字符串表示替换，传 null 表示清除。
 */
export interface UpdateAdminSupportIntegrationConfigInputDto {
  baseUrl?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  webhookSecret?: string | null;
  enabled?: boolean;
}

export interface AdminSupportIntegrationTestItemDto {
  ok: boolean;
  message: string;
}

/** “测试连接”的结果：分别检查创建工单入口与未读查询。 */
export interface AdminSupportIntegrationTestResultDto {
  ok: boolean;
  launch: AdminSupportIntegrationTestItemDto;
  unread: AdminSupportIntegrationTestItemDto;
  /** 工单系统是否接受联系人资料字段；旧版后台不返回。 */
  attributes?: AdminSupportIntegrationTestItemDto;
}

export interface CreateSubscriptionInputDto {
  userId: string;
  planId: string;
  totalTrafficGb?: number;
  usedTrafficGb?: number;
  expireAt: string;
  state?: SubscriptionState;
  /** 每月流量重置日；不传时默认开通当天（北京时间）的日期，传 null 表示不自动重置。 */
  trafficResetDay?: number | null;
}

export interface RenewSubscriptionInputDto {
  expireAt?: string;
  resetTraffic?: boolean;
  totalTrafficGb?: number;
}

export interface ChangeSubscriptionPlanInputDto {
  planId: string;
  totalTrafficGb?: number;
  expireAt?: string;
}

export interface UpdateSubscriptionInputDto {
  totalTrafficGb?: number;
  usedTrafficGb?: number;
  expireAt?: string;
  state?: SubscriptionState;
  /** 不传表示不改；传 null 表示取消自动重置。 */
  trafficResetDay?: number | null;
}

export interface ConvertSubscriptionToTeamInputDto {
  targetTeamId: string;
}

export interface ConvertSubscriptionToTeamResultDto {
  ok: boolean;
  deletedSubscriptionId: string;
  teamId: string;
  teamName: string;
  teamSubscriptionId: string;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message: string;
}

export interface UpdateNodeInputDto {
  name?: string;
  countryCode?: string;
  region?: string;
  provider?: string;
  tags?: string[];
  isActive?: boolean;
  recommended?: boolean;
}

// New Go onboarding starts with server metadata. Optional public parameters
// preserve older clients; new clients submit them after environment readiness.
export interface CreateAgentNodeInputDto {
  name: string;
  panelInbound?: Record<string, unknown>;
  countryCode?: string;
  region?: string;
  provider?: string;
  tags?: string[];
  isActive?: boolean;
  recommended?: boolean;
}

export interface CreateAgentNodeResultDto {
  node: AdminNodeRecordDto;
  registerToken: string;
  registerTokenExpiresAt: string;
}

export interface CreateAnnouncementInputDto {
  title: string;
  body: string;
  level: AnnouncementLevel;
  publishedAt?: string;
  isActive?: boolean;
  displayMode?: AnnouncementDisplayMode;
  countdownSeconds?: number;
}

export interface UpdateAnnouncementInputDto {
  title?: string;
  body?: string;
  level?: AnnouncementLevel;
  publishedAt?: string;
  isActive?: boolean;
  displayMode?: AnnouncementDisplayMode;
  countdownSeconds?: number;
}

export interface StrategyGroupInputDto {
  id?: string;
  name: string;
  description: string;
  defaultNodeId: string;
}

export interface CreateTeamInputDto {
  name: string;
  ownerUserId: string;
  status?: TeamStatus;
}

export interface UpdateTeamInputDto {
  name?: string;
  ownerUserId?: string;
  status?: TeamStatus;
}

export interface CreateTeamMemberInputDto {
  userId: string;
  role?: TeamMemberRole;
}

export interface UpdateTeamMemberInputDto {
  role?: TeamMemberRole;
}

export interface KickTeamMemberInputDto {
  disableAccount?: boolean;
}

export interface KickTeamMemberResultDto {
  ok: boolean;
  action: "disconnect_session";
  disconnectedSessionCount: number;
  accountDisabled: boolean;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message: string;
  reasonCode: SessionReasonCode;
  reasonMessage: string;
  team: AdminTeamRecordDto;
  user: AdminUserRecordDto | null;
}

export interface DisconnectUserResultDto {
  ok: boolean;
  action: "disconnect_session";
  disconnectedSessionCount: number;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message: string;
  reasonCode: SessionReasonCode;
  reasonMessage: string;
  user: AdminUserRecordDto;
}

/** 后台可删除的实体。 */
export type AdminDeletableEntityKind = "user" | "plan" | "subscription" | "team";

/** 删除时会一起删掉（或受影响）的一类数据。 */
export interface AdminDeleteRelatedItemDto {
  key: string;
  label: string;
  count: number;
  /** 最多几条示例名称，方便确认删的是谁。 */
  samples: string[];
}

export interface AdminDeletePreviewDto {
  kind: AdminDeletableEntityKind;
  id: string;
  name: string;
  related: AdminDeleteRelatedItemDto[];
  /** 有关联数据时必须带 force 才能删。 */
  requiresForce: boolean;
  /** 不为空表示无论是否强制都不能删（例如删自己）。 */
  blockedReason: string | null;
}

export interface AdminDeleteResultDto {
  ok: true;
  kind: AdminDeletableEntityKind;
  id: string;
  message: string;
  /** 已下发给节点的“删除账号”命令数。 */
  queuedNodeRemovalCount: number;
  /** 节点没有可用 Agent 或不在直控模式、无法自动删除的账号数，需要自行检查。 */
  skippedNodeRemovalCount: number;
  /** 无法自动删除的节点账号明细：在哪个节点、节点上的账号标识，供手工清理。 */
  manualCleanup: AdminDeleteManualCleanupDto[];
}

export interface AdminDeleteManualCleanupDto {
  nodeId: string;
  nodeName: string;
  /** 节点（Xray）上的账号 email 标识；账号 UUID 是凭据，不返回。 */
  panelClientEmail: string;
}

export interface ResetSubscriptionTrafficInputDto {
  userId?: string | null;
}

export interface ResetSubscriptionTrafficResultDto {
  ok: boolean;
  subscriptionId: string;
  userId: string | null;
  clearedBindingCount: number;
  panelSyncStatus?: "synced" | "pending";
  panelSyncMessage?: string | null;
  message: string;
  subscription: AdminSubscriptionRecordDto;
  user: AdminUserRecordDto | null;
}

export type ResetUserTrafficResultDto = ResetSubscriptionTrafficResultDto;

export interface CreateTeamSubscriptionInputDto {
  planId: string;
  expireAt: string;
  totalTrafficGb?: number;
  usedTrafficGb?: number;
  /** 每月流量重置日；不传时默认开通当天（北京时间）的日期，传 null 表示不自动重置。 */
  trafficResetDay?: number | null;
}

export interface CreateReleaseInputDto {
  platform: PlatformTarget;
  channel: ReleaseChannel;
  version: string;
  displayTitle?: string;
  changelog?: string[];
  minimumVersion?: string;
  forceUpgrade?: boolean;
  status?: ReleaseStatus;
  publishedAt?: string | null;
  initialArtifact?: CreateReleaseArtifactInputDto | null;
}

export interface UpdateReleaseInputDto {
  channel?: ReleaseChannel;
  displayTitle?: string;
  changelog?: string[];
  minimumVersion?: string;
  forceUpgrade?: boolean;
  status?: Extract<ReleaseStatus, "draft" | "published">;
  publishedAt?: string | null;
}

export interface CreateReleaseArtifactInputDto {
  updaterSignature?: string | null;
  source?: "external";
  type: ReleaseArtifactType;
  deliveryMode?: UpdateDeliveryMode;
  downloadUrl: string;
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  fileName?: string | null;
  fileSizeBytes?: string | null;
  fileHash?: string | null;
  isPrimary?: boolean;
}

type CreateRuntimeComponentInputBase = {
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  kind: RuntimeComponentKind;
  originUrl: string;
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  fileName: string;
  archiveEntryName?: string | null;
  expectedHash?: string | null;
  enabled?: boolean;
};

export type CreateRuntimeComponentInputDto =
  | (CreateRuntimeComponentInputBase & { source?: "github_remote" })
  | (CreateRuntimeComponentInputBase & { source: "custom_remote" });

export interface UploadRuntimeComponentInputDto {
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  kind: RuntimeComponentKind;
  fileName?: string | null;
  expectedHash?: string | null;
  enabled?: boolean;
}

export interface UpdateRuntimeComponentInputDto {
  source?: RuntimeComponentSource;
  originUrl?: string;
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  fileName?: string;
  archiveEntryName?: string | null;
  expectedHash?: string | null;
  enabled?: boolean;
}

export interface ClientRuntimeComponentsPlanInputDto {
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  clientMirrorPrefix?: string | null;
  /** The client verifies the Xray archive against archiveSha256 before extracting it. */
  xrayArchiveSha256?: boolean;
}

export interface ClientRuntimeComponentFailureReportInputDto {
  componentId?: string | null;
  platform: PlatformTarget;
  architecture: RuntimeComponentArchitecture;
  kind: RuntimeComponentKind;
  reason: RuntimeDownloadFailureReason | string;
  message?: string | null;
  effectiveUrl?: string | null;
  appVersion?: string | null;
}

export interface UpdateReleaseArtifactInputDto {
  updaterSignature?: string | null;
  source?: "uploaded" | "external";
  type?: ReleaseArtifactType;
  deliveryMode?: UpdateDeliveryMode;
  downloadUrl?: string;
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  fileName?: string | null;
  isPrimary?: boolean;
  fileSizeBytes?: string | null;
  fileHash?: string | null;
}

export interface UploadReleaseArtifactInputDto {
  updaterSignature?: string | null;
  source?: "uploaded";
  type: ReleaseArtifactType;
  deliveryMode?: UpdateDeliveryMode;
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  fileName?: string | null;
  isPrimary?: boolean;
}

export interface UpdatePolicyInputDto {
  defaultMode?: ConnectionMode;
  modes?: ConnectionMode[];
  blockAds?: boolean;
  chinaDirect?: boolean;
  aiServicesProxy?: boolean;
}

export type NodeControlMode = "xui_primary" | "shadow_direct" | "direct_primary" | "rollback_pending";
export type PanelClientSource = "xui" | "direct";
export type NodeAgentCommandType =
  | "ENSURE_USER"
  | "ENABLE_USER"
  | "DISABLE_USER"
  | "REMOVE_USER"
  | "RECONCILE_USERS"
  | "REFRESH_QUOTA"
  | "ENSURE_INBOUND";
export type NodeAgentJobStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface AgentHeartbeatInputDto {
  bootId: string;
  version: string;
  configRevision: string;
  queueDepth: number;
  xrayStatus: "unknown" | "healthy" | "degraded" | "offline" | "awaiting_inbound";
}

export interface AgentUsageSampleDto {
  bindingId: string;
  counterGeneration: string;
  uplinkBytes: string;
  downlinkBytes: string;
  uplinkDeltaBytes: string;
  downlinkDeltaBytes: string;
}

export interface AgentUsageBatchInputDto {
  bootId: string;
  sequence: string;
  sampledAt: string;
  samples: AgentUsageSampleDto[];
}

export interface AgentUsageBatchAckDto {
  accepted: boolean;
  duplicate: boolean;
  ackThrough: string;
}

export interface AgentDesiredUserDto {
  bindingId: string;
  revision: string;
  email: string;
  uuid: string;
  flow: "xtls-rprx-vision" | "";
  enabled: boolean;
  quotaRemainingBytes: string;
  offlineAllowanceBytes: string;
  /**
   * When the subscription behind the binding runs out (ISO 8601). An agent
   * enforces it only while it cannot reach the control plane; agents that
   * predate the field ignore it.
   */
  expiresAt?: string;
}

export interface AgentConfigDto {
  nodeId: string;
  controlMode: NodeControlMode;
  revision: string;
  users: AgentDesiredUserDto[];
}

export interface AgentCommandDto {
  commandId: string;
  type: NodeAgentCommandType;
  targetRevision: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface AgentCommandResultInputDto {
  status: "completed" | "failed";
  result?: Record<string, unknown>;
  error?: string;
}

export interface AdminNodeAgentDto {
  id: string;
  agentId: string;
  nodeId: string;
  tokenPrefix: string;
  version: string | null;
  status: string;
  xrayStatus: string;
  bootId: string | null;
  configRevision: string;
  lastSequence: string;
  lastAckSequence: string;
  queueDepth: number;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface AdminCreateNodeAgentCredentialResultDto extends AdminNodeAgentDto {
  token: string;
}

export type SystemUpdateOperationKind = "update" | "rollback" | "restart";

export type SystemUpdateOperationStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "rolled_back";

// Ordered lifecycle phases surfaced while an operation is running. The app writes
// checking..draining to the DB while it is alive; after it exits, the supervisor
// owns snapshotting..stabilizing and publishes them via the state-dir phase file,
// which the freshly-launched process serves on the status poll. Phases may be
// skipped (e.g. an update without migrations never shows snapshotting/migrating).
// rollback-health-gating/rollback-stabilizing mark an AUTOMATIC rollback landing
// (the failed target being replaced by last-good) under the SAME operation, so the
// UI can distinguish recovery from the failed update's normal progression.
export type SystemUpdateOperationPhase =
  | "checking"
  | "downloading"
  | "extracting"
  | "draining"
  | "snapshotting"
  | "migrating"
  | "health-gating"
  | "stabilizing"
  | "rollback-health-gating"
  | "rollback-stabilizing";

export interface SystemUpdateReleaseInfoDto {
  version: string;
  tag: string | null;
  publishedAt: string | null;
  changelog: string[];
  notes: string | null;
  htmlUrl: string | null;
  downloadUrl: string | null;
  fileSizeBytes: string | null;
  sha256: string | null;
}

export interface SystemUpdateCheckDto {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  cached: boolean;
  checkedAt: string;
  release: SystemUpdateReleaseInfoDto | null;
  warning: string | null;
}

export interface SystemUpdateRollbackVersionDto {
  version: string;
  installedAt: string | null;
  isCurrent: boolean;
}

export interface SystemUpdateOperationDto {
  id: string;
  operationId: string;
  kind: SystemUpdateOperationKind;
  status: SystemUpdateOperationStatus;
  // Current lifecycle phase while status is running/pending; null for terminal
  // statuses or when neither the app nor the supervisor has reported one yet.
  phase: SystemUpdateOperationPhase | null;
  // 0-100 byte progress, meaningful only while phase is "downloading" (and only
  // when the server advertised a content length); null otherwise.
  progress: number | null;
  // Supervisor-side phases already REPORTED for this operation (snapshot/migrate
  // happen while no app process is alive to be polled, so the server replays the
  // history from the supervisor's marker; the client uses it to mark those steps
  // completed). Null when no supervisor history applies.
  observedPhases: SystemUpdateOperationPhase[] | null;
  actorLabel: string | null;
  fromVersion: string | null;
  toVersion: string | null;
  failureReason: string | null;
  migrationApplied: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface SystemUpdateStartResultDto {
  operationId: string;
  accepted: boolean;
  message: string;
}

/** What a user's subscription link currently hands to a third-party client. */
export interface AdminSubscriptionLinkPreviewDto {
  /** "nodes": real nodes. "notice": a single placeholder entry whose name explains why there are none. */
  kind: "nodes" | "notice";
  notice: string | null;
  nodes: Array<{ nodeId: string; name: string }>;
}

export interface AdminSubscriptionLinkDto {
  userId: string;
  /** Null until a subscription domain is configured. */
  url: string | null;
  backupUrl: string | null;
  createdAt: string;
  rotatedAt: string | null;
  preview: AdminSubscriptionLinkPreviewDto;
}

export interface AdminSubscriptionLinkStateDto {
  link: AdminSubscriptionLinkDto | null;
  distribution: SubscriptionLinkDistributionDto;
}

export interface SubscriptionLinkSettingsDto {
  /** Origin the links are issued under, e.g. https://my.example.com. Null: not configured yet. */
  origin: string | null;
  /** A second origin serving the same links, shown alongside for when the first is unreachable. */
  backupOrigin: string | null;
  updatedAt: string | null;
}

export interface UpdateSubscriptionLinkSettingsDto {
  origin: string | null;
  backupOrigin: string | null;
}

/** Whether a user's current link is being served by the distribution layer yet. */
export interface SubscriptionLinkDistributionDto {
  /** "not_configured": distribution is off, links are issued but served nowhere. */
  state: "not_configured" | "pending" | "live";
  publishedAt: string | null;
  /**
   * Earlier links of this user that the distribution layer has not yet been
   * confirmed to have dropped. While this is above zero an old link may still
   * be answered; zero means the store accepted every delete (its edge caches
   * can lag a little behind that).
   */
  revoking: number;
}

export interface SubscriptionLinkPublicationStatusDto {
  configured: boolean;
  lastRunAt: string | null;
  /** Last pass that left nothing to do. */
  lastSuccessAt: string | null;
  lastError: string | null;
  /** Links not yet published as of the last pass. */
  pending: number;
  /** Reset or removed links not yet confirmed gone from the distribution layer. */
  revoking: number;
  /**
   * Records written to a distribution destination other than the configured
   * one. Whatever was published there is neither updated nor revoked.
   */
  elsewhere: number;
}
