import Foundation

public struct LightTickEnvelope<Data: Codable & Sendable>: Codable, Sendable {
    public let code: String
    public let message: String
    public let data: Data
    public let requestId: String
}

public enum LightTickErrorCode: String, Codable, Sendable {
    case invalidBody = "REQ_INVALID_BODY"
    case requiredField = "REQ_FIELD_REQUIRED"
    case invalidField = "REQ_FIELD_INVALID"
    case authRequired = "AUTH_REQUIRED"
    case invalidToken = "AUTH_TOKEN_INVALID"
    case sessionRevoked = "AUTH_SESSION_REVOKED"
    case appScopeForbidden = "APP_SCOPE_FORBIDDEN"
    case inactiveMember = "APP_MEMBER_INACTIVE"
    case appDisabled = "LIGHTTICK_APP_DISABLED"
    case guestSessionExpired = "LIGHTTICK_GUEST_SESSION_EXPIRED"
    case guestUpgradeInvalid = "LIGHTTICK_GUEST_UPGRADE_INVALID"
    case guestCredentialInvalid = "LIGHTTICK_GUEST_CREDENTIAL_INVALID"
    case guestExpired = "LIGHTTICK_GUEST_EXPIRED"
    case guestRevoked = "LIGHTTICK_GUEST_REVOKED"
    case guestUpgradeConflict = "LIGHTTICK_GUEST_UPGRADE_CONFLICT"
    case accountAlreadyUpgraded = "LIGHTTICK_ACCOUNT_ALREADY_UPGRADED"
    case accountDeletionReauthenticationRequired = "LIGHTTICK_ACCOUNT_DELETION_REAUTH_REQUIRED"
    case reauthenticationRequired = "LIGHTTICK_REAUTH_REQUIRED"
    case appAccessDenied = "LIGHTTICK_APP_ACCESS_DENIED"
    case resourceNotFound = "LIGHTTICK_RESOURCE_NOT_FOUND"
    case invalidStateTransition = "LIGHTTICK_STATE_TRANSITION_INVALID"
    case versionConflict = "LIGHTTICK_VERSION_CONFLICT"
    case idempotencyMismatch = "LIGHTTICK_IDEMPOTENCY_MISMATCH"
    case planningBusy = "LIGHTTICK_PLANNING_BUSY"
    case planningNotReady = "LIGHTTICK_PLANNING_NOT_READY"
    case planningStale = "LIGHTTICK_PLANNING_STALE"
    case planningContextTooLarge = "LIGHTTICK_PLANNING_CONTEXT_TOO_LARGE"
    case planConstraintFailed = "LIGHTTICK_PLAN_CONSTRAINT_FAILED"
    case aiRunFailed = "LIGHTTICK_AI_RUN_FAILED"
    case aiUnavailable = "LIGHTTICK_AI_UNAVAILABLE"
    case aiQuotaExceeded = "LIGHTTICK_AI_QUOTA_EXCEEDED"
    case runNotReady = "LIGHTTICK_RUN_NOT_READY"
    case proposalStale = "LIGHTTICK_PROPOSAL_STALE"
    case proposalNotPending = "LIGHTTICK_PROPOSAL_NOT_PENDING"
    case syncCursorInvalid = "LIGHTTICK_SYNC_CURSOR_INVALID"
    case syncBatchTooLarge = "LIGHTTICK_SYNC_BATCH_TOO_LARGE"
    case syncOperationRejected = "LIGHTTICK_SYNC_OPERATION_REJECTED"
    case timezoneInvalid = "LIGHTTICK_TIMEZONE_INVALID"
    case rateLimited = "RATE_LIMITED"
    case internalError = "INTERNAL_ERROR"
}

public struct LightTickErrorEnvelope: Codable, Sendable {
    public let code: LightTickErrorCode
    public let message: String
    public let data: LightTickErrorData
    public let requestId: String
}

public enum LightTickRuntimeEnvironment: String, Codable, Sendable {
    case local, dev, online
}

public enum LightTickAccountKind: String, Codable, Sendable {
    case guest, registered
}

public struct LightTickPublicFeatureFlags: Codable, Sendable {
    public let guestSessions: Bool
    public let accountUpgrade: Bool
    public let sync: Bool
    public let notifications: Bool
    public let aiCoach: Bool
    public let conversationalPlanning: Bool?

    enum CodingKeys: String, CodingKey {
        case sync, notifications
        case guestSessions = "guest_sessions"
        case accountUpgrade = "account_upgrade"
        case aiCoach = "ai_coach"
        case conversationalPlanning = "conversational_planning"
    }
}

public struct LightTickMinimumClientVersions: Codable, Sendable {
    public let ios: String
    public let android: String
}

public struct LightTickPublicConfigData: Codable, Sendable {
    public let appId: String
    public let enabled: Bool
    public let environment: LightTickRuntimeEnvironment
    public let configurationVersion: String
    public let minimumClientVersions: LightTickMinimumClientVersions
    public let guestSessionTtlSeconds: Int
    public let features: LightTickPublicFeatureFlags
    public let privacyPolicyUrl: URL
    public let termsOfServiceUrl: URL
    public let supportUrl: URL
    public let updatedAt: Date

    enum CodingKeys: String, CodingKey {
        case enabled, environment, features
        case appId = "app_id"
        case configurationVersion = "configuration_version"
        case minimumClientVersions = "minimum_client_versions"
        case guestSessionTtlSeconds = "guest_session_ttl_seconds"
        case privacyPolicyUrl = "privacy_policy_url"
        case termsOfServiceUrl = "terms_of_service_url"
        case supportUrl = "support_url"
        case updatedAt = "updated_at"
    }
}

public struct LightTickGuestSessionData: Codable, Sendable {
    public let accountKind: LightTickAccountKind
    public let userId: String
    public let deviceId: String
    public let accessToken: String
    public let refreshToken: String
    public let expiresIn: Int
    public let guestExpiresAt: Date
    public let upgradeToken: String

