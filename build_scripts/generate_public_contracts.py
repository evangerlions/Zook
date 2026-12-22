#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import yaml


SPECS: dict[str, list[str]] = {
    'lighttick/backups.yaml': ['LightTickBackupArchive', 'LightTickBackupExportData', 'LightTickBackupPreviewData', 'LightTickBackupRestoreRequest', 'LightTickBackupRestoreData', 'LightTickBackupListData', 'LightTickBackupArchiveEnvelope', 'LightTickBackupExportEnvelope', 'LightTickBackupPreviewEnvelope', 'LightTickBackupRestoreEnvelope', 'LightTickBackupListEnvelope'],
    "lighttick/focus.yaml": ['LightTickFocusPreferences', 'LightTickFocusSession', 'LightTickFocusReceipt', 'LightTickFocusStart', 'LightTickFocusPreferencesWrite', 'LightTickFocusControl', 'LightTickFocusFinish', 'LightTickFocusCommand', 'LightTickFocusPage', 'LightTickFocusReceiptEnvelope', 'LightTickFocusPageEnvelope'],
    "lighttick/household-finance.yaml": [
        "LightTickHouseholdEnvelope", "LightTickHouseholdDecimal", "LightTickHouseholdNullableDecimal",
        "LightTickHouseholdCommand", "LightTickHouseholdReceipt", "LightTickHouseholdAccount", "LightTickHouseholdView", "LightTickHouseholdReport",
        "LightTickHouseholdScenarioInput", "LightTickHouseholdScenarioMetrics", "LightTickHouseholdScenario",
        "LightTickHouseholdDecisionWrite", "LightTickHouseholdAnalysisWrite", "LightTickHouseholdAnalysis",
    ],
    "common/feishu-integration.yaml": ['FeishuMessageRequest', 'FeishuExpenseRequest', 'FeishuWriteReceipt', 'FeishuExpenseRecord', 'FeishuExpensePage', 'FeishuCategory', 'FeishuLedgerField', 'FeishuReceiptEnvelope', 'FeishuRecordEnvelope', 'FeishuPageEnvelope', 'FeishuSchemaEnvelope', 'FeishuCategoriesEnvelope'],
    "ainovel/cloud-sync.yaml": ["AiNovelCloudSyncCursor", "AiNovelCloudSyncRequest", "AiNovelCloudSyncResult"],
    "ainovel/ai.yaml": ["AiNovelToolUsageRequest", "AiNovelWebSearchInput", "AiNovelWebSearchResult", "AiNovelWebSearchOutcome"],
    "lighttick/investment-buckets.yaml": ['LightTickInvestmentBucketDefinition', 'LightTickInvestmentBucketAllocation', 'LightTickInvestmentBucketWrite', 'LightTickInvestmentBucketSnapshot', 'LightTickInvestmentBucketVersion', 'LightTickInvestmentBucketHolding', 'LightTickInvestmentBucketMetric', 'LightTickInvestmentBucketView', 'LightTickInvestmentBucketSnapshotEnvelope', 'LightTickInvestmentBucketViewEnvelope'],
    "lighttick/investment-journal.yaml": ['LightTickInvestmentJournalEvidenceRef', 'LightTickInvestmentJournalDecisionWrite', 'LightTickInvestmentJournalDecision', 'LightTickInvestmentJournalSummary', 'LightTickInvestmentJournalDashboardSummary', 'LightTickInvestmentJournalWatchlistWrite', 'LightTickInvestmentJournalWatchlistState', 'LightTickInvestmentJournalDashboard', 'LightTickInvestmentJournalHistory', 'LightTickInvestmentJournalHistoryEnvelope', 'LightTickInvestmentJournalReviewWrite', 'LightTickInvestmentJournalReview', 'LightTickInvestmentJournalFill', 'LightTickInvestmentJournalDecisionDetail', 'LightTickInvestmentJournalTimeline', 'LightTickInvestmentJournalEvidence', 'LightTickInvestmentJournalReceipt', 'LightTickInvestmentJournalDashboardEnvelope', 'LightTickInvestmentJournalWatchlistStateEnvelope', 'LightTickInvestmentJournalDecisionEnvelope', 'LightTickInvestmentJournalDecisionDetailEnvelope', 'LightTickInvestmentJournalReviewEnvelope', 'LightTickInvestmentJournalTimelineEnvelope', 'LightTickInvestmentJournalEvidenceEnvelope', 'LightTickInvestmentJournalReceiptEnvelope'],
    "lighttick/portfolio.yaml": ['LightTickInvestmentLatestValuation', 'LightTickInvestmentLatestValuationEnvelope', 'LightTickInvestmentPortfolioBaselineFields', 'LightTickInvestmentPortfolioBaseline', 'LightTickInvestmentPortfolioFact', 'LightTickInvestmentPortfolioFactWrite', 'LightTickInvestmentPortfolioFactHistory', 'LightTickInvestmentPortfolioInput', 'LightTickInvestmentPortfolioCandidate', 'LightTickInvestmentPortfolioQuote', 'LightTickInvestmentPortfolioPosition', 'LightTickInvestmentPortfolioBalance', 'LightTickInvestmentPortfolioValuation', 'LightTickInvestmentPortfolioBaselineResult', 'LightTickInvestmentPortfolioPerformance', 'LightTickInvestmentPortfolioResult', 'LightTickInvestmentPortfolioWorkSummary', 'LightTickInvestmentPortfolioWork', 'LightTickInvestmentPortfolioSaved', 'LightTickInvestmentPortfolioSavedValuation', 'LightTickInvestmentPortfolioAdopt', 'LightTickInvestmentPortfolioCancel', 'LightTickInvestmentPortfolioBaselineHistoryItem', 'LightTickInvestmentPortfolioFacts', 'LightTickInvestmentPortfolioHistory', 'LightTickInvestmentPortfolioWorks', 'LightTickInvestmentPortfolioValuations', 'LightTickInvestmentPortfolioBaselines', 'LightTickInvestmentPortfolioFactEnvelope', 'LightTickInvestmentPortfolioHistoryEnvelope', 'LightTickInvestmentPortfolioFactsEnvelope', 'LightTickInvestmentPortfolioWorksEnvelope', 'LightTickInvestmentPortfolioWorkEnvelope', 'LightTickInvestmentPortfolioSavedEnvelope', 'LightTickInvestmentPortfolioSavedValuationEnvelope', 'LightTickInvestmentPortfolioValuationsEnvelope', 'LightTickInvestmentPortfolioBaselinesEnvelope', 'LightTickInvestmentPortfolioCalendar'],
    "lighttick/strategies.yaml": ['LightTickInvestmentStrategyConfig', 'LightTickInvestmentStrategyFields', 'LightTickInvestmentStrategyDefinition', 'LightTickInvestmentStrategyWrite', 'LightTickInvestmentStrategyRevision', 'LightTickInvestmentStrategyReference', 'LightTickInvestmentStrategyAxis', 'LightTickInvestmentStrategyFact', 'LightTickInvestmentStrategyReview', 'LightTickInvestmentStrategyCase', 'LightTickInvestmentStrategyRunRequest', 'LightTickInvestmentStrategyCalendar', 'LightTickInvestmentStrategySource', 'LightTickInvestmentStrategyPublicReview', 'LightTickInvestmentStrategyInput', 'LightTickInvestmentStrategyMetrics', 'LightTickInvestmentStrategyResult', 'LightTickInvestmentStrategyResultCase', 'LightTickInvestmentStrategyReport', 'LightTickInvestmentStrategyWork', 'LightTickInvestmentStrategySummary', 'LightTickInvestmentStrategyEquity', 'LightTickInvestmentStrategyTrade', 'LightTickInvestmentStrategyOrder', 'LightTickInvestmentStrategyPrice', 'LightTickInvestmentStrategyCasePage', 'LightTickInvestmentStrategyDefinitionPage', 'LightTickInvestmentStrategyRunPage', 'LightTickInvestmentStrategyHistory', 'LightTickInvestmentStrategyCatalog', 'LightTickInvestmentStrategyDefinitionEnvelope', 'LightTickInvestmentStrategyDefinitionPageEnvelope', 'LightTickInvestmentStrategyHistoryEnvelope', 'LightTickInvestmentStrategyWorkEnvelope', 'LightTickInvestmentStrategyRunPageEnvelope', 'LightTickInvestmentStrategyCasePageEnvelope', 'LightTickInvestmentStrategyCatalogEnvelope'],
    "lighttick/observations.yaml": ['LightTickInvestmentObservationSourceReference', 'LightTickInvestmentObservationBaseline', 'LightTickInvestmentObservationPredictionFields', 'LightTickInvestmentObservationFeedbackFields', 'LightTickInvestmentObservationMonitorFields', 'LightTickInvestmentObservationEventFields', 'LightTickInvestmentObservationMonitorRuntime', 'LightTickInvestmentObservationPredictionsEntry', 'LightTickInvestmentObservationPredictionsWrite', 'LightTickInvestmentObservationFeedbackEntry', 'LightTickInvestmentObservationFeedbackWrite', 'LightTickInvestmentObservationMonitorsEntry', 'LightTickInvestmentObservationMonitorsWrite', 'LightTickInvestmentObservationEventsEntry', 'LightTickInvestmentObservationEntry', 'LightTickInvestmentObservationPage', 'LightTickInvestmentObservationRevision', 'LightTickInvestmentObservationCancel', 'LightTickInvestmentObservationCorporateActionReview', 'LightTickInvestmentObservationSnapshotSelection', 'LightTickInvestmentObservationEvaluationRequest', 'LightTickInvestmentObservationCheckRequest', 'LightTickInvestmentObservationOutcome', 'LightTickInvestmentObservationEvaluationReport', 'LightTickInvestmentObservationCheckReport', 'LightTickInvestmentObservationWork', 'LightTickInvestmentObservationWorkSummary', 'LightTickInvestmentObservationWorkPage', 'LightTickInvestmentObservationCalibration', 'LightTickInvestmentObservationCatalog', 'LightTickInvestmentObservationEntryEnvelope', 'LightTickInvestmentObservationPageEnvelope', 'LightTickInvestmentObservationWorkEnvelope', 'LightTickInvestmentObservationWorkPageEnvelope', 'LightTickInvestmentObservationCalibrationEnvelope', 'LightTickInvestmentObservationCatalogEnvelope', 'LightTickInvestmentObservationSourcePreview', 'LightTickInvestmentObservationSourcePreviewEnvelope'],
    "lighttick/screening.yaml": ['LightTickInvestmentScreenMapping', 'LightTickInvestmentScreenCondition', 'LightTickInvestmentScreenRecipe', 'LightTickInvestmentScreenRuleFields', 'LightTickInvestmentScreenRuleReference', 'LightTickInvestmentScreenTemplateFields', 'LightTickInvestmentScreenRuleDefinition', 'LightTickInvestmentScreenRuleWrite', 'LightTickInvestmentScreenTemplateDefinition', 'LightTickInvestmentScreenTemplateWrite', 'LightTickInvestmentScreenDefinition', 'LightTickInvestmentScreenRevision', 'LightTickInvestmentScreenCancel', 'LightTickInvestmentScreenDefinitionPage', 'LightTickInvestmentScreenHistory', 'LightTickInvestmentScreenSecurityStatus', 'LightTickInvestmentScreenSourceSelection', 'LightTickInvestmentScreenRunRequest', 'LightTickInvestmentScreenDetail', 'LightTickInvestmentScreenEvaluation', 'LightTickInvestmentScreenReport', 'LightTickInvestmentScreenInput', 'LightTickInvestmentScreenWork', 'LightTickInvestmentScreenWorkSummary', 'LightTickInvestmentScreenRunPage', 'LightTickInvestmentScreenCatalog', 'LightTickInvestmentScreenDefinitionEnvelope', 'LightTickInvestmentScreenDefinitionPageEnvelope', 'LightTickInvestmentScreenHistoryEnvelope', 'LightTickInvestmentScreenWorkEnvelope', 'LightTickInvestmentScreenRunPageEnvelope', 'LightTickInvestmentScreenCatalogEnvelope'],
    "lighttick/materials.yaml": ['LightTickInvestmentMaterialWrite', 'LightTickInvestmentMaterialRevision', 'LightTickInvestmentMaterialEntry', 'LightTickInvestmentMaterialSummary', 'LightTickInvestmentMaterialReference', 'LightTickInvestmentMaterialPage', 'LightTickInvestmentMaterialHistory', 'LightTickInvestmentMaterialReferences', 'LightTickInvestmentMaterialEntryEnvelope', 'LightTickInvestmentMaterialPageEnvelope', 'LightTickInvestmentMaterialHistoryEnvelope', 'LightTickInvestmentMaterialReferencesEnvelope'],
    "lighttick/research-ai.yaml": ['LightTickInvestmentResearchAIRequest', 'LightTickInvestmentResearchAICommand', 'LightTickInvestmentResearchAIWork', 'LightTickInvestmentResearchAIPage', 'LightTickInvestmentResearchAIWorkEnvelope', 'LightTickInvestmentResearchAIPageEnvelope'],
    "lighttick/github-settings.yaml": ['LightTickGitHubSettings', 'LightTickGitHubWrite', 'LightTickGitHubTestWrite', 'LightTickGitHubCancel', 'LightTickGitHubTest', 'LightTickGitHubSettingsEnvelope', 'LightTickGitHubTestEnvelope', 'LightTickManagedCourseArchiveWrite', 'LightTickManagedCourseArchiveEnvelope'],
    "lighttick/personal-model.yaml": ['LightTickPersonalModelSettings', 'LightTickPersonalModelWrite', 'LightTickPersonalModelTestWrite', 'LightTickPersonalModelCancel', 'LightTickPersonalModelTest', 'LightTickPersonalModelSettingsEnvelope', 'LightTickPersonalModelTestEnvelope'],
    "common/lighttick-managed-repository-admin.yaml": ["LightTickManagedRepositoryWrite", "LightTickManagedRepositorySummary", "LightTickManagedRepositoryEnvelope"],
    "common/lighttick-market-admin.yaml": ["LightTickMarketCredentialWrite", "LightTickMarketCredentialSummary", "LightTickMarketCredentialEnvelope"],
    "yaohezi/api.yaml": ['YaoheziMeData', 'YaoheziHealthChallengeRequest', 'YaoheziHealthRecoveryRequest', 'YaoheziHealthBootstrapRequest', 'YaoheziHealthSessionRequest', 'YaoheziHealthRecoverRequest', 'YaoheziHealthEnrollRequest', 'YaoheziHealthInspectRequest', 'YaoheziHealthRevokeDeviceRequest', 'YaoheziHealthRotateKeysRequest', 'YaoheziHealthLogoutRequest', 'YaoheziHealthKeyCapsulesRequest', 'YaoheziHealthVerifyOperationRequest', 'YaoheziHealthRevision', 'YaoheziHealthKeyCapsule', 'YaoheziHealthInspectData', 'YaoheziHealthChallengeData', 'YaoheziHealthSessionData', 'YaoheziHealthRecoveryData', 'YaoheziHealthCloseSessionsRequest', 'YaoheziHealthCloseSessionsData'],
    "common/identity-auth.yaml": ['AccountSecuritySummary', 'IdentityChangeCreateRequest', 'IdentityChangeData', 'IdentityCodeRequest', 'IdentityCodeData', 'IdentityCurrentProofRequest', 'IdentityTargetProof', 'IdentityCompleteRequest', 'IdentityCompleteData', 'ThirdPartyCredential', 'ThirdPartyAuthorizationRequest', 'ThirdPartyAuthorizationData', 'ThirdPartyLoginRequest', 'ThirdPartyLoginData'],
    "common/auth.yaml": [
        "PasswordLoginRequest",
        "EmailCodeRequest",
        "SmsCodeRequest",
        "PasswordSmsCodeRequest",
        "EmailLoginRequest",
        "SmsLoginRequest",
        "OneClickLoginRequest",
        "SetPasswordRequest",
        "ResetPasswordRequest",
        "ResetPasswordBySmsRequest",
        "ChangePasswordRequest",
        "RegisterRequest",
        "RegisterBySmsRequest",
        "QrLoginCreateRequest",
        "RefreshRequest",
        "LogoutRequest",
        "AuthAcceptedData",
        "UserSummary",
        "AuthSessionData",
        "QrLoginCreateData",
        "QrLoginConfirmData",
        "QrLoginPollData",
    ],
    "common/users.yaml": [
        "AccountDeletionRequest",
        "AccountDeletionData",
        "CurrentUserData",
        "MembershipInfo",
    ],
    "common/analytics.yaml": [
        "AnalyticsEventInput",
        "AnalyticsBatchRequest",
        "AnalyticsAcceptedData",
    ],
    "common/files.yaml": [
        "FilePresignRequest",
        "FilePresignData",
        "FileConfirmRequest",
        "FileConfirmData",
    ],
    "common/logs.yaml": [
        "LogPolicyData",
        "LogPullTaskData",
        "LogAckRequest",
        "LogFailRequest",
        "LogUploadData",
        "LogNoDataAckData",
        "LogFailData",
    ],
    "common/notifications.yaml": [
        "NotificationSendRequest",
        "NotificationQueuedData",
    ],
    "ainovel/public-config.yaml": [
        "StoryIdeasData",
        "KickoffPublicConfig",
        "AINovelPublicConfig",
        "AINovelNotice",
        "AINovelAnnouncements",
        "PublicConfigData",
        "ReleaseVersion",
        "ReleaseUpdateArtifact",
        "ReleaseUpdateExperiment",
        "ReleaseUpdateReminderPolicy",
        "ReleaseUpdateTarget",
        "PublicReleaseUpdateConfig",
        "PublicReleaseUpdateData",
        "BillingPublicConfig",
        "RevenueCatPublicConfig",
    ],
    "ainovel/billing.yaml": [
        "AlipayCreateRequest",
        "AlipayOrder",
        "AlipayPayment",
        "AlipayCreateData",
        "AlipayQueryData",
        "AccountRegion",
        "BillingPlatform",
        "DistributionChannel",
        "BillingProvider",
        "BillingCatalogProvider",
        "BillingProductKey",
        "BillingTier",
        "SyncStatus",
        "Money",
        "BillingProduct",
        "BillingProductProvider",
        "CatalogData",
        "SyncData",
        "SyncRequest",
        "BillingProviderConflictData",
        "ErrorResponse",
    ],
    "ainovel/invitations.yaml": ["InvitationRedemptionRequest", "InvitationStatus", "InvitationRedemptionRecord"],
    "ainovel/credits.yaml": [
        "CreditMicros",
        "CreditsBalanceData",
    ],
    "ainovel/models.yaml": [
        "AiNovelModelSelection",
        "AiNovelPublicModel",
        "AiNovelModelCatalogData",
    ],
    "ainovel/statistics.yaml": [
        "AiNovelStatisticsData",
        "AiNovelStatisticsSnapshotRequest",
        "AiNovelStatisticsSnapshotResponse",
    ],
    "bodylog/api.yaml": [
        "BodyLogInvitationPreviewData",
        "BodyLogEffectiveEntitlement",
        "BodyLogPromotionalEntitlement",
        "BodyLogAccountEntitlementsData",
        "BodyLogUnifiedMission",
        "BodyLogUnifiedReward",
        "BodyLogCampaignParticipation",
        "BodyLogCampaign",
        "BodyLogCampaignClaimData",
        "BodyLogRetentionEventRequest",
        "BodyLogRetentionAssignment",
        "BodyLogProfileUpdateRequest",
        "BodyLogTargetUserRequest",
        "BodyLogReportRequest",
        "BodyLogLeaderboardJoinRequest",
        "BodyLogLeaderboardAggregateRequest",
        "BodyLogLeaderboardLeaveRequest",
        "BodyLogInvitationCreateRequest",
        "BodyLogInvitationAttributeRequest",
        "BodyLogInvitationProgressRequest",
        "BodyLogChallengeCreateRequest",
        "BodyLogChallengeResponseRequest",
        "BodyLogChallengeProgressRequest",
        "BodyLogAvatarKey",
        "BodyLogReportReason",
        "BodyLogChallengeTheme",
        "BodyLogProfileData",
        "BodyLogFriendData",
        "BodyLogFriendRequestRecordData",
        "BodyLogFriendRequestListItem",
        "BodyLogFriendRequestStatusData",
        "BodyLogBlockListItem",
        "BodyLogLeaderboardMembership",
        "BodyLogLeaderboardJoinData",
        "BodyLogLeaderboardEntry",
        "BodyLogLeaderboardData",
        "BodyLogInvitationCreateData",
        "BodyLogInvitationListItem",
        "BodyLogInvitationStatusData",
        "BodyLogInvitationAttributionData",
        "BodyLogInvitationProgressData",
        "BodyLogChallengeMemberData",
        "BodyLogChallengeData",
    ],
    "lighttick/api.yaml": [
        'LightTickIndependentReadingFeedback',
        'LightTickReadingAIEvidence',
        'LightTickReadingAISnapshot',
        'LightTickReadingAdoptWrite',
        'LightTickReadingArticle',
        'LightTickReadingArticleEnvelope',
        'LightTickReadingAsset',
        'LightTickReadingAssetEnvelope',
        'LightTickReadingAssetPage',
        'LightTickReadingAssetPageEnvelope',
        'LightTickReadingAssetSummary',
        'LightTickReadingBackupCreate',
        'LightTickReadingBackupDelete',
        'LightTickReadingBackupDeleted',
        'LightTickReadingBackupDeletedEnvelope',
        'LightTickReadingBackupManifest',
        'LightTickReadingBackupManifestEnvelope',
        'LightTickReadingBackupPage',
        'LightTickReadingBackupPageEnvelope',
        'LightTickReadingBackupPart',
        'LightTickReadingBackupPartEnvelope',
        'LightTickReadingBackupPartMetadata',
        'LightTickReadingBackupReceipt',
        'LightTickReadingBackupReceiptEnvelope',
        'LightTickReadingCandidate',
        'LightTickReadingCandidateReference',
        'LightTickReadingCatalogEntry',
        'LightTickReadingCatalogPage',
        'LightTickReadingCatalogPageEnvelope',
        'LightTickReadingCatalogSource',
        'LightTickReadingContent',
        'LightTickReadingDeleteRequest',
        'LightTickReadingDeleted',
        'LightTickReadingDeletedEnvelope',
        'LightTickReadingDeletionPreview',
        'LightTickReadingDeletionPreviewEnvelope',
        'LightTickReadingDraftWrite',
        'LightTickReadingEditions',
        'LightTickReadingEditionsEnvelope',
        'LightTickReadingEntryReference',
        'LightTickReadingErasureReceipt',
        'LightTickReadingErasureReceiptEnvelope',
        'LightTickReadingExport',
        'LightTickReadingExportEnvelope',
        'LightTickReadingFeedbackWrite',
        'LightTickReadingHistoryPage',
        'LightTickReadingHistoryPageEnvelope',
        'LightTickReadingImport',
        'LightTickReadingImportCandidate',
        'LightTickReadingImportDecision',
        'LightTickReadingImportScope',
        'LightTickReadingImportScopeEnvelope',
        'LightTickReadingIndependentAdoptWrite',
        'LightTickReadingIndependentArticleEnvelope',
        'LightTickReadingIndependentContent',
        'LightTickReadingIndependentDraftWrite',
        'LightTickReadingIndependentExportEnvelope',
        'LightTickReadingIndependentHistoryPageEnvelope',
        'LightTickReadingIndependentImport',
        'LightTickReadingIndependentLifecycleWrite',
        'LightTickReadingIndependentPageEnvelope',
        'LightTickReadingIndependentPositionWrite',
        'LightTickReadingIndependentPrivateWrite',
        'LightTickReadingIndependentVocabularyAdd',
        'LightTickReadingIndependentVocabularyDelete',
        'LightTickReadingIndependentVocabularyDetailEnvelope',
        'LightTickReadingIndependentVocabularyPageEnvelope',
        'LightTickReadingIndependentVocabularyResultEnvelope',
        'LightTickReadingIndependentVocabularyReviewWrite',
        'LightTickReadingIndependentVocabularyStateWrite',
        'LightTickReadingLifecycleWrite',
        'LightTickReadingMaterial',
        'LightTickReadingModelUsage',
        'LightTickReadingPage',
        'LightTickReadingPageEnvelope',
        'LightTickReadingPasteImportDecision',
        'LightTickReadingPositionWrite',
        'LightTickReadingPreferences',
        'LightTickReadingPreferencesEnvelope',
        'LightTickReadingPreferencesHistory',
        'LightTickReadingPreferencesHistoryEnvelope',
        'LightTickReadingPreferencesValue',
        'LightTickReadingPreferencesWrite',
        'LightTickReadingPrivate',
        'LightTickReadingPrivateWrite',
        'LightTickReadingProvenance',
        'LightTickReadingRecommendationCreate',
        'LightTickReadingRecommendationScope',
        'LightTickReadingRecommendationScopeEnvelope',
        'LightTickReadingSchedule',
        'LightTickReadingScheduleDay',
        'LightTickReadingScheduleDayEnvelope',
        'LightTickReadingScheduleEnvelope',
        'LightTickReadingSchedulePage',
        'LightTickReadingSchedulePageEnvelope',
        'LightTickReadingScheduleState',
        'LightTickReadingSelectedSource',
        'LightTickReadingSetup',
        'LightTickReadingSetupEnvelope',
        'LightTickReadingSource',
        'LightTickReadingSourceDelete',
        'LightTickReadingSourceEnvelope',
        'LightTickReadingSourceMetadata',
        'LightTickReadingSourceOption',
        'LightTickReadingSourcePage',
        'LightTickReadingSourcePageEnvelope',
        'LightTickReadingSourceRange',
        'LightTickReadingSourceWrite',
        'LightTickReadingVocabularyAdd',
        'LightTickReadingVocabularyDelete',
        'LightTickReadingVocabularyDetail',
        'LightTickReadingVocabularyDetailEnvelope',
        'LightTickReadingVocabularyEntry',
        'LightTickReadingVocabularyPage',
        'LightTickReadingVocabularyPageEnvelope',
        'LightTickReadingVocabularyResult',
        'LightTickReadingVocabularyResultEnvelope',
        'LightTickReadingVocabularyReview',
        'LightTickReadingVocabularyReviewWrite',
        'LightTickReadingVocabularyStateWrite',
        'LightTickReadingWork',
        'LightTickReadingWorkAdopt',
        'LightTickReadingWorkAdoptResult',
        'LightTickReadingWorkAdoptResultEnvelope',
        'LightTickReadingWorkCancel',
        'LightTickReadingWorkCreate',
        'LightTickReadingWorkDocument',
        'LightTickReadingWorkEnvelope',
        'LightTickReadingWorkExport',
        'LightTickReadingWorkOutput',
        'LightTickReadingWorkPage',
        'LightTickReadingWorkPageEnvelope',
        'LightTickReadingWorkReceipt',
        'LightTickReadingWorkReceiptEnvelope',
        'LightTickReadingWorkScope',
        'LightTickReadingWorkSummary',

        "LightTickBillingPlanStorage", "LightTickBillingPlan", "LightTickBillingBreakdownItem", "LightTickBillingStorageBreakdown", "LightTickBillingTopModule", "LightTickBillingStorageData", "LightTickBillingUsageData", "LightTickBillingSubscriptionState", "LightTickBillingSubscriptionData", "LightTickBillingSubscriptionEnvelope", "LightTickBillingStorageEnvelope", "LightTickBillingQuotaCheckRequest", "LightTickBillingQuotaData", "LightTickBillingQuotaEnvelope",
        "LightTickFormSectionWrite", "LightTickFormData", "LightTickFormSnapshot", "LightTickFormWrite", "LightTickFormClear", "LightTickFormExport", "LightTickFormEnvelope", "LightTickFormExportEnvelope",
        "LightTickInvestmentMaterialSource",
        "LightTickSearchHit",
        "LightTickSearchEnvelopeData",
        "LightTickSearchEnvelope",
        "LightTickTimelineItem",
        "LightTickTimelineEnvelopeData",
        "LightTickTimelineEnvelope",
        "LightTickWeeklyStats",
        "LightTickWeeklyRecord",
        "LightTickWeeklyTask",
        "LightTickWeeklyReflection",
        "LightTickWeeklyReviewData",
        "LightTickWeeklyReviewEnvelope",
        "LightTickNotificationSubscribeData",
        "LightTickNotificationSubscribeEnvelope",
        "LightTickNotificationSubscriptionsData",
        "LightTickNotificationSubscriptionsEnvelope",
        "LightTickLearningContinuationData",
        "LightTickLearningContinuationEnvelope",
        "LightTickLearningCheckinData",
        "LightTickLearningCheckinEnvelope",
        "LightTickBehaviorApplication",
        "LightTickBehaviorStats",
        "LightTickKnowledgeGraph",
        "LightTickReflectionAssistQuestion",
        "LightTickReflectionAssistSection",
        "LightTickReflectionAssistResult",
        'LightTickManualTaskReference',
        'LightTickConfirmedCondition',
        'LightTickDailyLimit',
        'LightTickContinuationGoal',
        'LightTickContinuationPlan',
        'LightTickReflectionSource',
        'LightTickReflectionData',
        'LightTickContinuationContext',
        'LightTickNextWeekAdviceRequest',
        'LightTickNextWeekAdviceWindow',
        'LightTickNextWeekAdviceRun',
        'LightTickNextWeekFact',
        'LightTickNextWeekSuggestedTask',
        'LightTickNextWeekDecisionRequest',
        'LightTickConditionCommand',
        'LightTickReviewAgreementCommand',
        "LightTickConditionReviewMove",
        "LightTickConditionReviewRequest",
        "LightTickConditionReviewApplyRequest",
        "LightTickConditionReviewPreviewData",
        "LightTickConditionReviewApplyData",
        "LightTickConditionReviewPreviewEnvelope",
        "LightTickConditionReviewApplyEnvelope",
        "LightTickConditionAdjustmentWindow",
        "LightTickConditionAdjustment",
        'LightTickConditionsLog',
        'LightTickConditionResult',
        'LightTickContinuationContextEnvelope',
        'LightTickConditionResultEnvelope',
        'LightTickAgreementSourceKind',
        'LightTickAgreementRevision',
        'LightTickAgreementEntry',
        'LightTickAgreementCommand',
        'LightTickAgreementCorrectionCommand',
        'LightTickAgreementRetractionCommand',
        'LightTickAgreementListEnvelope',
        'LightTickAgreementResultEnvelope',

        "LightTickManualAction",
        "LightTickManualDraft",
        "LightTickManualEdit",
        "LightTickManualConfirm",
        "LightTickManualTask",
        "LightTickManualPlan",
        "LightTickManualPlanEnvelope",
        "LightTickManualListEnvelope",
        "LightTickLocalGoal",
        "LightTickLocalAction",
        "LightTickLocalReflection",
        "LightTickLocalEvent",
        "LightTickLocalAdoption",
        "LightTickLocalMapping",
        "LightTickLocalReceipt",
        "LightTickLocalReceiptEnvelope",

        "LightTickRecord",
        "LightTickRecordSource",
        "LightTickRecordLinkTicketEnvelope",
        "LightTickRecordLinkStatusEnvelope",
        "LightTickRecordRecoveryEnvelope",
        "LightTickRecordWriteRequest",
        "LightTickRecordVersionRequest",
        "LightTickRecordEnvelope",
        "LightTickRecordPageEnvelope",
        "LightTickRecordVersionsEnvelope",
        "LightTickRecordHistoryEnvelope",
        "LightTickRecordExportEnvelope",

        'LightTickActionTarget',
        'LightTickPracticeFollowUpRequest',
        'LightTickPracticeFollowUpContextEnvelope',
        'LightTickPracticeSourceData',
        'LightTickPracticeSourceEnvelope',
        'LightTickActionCapabilities',
        'LightTickActionScheduleRequest',
        'LightTickActionCreateResult',
        'LightTickActionMutationResult',
        'LightTickActionScheduleResult',
        'LightTickActionFields',
        'LightTickActionCreateRequest',
        'LightTickActionProgress',
        'LightTickActionPlan',
        'LightTickActionExecution',
        'LightTickActionMutationRequest',
        'LightTickActionWorkspace',
        'LightTickLearningLessonSource',
        'LightTickLearningScheduleDraft',
        'LightTickLearningScheduleStop',
        'LightTickLearningScheduleCompletion',
        'LightTickLearningScheduleEnvelope',
        'LightTickLearningScheduleUpcomingEnvelope',
        'LightTickLearningScheduledLessonEnvelope',
        'LightTickLearningScheduleCompletionEnvelope',
        'LightTickNativeLearningAuthority',
        'LightTickNativeLearningAuthorityEnvelope',
        'LightTickNativeLearningCollection',
        'LightTickNativeLearningCollectionEnvelope',
        'LightTickNativeLearningCollectionWrite',
        'LightTickNativeLearningModule',
        'LightTickNativeLearningModules',
        'LightTickNativeLearningModulesEnvelope',
        'LightTickStudyNote',
        'LightTickStudyNoteWrite',
        'LightTickStudyNoteListItem',
        'LightTickStudyNoteList',
        'LightTickStudyNoteEnvelope',
        'LightTickNativeLearningCollections',
        'LightTickNativeLearningCollectionsEnvelope',
        'LightTickNativeLearningHistory',
        'LightTickNativeLearningHistoryEnvelope',
        'LightTickNativeLearningLesson',
        'LightTickNativeLearningLessons',
        'LightTickNativeLearningLessonsEnvelope',
        'LightTickNativeLearningModule',
        'LightTickNativeLearningModules',
        'LightTickNativeLearningModulesEnvelope',
        'LightTickNativeLearningPrivate',
        'LightTickNativeLearningPrivateEnvelope',
        'LightTickNativeLearningPrivateWrite',
        'LightTickNativeLearningPublication',
        'LightTickNativeLearningPublicationEnvelope',
        'LightTickNativeLearningPublish',
        'LightTickNativeLearningPublishEnvelope',
        'LightTickNativeLearningPublishWrite',
        'LightTickNativeLearningConsent',
        'LightTickNativeLearningConsentEnvelope',
        'LightTickNativeLearningConsentWrite',
        'LightTickNativeLearningSourceInput',
        'LightTickNativeLearningCollectedSource',
        'LightTickWorkReportRubric',
        'LightTickWorkReportFeedback',
        'LightTickWorkReportPractice',
        'LightTickWorkReportPracticeEnvelope',
        'LightTickTutorStarterEnvelope',
        'LightTickTutorPublication',
        'LightTickTutorTurnCreate',
        'LightTickTutorOutput',
        'LightTickTutorTurnsEnvelope',
        'LightTickTutorObservationCommand',
        'LightTickTutorObservationReceipt',
        'LightTickTutorObservationEnvelope',
        'LightTickLearningScheduleObservationSource',
        'LightTickLocalGenerationScene', 'LightTickLocalGenerationPrepare', 'LightTickLocalGenerationContract',
        'LightTickLocalGenerationPrepared', 'LightTickLocalGenerationResultWrite', 'LightTickLocalGenerationStatus',
        'LightTickGoalWorkspacePlan',
        'LightTickGoalWorkspaceResult',
        'LightTickGoalWorkspaceGoal',
        'LightTickGoalWorkspaceSnapshot',
        'LightTickEvidenceSource',
        'LightTickEvidenceSnapshot',
        'LightTickEvidenceFeedback',
        'LightTickLearningScheduleSuggestion',
        'LightTickLearningScheduleSuggestionOutput',
        'LightTickNativeLearningRouteFeedback',
        'LightTickNativeLearningRouteRefinementObservation',
        'LightTickNativeLearningWorkCreate',
        'LightTickNativeLearningRouteDraftOutput',
        'LightTickNativeLearningLessonDraftOutput',
        'LightTickLessonDesign',
        'LightTickLessonDesignCheck',
        'LightTickLessonSolvability',
        'LightTickNativeLearningWork',
        'LightTickNativeLearningWorkProgress',
        'LightTickNativeLearningWorkPage',
        'LightTickNativeLearningWorkCancel',
        'LightTickNativeLearningWorkAdopt',
        'LightTickNativeLearningWorkAdoption',
        'LightTickNativeLearningWorkEnvelope',
        'LightTickNativeLearningWorkPageEnvelope',
        'LightTickNativeLearningWorkAdoptionEnvelope',
        'LightTickReviewExport',
        'LightTickReviewExportEnvelope',
        'LightTickReviewSource',
        'LightTickReviewSourceEnvelope',
        'LightTickInvestmentFill',
        'LightTickInvestmentCash',
        'LightTickInvestmentLedgerInput',
        'LightTickInvestmentLedgerWrite',
        'LightTickInvestmentLedgerPosition',
        'LightTickInvestmentLedgerResult',
        'LightTickInvestmentLedgerReport',
        'LightTickInvestmentLedgerWork',
        'LightTickInvestmentLedgerEvent',
        'LightTickInvestmentLedgerPage',
        'LightTickInvestmentLedgerCancel',
        'LightTickInvestmentLedgerWorkEnvelope',
        'LightTickInvestmentLedgerPageEnvelope',
        "LightTickInvestmentResearchEvidence",
        "LightTickInvestmentResearchMarketSource",
        "LightTickInvestmentResearchWrite",
        "LightTickInvestmentResearchEntry",
        "LightTickInvestmentResearchRevision",
        "LightTickInvestmentResearchSummary",
        "LightTickInvestmentResearchPage",
        "LightTickInvestmentResearchHistory",
        "LightTickInvestmentResearchEntryEnvelope",
        "LightTickInvestmentResearchPageEnvelope",
        "LightTickInvestmentResearchHistoryEnvelope",
        'LightTickInvestmentMarketInput',
        'LightTickInvestmentMarketWrite',
        'LightTickInvestmentMarketBar',
        'LightTickInvestmentMarketIndicators',
        'LightTickInvestmentMarketDataset',
        'LightTickInvestmentMarketWork',
        'LightTickInvestmentMarketSnapshot',
        'LightTickInvestmentMarketSummary',
        'LightTickInvestmentMarketPage',
        'LightTickInvestmentMarketCapabilities',
        'LightTickInvestmentMarketWorkEnvelope',
        'LightTickInvestmentMarketSnapshotEnvelope',
        'LightTickInvestmentMarketPageEnvelope',
        'LightTickInvestmentMarketCapabilitiesEnvelope',
        'LightTickInvestmentInstrumentCandidate',
        'LightTickInvestmentInstrumentSearch',
        'LightTickInvestmentInstrumentSearchEnvelope',
        'LightTickInvestmentOpening',
        'LightTickInvestmentInstrumentWrite',
        'LightTickInvestmentInstrument',
        'LightTickInvestmentInstrumentCreate',
        'LightTickInvestmentInstrumentUpdate',
        'LightTickInvestmentAccountWrite',
        'LightTickInvestmentAccount',
        'LightTickInvestmentAccountStatus',
        'LightTickInvestmentInstruments',
        'LightTickInvestmentAccounts',
        'LightTickInvestmentInstrumentEnvelope',
        'LightTickInvestmentInstrumentCreateEnvelope',
        'LightTickInvestmentAccountEnvelope',
        'LightTickInvestmentInstrumentsEnvelope',
        'LightTickInvestmentAccountsEnvelope',
        'LightTickKnowledgeSource',
        'LightTickKnowledgeWrite',
        'LightTickKnowledgeEntry',
        'LightTickKnowledgeHistory',
        'LightTickReviewFact',
        'LightTickReviewSnapshot',
        'LightTickKnowledgeEntryEnvelope',
        'LightTickKnowledgeHistoryEnvelope',
        'LightTickReviewSnapshotEnvelope',
        'LightTickNativeLearningCourseBrief',
        'LightTickNativeLearningCourseLessonSpec',
        'LightTickNativeLearningCourseDocument',
        'LightTickNativeLearningRoute',
        'LightTickNativeLearningRoutes',
        'LightTickNativeLearningRouteWrite',
        'LightTickNativeLearningRouteVersion',
        'LightTickNativeLearningRoutePublishWrite',
        'LightTickNativeLearningRouteStatusWrite',
        'LightTickNativeLearningRouteLessonWrite',
        'LightTickNativeLearningRouteLessonPublish',
        'LightTickNativeLearningRouteFeedback',
        'LightTickNativeLearningRouteProgress',
        'LightTickNativeLearningRouteEnvelope',
        'LightTickNativeLearningRoutesEnvelope',
        'LightTickNativeLearningRouteVersionEnvelope',
        'LightTickNativeLearningRouteLessonPublishEnvelope',
        'LightTickNativeLearningRouteProgressEnvelope',
        'LightTickLearningPrivateEnvelope',
        'LightTickLearningPrivateCommand',
        'LightTickLearningLibraryEnvelope',
        'LightTickLearningLessonEnvelope',
        'LightTickLearningProgressEnvelope',
        'LightTickLearningProgress',
        'LightTickLearningPlanProgress',
        'LightTickLearningStageProgress',
        'LightTickActionReviewScope',
        'LightTickActionReviewRequest',
        'LightTickActionSummaryRequest',
        'LightTickActionReminderClaim',
        'LightTickGrowBridgeRequest',
        'LightTickActionHandoffEvent',
        'LightTickActionHandoffSnapshot',
        'LightTickActionHandoffReceipt',
        'LightTickActionSourceTarget',
        'LightTickActionSourceEvent',
        'LightTickActionSourceReceipt',
        'LightTickActionSourceContext',
        'LightTickActionWorkspaceEnvelope',

        "LightTickPlanningValue",
        "LightTickPlanningFramework",
        "LightTickPlanningContext",
        "LightTickPlanningSession",
        "LightTickPlanningSessionSummary",
        "LightTickPlanningSessionListEnvelope",
        "LightTickPlanningCreateRequest",
        "LightTickPlanningMessageRequest",
        "LightTickPlanningContextRequest",
        "LightTickPlanningDraftRequest",
        "LightTickPlanningConfirmRequest",
        "LightTickPlanningTaskEdit",
        "LightTickPlanningDraftEditRequest",
        "LightTickPlanningMutationData",
        "LightTickPlanningEnvelope",
        "LightTickPlanningMutationEnvelope",

        "LightTickCoachRunRequest",
        "LightTickFirstActionFeedback",
        "LightTickWeeklyCommitmentAvailability",
        "LightTickCommitmentState",
        "LightTickCommitmentStateEnvelope",
        "LightTickFirstActionData",
        "LightTickFirstActionEnvelope",
        "LightTickEvidenceRange",
        "LightTickFactFeedback",
        "LightTickExecutionFactsData",
        "LightTickChatMessage",
        "LightTickChatMessagesData",
        "LightTickChatIntentsData",
        "LightTickDnaInsight",
        "LightTickDnaInsightsData",
        "LightTickDnaFeedbackRequest",
        "LightTickFactsProposalRequest",
        "LightTickFactsProposalsData",
        "LightTickReviewRecommendation",
        "LightTickReviewActionState",
        "LightTickReviewActionView",
        "LightTickReviewActionsData",
        "LightTickReviewActionRequest",
        "LightTickReviewProposedPlan",
        "LightTickReviewActionResult",
        "LightTickRhythmSuggestion",
        "LightTickRhythmData",
        "LightTickRhythmFeedbackRequest",
        "LightTickRhythmFeedbackData",
        "LightTickId",
        "LightTickVersion",
        "LightTickTimestamp",
        "LightTickTimezone",
        "LightTickEnvelope",
        "LightTickPlanRescheduleTask",
        "LightTickPlanRescheduleData",
        "LightTickPlanRescheduleMove",
        "LightTickPlanRescheduleInput",
        "LightTickPlanRescheduleConfirm",
        "LightTickPlanReschedulePreview",
        "LightTickPlanRescheduleReceipt",
        "LightTickCaseReference",
        "LightTickCaseDetails",
        "LightTickCaseSnapshot",
        "LightTickCaseCourse",
        "LightTickCaseOwner",
        "LightTickCaseSnapshotPage",
        "LightTickCaseOwnerPage",
        "LightTickCaseEnrollmentPage",
        "LightTickCaseLessonRecord",
        "LightTickCaseEnrollment",
        "LightTickCasePreview",
        "LightTickCaseReceipt",
        "LightTickCaseCreate",
        "LightTickCaseEdit",
        "LightTickCaseSubmit",
        "LightTickCaseWithdraw",
        "LightTickCaseAdopt",
        "LightTickCaseAdoption",
        "LightTickCaseProgress",
        "LightTickRunEnvelope",
        "LightTickErrorEnvelope",
        "LightTickErrorCode",
        "LightTickErrorData",
        "LightTickConstraintViolation",
        "LightTickProfileData",
        "LightTickPlanningCapacityBudget",
        "LightTickPlanningCapacityWeek",
        "LightTickPlanningCapacityData",
        "LightTickPlanningCapacityUpdateRequest",
        "LightTickPlanningCapacityEnvelope",
        "LightTickPlanningCapacityPreviewWeek",
        "LightTickPlanningCapacityPreviewData",
        "LightTickPlanningCapacityPreviewEnvelope",
        "LightTickPlanningAgendaItem",
        "LightTickPlanningAgendaData",
        "LightTickPlanningAgendaEnvelope",
        "LightTickPlanningYearGoal",
        "LightTickPlanningYearMonth",
        "LightTickPlanningYearData",
        "LightTickPlanningYearEnvelope",
        "LightTickPlanningYearRoadmapChange",
        "LightTickPlanningYearConfirmRequest",
        "LightTickPlanningYearDraftRequest",
        "LightTickPlanningYearDraftOutput",
        "LightTickPlanningYearWeeklyTradeoff",
        "LightTickPlanningYearDraftData",
        "LightTickPlanningYearDraftEnvelope",
        "LightTickGoalRoadmapStageId",
        "LightTickGoalRoadmapStageDefinition",
        "LightTickGoalRoadmapOutcome",
        "LightTickGoalRoadmapPlan",
        "LightTickGoalRoadmapStage",
        "LightTickGoalRoadmapData",
        "LightTickGoalRoadmapEnvelope",
        "LightTickGoalRoadmapUpdateRequest",
        "LightTickGoalRoadmapOutcomeRequest",
        "LightTickStageArchiveItem",
        "LightTickStageArchiveEvidenceCoverage",
        "LightTickStageArchiveData",
        "LightTickStageArchiveEnvelope",
        "LightTickGoalSubjectId",
        "LightTickGoalSubjectDefinition",
        "LightTickGoalSubjectOutcome",
        "LightTickGoalSubjectUsage",
        "LightTickGoalSubjectWeek",
        "LightTickGoalSubject",
        "LightTickGoalSubjectData",
        "LightTickGoalSubjectEnvelope",
        "LightTickGoalSubjectUpdateRequest",
        "LightTickGoalSubjectOutcomeRequest",
        "LightTickProfileUpdateRequest",
        "LightTickPace",
        "LightTickNotificationPreferences",
        "LightTickOnboardingRequest",
        "LightTickStarterPreviewRequest",
        "LightTickStarterPreview",
        "LightTickStarterRequest",
        "LightTickTaskVariant",
        "LightTickTaskVariantDefinition",
        "LightTickStarterCandidate",
        "LightTickFirstActionRequest",
        "LightTickCommitmentMode",
        "LightTickCommitmentRequest",
        "LightTickAvailabilityWindow",
        "LightTickGoalStatus",
        "LightTickGoalData",
        "LightTickGoalConstraints",
        "LightTickGoalCreateRequest",
        "LightTickGoalUpdateRequest",
        "LightTickGoalLifecycleRequest",
        "LightTickGoalWorkspacePlan",
        "LightTickGoalWorkspaceMilestone",
        "LightTickGoalWorkspaceResultUpdate",
        "LightTickGoalWorkspaceResult",
        "LightTickGoalWorkspaceGoal",
        "LightTickGoalWorkspaceSnapshot",
        "LightTickPlanGranularity",
        "LightTickPlanStatus",
        "LightTickPlanRunRequest",
        "LightTickPlanData",
        "LightTickTaskStatus",
        "LightTickTaskDifficulty",
        "LightTickTaskData",
        "LightTickTaskDetailData",
        "LightTickTaskDetailEnvelope",
        "LightTickTaskExecutionProgress",
        "LightTickTaskWaitingForInput",
        "LightTickTaskRemainingEstimate",
        "LightTickTaskProgressRequest",
        "LightTickTaskProgressData",
        "LightTickTaskStepData",
        "LightTickVersionedCommandRequest",
        "LightTickTaskCompleteRequest",
        "LightTickSkipReason",
        "LightTickTaskSkipRequest",
        "LightTickTaskDeferRequest",
        "LightTickTaskRescheduleRequest",
        "LightTickTaskVariantRequest",
        "LightTickTodayData",
        "LightTickGrowthOverview",
        "LightTickGrowthWeek",
        "LightTickGrowthRecent",
        "LightTickGrowthHeatmap",
        "LightTickGrowthHeatmapDay",
        "LightTickGrowthDay",
        "LightTickGrowthTotals",
        "LightTickReadingBodyKind",
        "LightTickReadingGuideBasis",
        "LightTickReadingArticleSummary",
        "LightTickReadingArticleList",
        "LightTickReadingArticleDetail",
        "LightTickReadingGuide",
        "LightTickReadingState",
        "LightTickReadingFeedback",
        "LightTickReadingArticleView",
        "LightTickReadingArticleCreate",
        "LightTickReadingArticleCreateResult",
        "LightTickReadingArticleUpdate",
        "LightTickReadingStateCommand",
        "LightTickReadingFeedbackCommand",
        "LightTickReadingDailyItem",
        "LightTickReadingDaily",
        "LightTickReviewPeriod",
        "LightTickReviewStatus",
        "LightTickReviewRunRequest",
        "LightTickReviewData",
        "LightTickChangeProposalRunRequest",
        "LightTickProposalStatus",
        "LightTickChangeProposalData",
        "LightTickPlanDiffItem",
        "LightTickProposalImpact",
        "LightTickProposalRejectRequest",
        "LightTickRunKind",
        "LightTickRunStatus",
        "LightTickRunData",
        "LightTickSyncEntityType",
        "LightTickSyncAction",
        "LightTickSyncOperation",
        "LightTickSyncPushRequest",
        "LightTickSyncOperationStatus",
        "LightTickSyncOperationResult",
        "LightTickSyncPushData",
        "LightTickSyncChange",
        "LightTickSyncPullData",
        "LightTickDevicePlatform",
        "LightTickPushProvider",
        "LightTickDeviceUpsertRequest",
        "LightTickDeviceData",
        "LightTickRuntimeEnvironment",
        "LightTickAccountKind",
        "LightTickPublicFeatureFlags",
        "LightTickMinimumClientVersions",
        "LightTickPublicConfigData",
        "LightTickPublicConfigEnvelope",
        "LightTickGuestSessionRequest",
        "LightTickGuestSessionData",
        "LightTickGuestSessionEnvelope",
        "LightTickAccountSessionData",
        "LightTickAccountSessionEnvelope",
        "LightTickAccountUpgradeRequest",
        "LightTickTransferredResourceCounts",
        "LightTickAccountUpgradeData",
        "LightTickAccountUpgradeEnvelope",
        "LightTickAccountDeletionRequest",
        "LightTickAccountDeletionData",
        "LightTickAccountDeletionEnvelope",
        "LightTickPlanningAvailabilityData",
        "LightTickPlanningAvailabilityEnvelope",
        "LightTickPlanningAvailabilityUpdateRequest",
        "LightTickPlanningAvailabilityWeekdays",
        "LightTickPlanningRestData",
        "LightTickPlanningRestEnvelope",
        "LightTickPlanningRestUpdateRequest",
        "LightTickStageOutcomeEvidenceItem",
        "LightTickStageOutcomeEvidenceList",
        "LightTickStageOutcomeEvidenceListEnvelope",
        "LightTickStageOutcomeEvidenceTaskChoice",
        "LightTickStageOutcomeEvidenceWriteEnvelope",
        "LightTickStageOutcomeEvidenceWriteRequest",
        "LightTickStageOutcomeValue",
        "LightTickTaskPrerequisite",
        "LightTickTaskPrerequisiteData",
        "LightTickTaskPrerequisiteEnvelope",
        "LightTickTaskPrerequisiteUpdateRequest",
        "LightTickPlanningEstimateTask",
    ],
}

