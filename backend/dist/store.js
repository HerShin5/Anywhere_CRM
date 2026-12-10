import { acquisitionOutcomeFeedback, agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, companyProfiles, competitors, customerActivities, customers, dailyReportComments, dailyReportPushConfigs, dailyReports, dealEvents, deals, examAttempts, examAssignments, examQuestionLinks, examQuestions, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, skillResources, leadActivities, leadSourceConfigs, leadSourceEvents, leads, memos, monthlySalesRecords, ocrJobs, planTemplates, planTasks, problems, providerCatalog, providerConnections, providerRequestLogs, providerResponseCache, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectExecutionAttempts, prospectExecutionCheckpoints, prospectExecutionEvents, prospectExecutionKernelStates, prospectExecutionLeases, prospectExecutionPages, prospectExecutionThrottleBuckets, prospectStrategySourcePositions, prospectProviderRequestAccountingEvidence, prospectProviderRequestAttemptBindings, prospectProviderRequestDispatches, prospectProviderRequestEvents, prospectProviderRequestLedgers, prospectSourceRawBatches, prospectSourceRawHits, prospectSourceRawRecords, organizations, organizationAcceptedIdentifiers, organizationIdentityClaims, organizationIdentityConflicts, organizationIdentityConflictReviews, organizationIdentityEvents, organizationIdentityResolutions, organizationAliasFacts, organizationCanonicalMappings, organizationRelationFacts, organizationSourceBindings, companyVerificationSnapshots, prospectContactChannels, prospectContactVerificationSnapshots, prospectContactabilityDecisions, prospectCandidateQualificationCheckpoints, prospectCandidateQualificationRevisions, prospectContacts, prospectCoverageEvents, prospectEvidence, prospectIcpAssessmentSnapshots, prospectIcpPolicySnapshots, prospectSuppressionEvents, prospectTouchpoints, outboundEmailLogs, emailClickEvents, procurementSignals, dealRecommendations, customerIntelligenceSuggestions, tenantProspects, prospectRunEvents, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectRunShards, prospectSearchRuns, prospectSuperSearchEvents, prospectSuperSearchMissions, prospectSuperSearchRounds, prospectSchedules, prospectStrategies, prospectStrategyEvents, prospectStrategySuggestions, marketTradeObservations, marketOpportunityBatches, marketOpportunitySnapshots, marketOpportunityCalculationEvents, reminders, salesRecordAudits, teams, todos, tradeDocuments, users, wecomMessages, wecomCommandEndpoints, wecomMemberBindings, wecomCommandReceipts, websiteOpportunities, whatsappBindings, whatsappMessages } from "./data.js";
import { convertProspectToCustomer } from "./prospect-customer-conversion.js";
import { convertProspectToLead } from "./prospect-lead-conversion.js";
import { applyProspectQualificationCommand } from "./prospect-qualification.js";
import { ensureProspectVerificationReport } from "./prospect-verification.js";
import { readProspectRunFeedMemory } from "./prospect-live-events.js";
import { mutateCustomerOwnershipMemory } from "./customer-public-pool.js";
import { buildLegacyCapabilitySnapshot } from "./iam/iam-capabilities.js";
import { createMemoryApprovalService } from "./iam/approval-service.js";
export const memoryStore = {
    mode: "memory",
    getIamCapabilitySnapshot: async (actor) => buildLegacyCapabilitySnapshot(actor),
    approvalOperations: createMemoryApprovalService(),
    users,
    companyProfiles,
    documentLetterheads: [],
    documentStamps: [],
    documentSignatures: [],
    documentDefaultProfiles: [],
    teamSystemSettings: [],
    teams,
    dailyReportPushConfigs,
    dailyReports,
    dailyReportComments,
    internalMessages,
    customers,
    customerOwnershipEvents: [],
    customerActivities,
    translationHistory: [],
    translationPreferences: [],
    mailTemplates: [],
    mcpApiKeys: [],
    mcpToolCallLogs: [],
    independentSites: [],
    sitePages: [],
    siteInquiries: [],
    siteVisits: [],
    siteOrderSyncs: [],
    customerAcquisitionSourceEvents: [],
    customerIntelligenceSuggestions,
    leads,
    leadActivities,
    leadSourceEvents,
    todos,
    deals,
    dealEvents,
    quoteHistory: [],
    reminders,
    knowledgeAssets,
    skillResources,
    exams,
    examQuestions,
    examQuestionLinks,
    examAttempts,
    examAssignments,
    examSnapshots,
    importExportJobs,
    tradeDocuments,
    tradeDocumentImportAnalyses: [],
    tradeDocumentRecognitionTemplates: [],
    wecomMessages,
    wecomCommandEndpoints,
    wecomMemberBindings,
    wecomCommandReceipts,
    ocrJobs,
    websiteOpportunities: websiteOpportunities.map((item) => ensureProspectVerificationReport(item)),
    aiModelConfigs,
    providerCatalog,
    providerConnections,
    providerRequestLogs,
    providerResponseCache,
    marketTradeObservations,
    marketOpportunityBatches,
    marketOpportunitySnapshots,
    marketOpportunityCalculationEvents,
    agentJobs,
    agentJobIdempotencyAliases,
    agentRuns: [],
    products: [],
    shipments: [],
    orders: [],
    orderItems: [],
    orderEvents: [],
    orderFiles: [],
    paymentRecords: [],
    logs: [],
    agentRunSteps: [],
    agentRunEvents: [],
    agentMissionCheckpoints: [],
    agentMemories: [],
    agentKnowledgeDocuments: [],
    agentTriggerRules: [],
    agentTriggerEvents: [],
    agentModelCalls: [],
    agentEvaluationRuns: [],
    outreachSequences: [],
    prospectOutreachBatches: [],
    prospectOutreachPlans: [],
    customerMaintenanceWatches: [],
    salesDistillations: [],
    salesPlaybookActivations: [],
    salesTrainingRuns: [],
    prospectCampaigns,
    prospectCampaignVersions,
    prospectCampaignEvents,
    prospectStrategies,
    prospectStrategyEvents,
    prospectSchedules,
    prospectSearchRuns,
    prospectSuperSearchMissions,
    prospectSuperSearchRounds,
    prospectSuperSearchEvents,
    prospectRunShards,
    prospectRunEvents,
    prospectRunQueueParentBindings,
    prospectRunQueueChildBindings,
    prospectExecutionKernelStates,
    prospectExecutionCheckpoints,
    prospectStrategySourcePositions,
    prospectExecutionLeases,
    prospectExecutionAttempts,
    prospectProviderRequestLedgers,
    prospectProviderRequestDispatches,
    prospectProviderRequestEvents,
    prospectProviderRequestAttemptBindings,
    prospectProviderRequestAccountingEvidence,
    prospectSourceRawBatches,
    prospectSourceRawRecords,
    prospectSourceRawHits,
    prospectCandidateProcessingStates: [],
    organizations,
    organizationIdentityClaims,
    organizationAcceptedIdentifiers,
    organizationIdentityResolutions,
    organizationSourceBindings,
    organizationIdentityConflicts,
    organizationIdentityConflictReviews,
    organizationCanonicalMappings,
    organizationAliasFacts,
    organizationRelationFacts,
    organizationIdentityEvents,
    tenantProspects,
    prospectCoverageEvents,
    prospectEvidence,
    prospectCandidateQualificationRevisions,
    prospectCandidateQualificationCheckpoints,
    companyVerificationSnapshots,
    prospectIcpPolicySnapshots,
    prospectIcpAssessmentSnapshots,
    prospectContacts,
    prospectContactChannels,
    prospectContactVerificationSnapshots,
    prospectSuppressionEvents,
    prospectContactabilityDecisions,
    prospectTouchpoints,
    outboundEmailLogs,
    emailClickEvents,
    procurementSignals,
    dealRecommendations,
    acquisitionOutcomeFeedback,
    prospectStrategySuggestions,
    prospectExecutionPages,
    prospectExecutionEvents,
    prospectExecutionThrottleBuckets,
    leadSourceConfigs,
    planTasks,
    planTemplates,
    problems,
    memos,
    competitors,
    peers: [],
    caseStudies,
    whatsappMessages,
    whatsappBindings,
    commissionProducts,
    commissionRules,
    monthlySalesRecords,
    salesRecordAudits,
    commissionCalculations,
    commissionItems,
    commissionExports,
    async persist() {
        // Memory mode intentionally keeps current in-process state only.
    },
    async persistProducts() {
        // Memory mode intentionally keeps current in-process state only.
    },
    async persistShipments() {
        // Memory mode intentionally keeps current in-process state only.
    },
    async persistLogs() {
        // Memory mode intentionally keeps current in-process state only.
    },
    async mutateCustomerOwnership(input) {
        return mutateCustomerOwnershipMemory(memoryStore, input);
    },
    async reloadOrganizationIdentityTeam() {
        // Memory mode already reads the current in-process identity state.
    },
    async reloadOrganizationIdentityConflictReviewTeam() {
        // Memory mode already reads the current in-process review state.
    },
    async reloadOrganizationRelationsTeam() {
        // Memory mode already reads the current in-process organization facts.
    },
    async reloadProspectCoverageTeam() {
        // Memory mode already reads the current in-process coverage state.
    },
    async convertProspectToLead(input) {
        const coverageSecret = process.env.PROSPECT_COVERAGE_MASTER_SECRET
            || process.env.ORGANIZATION_IDENTITY_MASTER_SECRET
            || "";
        return convertProspectToLead(memoryStore, {
            ...input,
            coverageSecret
        });
    },
    async convertProspectToCustomer(input) {
        const coverageSecret = process.env.PROSPECT_COVERAGE_MASTER_SECRET
            || process.env.ORGANIZATION_IDENTITY_MASTER_SECRET
            || "";
        return convertProspectToCustomer(memoryStore, {
            ...input,
            coverageSecret
        });
    },
    async applyProspectQualification(input) {
        return applyProspectQualificationCommand(memoryStore, input);
    },
    async reloadProspectQualificationTeam() {
        // Memory mode already reads the current in-process qualification state.
    },
    async readProspectRunFeed(input) {
        return readProspectRunFeedMemory(memoryStore, input);
    },
    async readBarrier(_maxAgeMs) {
        // Memory mode has no asynchronous persistence queue.
    },
    async close() {
        // Memory mode has no external resources.
    }
};
let activeStore = memoryStore;
export function getStore() {
    return activeStore;
}
export function setStore(store) {
    activeStore = store;
}