    enum CodingKeys: String, CodingKey {
        case accountKind = "account_kind"
        case userId = "user_id"
        case deviceId = "device_id"
        case accessToken = "access_token"
        case refreshToken = "refresh_token"
        case expiresIn = "expires_in"
        case guestExpiresAt = "guest_expires_at"
        case upgradeToken = "upgrade_token"
    }
}

public struct LightTickAccountSessionData: Codable, Sendable {
    public let appId: String
    public let accountKind: LightTickAccountKind
    public let userId: String
    public let membershipStatus: String
    public let sessionExpiresAt: Date
    public let guestExpiresAt: Date?
    public let syncCursor: String?

    enum CodingKeys: String, CodingKey {
        case appId = "app_id"
        case accountKind = "account_kind"
        case userId = "user_id"
        case membershipStatus = "membership_status"
        case sessionExpiresAt = "session_expires_at"
        case guestExpiresAt = "guest_expires_at"
        case syncCursor = "sync_cursor"
    }
}

public struct LightTickTransferredResourceCounts: Codable, Sendable, Equatable {
    public let goals: Int
    public let plans: Int
    public let tasks: Int
    public let reviews: Int
    public let proposals: Int
}

public struct LightTickAccountUpgradeData: Codable, Sendable {
    public let accountKind: LightTickAccountKind
    public let userId: String
    public let previousGuestUserId: String
    public let guestSessionRevoked: Bool
    public let idempotencyReplayed: Bool
    public let syncCursor: String?
    public let transferredResourceCounts: LightTickTransferredResourceCounts

    enum CodingKeys: String, CodingKey {
        case accountKind = "account_kind"
        case userId = "user_id"
        case previousGuestUserId = "previous_guest_user_id"
        case guestSessionRevoked = "guest_session_revoked"
        case idempotencyReplayed = "idempotency_replayed"
        case syncCursor = "sync_cursor"
        case transferredResourceCounts = "transferred_resource_counts"
    }
}

public struct LightTickAccountDeletionData: Codable, Sendable {
    public let appId: String
    public let membershipStatus: String
    public let sessionsRevoked: Bool
    public let productDataDeleted: Bool
    public let platformAccountRetained: Bool
    public let otherMembershipsRetained: Bool

    enum CodingKeys: String, CodingKey {
        case appId = "app_id"
        case membershipStatus = "membership_status"
        case sessionsRevoked = "sessions_revoked"
        case productDataDeleted = "product_data_deleted"
        case platformAccountRetained = "platform_account_retained"
        case otherMembershipsRetained = "other_memberships_retained"
    }
}

public struct LightTickErrorData: Codable, Sendable {
    public let retryable: Bool
    public let field: String?
    public let resourceId: String?
    public let currentVersion: Int?
    public let conflictFields: [String]?
    public let resolutionActions: [String]?
    public let retryAfterSeconds: Int?

    enum CodingKeys: String, CodingKey {
        case retryable, field
        case resourceId = "resource_id"
        case currentVersion = "current_version"
        case conflictFields = "conflict_fields"
        case resolutionActions = "resolution_actions"
        case retryAfterSeconds = "retry_after_seconds"
    }
}

public enum LightTickSyncOperationStatus: String, Codable, Sendable {
    case accepted, duplicate, conflict, rejected, retryable
}

public enum LightTickTaskVariant: String, Codable, Sendable {
    case standard, light, minimum
}

public enum LightTickCommitmentMode: String, Codable, Sendable {
    case recovery, light, standard, sprint
}

public struct LightTickTaskVariantDefinition: Codable, Sendable {
    public let title: String
    public let estimatedDurationMinutes: Int
    public let completionCriteria: String

    enum CodingKeys: String, CodingKey {
        case title
        case estimatedDurationMinutes = "estimated_duration_minutes"
        case completionCriteria = "completion_criteria"
    }
}

public struct LightTickStarterTask: Codable, Sendable {
    public let id: String
    public let lineageId: String
    public let title: String
    public let selectedVariant: LightTickTaskVariant
    public let estimatedDurationMinutes: Int
    public let variants: [String: LightTickTaskVariantDefinition]
    public let version: Int

    enum CodingKeys: String, CodingKey {
        case id, title, variants, version
        case lineageId = "lineage_id"
        case selectedVariant = "selected_variant"
        case estimatedDurationMinutes = "estimated_duration_minutes"
    }
}

public struct LightTickStarterCandidate: Codable, Sendable {
    public let candidateId: String
    public let title: String
    public let assumption: String
    public let variants: [String: LightTickTaskVariantDefinition]

    enum CodingKeys: String, CodingKey {
        case title, assumption, variants
        case candidateId = "candidate_id"
    }
}

public struct LightTickTaskStepData: Codable, Sendable, Equatable {
    public let id: String
    public let title: String
    public let completed: Bool
    public let position: Int
}

public struct LightTickTaskData: Codable, Sendable {
    public let id: String
    public let lineageId: String?
    public let planId: String
    public let title: String
    public let completionCriteria: String?
    public let selectedVariant: LightTickTaskVariant?
    public let variants: [String: LightTickTaskVariantDefinition]?
    public let status: String
    public let scheduledDate: String
    public let estimatedDurationMinutes: Int
    public let actualDurationMinutes: Int?
    public let priority: Int
    public let steps: [LightTickTaskStepData]
    public let note: String?
    public let version: Int

    enum CodingKeys: String, CodingKey {
        case id, title, variants, status, priority, steps, note, version
        case lineageId = "lineage_id"
        case planId = "plan_id"
        case completionCriteria = "completion_criteria"
        case selectedVariant = "selected_variant"
        case scheduledDate = "scheduled_date"
        case estimatedDurationMinutes = "estimated_duration_minutes"
        case actualDurationMinutes = "actual_duration_minutes"
    }
}

public struct LightTickTodayData: Codable, Sendable {
    public let businessDate: String
    public let timezone: String
    public let primaryTask: LightTickTaskData?
    public let tasks: [LightTickTaskData]
    public let completedTasks: [LightTickTaskData]
    public let remainingEstimatedMinutes: Int
    public let planBAvailable: Bool
    public let snapshotVersion: Int