FROGSLEEP_SPECS: dict[str, list[str]] = {
    "frogsleep/api.yaml": [
        "BuddySupportContext",
        "BuddySupportSendRequest",
        "BuddySupportPermissionRequest",
        "BuddySupportResolveRequest",
        "BuddySupportAckRequest",
        "BuddySupportNote",
        "BuddySupportCapability",
        "BuddySupportPartner",
        "BuddySupportCenterData",
        "BuddySupportPageData",
        "BuddySupportOperation",
        "BuddySupportOperationData",
        "BuddySupportCapabilityData",
        "BuddySupportNoteData",
        "BuddySupportPermission",
        "BuddySupportPermissionData",
        "BuddySupportAckData",
        "FrogSleepPasswordLoginRequest",
        "FrogSleepEmailCodeRequest",
        "FrogSleepEmailLoginRequest",
        "FrogSleepEmailRegisterRequest",
        "FrogSleepPasswordResetRequest",
        "FrogSleepPasswordResetConfirmRequest",
        "FrogSleepPasswordChangeRequest",
        "FrogSleepTokenRefreshRequest",
        "FrogSleepDeviceRegisterRequest",
        "FrogSleepInviteCreateRequest",
        "FrogSleepInviteAcceptRequest",
        "BuddyInvitationCreateRequest",
        "BuddyInvitationTarget",
        "BuddyInvitationDeliveryStatus",
        "BuddyInvitationDomainResult",
        "BuddyInvitationDomainCommandRequest",
        "BuddyInvitationDomainDecisionResponse",
        "BuddyInvitationDelivery",
        "BuddyInvitationResponseRequest",
        "BuddySharingGrantUpdateRequest",
        "BuddyRelationshipSnapshot",
        "BuddyRelationshipCommandRequest",
        "BuddySharingSelectionRequest",
        "BuddyGroupCreateRequest",
        "BuddyGroupUpdateRequest",
        "BuddyGroupInviteRequest",
        "BuddyGroupRoleUpdateRequest",
        "BuddyNotificationPreferencesRequest",
        "BuddyStructuredShareRequest",
        "BuddyInteractionRequest",
        "BuddyJointActivityRequest",
        "FrogSleepSleepPreferencesRequest",
        "FrogSleepSharedSleepSessionRequest",
        "FrogSleepSharedSleepEventRequest",
        "FrogSleepSharedFocusMoment",
        "FrogSleepBuddyNotification",
        "FrogSleepFocusProfileRequest",
        "FrogSleepFocusSessionRequest",
        "FrogSleepFocusAchievementNotifyRequest",
        "FrogSleepFocusMessageRequest",
        "FrogSleepPersonalVersion",
        "FrogSleepPersonalSyncPage",
        "FrogSleepPersonalSyncState",
        "FrogSleepPersonalSyncError",
        "FrogSleepRawSleepEvent",
        "FrogSleepRawSleepSessionRequest",
        "FrogSleepRawSleepResponse",
        "FrogSleepPersonalPageResponse",
        "FrogSleepGuestSessionRequest",
        "FrogSleepGuestUpgradeRequest",
        "FrogSleepGuestUpgradeResult",
        "FrogSleepGuestUpgradeResponse",
        "FrogSleepGuestSessionResponse",
        "FrogSleepSleepReportRequest",
        "FrogSleepProgressSnapshotRequest",
        "FrogSleepEntitlementData",
        "FrogSleepEnvelope",
    ],
}

