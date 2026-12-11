/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Field sensitivity tiers, generated once from the data dictionary and kept by hand since.
 * LOW fields are omitted (LOW is the default). Drives tier-masking (see services/fieldVisibility.ts).
 * Counts: HIGH 12, MEDIUM 73.
 */
export type SensitivityTier = 'LOW' | 'MEDIUM' | 'HIGH';

// domainCode -> (extension field name -> tier). Unlisted fields are LOW.
export const FIELD_SENSITIVITY: Record<string, Record<string, 'MEDIUM' | 'HIGH'>> = {
  "PROCESS": {
    "dataSubjectCategories": "MEDIUM",
    "personalDataCategories": "MEDIUM",
    "hasSpecialCategoryData": "MEDIUM",
    "specialCategoryTypes": "MEDIUM",
    "specialCategoryLegalBasis": "MEDIUM"
  },
  "ASSET": {
    "value": "HIGH"
  },
  "VENDOR": {
    "contractValue": "HIGH",
    "incidentNotificationPeriod": "MEDIUM",
    "incidentContactEmail": "MEDIUM",
    "incidentContactPhone": "MEDIUM",
    "incidentReportingClause": "MEDIUM"
  },
  "RISK": {
    "riskSource": "HIGH",
    "riskEvent": "HIGH",
    "riskConsequence": "HIGH",
    "acceptanceJustification": "HIGH",
    "annualLossExpectancy": "HIGH",
    "singleLossExpectancy": "HIGH",
    "annualRateOccurrence": "HIGH"
  },
  "INCIDENT": {
    "severity": "MEDIUM",
    "occurredAt": "MEDIUM",
    "detectedAt": "MEDIUM",
    "resolvedAt": "MEDIUM",
    "rootCause": "MEDIUM",
    "lessonsLearned": "MEDIUM",
    "affectedSystems": "MEDIUM",
    "affectedUsers": "MEDIUM",
    "financialImpact": "MEDIUM",
    "isPersonalDataBreach": "MEDIUM",
    "breachType": "MEDIUM",
    "breachDescription": "MEDIUM",
    "breachDataCategories": "MEDIUM",
    "breachDataSubjects": "MEDIUM",
    "breachApproxRecords": "MEDIUM",
    "breachApproxSubjects": "MEDIUM",
    "breachConsequences": "MEDIUM",
    "breachMeasuresTaken": "MEDIUM",
    "breachMeasuresPlanned": "MEDIUM",
    "supervisoryNotified": "MEDIUM",
    "supervisoryNotifiedDate": "MEDIUM",
    "supervisoryAuthority": "MEDIUM",
    "supervisoryReference": "MEDIUM",
    "dataSubjectsNotified": "MEDIUM",
    "dataSubjectsNotifiedDate": "MEDIUM",
    "breachExemption": "MEDIUM",
    "breachExemptionReason": "MEDIUM",
    "doraClassification": "MEDIUM",
    "doraCriticalFunction": "MEDIUM",
    "doraFunctionAffected": "MEDIUM",
    "doraServiceAffected": "MEDIUM",
    "doraGeographicScope": "MEDIUM",
    "doraClientImpact": "MEDIUM",
    "doraFinancialImpact": "MEDIUM",
    "doraDataIntegrity": "MEDIUM",
    "doraReportStage": "MEDIUM",
    "doraInitialReportDate": "MEDIUM",
    "doraIntermediateReportDate": "MEDIUM",
    "doraFinalReportDate": "MEDIUM",
    "doraRegulatoryBody": "MEDIUM",
    "doraRegulatoryReference": "MEDIUM",
    "doraRecoveryTime": "MEDIUM",
    "doraRecoveryActions": "MEDIUM",
    "doraRootCauseIdentified": "MEDIUM",
    "doraPreventiveMeasures": "MEDIUM",
    "doraRecurrenceRisk": "MEDIUM",
    "doraExternalProviders": "MEDIUM",
    "doraEscalated": "MEDIUM",
    "doraEscalatedTo": "MEDIUM",
    "doraEscalationDate": "MEDIUM",
    "doraLessonsImplemented": "MEDIUM",
    "nis2Significant": "MEDIUM",
    "nis2EarlyWarningDate": "MEDIUM",
    "nis2NotificationDate": "MEDIUM",
    "nis2FinalReportDate": "MEDIUM",
    "nis2CrossBorder": "MEDIUM",
    "nis2CsirtNotified": "MEDIUM",
    "nis2CsirtName": "MEDIUM",
    "nis2SectorSpecificNotification": "MEDIUM"
  },
  "PROJECT": {
    "budget": "HIGH"
  },
  "DATA": {
    "isSpecialCategory": "MEDIUM",
    "specialCategoryType": "MEDIUM",
    "dataSubjectCategories": "MEDIUM"
  },
  "CUSTOMER": {
    "contactEmail": "MEDIUM",
    "contactPhone": "MEDIUM"
  },
  "PORTFOLIO": {
    "budgetHealth": "HIGH",
    "totalBudget": "HIGH"
  }
} as const;