    enum CodingKeys: String, CodingKey {
        case timezone, tasks
        case businessDate = "business_date"
        case primaryTask = "primary_task"
        case completedTasks = "completed_tasks"
        case remainingEstimatedMinutes = "remaining_estimated_minutes"
        case planBAvailable = "plan_b_available"
        case snapshotVersion = "snapshot_version"
    }
}

public struct LightTickStarterData: Codable, Sendable {
    public let source: String
    public let wish: String
    public let assumption: String
    public let recommended: LightTickStarterTask
    public let alternatives: [LightTickStarterCandidate]
}

public struct LightTickSyncOperationResult: Codable, Sendable {
    public let operationId: String
    public let status: LightTickSyncOperationStatus
    public let entityType: String?
    public let entityId: String?
    public let version: Int?
    public let conflictFields: [String]?
    public let resolutionActions: [String]?
    public let errorCode: LightTickErrorCode?

    enum CodingKeys: String, CodingKey {
        case status, version
        case operationId = "operation_id"
        case entityType = "entity_type"
        case entityId = "entity_id"
        case conflictFields = "conflict_fields"
        case resolutionActions = "resolution_actions"
        case errorCode = "error_code"
    }
}

public struct LightTickSyncPushData: Codable, Sendable {
    public let results: [LightTickSyncOperationResult]
    public let serverTime: Date

    enum CodingKeys: String, CodingKey {
        case results
        case serverTime = "server_time"
    }
}

public enum LightTickContractDecoder {
    public static func makeJSONDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}


/// GET /api/v1/lighttick/onboarding/commitment (account-scoped, read-only).
public struct LightTickCommitmentState: Codable, Equatable, Sendable {
    public let commitmentMode: String?
    public let validActionCount: Int
    public let requiredActionCount: Int
    public let eligible: Bool
    enum CodingKeys: String, CodingKey {
        case commitmentMode = "commitment_mode", validActionCount = "valid_action_count"
        case requiredActionCount = "required_action_count", eligible
    }
}