FROGSLEEP_BLOCK_BEGIN = "// BEGIN FROGSLEEP GENERATED CONTRACTS"
FROGSLEEP_BLOCK_END = "// END FROGSLEEP GENERATED CONTRACTS"
ALL_SPECS = {**SPECS, **FROGSLEEP_SPECS}

ALIASES: dict[str, str] = {
    "AuthSuccessPayload": "AuthSessionData",
    "CurrentUserDocument": "CurrentUserData",
    "PublicAppConfigDocument": "PublicConfigData",
    "QrLoginCreateResult": "QrLoginCreateData",
    "QrLoginConfirmResult": "QrLoginConfirmData",
    "QrLoginPollResult": "QrLoginPollData",
    "FilePresignResult": "FilePresignData",
    "FileConfirmResult": "FileConfirmData",
    "LogPolicyResult": "LogPolicyData",
    "LogPullTaskResult": "LogPullTaskData",
    "LogUploadResult": "LogUploadData",
    "LogNoDataAckResult": "LogNoDataAckData",
    "LogFailResult": "LogFailData",
}


def load_yaml(path: Path) -> dict[str, Any]:
    return yaml.safe_load(path.read_text())


def resolve_ref(schema: Any, current_path: Path, cache: dict[Path, dict[str, Any]]) -> Any:
    if isinstance(schema, dict) and "$ref" in schema:
        ref = schema["$ref"]
        if ref.startswith("#/"):
            doc = cache[current_path]
            target: Any = doc
            for part in ref[2:].split("/"):
                target = target[part]
            return resolve_ref(target, current_path, cache)
        rel_path, local_ref = ref.split("#", 1)
        target_path = (current_path.parent / rel_path).resolve()
        if target_path not in cache:
            cache[target_path] = load_yaml(target_path)
        target: Any = cache[target_path]
        for part in local_ref.lstrip("/").split("/"):
            target = target[part]
        return resolve_ref(target, target_path, cache)
    if isinstance(schema, dict):
        return {k: resolve_ref(v, current_path, cache) for k, v in schema.items()}
    if isinstance(schema, list):
        return [resolve_ref(v, current_path, cache) for v in schema]
    return schema


def has_type_shape(schema: dict[str, Any]) -> bool:
    return any(key in schema for key in ("type", "properties", "additionalProperties", "enum"))


def without_combinators(schema: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in schema.items() if key not in ("oneOf", "anyOf", "allOf")}


def parenthesize_type(value: str) -> str:
    if "\n" in value or " | " in value or " & " in value:
        return f"(\n{value}\n)"
    return value


def ts_object_type(schema: dict[str, Any], forced_required: set[str] | None = None) -> str:
    props = schema.get("properties", {})
    required = set(schema.get("required", [])) | (forced_required or set())
    lines: list[str] = ["{"]
    for key, value in props.items():
        optional = "" if key in required else "?"
        lines.append(f"  {json.dumps(key)}{optional}: {ts_type(value, key)};")
    for key in sorted(required - set(props.keys())):
        lines.append(f"  {json.dumps(key)}: unknown;")
    additional = schema.get("additionalProperties")
    if additional is True:
        lines.append('  [key: string]: unknown;')
    elif isinstance(additional, dict):
        lines.append(f"  [key: string]: {ts_type(additional, '')};")
    lines.append("}")
    return "\n".join(lines)


def ts_type_with_base(schema: Any, base_schema: dict[str, Any], name_hint: str = "") -> str:
    if not isinstance(schema, dict):
        return ts_type(schema, name_hint)
    if "required" in schema and not has_type_shape(schema):
        return ts_object_type(base_schema, set(schema.get("required", [])))
    merged = {**base_schema, **schema}
    if "properties" in base_schema or "properties" in schema:
        merged["properties"] = {**base_schema.get("properties", {}), **schema.get("properties", {})}
    if "required" in base_schema or "required" in schema:
        merged["required"] = sorted(set(base_schema.get("required", [])) | set(schema.get("required", [])))
    return ts_type(merged, name_hint)