// Shared action workspace. Generated by build_scripts/generate_action_clients.py.
public struct LightTickManualTaskReference: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var version: Int
}
public struct LightTickConfirmedCondition: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var revision: Int
    public var sequence: Int
    public var scope: String
    public var starts_on: String
    public var ends_on: String?
    public var daily_minutes: Int?
    public var active: Bool
    public var reason: String
    public var confirmed_at: String
    public var source: LightTickReviewAgreementSource?
    private enum CodingKeys: String, CodingKey {
        case id
        case revision
        case sequence
        case scope
        case starts_on
        case ends_on
        case daily_minutes
        case active
        case reason
        case confirmed_at
        case source
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(revision, forKey: .revision)
        try values.encode(sequence, forKey: .sequence)
        try values.encode(scope, forKey: .scope)
        try values.encode(starts_on, forKey: .starts_on)
        try values.encode(ends_on, forKey: .ends_on)
        try values.encode(daily_minutes, forKey: .daily_minutes)
        try values.encode(active, forKey: .active)
        try values.encode(reason, forKey: .reason)
        try values.encode(confirmed_at, forKey: .confirmed_at)
        try values.encodeIfPresent(source, forKey: .source)
    }
}
public struct LightTickDailyLimit: Codable, Equatable, Sendable {
    public var date: String
    public var minutes: Int?
    public var condition_id: String?
    public var condition_version: Int?
    public var known_minutes: Int
    public var unknown_count: Int
    public var over_limit: Bool
    private enum CodingKeys: String, CodingKey {
        case date
        case minutes
        case condition_id
        case condition_version
        case known_minutes
        case unknown_count
        case over_limit
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(date, forKey: .date)
        try values.encode(minutes, forKey: .minutes)
        try values.encode(condition_id, forKey: .condition_id)
        try values.encode(condition_version, forKey: .condition_version)
        try values.encode(known_minutes, forKey: .known_minutes)
        try values.encode(unknown_count, forKey: .unknown_count)
        try values.encode(over_limit, forKey: .over_limit)
    }
}
public struct LightTickContinuationGoal: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var status: String
    public var version: Int
    public var completion_criteria: String
    public var closure_outcome: String?
    private enum CodingKeys: String, CodingKey {
        case id
        case title
        case status
        case version
        case completion_criteria
        case closure_outcome
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(title, forKey: .title)
        try values.encode(status, forKey: .status)
        try values.encode(version, forKey: .version)
        try values.encode(completion_criteria, forKey: .completion_criteria)
        try values.encode(closure_outcome, forKey: .closure_outcome)
    }
}
public struct LightTickContinuationPlan: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var status: String
    public var period_start: String
    public var period_end: String
    public var source_reflection_id: String?
    public var source_reflection_version: Int?
    private enum CodingKeys: String, CodingKey {
        case id
        case title
        case status
        case period_start
        case period_end
        case source_reflection_id
        case source_reflection_version
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(title, forKey: .title)
        try values.encode(status, forKey: .status)
        try values.encode(period_start, forKey: .period_start)
        try values.encode(period_end, forKey: .period_end)
        try values.encode(source_reflection_id, forKey: .source_reflection_id)
        try values.encode(source_reflection_version, forKey: .source_reflection_version)
    }
}
public struct LightTickReflectionSource: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var version: Int
    public var goal_id: String
    public var content: String
    public var next_action: String
    public var period_start: String
    public var period_end: String
}
public struct LightTickReflectionData: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var goal_id: String
    public var plan_id: String?
    public var period_start: String
    public var period_end: String
    public var content: String
    public var next_action: String
    public var version: Int
    public var created_at: String
    public var updated_at: String
}
public struct LightTickContinuationContext: Codable, Equatable, Sendable {
    public var continuation_enabled: Bool
    public var goal: LightTickContinuationGoal
    public var period_start: String
    public var period_end: String
    public var tasks: [LightTickManualTask]
    public var reflections: [LightTickReflectionData]
    public var plans: [LightTickContinuationPlan]
    public var conditions: [LightTickConfirmedCondition]
    public var daily_limits: [LightTickDailyLimit]
    public var agreements: [LightTickReviewAgreement]?
    public var applicable_agreement_ids: [String]?
}
public struct LightTickManualAction: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var scheduled_for: String?
    public var estimated_minutes: Int?
    public var completion_criteria: String
    public var guidance: String
    public var source_task_id: String?
    public var learning_target: LightTickTaskLearningTarget?
    private enum CodingKeys: String, CodingKey {
        case id
        case title
        case scheduled_for
        case estimated_minutes
        case completion_criteria
        case guidance
        case source_task_id
        case learning_target
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(title, forKey: .title)
        try values.encode(scheduled_for, forKey: .scheduled_for)
        try values.encode(estimated_minutes, forKey: .estimated_minutes)
        try values.encode(completion_criteria, forKey: .completion_criteria)
        try values.encode(guidance, forKey: .guidance)
        try values.encodeIfPresent(source_task_id, forKey: .source_task_id)
        try values.encodeIfPresent(learning_target, forKey: .learning_target)
    }
}
public struct LightTickManualDraft: Codable, Equatable, Sendable {
    public var subject_id: String?
    public var stage_id: String?
    public var goal_id: String?
    public var title: String
    public var completion_criteria: String
    public var period_start: String
    public var period_end: String
    public var tasks: [LightTickManualAction]
    public var source_reflection_id: String?
    public var source_reflection_version: Int?
    public var replace_tasks: [LightTickManualTaskReference]?
    public var resume_goal: Bool?
}
public struct LightTickLearningLessonSource: Codable, Equatable, Sendable {
    public var route_id: String
    public var route_version: Int
    public var lesson_number: Int
    public var lesson_id: String
    public var content_version: String
    public var purpose: String
    public var concept_id: String?
}
public struct LightTickTaskLearningTarget: Codable, Equatable, Sendable {
    public var kind: String
    public var plan_id: String
    public var lesson_no: Int
    public var route_version: Int
    public var lesson_id: String
    public var content_version: String
    public var purpose: String
}
public struct LightTickActualMinutesBySource: Codable, Equatable, Sendable {
    public var timer: Int?
    public var manual: Int?
    public var estimate: Int?
    public var unknown: Int?
}
public struct LightTickManualTask: Codable, Equatable, Sendable, Identifiable {
    public var execution_progress: LightTickTaskExecutionProgress?
    public var actual_duration_minutes: Int?
    public var actual_duration_source: String?
    public var actual_minutes_by_source: LightTickActualMinutesBySource?
    public var lesson_source: LightTickLearningLessonSource?
    public var id: String
    public var goal_id: String
    public var plan_id: String
    public var title: String
    public var status: String
    public var scheduled_date: String?
    public var estimated_duration_minutes: Int?
    public var completion_criteria: String
    public var notes: String
    public var completed_at: String?
    public var version: Int
    public var lineage_id: String?
    public var actual_minutes: Int?
    public var learning_target: LightTickTaskLearningTarget?
    private enum CodingKeys: String, CodingKey {
        case execution_progress
        case actual_duration_minutes
        case actual_duration_source
        case actual_minutes_by_source
        case lesson_source
        case id
        case goal_id
        case plan_id
        case title
        case status
        case scheduled_date
        case estimated_duration_minutes
        case completion_criteria
        case notes
        case completed_at
        case version
        case lineage_id
        case actual_minutes
        case learning_target
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encodeIfPresent(execution_progress, forKey: .execution_progress)
        try values.encodeIfPresent(actual_duration_minutes, forKey: .actual_duration_minutes)
        try values.encodeIfPresent(actual_duration_source, forKey: .actual_duration_source)
        try values.encodeIfPresent(actual_minutes_by_source, forKey: .actual_minutes_by_source)
        try values.encodeIfPresent(lesson_source, forKey: .lesson_source)
        try values.encode(id, forKey: .id)
        try values.encode(goal_id, forKey: .goal_id)
        try values.encode(plan_id, forKey: .plan_id)
        try values.encode(title, forKey: .title)
        try values.encode(status, forKey: .status)
        try values.encode(scheduled_date, forKey: .scheduled_date)
        try values.encode(estimated_duration_minutes, forKey: .estimated_duration_minutes)
        try values.encode(completion_criteria, forKey: .completion_criteria)
        try values.encode(notes, forKey: .notes)
        try values.encode(completed_at, forKey: .completed_at)
        try values.encode(version, forKey: .version)
        try values.encodeIfPresent(lineage_id, forKey: .lineage_id)
        try values.encodeIfPresent(actual_minutes, forKey: .actual_minutes)
        try values.encodeIfPresent(learning_target, forKey: .learning_target)
    }
}
public struct LightTickManualPlan: Codable, Equatable, Sendable, Identifiable {
    public var conditions_review_required: Bool?
    public var id: String
    public var goal_id: String
    public var goal_version: Int
    public var version: Int
    public var status: String
    public var draft: LightTickManualDraft
    public var preserved_tasks: [LightTickManualTask]
    public var tasks: [LightTickManualTask]
    public var source_reflection: LightTickReflectionSource?
    public var next_week_advice_run_id: String?
    public var daily_limits: [LightTickDailyLimit]?
    public var replaced_tasks: [LightTickManualTask]?
}
public struct LightTickLocalGoal: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var criteria: String
    public var status: String
    public var archived: Bool
}
public struct LightTickLocalAction: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var goal_id: String
    public var title: String
    public var date: String?
    public var estimated_minutes: Int?
    public var criteria: String
    public var details: String
    public var completed_at: String?
    public var archived: Bool
    public var source_reflection_id: String?
    private enum CodingKeys: String, CodingKey {
        case id
        case goal_id
        case title
        case date
        case estimated_minutes
        case criteria
        case details
        case completed_at
        case archived
        case source_reflection_id
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(goal_id, forKey: .goal_id)
        try values.encode(title, forKey: .title)
        try values.encode(date, forKey: .date)
        try values.encode(estimated_minutes, forKey: .estimated_minutes)
        try values.encode(criteria, forKey: .criteria)
        try values.encode(details, forKey: .details)
        try values.encode(completed_at, forKey: .completed_at)
        try values.encode(archived, forKey: .archived)
        try values.encode(source_reflection_id, forKey: .source_reflection_id)
    }
}
public struct LightTickLocalReflection: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var goal_id: String
    public var action_id: String?
    public var result: String
    public var obstacles: String
    public var next_step: String
    public var created_at: String
    private enum CodingKeys: String, CodingKey {
        case id
        case goal_id
        case action_id
        case result
        case obstacles
        case next_step
        case created_at
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(goal_id, forKey: .goal_id)
        try values.encode(action_id, forKey: .action_id)
        try values.encode(result, forKey: .result)
        try values.encode(obstacles, forKey: .obstacles)
        try values.encode(next_step, forKey: .next_step)
        try values.encode(created_at, forKey: .created_at)
    }
}
public struct LightTickLocalEvent: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var entity_id: String
    public var kind: String
    public var value: String
    public var created_at: String
}
public struct LightTickLocalAdoption: Codable, Equatable, Sendable {
    public var workspace_id: String
    public var source_secret: String
    public var goals: [LightTickLocalGoal]
    public var actions: [LightTickLocalAction]
    public var reflections: [LightTickLocalReflection]
    public var events: [LightTickLocalEvent]
}
public struct LightTickLocalMapping: Codable, Equatable, Sendable {
    public var kind: String
    public var local_id: String
    public var cloud_id: String
}
public struct LightTickLocalReceipt: Codable, Equatable, Sendable {
    public var receipt_id: String
    public var owner_id: String
    public var mappings: [LightTickLocalMapping]
    public var adopted_at: String
}
public struct LightTickActionTarget: Codable, Equatable, Sendable {
    public var kind: String
    public var course: String?
    public var plan_id: String?
    public var lesson_no: Int?
}
public struct LightTickActionProgress: Codable, Equatable, Sendable {
    public var minutes: Int
    public var completed: Int
    public var minimum: Int
    public var interrupted: Int
    public var partial: Int
}
public struct LightTickActionCapabilities: Codable, Equatable, Sendable {
    public var nullable_schedule: Bool
    public var completion_modes: [String]
    public var content_receipts: [String]
    public var actual_fact_dates: Bool
    public var connection_write_enabled: Bool
    public var source_delivery_enabled: Bool
    public var v2_import_enabled: Bool
    public var practice_follow_up: Bool?
    public var learning_practice: Bool?
}
public struct LightTickPracticeSource: Codable, Equatable, Sendable, Identifiable {
    public var kind: String
    public var id: String
    public var version: String
    public var binding_id: String?
    private enum CodingKeys: String, CodingKey {
        case kind
        case id
        case version
        case binding_id
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(kind, forKey: .kind)
        try values.encode(id, forKey: .id)
        try values.encode(version, forKey: .version)
        try values.encode(binding_id, forKey: .binding_id)
    }
}
public struct LightTickPracticeOrigin: Codable, Equatable, Sendable {
    public var plan_id: String
    public var feedback_id: String
}
public struct LightTickPracticeFeedback: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var created_at: String
    public var outcome: String
    public var result: String
    public var evidence: String
    public var next_step: String
}
public struct LightTickActionPlan: Codable, Equatable, Sendable, Identifiable {
    public var title: String
    public var period: String
    public var horizon: String
    public var start_date: String?
    public var end_date: String?
    public var timezone: String
    public var parent_id: String?
    public var target_minutes: Int?
    public var minimum_minutes: Int?
    public var target_count: Int
    public var at: String?
    public var reminder: Bool
    public var reason: String
    public var if_then: String
    public var target: LightTickActionTarget?
    public var completion_mode: String
    public var estimated_minutes: Int?
    public var id: String
    public var revision: Int
    public var status: String
    public var created_at: String
    public var updated_at: String
    public var reminder_at: String?
    public var progress: LightTickActionProgress?
    public var blocked: Bool?
    public var schema_version: Int
    public var completed_at: String?
    public var completion_record_id: String?
    public var practice_origin: LightTickPracticeOrigin?
    public var practice_source: LightTickPracticeSource?
    public var practice_feedback: [LightTickPracticeFeedback]?
    private enum CodingKeys: String, CodingKey {
        case title
        case period
        case horizon
        case start_date
        case end_date
        case timezone
        case parent_id
        case target_minutes
        case minimum_minutes
        case target_count
        case at
        case reminder
        case reason
        case if_then
        case target
        case completion_mode
        case estimated_minutes
        case id
        case revision
        case status
        case created_at
        case updated_at
        case reminder_at
        case progress
        case blocked
        case schema_version
        case completed_at
        case completion_record_id
        case practice_origin
        case practice_source
        case practice_feedback
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(title, forKey: .title)
        try values.encode(period, forKey: .period)
        try values.encode(horizon, forKey: .horizon)
        try values.encode(start_date, forKey: .start_date)
        try values.encode(end_date, forKey: .end_date)
        try values.encode(timezone, forKey: .timezone)
        try values.encode(parent_id, forKey: .parent_id)
        try values.encode(target_minutes, forKey: .target_minutes)
        try values.encode(minimum_minutes, forKey: .minimum_minutes)
        try values.encode(target_count, forKey: .target_count)
        try values.encode(at, forKey: .at)
        try values.encode(reminder, forKey: .reminder)
        try values.encode(reason, forKey: .reason)
        try values.encode(if_then, forKey: .if_then)
        try values.encode(target, forKey: .target)
        try values.encode(completion_mode, forKey: .completion_mode)
        try values.encode(estimated_minutes, forKey: .estimated_minutes)
        try values.encode(id, forKey: .id)
        try values.encode(revision, forKey: .revision)
        try values.encode(status, forKey: .status)
        try values.encode(created_at, forKey: .created_at)
        try values.encode(updated_at, forKey: .updated_at)
        try values.encode(reminder_at, forKey: .reminder_at)
        try values.encodeIfPresent(progress, forKey: .progress)
        try values.encodeIfPresent(blocked, forKey: .blocked)
        try values.encode(schema_version, forKey: .schema_version)
        try values.encode(completed_at, forKey: .completed_at)
        try values.encode(completion_record_id, forKey: .completion_record_id)
        try values.encodeIfPresent(practice_origin, forKey: .practice_origin)
        try values.encodeIfPresent(practice_source, forKey: .practice_source)
        try values.encodeIfPresent(practice_feedback, forKey: .practice_feedback)
    }
}
public struct LightTickReviewAgreementSource: Codable, Equatable, Sendable, Identifiable {
    public var kind: String
    public var id: String
    public var version: Int
}
public struct LightTickReviewAgreement: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var version: Int
    public var source: LightTickReviewAgreementSource
    public var scope: String
    public var starts_on: String
    public var ends_on: String?
    public var statement: String
    public var active: Bool
    public var confirmed_at: String
    private enum CodingKeys: String, CodingKey {
        case id
        case version
        case source
        case scope
        case starts_on
        case ends_on
        case statement
        case active
        case confirmed_at
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(version, forKey: .version)
        try values.encode(source, forKey: .source)
        try values.encode(scope, forKey: .scope)
        try values.encode(starts_on, forKey: .starts_on)
        try values.encode(ends_on, forKey: .ends_on)
        try values.encode(statement, forKey: .statement)
        try values.encode(active, forKey: .active)
        try values.encode(confirmed_at, forKey: .confirmed_at)
    }
}
public struct LightTickTaskWaitingForInput: Codable, Equatable, Sendable {
    public var reason: String
    public var check_date: String?
}
public struct LightTickTaskExecutionProgress: Codable, Equatable, Sendable {
    public var outcome: String?
    public var remaining_work: String?
    public var remaining_estimated_minutes: Int?
    public var waiting: LightTickTaskWaitingForInput?
    public var transferred_to_task_id: String?
    public var split_from_task_id: String?
}
public struct LightTickActionExecution: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var plan_id: String
    public var title: String
    public var started_at: String
    public var ended_at: String?
    public var variant: String
    public var planned_minutes: Int?
    public var actual_minutes: Int
    public var outcome: String
    public var note: String
    public var business_date: String
    public var timezone: String
    public var target: LightTickActionTarget?
    public var schema_version: Int
    public var record_kind: String
    public var completion_mode: String
    public var completion_effect: String
    public var planned_date: String?
    public var date_basis: String
    public var reverses_record_id: String?
    public var source_event_id: String?
    public var recorded_at: String?
    private enum CodingKeys: String, CodingKey {
        case id
        case plan_id
        case title
        case started_at
        case ended_at
        case variant
        case planned_minutes
        case actual_minutes
        case outcome
        case note
        case business_date
        case timezone
        case target
        case schema_version
        case record_kind
        case completion_mode
        case completion_effect
        case planned_date
        case date_basis
        case reverses_record_id
        case source_event_id
        case recorded_at
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(plan_id, forKey: .plan_id)
        try values.encode(title, forKey: .title)
        try values.encode(started_at, forKey: .started_at)
        try values.encode(ended_at, forKey: .ended_at)
        try values.encode(variant, forKey: .variant)
        try values.encode(planned_minutes, forKey: .planned_minutes)
        try values.encode(actual_minutes, forKey: .actual_minutes)
        try values.encode(outcome, forKey: .outcome)
        try values.encode(note, forKey: .note)
        try values.encode(business_date, forKey: .business_date)
        try values.encode(timezone, forKey: .timezone)
        try values.encode(target, forKey: .target)
        try values.encode(schema_version, forKey: .schema_version)
        try values.encode(record_kind, forKey: .record_kind)
        try values.encode(completion_mode, forKey: .completion_mode)
        try values.encode(completion_effect, forKey: .completion_effect)
        try values.encode(planned_date, forKey: .planned_date)
        try values.encode(date_basis, forKey: .date_basis)
        try values.encodeIfPresent(reverses_record_id, forKey: .reverses_record_id)
        try values.encodeIfPresent(source_event_id, forKey: .source_event_id)
        try values.encodeIfPresent(recorded_at, forKey: .recorded_at)
    }
}
public struct LightTickActionWorkspace: Codable, Equatable, Sendable {
    public var plans: [LightTickActionPlan]
    public var execution: LightTickActionExecution?
    public var server_time: String
    public var workspace_version: Int
    public var reminder_delivery: String
    public var action_schema_version: Int
    public var capabilities: LightTickActionCapabilities
    private enum CodingKeys: String, CodingKey {
        case plans
        case execution
        case server_time
        case workspace_version
        case reminder_delivery
        case action_schema_version
        case capabilities
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(plans, forKey: .plans)
        try values.encode(execution, forKey: .execution)
        try values.encode(server_time, forKey: .server_time)
        try values.encode(workspace_version, forKey: .workspace_version)
        try values.encode(reminder_delivery, forKey: .reminder_delivery)
        try values.encode(action_schema_version, forKey: .action_schema_version)
        try values.encode(capabilities, forKey: .capabilities)
    }
}
public struct LightTickLearningStageProgress: Codable, Equatable, Sendable {
    public var number: Int
    public var title: String
    public var total_lessons: Int
    public var published_lessons: Int
    public var completed_lessons: Int
    public var percent: Int
}
public struct LightTickLearningPlanProgress: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var version: Int
    public var status: String
    public var total_lessons: Int
    public var published_lessons: Int
    public var completed_lessons: Int
    public var percent: Int
    public var stages: [LightTickLearningStageProgress]
}
public struct LightTickLearningProgress: Codable, Equatable, Sendable {
    public var source_revision: Int
    public var observed_at: String
    public var received_at: String
    public var web_url: String
    public var plans: [LightTickLearningPlanProgress]
}
public struct LightTickLearningProgressData: Codable, Equatable, Sendable {
    public var progress: LightTickLearningProgress?
    private enum CodingKeys: String, CodingKey {
        case progress
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(progress, forKey: .progress)
    }
}
public struct LightTickLearningLessonSummary: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var collection_id: String
    public var collection_title: String
    public var number: Int
    public var title: String
    public var content_version: String
    public var learning_state: String
    public var source_url: String
}
public struct LightTickLearningLesson: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var collection_id: String
    public var collection_title: String
    public var number: Int
    public var title: String
    public var content_version: String
    public var learning_state: String
    public var source_url: String
    public var content: String
    public var references: String
}
public struct LightTickLearningLibraryData: Codable, Equatable, Sendable {
    public var consent_enabled: Bool
    public var binding_id: String?
    public var observed_at: String?
    public var lessons: [LightTickLearningLessonSummary]
    private enum CodingKeys: String, CodingKey {
        case consent_enabled
        case binding_id
        case observed_at
        case lessons
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(consent_enabled, forKey: .consent_enabled)
        try values.encode(binding_id, forKey: .binding_id)
        try values.encode(observed_at, forKey: .observed_at)
        try values.encode(lessons, forKey: .lessons)
    }
}
public struct LightTickLearningLessonData: Codable, Equatable, Sendable {
    public var lesson: LightTickLearningLesson
    public var binding_id: String
    public var observed_at: String
}
public struct LightTickLearningAnswer: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var prompt: String
    public var answer: String
}
public struct LightTickLearningPrivateState: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var content_version: String
    public var draft_version: String
    public var revision: Int
    public var notes: String
    public var answers: [LightTickLearningAnswer]
    public var completed: Bool
    public var completed_at: String?
    public var position: Int
    public var updated_at: String
    public var questions: [LightTickLearningAnswer]
    public var completion_revision: Int?
    public var completion_undo_supported: Bool?
    private enum CodingKeys: String, CodingKey {
        case id
        case content_version
        case draft_version
        case revision
        case notes
        case answers
        case completed
        case completed_at
        case position
        case updated_at
        case questions
        case completion_revision
        case completion_undo_supported
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(content_version, forKey: .content_version)
        try values.encode(draft_version, forKey: .draft_version)
        try values.encode(revision, forKey: .revision)
        try values.encode(notes, forKey: .notes)
        try values.encode(answers, forKey: .answers)
        try values.encode(completed, forKey: .completed)
        try values.encode(completed_at, forKey: .completed_at)
        try values.encode(position, forKey: .position)
        try values.encode(updated_at, forKey: .updated_at)
        try values.encode(questions, forKey: .questions)
        try values.encodeIfPresent(completion_revision, forKey: .completion_revision)
        try values.encodeIfPresent(completion_undo_supported, forKey: .completion_undo_supported)
    }
}
public struct LightTickLearningPrivateOperation: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var status: String
    public var error: String
    public var completion_revision: Int?
    public var completion_undo_expires_at: String?
}
public struct LightTickLearningPrivateData: Codable, Equatable, Sendable {
    public var enabled: Bool
    public var state: LightTickLearningPrivateState?
    public var operations: [LightTickLearningPrivateOperation]
    private enum CodingKeys: String, CodingKey {
        case enabled
        case state
        case operations
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(enabled, forKey: .enabled)
        try values.encode(state, forKey: .state)
        try values.encode(operations, forKey: .operations)
    }
}
public struct LightTickLearningPrivateCommand: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var content_version: String
    public var revision: Int
    public var action: String
    public var notes: String
    public var answers: [LightTickLearningAnswer]
    public var position: Int
    public var completion_key: String?
    public var completion_base_revision: Int?
}
public struct LightTickGoalRoadmapOutcome: Codable, Equatable, Sendable {
    public var state: String
    public var note: String
    public var recorded_at: String
}
public struct LightTickGoalRoadmapPlan: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var status: String
    public var period_start: String
    public var period_end: String
    public var source: String
}
public struct LightTickGoalRoadmapStage: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var outcome_criteria: String
    public var starts_on: String?
    public var ends_on: String?
    public var outcome: LightTickGoalRoadmapOutcome?
    public var outcome_history: [LightTickGoalRoadmapOutcome]?
    public var plans: [LightTickGoalRoadmapPlan]?
    private enum CodingKeys: String, CodingKey {
        case id
        case title
        case outcome_criteria
        case starts_on
        case ends_on
        case outcome
        case outcome_history
        case plans
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(id, forKey: .id)
        try values.encode(title, forKey: .title)
        try values.encode(outcome_criteria, forKey: .outcome_criteria)
        try values.encode(starts_on, forKey: .starts_on)
        try values.encode(ends_on, forKey: .ends_on)
        try values.encode(outcome, forKey: .outcome)
        try values.encodeIfPresent(outcome_history, forKey: .outcome_history)
        try values.encodeIfPresent(plans, forKey: .plans)
    }
}
public struct LightTickGoalRoadmapData: Codable, Equatable, Sendable {
    public var version: Int
    public var goal_id: String
    public var stages: [LightTickGoalRoadmapStage]
}
public struct LightTickStageArchiveItem: Codable, Equatable, Sendable {
    public var source_id: String
    public var title: String
    public var occurred_on: String
    public var summary: String?
    public var reference: String?
}
public struct LightTickStageArchiveEvidenceCoverage: Codable, Equatable, Sendable {
    public var source: String
    public var has_evidence: Bool
    public var item_count: Int
}
public struct LightTickStageEvidenceSource: Codable, Equatable, Sendable {
    public var record_id: String
    public var version: Int
    public var available: Bool
    public var record_date: String?
    public var excerpt: String?
}
public struct LightTickStructuredStageEvidenceItem: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var version: Int
    public var role: String
    public var criterion_revision: String
    public var criterion_text: String
    public var metric: String
    public var kind: String
    public var summary: String
    public var numeric_value: Double?
    public var unit: String?
    public var comparable_condition: String?
    public var occurred_on: String
    public var source: LightTickStageEvidenceSource
    public var corrected_from: String?
    public var is_current: Bool
}
public struct LightTickStructuredStageEvidence: Codable, Equatable, Sendable {
    public var criterion_revision: String
    public var goal_ended: Bool
    public var outcome_confirmed: Bool
    public var evidence_attached: Bool
    public var pending_verification: Bool
    public var attached_result_count: Int
    public var writable: Bool
    public var items: [LightTickStructuredStageEvidenceItem]
}
public struct LightTickStageArchiveData: Codable, Equatable, Sendable {
    public var goal_id: String
    public var stage_id: String
    public var title: String
    public var starts_on: String?
    public var ends_on: String?
    public var outcome_criteria: String
    public var outcome: LightTickGoalRoadmapOutcome?
    public var structured_evidence: LightTickStructuredStageEvidence?
    public var evidence_coverage: [LightTickStageArchiveEvidenceCoverage]
    public var lessons: [LightTickStageArchiveItem]
    public var records: [LightTickStageArchiveItem]
    public var form_records: [LightTickStageArchiveItem]
    public var outcomes: [LightTickStageArchiveItem]
    public var missing_sources: [String]
    public var generated_at: String
    private enum CodingKeys: String, CodingKey {
        case goal_id
        case stage_id
        case title
        case starts_on
        case ends_on
        case outcome_criteria
        case outcome
        case structured_evidence
        case evidence_coverage
        case lessons
        case records
        case form_records
        case outcomes
        case missing_sources
        case generated_at
    }
    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(goal_id, forKey: .goal_id)
        try values.encode(stage_id, forKey: .stage_id)
        try values.encode(title, forKey: .title)
        try values.encode(starts_on, forKey: .starts_on)
        try values.encode(ends_on, forKey: .ends_on)
        try values.encode(outcome_criteria, forKey: .outcome_criteria)
        try values.encodeIfPresent(outcome, forKey: .outcome)
        try values.encodeIfPresent(structured_evidence, forKey: .structured_evidence)
        try values.encode(evidence_coverage, forKey: .evidence_coverage)
        try values.encode(lessons, forKey: .lessons)
        try values.encode(records, forKey: .records)
        try values.encode(form_records, forKey: .form_records)
        try values.encode(outcomes, forKey: .outcomes)
        try values.encode(missing_sources, forKey: .missing_sources)
        try values.encode(generated_at, forKey: .generated_at)
    }
}