def ts_type(schema: Any, name_hint: str = "") -> str:
    if not isinstance(schema, dict):
        return "unknown"

    if "enum" in schema:
        return " | ".join(json.dumps(v) for v in schema["enum"])

    if "oneOf" in schema:
        return " | ".join(ts_type(item, name_hint) for item in schema["oneOf"])

    if "anyOf" in schema:
        base_schema = without_combinators(schema)
        return " | ".join(
            parenthesize_type(ts_type_with_base(item, base_schema, name_hint))
            for item in schema["anyOf"]
        )

    if "allOf" in schema:
        base_schema = without_combinators(schema)
        parts: list[str] = []
        if has_type_shape(base_schema):
            parts.append(ts_type(base_schema, name_hint))
        parts.extend(ts_type_with_base(item, base_schema, name_hint) for item in schema["allOf"])
        return " & ".join(parenthesize_type(part) for part in parts)

    schema_type = schema.get("type")
    if isinstance(schema_type, list):
        mapped = []
        for item in schema_type:
            if item == "null":
                mapped.append("null")
            else:
                mapped.append(ts_type({"type": item}, name_hint))
        return " | ".join(mapped)

    if schema_type == "string":
        return "string"
    if schema_type == "integer" or schema_type == "number":
        return "number"
    if schema_type == "boolean":
        return "boolean"
    if schema_type == "array":
        return f"{parenthesize_type(ts_type(schema.get('items', {}), name_hint))}[]"
    if schema_type == "object" or "properties" in schema or "additionalProperties" in schema:
        return ts_object_type(schema)
    return "unknown"


def resolve_repository_root(value: str | None) -> Path:
    repository_root = (
        Path(value).resolve()
        if value
        else Path(__file__).resolve().parents[1]
    )
    if not (repository_root / "package.json").is_file():
        raise SystemExit(
            f"Zook repository root not found at {repository_root}; "
            "pass --repo-root explicitly"
        )
    return repository_root


def missing_spec_paths(openapi_root: Path, specs: dict[str, list[str]]) -> list[str]:
    return [rel_spec for rel_spec in specs if not (openapi_root / rel_spec).exists()]


def resolve_openapi_root(repository_root: Path) -> Path:
    openapi_root = repository_root / "api-contracts" / "openapi"
    missing_paths = missing_spec_paths(openapi_root, ALL_SPECS)
    if openapi_root.is_dir() and not missing_paths:
        return openapi_root
    missing_summary = ", ".join(missing_paths[:3]) or "contract directory"
    raise SystemExit(
        f"complete in-repository OpenAPI contracts not found at {openapi_root} "
        f"(missing {missing_summary})"
    )


def generate_contract_blocks(
    openapi_root: Path,
    specs: dict[str, list[str]],
) -> tuple[list[str], list[str]]:
    cache: dict[Path, dict[str, Any]] = {}
    blocks: list[str] = []
    generated_names: list[str] = []
    used_export_names: set[str] = set()

    for rel_spec, schema_names in specs.items():
        spec_path = (openapi_root / rel_spec).resolve()
        spec_prefix = rel_spec.replace("/", "_").replace(".yaml", "")
        if spec_path not in cache:
            cache[spec_path] = load_yaml(spec_path)
        doc = cache[spec_path]
        schemas = doc["components"]["schemas"]
        for schema_name in schema_names:
            resolved = resolve_ref(schemas[schema_name], spec_path, cache)
            export_name = schema_name
            if export_name in used_export_names:
                export_name = f"{spec_prefix}_{schema_name}"
            used_export_names.add(export_name)
            schema_const_name = f"{export_name}Schema"
            blocks.append(f"export const {schema_const_name} = {json.dumps(resolved, ensure_ascii=False, indent=2)} as const;")
            blocks.append("")
            blocks.append(f"export type {export_name} = {ts_type(resolved, export_name)};")
            blocks.append("")
            generated_names.append(export_name)

    return blocks, generated_names