// Independent personal records. Date strings represent business dates, not instants.
public struct LightTickRecordSource: Codable, Equatable, Sendable {
    public var instance: String; public var id: String; public var imported_at: String; public var missing_versions: [Int]
}
public struct LightTickRecord: Codable, Sendable, Identifiable, Equatable {
    public var source: LightTickRecordSource? = nil
    public var id: String
    public var raw_text: String
    public var record_date: String
    public var prompt_kind: String
    public var guided_answers: [String: String]
    public var tags: [String]
    public var adopted_summary: String?
    public var summary_basis_version: Int?
    public var archived_at: String?
    public var version: Int
    public var created_at: String
    public var updated_at: String
}
public struct LightTickRecordPage: Codable, Sendable {
    public let items: [LightTickRecord]
    public let has_more: Bool
    public let next_cursor: String?
}
public struct LightTickRecordVersions: Codable, Sendable {
    public let items: [LightTickRecord]
}

// BEGIN GENERATED PLANNING SESSION

public enum PlanningScalar: Codable, Equatable, Sendable {
    case text(String), minutes(Int)
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) { self = .minutes(n) } else { self = .text(try c.decode(String.self)) }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self { case .text(let s): try c.encode(s); case .minutes(let n): try c.encode(n) }
    }
    public var display: String { switch self { case .text(let s): s; case .minutes(let n): String(n) } }
}
public struct PlanningValue: Codable, Equatable, Sendable {
    public let value: PlanningScalar
    public let source: String
    public let source_message_id: String?
}