def append_alias_blocks(blocks: list[str]) -> None:
    for alias, target in ALIASES.items():
        blocks.append(f"export type {alias} = {target};")
    blocks.append("")


def append_contract_names(blocks: list[str], names: list[str]) -> None:
    blocks.append(
        "export const GeneratedPublicContractNames = " +
        json.dumps(sorted(names), ensure_ascii=False, indent=2) +
        " as const;"
    )
    blocks.append("")


def render_contracts(openapi_root: Path) -> str:
    blocks: list[str] = [
        "// AUTO-GENERATED FILE. DO NOT EDIT.",
        "// Generated from api-contracts/openapi for Zook public API boundaries.",
        "",
    ]
    generated_blocks, generated_names = generate_contract_blocks(openapi_root, SPECS)
    frogsleep_blocks, frogsleep_names = generate_contract_blocks(openapi_root, FROGSLEEP_SPECS)
    blocks.extend(generated_blocks)
    append_alias_blocks(blocks)
    blocks.extend([
        FROGSLEEP_BLOCK_BEGIN,
        *frogsleep_blocks,
        FROGSLEEP_BLOCK_END,
        "",
    ])
    append_contract_names(blocks, generated_names + frogsleep_names)
    return "\n".join(blocks)


def write_or_check_output(out_path: Path, content: str, check: bool) -> None:
    if check:
        if not out_path.is_file() or out_path.read_text() != content:
            raise SystemExit(
                f"generated contracts are stale: {out_path}; "
                "run npm run generate:public-contracts"
            )
        return
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(content)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo-root")
    parser.add_argument("--out", required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    repository_root = resolve_repository_root(args.repo_root)
    openapi_root = resolve_openapi_root(repository_root)
    out_path = Path(args.out).resolve()
    write_or_check_output(out_path, render_contracts(openapi_root), args.check)


if __name__ == "__main__":
    main()