public struct PlanningHorizon: Codable, Equatable, Sendable {
    public let starts_on: String
    public let ends_on: String
    public let weekly_available_minutes: Int
}
public struct RoutineRule: Codable, Equatable, Sendable {
    public let weekdays: [Int]
    public let session_minutes: Int
}
public struct RoutineSchedule: Codable, Equatable, Sendable {
    public let paused: Bool
    public let next_week: String?
    public let templates: [RoutineTemplate]
    public let blocked_weeks: [RoutineScheduleBlockedWeek]
}
public struct RoutineTemplate: Codable, Equatable, Sendable {
    public let weekday: Int
    public let title: String
    public let steps: [String]
    public let completion_criteria: String
}
public struct RoutineScheduleBlockedWeek: Codable, Equatable, Sendable {
    public let starts_on: String
    public let code: String
    public let dates: [String]?
}
public struct PlanningSessionModeRecommendation: Codable, Equatable, Sendable {
    public let mode: String
    public let reason: String
}
public struct PlanningExistingPlanReview: Codable, Equatable, Sendable {
    public let lines: [PlanningExistingPlanReviewLine]
}
public struct PlanningExistingPlanReviewLine: Codable, Equatable, Sendable {
    public let line_number: Int
    public let text: String
    public let source_date: String?
    public let estimated_minutes: Int?
    public let likely_duplicates: [PlanningExistingPlanReviewLineLikelyDuplicate]
}
public struct PlanningExistingPlanReviewLineLikelyDuplicate: Codable, Equatable, Sendable {
    public let task_id: String
    public let title: String
    public let scheduled_date: String?
}
public struct PlanningSession: Codable, Equatable, Sendable {
    public let id: String
    public let goal_id: String
    public let thread_id: String
    public let status: String
    public let version: Int
    public let context_revision: Int
    public let context: [String: PlanningValue]
    public let horizon: PlanningHorizon?
    public let routine: RoutineRule?
    public let routine_schedule: RoutineSchedule?
    public let questions: [String]
    public let mode_recommendation: PlanningSessionModeRecommendation?
    public let unknown_fields: [String]?
    public let existing_plan_review: PlanningExistingPlanReview?
    public let clarification_rounds: Int
    public let active_run_id: String?
    public let draft_plan_id: String?
    public let draft_revision: Int?
    public let draft_expires_at: String?
    public let last_error: String?
    public let can_generate: Bool
    public let created_at: String
    public let updated_at: String
    public let previous_plan_id: String?
    public let stage_id: String?
    public let subject_id: String?
}
// END GENERATED PLANNING SESSION
