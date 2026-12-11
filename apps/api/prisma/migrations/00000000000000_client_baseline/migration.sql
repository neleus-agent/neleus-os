-- Copyright (c) 2026 Omnitrex
-- SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-- Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
--
-- PostgreSQL database dump
--

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

--
-- Name: AccountType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AccountType" AS ENUM (
    'STANDARD',
    'DEMO'
);

--
-- Name: AgentKnowledgeKind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AgentKnowledgeKind" AS ENUM (
    'persona',
    'skill',
    'document'
);

--
-- Name: AgentLifecycle; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AgentLifecycle" AS ENUM (
    'planned',
    'in_progress',
    'ready_for_eval',
    'needs_rework',
    'passed',
    'live',
    'retired'
);

--
-- Name: AgentVisibility; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AgentVisibility" AS ENUM (
    'PRIVATE',
    'GROUP'
);

--
-- Name: ApiKeyAgentType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."ApiKeyAgentType" AS ENUM (
    'NONE',
    'CUSTOM',
    'CLAUDE',
    'CHATGPT',
    'COPILOT',
    'ZAPIER',
    'MAKE',
    'OTHER'
);

--
-- Name: ApiKeyScope; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."ApiKeyScope" AS ENUM (
    'NODES_READ',
    'NODES_WRITE',
    'STATUS_WRITE',
    'LINKS_READ',
    'LINKS_WRITE',
    'AUDIT_READ',
    'USERS_READ',
    'USERS_WRITE'
);

--
-- Name: AttachmentCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AttachmentCategory" AS ENUM (
    'DOCUMENT',
    'EVIDENCE',
    'POLICY',
    'CONTRACT',
    'REPORT',
    'IMAGE',
    'OTHER'
);

--
-- Name: CalendarMonth; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."CalendarMonth" AS ENUM (
    'JANUARY',
    'FEBRUARY',
    'MARCH',
    'APRIL',
    'MAY',
    'JUNE',
    'JULY',
    'AUGUST',
    'SEPTEMBER',
    'OCTOBER',
    'NOVEMBER',
    'DECEMBER'
);

--
-- Name: CompanySize; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."CompanySize" AS ENUM (
    'STARTUP',
    'SME',
    'MID_MARKET',
    'CORPORATE',
    'ENTERPRISE',
    'MULTINATIONAL'
);

--
-- Name: CustomFieldType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."CustomFieldType" AS ENUM (
    'TEXT',
    'TEXTAREA',
    'NUMBER',
    'DECIMAL',
    'CURRENCY',
    'DATE',
    'DATETIME',
    'BOOLEAN',
    'SELECT',
    'MULTI_SELECT',
    'EMAIL',
    'URL',
    'PHONE',
    'USER_REF',
    'NODE_REF'
);

--
-- Name: CustomerSource; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."CustomerSource" AS ENUM (
    'WEBSITE_CONTACT',
    'MANUAL',
    'REFERRAL',
    'OTHER'
);

--
-- Name: DispositionMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."DispositionMethod" AS ENUM (
    'ARCHIVE',
    'CRYPTO_SHRED',
    'MEDIA_DESTRUCTION'
);

--
-- Name: DispositionState; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."DispositionState" AS ENUM (
    'ACTIVE',
    'REVIEW_DUE',
    'ARCHIVED',
    'CRYPTO_SHREDDED',
    'DESTROYED'
);

--
-- Name: DomainRole; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."DomainRole" AS ENUM (
    'EDITOR',
    'VIEWER',
    'NONE'
);

--
-- Name: Edition; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."Edition" AS ENUM (
    'extended',
    'all'
);

--
-- Name: EmploymentType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."EmploymentType" AS ENUM (
    'FULL_TIME',
    'PART_TIME',
    'CONTRACTOR',
    'INTERN',
    'CONSULTANT'
);

--
-- Name: EuCountry; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."EuCountry" AS ENUM (
    'AT',
    'BE',
    'BG',
    'HR',
    'CY',
    'CZ',
    'DK',
    'EE',
    'FI',
    'FR',
    'DE',
    'GR',
    'HU',
    'IE',
    'IT',
    'LV',
    'LT',
    'LU',
    'MT',
    'NL',
    'PL',
    'PT',
    'RO',
    'SK',
    'SI',
    'ES',
    'SE',
    'UK',
    'US',
    'CH',
    'NO',
    'OTHER'
);

--
-- Name: ExtensionType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."ExtensionType" AS ENUM (
    'LEGAL',
    'PROCESS',
    'ASSET',
    'VENDOR',
    'RISK',
    'CONTROL',
    'INCIDENT',
    'AUDIT',
    'PROJECT',
    'TRAINING',
    'POLICY',
    'DATA',
    'CUSTOMER',
    'PRODUCT',
    'PORTFOLIO',
    'REPORT',
    'FINDING',
    'INDICATOR'
);

--
-- Name: Floor; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."Floor" AS ENUM (
    'GRC',
    'PERSONAL'
);

--
-- Name: GoldenSourceType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."GoldenSourceType" AS ENUM (
    'OMNITREX',
    'EXTERNAL'
);

--
-- Name: GroupDocumentCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."GroupDocumentCategory" AS ENUM (
    'CONTRACT',
    'AMENDMENT',
    'NDA',
    'SLA',
    'POLICY',
    'OTHER'
);

--
-- Name: LegalEntityType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."LegalEntityType" AS ENUM (
    'ZZP',
    'EENMANSZAAK',
    'VOF',
    'CV',
    'BV',
    'NV',
    'STICHTING',
    'COOPERATIE',
    'MAATSCHAP',
    'GMBH',
    'UG',
    'AG',
    'OHG',
    'KG',
    'GMBH_CO_KG',
    'SARL',
    'SAS',
    'SA_FR',
    'BV_BE',
    'NV_BE',
    'SARL_LU',
    'LTD',
    'PLC',
    'LLP',
    'LLC',
    'C_CORP',
    'S_CORP',
    'LP',
    'HOLDING',
    'TRUST',
    'FUND',
    'FOUNDATION',
    'COOPERATIVE_INTL',
    'BRANCH',
    'SUBSIDIARY'
);

--
-- Name: ModuleCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."ModuleCategory" AS ENUM (
    'COMPLIANCE',
    'OPERATIONS',
    'PRIVACY',
    'ANALYTICS',
    'INTEGRATION'
);

--
-- Name: ModuleRole; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."ModuleRole" AS ENUM (
    'ADMIN',
    'EDITOR',
    'VIEWER',
    'NONE'
);

--
-- Name: NodeAccessProvisioningMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAccessProvisioningMethod" AS ENUM (
    'MANUAL',
    'AUTOMATED',
    'HYBRID'
);

--
-- Name: NodeAggregationMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAggregationMethod" AS ENUM (
    'LATEST',
    'SUM',
    'AVG',
    'MAX'
);

--
-- Name: NodeAiConformityStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiConformityStatus" AS ENUM (
    'NOT_APPLICABLE',
    'PENDING',
    'IN_PROGRESS',
    'CERTIFIED',
    'NON_COMPLIANT',
    'REVIEW_NEEDED'
);

--
-- Name: NodeAiDatasetType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiDatasetType" AS ENUM (
    'TRAINING',
    'VALIDATION',
    'TESTING'
);

--
-- Name: NodeAiLifecyclePhase; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiLifecyclePhase" AS ENUM (
    'DEVELOPMENT',
    'TESTING',
    'DEPLOYMENT',
    'MONITORING',
    'RETIREMENT'
);

--
-- Name: NodeAiOversightDesign; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiOversightDesign" AS ENUM (
    'BUILT_IN',
    'BOLT_ON'
);

--
-- Name: NodeAiProviderRole; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiProviderRole" AS ENUM (
    'PROVIDER',
    'DEPLOYER',
    'IMPORTER',
    'DISTRIBUTOR'
);

--
-- Name: NodeAiRegistrationType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiRegistrationType" AS ENUM (
    'PROVIDER',
    'DEPLOYER'
);

--
-- Name: NodeAiRiskCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAiRiskCategory" AS ENUM (
    'UNACCEPTABLE',
    'HIGH_RISK',
    'LIMITED_RISK',
    'MINIMAL_RISK'
);

--
-- Name: NodeAssetType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAssetType" AS ENUM (
    'SYSTEM',
    'DATA',
    'PHYSICAL',
    'PERSONNEL',
    'INTANGIBLE'
);

--
-- Name: NodeAuditAction; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAuditAction" AS ENUM (
    'CREATED',
    'UPDATED',
    'ARCHIVED',
    'RESTORED',
    'LINKED',
    'UNLINKED',
    'DELETED',
    'MOVED',
    'ATTACHED',
    'DETACHED',
    'CHECKIN',
    'SUPERSEDE',
    'PRUNE',
    'LEGAL_HOLD_SET',
    'LEGAL_HOLD_LIFT',
    'QUARANTINE',
    'SHRED',
    'APPROVED',
    'SIGNED',
    'RATIFIED'
);

--
-- Name: NodeAuditType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAuditType" AS ENUM (
    'INTERNAL',
    'EXTERNAL',
    'REGULATORY'
);

--
-- Name: NodeAuthorityResponse; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAuthorityResponse" AS ENUM (
    'PENDING',
    'APPROVED',
    'APPROVED_WITH_CONDITIONS',
    'REJECTED',
    'NO_OBJECTION'
);

--
-- Name: NodeAutomationLevel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeAutomationLevel" AS ENUM (
    'MANUAL',
    'SEMI_AUTOMATED',
    'FULLY_AUTOMATED'
);

--
-- Name: NodeBreachExemption; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeBreachExemption" AS ENUM (
    'ENCRYPTED',
    'NO_HIGH_RISK',
    'PUBLIC_COMM',
    'DISPROPORTIONATE_EFFORT'
);

--
-- Name: NodeBreachType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeBreachType" AS ENUM (
    'CONFIDENTIALITY',
    'INTEGRITY',
    'AVAILABILITY'
);

--
-- Name: NodeCloudProvider; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeCloudProvider" AS ENUM (
    'AWS',
    'AZURE',
    'GCP',
    'ORACLE',
    'IBM',
    'ALIBABA',
    'DIGITAL_OCEAN',
    'HETZNER',
    'OVH',
    'SCALEWAY',
    'PRIVATE',
    'NONE',
    'OTHER'
);

--
-- Name: NodeComputationLanguage; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeComputationLanguage" AS ENUM (
    'SQL',
    'TYPESCRIPT',
    'PYTHON'
);

--
-- Name: NodeComputationMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeComputationMethod" AS ENUM (
    'SQL',
    'DERIVED',
    'FUNCTION',
    'MANUAL'
);

--
-- Name: NodeControlAutomationLevel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeControlAutomationLevel" AS ENUM (
    'NONE',
    'LOW',
    'MEDIUM',
    'HIGH',
    'FULL'
);

--
-- Name: NodeControlEffectiveness; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeControlEffectiveness" AS ENUM (
    'EFFECTIVE',
    'PARTIALLY_EFFECTIVE',
    'INEFFECTIVE'
);

--
-- Name: NodeControlMaturity; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeControlMaturity" AS ENUM (
    'LEVEL_0',
    'LEVEL_1',
    'LEVEL_2',
    'LEVEL_3',
    'LEVEL_4',
    'LEVEL_5'
);

--
-- Name: NodeControlNature; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeControlNature" AS ENUM (
    'MANUAL',
    'AUTOMATED',
    'HYBRID'
);

--
-- Name: NodeControlType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeControlType" AS ENUM (
    'PREVENTIVE',
    'DETECTIVE',
    'CORRECTIVE'
);

--
-- Name: NodeCountry; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeCountry" AS ENUM (
    'AT',
    'BE',
    'BG',
    'HR',
    'CY',
    'CZ',
    'DK',
    'EE',
    'FI',
    'FR',
    'DE',
    'GR',
    'HU',
    'IE',
    'IT',
    'LV',
    'LT',
    'LU',
    'MT',
    'NL',
    'PL',
    'PT',
    'RO',
    'SK',
    'SI',
    'ES',
    'SE',
    'UK',
    'US',
    'CH',
    'NO',
    'OTHER'
);

--
-- Name: NodeCriticality; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeCriticality" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);

--
-- Name: NodeCurrency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeCurrency" AS ENUM (
    'EUR',
    'USD',
    'GBP',
    'CHF',
    'SEK',
    'NOK',
    'DKK',
    'PLN',
    'CZK',
    'JPY',
    'CAD',
    'AUD'
);

--
-- Name: NodeCustomerType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeCustomerType" AS ENUM (
    'INDIVIDUAL',
    'BUSINESS',
    'GOVERNMENT',
    'NON_PROFIT'
);

--
-- Name: NodeDataClassification; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDataClassification" AS ENUM (
    'PUBLIC',
    'INTERNAL',
    'CONFIDENTIAL',
    'RESTRICTED',
    'SECRET'
);

--
-- Name: NodeDataElementType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDataElementType" AS ENUM (
    'STRING',
    'DECIMAL',
    'INTEGER',
    'DATE',
    'BOOLEAN'
);

--
-- Name: NodeDataLifecycleStage; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDataLifecycleStage" AS ENUM (
    'COLLECTION',
    'PROCESSING',
    'STORAGE',
    'SHARING',
    'ARCHIVAL',
    'DELETION'
);

--
-- Name: NodeDataQualityDimension; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDataQualityDimension" AS ENUM (
    'COMPLETENESS',
    'ACCURACY',
    'TIMELINESS',
    'UNIQUENESS',
    'VALIDITY',
    'CONSISTENCY'
);

--
-- Name: NodeDataType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDataType" AS ENUM (
    'PERSONAL',
    'FINANCIAL',
    'OPERATIONAL',
    'TECHNICAL',
    'AI_TRAINING',
    'RESEARCH',
    'MARKETING',
    'OTHER'
);

--
-- Name: NodeDatasetType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDatasetType" AS ENUM (
    'SOURCE',
    'INTEGRATED',
    'DASHBOARD'
);

--
-- Name: NodeDisposalMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDisposalMethod" AS ENUM (
    'DELETE',
    'ANONYMIZE',
    'PSEUDONYMIZE',
    'ARCHIVE'
);

--
-- Name: NodeDoraIncidentClass; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDoraIncidentClass" AS ENUM (
    'MAJOR',
    'SIGNIFICANT',
    'MINOR'
);

--
-- Name: NodeDoraReportStage; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDoraReportStage" AS ENUM (
    'INITIAL',
    'INTERMEDIATE',
    'FINAL'
);

--
-- Name: NodeDpoApproval; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDpoApproval" AS ENUM (
    'PENDING',
    'APPROVED',
    'APPROVED_WITH_CONDITIONS',
    'REJECTED'
);

--
-- Name: NodeDsrChannel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDsrChannel" AS ENUM (
    'EMAIL',
    'WEB_FORM',
    'LETTER',
    'PHONE',
    'IN_PERSON'
);

--
-- Name: NodeDsrOutcome; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDsrOutcome" AS ENUM (
    'FULFILLED',
    'PARTIALLY_FULFILLED',
    'REFUSED',
    'PENDING'
);

--
-- Name: NodeDsrType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeDsrType" AS ENUM (
    'ACCESS',
    'RECTIFICATION',
    'ERASURE',
    'RESTRICTION',
    'PORTABILITY',
    'OBJECTION',
    'AUTOMATED_DECISION'
);

--
-- Name: NodeFindingType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeFindingType" AS ENUM (
    'CONTROL_TEST',
    'AUDIT',
    'INCIDENT',
    'ASSESSMENT',
    'CODE_AUDIT'
);

--
-- Name: NodeFriaStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeFriaStatus" AS ENUM (
    'NOT_STARTED',
    'IN_PROGRESS',
    'COMPLETED',
    'REVIEW_NEEDED'
);

--
-- Name: NodeHumanOversightType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeHumanOversightType" AS ENUM (
    'HUMAN_IN_THE_LOOP',
    'HUMAN_ON_THE_LOOP',
    'HUMAN_IN_COMMAND'
);

--
-- Name: NodeImpactLevel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeImpactLevel" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);

--
-- Name: NodeIndicatorPolarity; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeIndicatorPolarity" AS ENUM (
    'HIGHER_IS_BETTER',
    'LOWER_IS_BETTER'
);

--
-- Name: NodeIndicatorType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeIndicatorType" AS ENUM (
    'KRI',
    'KCI',
    'KPI',
    'COMPLIANCE',
    'POLICY',
    'SLA',
    'DATA_QUALITY',
    'MATURITY'
);

--
-- Name: NodeIsoCyberConcept; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeIsoCyberConcept" AS ENUM (
    'IDENTIFY',
    'PROTECT',
    'DETECT',
    'RESPOND',
    'RECOVER'
);

--
-- Name: NodeIsoOperationalCapability; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeIsoOperationalCapability" AS ENUM (
    'GOVERNANCE',
    'ASSET_MANAGEMENT',
    'INFORMATION_PROTECTION',
    'HUMAN_RESOURCE_SECURITY',
    'PHYSICAL_SECURITY',
    'SYSTEM_AND_NETWORK_SECURITY',
    'APPLICATION_SECURITY',
    'SECURE_CONFIGURATION',
    'IDENTITY_AND_ACCESS_MANAGEMENT',
    'THREAT_AND_VULNERABILITY_MANAGEMENT',
    'CONTINUITY',
    'SUPPLIER_RELATIONSHIPS_SECURITY',
    'LEGAL_AND_COMPLIANCE',
    'INFORMATION_SECURITY_EVENT_MANAGEMENT',
    'INFORMATION_SECURITY_ASSURANCE'
);

--
-- Name: NodeIsoSecurityDomain; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeIsoSecurityDomain" AS ENUM (
    'GOVERNANCE_AND_ECOSYSTEM',
    'PROTECTION',
    'DEFENCE',
    'RESILIENCE'
);

--
-- Name: NodeIsoSecurityProperty; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeIsoSecurityProperty" AS ENUM (
    'CONFIDENTIALITY',
    'INTEGRITY',
    'AVAILABILITY'
);

--
-- Name: NodeLegalBasis; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeLegalBasis" AS ENUM (
    'CONSENT',
    'CONTRACT',
    'LEGAL_OBLIGATION',
    'VITAL_INTERESTS',
    'PUBLIC_TASK',
    'LEGITIMATE_INTERESTS'
);

--
-- Name: NodeLinkType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeLinkType" AS ENUM (
    'RELATES_TO',
    'CONSUMES',
    'PRODUCES',
    'DERIVES_FROM',
    'AGGREGATES',
    'PRESENTED_IN',
    'MONITORS',
    'RUNS_ON',
    'COMPENSATES',
    'RAISED_BY',
    'AFFECTS',
    'ESCALATES_TO',
    'FED_BY',
    'STORED_IN',
    'GOVERNS',
    'COMPUTED_BY'
);

--
-- Name: NodeNis2EntityType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeNis2EntityType" AS ENUM (
    'ESSENTIAL',
    'IMPORTANT'
);

--
-- Name: NodePersonType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodePersonType" AS ENUM (
    'LEGAL_PERSON',
    'NATURAL_PERSON'
);

--
-- Name: NodePersonalDataSource; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodePersonalDataSource" AS ENUM (
    'DATA_SUBJECT_DIRECT',
    'THIRD_PARTY',
    'PUBLIC_SOURCE',
    'PUBLICLY_AVAILABLE',
    'OTHER'
);

--
-- Name: NodePolicyReviewCycle; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodePolicyReviewCycle" AS ENUM (
    'MONTHLY',
    'QUARTERLY',
    'SEMI_ANNUAL',
    'ANNUAL'
);

--
-- Name: NodePriority; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodePriority" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);

--
-- Name: NodeProcessFrequency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeProcessFrequency" AS ENUM (
    'CONTINUOUS',
    'DAILY',
    'WEEKLY',
    'MONTHLY',
    'QUARTERLY',
    'ANNUALLY',
    'AD_HOC'
);

--
-- Name: NodeProcessType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeProcessType" AS ENUM (
    'CORE',
    'SUPPORT',
    'MANAGEMENT'
);

--
-- Name: NodeProductType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeProductType" AS ENUM (
    'PHYSICAL',
    'DIGITAL',
    'SERVICE',
    'SUBSCRIPTION',
    'FINANCIAL_PRODUCT'
);

--
-- Name: NodeRecordClass; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRecordClass" AS ENUM (
    'CONTROLLED_DOCUMENT',
    'RECORD'
);

--
-- Name: NodeRegion; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRegion" AS ENUM (
    'EMEA',
    'APAC',
    'AMERICAS',
    'NORTH_AMERICA',
    'LATIN_AMERICA',
    'EUROPE',
    'GLOBAL',
    'OTHER'
);

--
-- Name: NodeRegulator; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRegulator" AS ENUM (
    'DNB',
    'AFM',
    'BAFIN',
    'AMF',
    'ACPR',
    'FCA',
    'PRA',
    'CBI',
    'CSSF',
    'FSMA',
    'NBB',
    'FINMA',
    'ECB',
    'EBA',
    'ESMA',
    'EIOPA',
    'OTHER',
    'NONE'
);

--
-- Name: NodeRegulatoryReference; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRegulatoryReference" AS ENUM (
    'DORA_ART_5',
    'DORA_ART_6',
    'DORA_ART_8',
    'DORA_ART_9',
    'ISO27001_A5',
    'ISO27001_A6',
    'ISO27001_A7',
    'ISO27001_A8',
    'ISO31000',
    'GDPR_ART_32',
    'GDPR_ART_35',
    'NIS2_ART_21',
    'AI_ACT_ART_9',
    'OTHER'
);

--
-- Name: NodeRemediationStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRemediationStatus" AS ENUM (
    'NOT_STARTED',
    'IN_PROGRESS',
    'COMPLETED',
    'VERIFIED',
    'DEFERRED'
);

--
-- Name: NodeReportCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeReportCategory" AS ENUM (
    'REGULATORY',
    'RISK_MGMT',
    'MANAGEMENT',
    'OTHER'
);

--
-- Name: NodeReportType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeReportType" AS ENUM (
    'REGULATORY',
    'MANAGEMENT',
    'OPERATIONAL',
    'AD_HOC'
);

--
-- Name: NodeReportingFrequency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeReportingFrequency" AS ENUM (
    'DAILY',
    'WEEKLY',
    'MONTHLY',
    'QUARTERLY',
    'ANNUAL',
    'AD_HOC'
);

--
-- Name: NodeReviewFrequency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeReviewFrequency" AS ENUM (
    'MONTHLY',
    'QUARTERLY',
    'SEMI_ANNUAL',
    'ANNUAL'
);

--
-- Name: NodeRiskArea; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRiskArea" AS ENUM (
    'CREDIT',
    'MARKET',
    'LIQUIDITY',
    'OPERATIONAL',
    'OPERATIONAL_RESILIENCE',
    'INTEREST_RATE',
    'CONCENTRATION',
    'REPUTATIONAL',
    'STRATEGIC',
    'COMPLIANCE',
    'OTHER'
);

--
-- Name: NodeRiskCoverageDimension; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRiskCoverageDimension" AS ENUM (
    'BUSINESS_LINE',
    'LEGAL_ENTITY',
    'ASSET_TYPE',
    'INDUSTRY',
    'REGION'
);

--
-- Name: NodeRiskType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRiskType" AS ENUM (
    'STRATEGIC',
    'OPERATIONAL',
    'FINANCIAL',
    'COMPLIANCE',
    'REPUTATIONAL',
    'TECHNOLOGY'
);

--
-- Name: NodeRiskVelocity; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRiskVelocity" AS ENUM (
    'IMMEDIATE',
    'DAYS',
    'WEEKS',
    'MONTHS',
    'YEARS'
);

--
-- Name: NodeRoiContractType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRoiContractType" AS ENUM (
    'STANDALONE',
    'OVERARCHING',
    'SUBSEQUENT_OR_DEPENDENT',
    'OTHER'
);

--
-- Name: NodeRoiPossibility; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRoiPossibility" AS ENUM (
    'EASY',
    'DIFFICULT',
    'HIGHLY_COMPLEX',
    'IMPOSSIBLE',
    'NOT_ASSESSED'
);

--
-- Name: NodeRoiProviderType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRoiProviderType" AS ENUM (
    'ICT_THIRD_PARTY_SERVICE_PROVIDER',
    'CREDIT_INSTITUTION',
    'INVESTMENT_FIRM',
    'INSURANCE_UNDERTAKING',
    'OTHER_FINANCIAL_ENTITY',
    'NON_FINANCIAL_ENTITY',
    'OTHER'
);

--
-- Name: NodeRoiServiceType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeRoiServiceType" AS ENUM (
    'S01',
    'S02',
    'S03',
    'S04',
    'S05',
    'S06',
    'S07',
    'S08',
    'S09',
    'S10',
    'S11',
    'S12',
    'S13',
    'S14',
    'S15',
    'S16',
    'S17',
    'S18',
    'S19'
);

--
-- Name: NodeSecurityRating; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSecurityRating" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH'
);

--
-- Name: NodeSensitivityTier; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSensitivityTier" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH'
);

--
-- Name: NodeSeverity; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSeverity" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);

--
-- Name: NodeSoaStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSoaStatus" AS ENUM (
    'IMPLEMENTED',
    'PARTIALLY_IMPLEMENTED',
    'PLANNED',
    'NOT_APPLICABLE'
);

--
-- Name: NodeSourceType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSourceType" AS ENUM (
    'INTERNAL',
    'EXTERNAL',
    'THIRD_PARTY',
    'USER_PROVIDED',
    'PURCHASED',
    'SCRAPED'
);

--
-- Name: NodeSpecialCategoryLegalBasis; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSpecialCategoryLegalBasis" AS ENUM (
    'EXPLICIT_CONSENT',
    'EMPLOYMENT_LAW',
    'VITAL_INTERESTS',
    'FOUNDATION',
    'PUBLIC_BY_SUBJECT',
    'LEGAL_CLAIMS',
    'PUBLIC_INTEREST',
    'MEDICAL',
    'PUBLIC_HEALTH',
    'ARCHIVING'
);

--
-- Name: NodeSpecialCategoryType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSpecialCategoryType" AS ENUM (
    'RACIAL_ETHNIC',
    'POLITICAL_OPINIONS',
    'RELIGIOUS_BELIEFS',
    'TRADE_UNION',
    'GENETIC',
    'BIOMETRIC',
    'HEALTH',
    'SEX_LIFE',
    'CRIMINAL_CONVICTIONS'
);

--
-- Name: NodeStorageType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeStorageType" AS ENUM (
    'ON_PREMISE',
    'CLOUD',
    'HYBRID',
    'EDGE'
);

--
-- Name: NodeSubmissionMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSubmissionMethod" AS ENUM (
    'XBRL',
    'CSV',
    'PORTAL',
    'MANUAL',
    'API'
);

--
-- Name: NodeSystemType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeSystemType" AS ENUM (
    'SAAS',
    'ON_PREMISE',
    'HYBRID',
    'IAAS',
    'PAAS',
    'DESKTOP',
    'MOBILE',
    'EMBEDDED'
);

--
-- Name: NodeTaskType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTaskType" AS ENUM (
    'FEATURE',
    'BUG',
    'IMPROVEMENT',
    'COMPLIANCE',
    'REMEDIATION',
    'DOCUMENTATION',
    'RESEARCH'
);

--
-- Name: NodeTestingFrequency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTestingFrequency" AS ENUM (
    'CONTINUOUS',
    'MONTHLY',
    'QUARTERLY',
    'SEMI_ANNUAL',
    'ANNUAL'
);

--
-- Name: NodeTestingMethod; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTestingMethod" AS ENUM (
    'INQUIRY',
    'OBSERVATION',
    'INSPECTION',
    'REPERFORMANCE'
);

--
-- Name: NodeTlptStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTlptStatus" AS ENUM (
    'NOT_REQUIRED',
    'PLANNED',
    'IN_PROGRESS',
    'COMPLETED',
    'REMEDIATION'
);

--
-- Name: NodeTrainingType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTrainingType" AS ENUM (
    'ONLINE',
    'CLASSROOM',
    'HYBRID',
    'SELF_PACED'
);

--
-- Name: NodeTransferMechanism; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTransferMechanism" AS ENUM (
    'ADEQUACY_DECISION',
    'SCCS',
    'BCRS',
    'DEROGATION',
    'BINDING_AGREEMENT'
);

--
-- Name: NodeTreatmentStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTreatmentStatus" AS ENUM (
    'NOT_STARTED',
    'IN_PROGRESS',
    'COMPLETED'
);

--
-- Name: NodeTreatmentStrategy; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeTreatmentStrategy" AS ENUM (
    'ACCEPT',
    'MITIGATE',
    'TRANSFER',
    'AVOID'
);

--
-- Name: NodeUpdateFrequency; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeUpdateFrequency" AS ENUM (
    'REAL_TIME',
    'DAILY',
    'WEEKLY',
    'MONTHLY',
    'QUARTERLY',
    'ANNUALLY',
    'STATIC'
);

--
-- Name: NodeVendorCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeVendorCategory" AS ENUM (
    'CLOUD_PROVIDER',
    'SOFTWARE_VENDOR',
    'IT_SERVICES',
    'PROFESSIONAL_SERVICES',
    'FINANCIAL_SERVICES',
    'TELECOMMUNICATIONS',
    'DATA_PROVIDER',
    'SECURITY_PROVIDER',
    'INFRASTRUCTURE',
    'OUTSOURCING',
    'OTHER'
);

--
-- Name: NodeVendorTier; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeVendorTier" AS ENUM (
    'CRITICAL',
    'HIGH',
    'MEDIUM',
    'LOW'
);

--
-- Name: NodeWorkaroundCriticality; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NodeWorkaroundCriticality" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'CRITICAL'
);

--
-- Name: PiiPresence; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PiiPresence" AS ENUM (
    'UNKNOWN',
    'NONE',
    'PRESENT'
);

--
-- Name: PortfolioComplianceHealth; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PortfolioComplianceHealth" AS ENUM (
    'ON_TRACK',
    'AT_RISK',
    'BEHIND',
    'ACHIEVED'
);

--
-- Name: PortfolioGovernanceModel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PortfolioGovernanceModel" AS ENUM (
    'STEERING_COMMITTEE',
    'PMO',
    'EXECUTIVE_SPONSOR',
    'DELEGATED_AUTHORITY'
);

--
-- Name: PortfolioInvestmentCategory; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PortfolioInvestmentCategory" AS ENUM (
    'GROWTH',
    'COMPLIANCE',
    'OPERATIONAL',
    'INNOVATION',
    'RISK_REDUCTION'
);

--
-- Name: PortfolioReviewCadence; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PortfolioReviewCadence" AS ENUM (
    'WEEKLY',
    'BI_WEEKLY',
    'MONTHLY',
    'QUARTERLY',
    'ANNUAL'
);

--
-- Name: PreferenceType; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PreferenceType" AS ENUM (
    'TABLE_VIEW',
    'FILTER_PRESET',
    'DASHBOARD',
    'GRAPH_VIEW'
);

--
-- Name: ProposalStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."ProposalStatus" AS ENUM (
    'PENDING',
    'APPROVED',
    'REJECTED',
    'EXECUTED'
);

--
-- Name: RAGStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."RAGStatus" AS ENUM (
    'GREEN',
    'AMBER',
    'RED'
);

--
-- Name: RetentionBasis; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."RetentionBasis" AS ENUM (
    'BUSINESS_DEFAULT',
    'GDPR_STORAGE_LIMITATION',
    'STATUTORY',
    'LEGAL_BASIS'
);

--
-- Name: Role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."Role" AS ENUM (
    'ADMIN',
    'EDITOR',
    'VIEWER'
);

--
-- Name: SupplierKind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."SupplierKind" AS ENUM (
    'ai',
    'non_ai'
);

--
-- Name: neleus_node_search_document(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.neleus_node_search_document(p_node_id text) RETURNS tsvector
    LANGUAGE sql STABLE
    AS $$
  SELECT
      setweight(to_tsvector(neleus_search_config(), coalesce(n."name", '')),        'A')
   || setweight(to_tsvector(neleus_search_config(), coalesce(n."description", '')), 'B')
   || setweight(to_tsvector(neleus_search_config(), coalesce(n."notes", '')),       'C')
   || setweight(to_tsvector(neleus_search_config(), coalesce(w."body", '')),        'D')
  FROM "Node" n
  LEFT JOIN "NodeWorkingDoc" w ON w."nodeId" = n."id"
  WHERE n."id" = p_node_id;
$$;

--
-- Name: neleus_node_search_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.neleus_node_search_trigger() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  PERFORM public.neleus_refresh_node_search_document(NEW."id");
  RETURN NULL;
END;
$$;

--
-- Name: neleus_refresh_node_search_document(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.neleus_refresh_node_search_document(p_node_id text) RETURNS void
    LANGUAGE sql
    AS $$
  INSERT INTO "NodeSearchDocument" ("nodeId", "document", "updatedAt")
  VALUES (p_node_id, neleus_node_search_document(p_node_id), CURRENT_TIMESTAMP)
  ON CONFLICT ("nodeId") DO UPDATE
    SET "document" = EXCLUDED."document", "updatedAt" = EXCLUDED."updatedAt";
$$;

--
-- Name: neleus_search_config(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.neleus_search_config() RETURNS regconfig
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT 'english'::regconfig $$;

--
-- Name: neleus_workingdoc_search_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.neleus_workingdoc_search_trigger() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  -- On DELETE the node survives and its document must lose the body half, so refresh rather than
  -- delete. TG_OP is checked instead of assuming NEW exists, because it does not on DELETE.
  PERFORM public.neleus_refresh_node_search_document(
    CASE WHEN TG_OP = 'DELETE' THEN OLD."nodeId" ELSE NEW."nodeId" END
  );
  RETURN NULL;
END;
$$;

--
-- Name: refuse_owner_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_owner_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD."isOwner" THEN
    RAISE EXCEPTION 'OWNER_PROTECTED: the install owner cannot be deleted'
      USING ERRCODE = 'NLOWN';
  END IF;
  RETURN OLD;
END;
$$;

--
-- Name: refuse_owner_flag_clear(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_owner_flag_clear() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD."isOwner" AND NOT NEW."isOwner" THEN
    RAISE EXCEPTION 'OWNER_PROTECTED: the install owner flag cannot be cleared'
      USING ERRCODE = 'NLOWN';
  END IF;
  RETURN NEW;
END;
$$;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: Agent; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Agent" (
    id text NOT NULL,
    name text NOT NULL,
    title text,
    nicknames text[] DEFAULT ARRAY[]::text[],
    scope text,
    boundary text,
    connectors text[] DEFAULT ARRAY[]::text[],
    "rbacRead" text,
    "rbacWrite" text,
    "rbacPrivate" text,
    model text,
    enabled boolean DEFAULT false NOT NULL,
    reviewed boolean DEFAULT false NOT NULL,
    "personaPath" text,
    skills text[] DEFAULT ARRAY[]::text[],
    "departmentId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "groupId" text,
    "humanOwnerId" text,
    "maxClearanceTier" public."NodeSensitivityTier" DEFAULT 'MEDIUM'::public."NodeSensitivityTier" NOT NULL,
    visibility public."AgentVisibility" DEFAULT 'PRIVATE'::public."AgentVisibility" NOT NULL,
    status public."AgentLifecycle" DEFAULT 'planned'::public."AgentLifecycle" NOT NULL,
    "departmentNodeId" text,
    "councilSeat" boolean DEFAULT false NOT NULL,
    floors public."Floor"[] DEFAULT ARRAY[]::public."Floor"[] NOT NULL,
    "isMainAgent" boolean DEFAULT false NOT NULL,
    CONSTRAINT "Agent_main_is_grouped" CHECK (((NOT "isMainAgent") OR ("groupId" IS NOT NULL)))
);

--
-- Name: AgentDelegation; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentDelegation" (
    id text NOT NULL,
    "agentId" text NOT NULL,
    "userId" text NOT NULL,
    "groupId" text NOT NULL,
    "tokenHash" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    reason text,
    "createdById" text NOT NULL,
    "revokedAt" timestamp(3) without time zone,
    "lastUsedAt" timestamp(3) without time zone,
    "useCount" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: AgentDomainPermission; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentDomainPermission" (
    id text NOT NULL,
    "agentId" text NOT NULL,
    "domainCode" text NOT NULL,
    role public."DomainRole" DEFAULT 'NONE'::public."DomainRole" NOT NULL,
    "groupId" text NOT NULL,
    "grantedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "viaFloor" public."Floor",
    "viaFloorRole" public."DomainRole",
    CONSTRAINT "AgentDomainPermission_via_floor_pair" CHECK (((("viaFloor" IS NULL) = ("viaFloorRole" IS NULL)) AND ("viaFloorRole" IS DISTINCT FROM 'NONE'::public."DomainRole")))
);

--
-- Name: AgentEvalResult; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentEvalResult" (
    id text NOT NULL,
    "evalRunId" text NOT NULL,
    "questionId" text NOT NULL,
    lens text,
    total integer NOT NULL,
    pass boolean NOT NULL,
    verdict text
);

--
-- Name: AgentEvalRun; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentEvalRun" (
    id text NOT NULL,
    "agentId" text NOT NULL,
    "runId" text NOT NULL,
    "ranAt" timestamp(3) without time zone NOT NULL,
    "thresholdMin" integer,
    "thresholdMax" integer,
    "noZeroGroups" boolean DEFAULT true NOT NULL,
    "totalScore" integer NOT NULL,
    "maxScore" integer DEFAULT 30 NOT NULL,
    passed boolean NOT NULL,
    verdict text,
    "gradedBy" text,
    "crossGradeModel" text,
    "crossGradeMeanDelta" double precision,
    "crossGradeAgreement" text,
    "artifactPath" text NOT NULL,
    "scorecardSha" text,
    "supersededById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: AgentKnowledge; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentKnowledge" (
    id text NOT NULL,
    "agentId" text NOT NULL,
    kind public."AgentKnowledgeKind" NOT NULL,
    path text NOT NULL,
    sha256 text NOT NULL,
    bytes integer,
    "syncedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: AgentLifecycleEvent; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentLifecycleEvent" (
    id text NOT NULL,
    "agentId" text NOT NULL,
    "fromStatus" public."AgentLifecycle",
    "toStatus" public."AgentLifecycle" NOT NULL,
    "recommendedBy" text,
    "authorizedByUserId" text,
    reason text,
    at timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: AgentSpecVersion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AgentSpecVersion" (
    id text NOT NULL,
    "agentId" text NOT NULL,
    version integer NOT NULL,
    "personaPath" text,
    "personaSha256" text,
    "knowledgeSha256" text NOT NULL,
    "knowledgeFiles" integer NOT NULL,
    "specSha256" text NOT NULL,
    spec jsonb NOT NULL,
    "grantsSha256" text NOT NULL,
    grants jsonb NOT NULL,
    reason text NOT NULL,
    provenance jsonb,
    actor text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "prevHash" text,
    "entryHash" text,
    seq integer NOT NULL
);

--
-- Name: AgentSpecVersion_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."AgentSpecVersion_seq_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: AgentSpecVersion_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."AgentSpecVersion_seq_seq" OWNED BY public."AgentSpecVersion".seq;

--
-- Name: ApiKey; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ApiKey" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "groupId" text NOT NULL,
    name text NOT NULL,
    "keyHash" text NOT NULL,
    "keyPrefix" text NOT NULL,
    scopes text[],
    "agentType" public."ApiKeyAgentType" DEFAULT 'NONE'::public."ApiKeyAgentType" NOT NULL,
    description text,
    "isActive" boolean DEFAULT true NOT NULL,
    "expiresAt" timestamp(3) without time zone,
    "lastUsedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "revokedAt" timestamp(3) without time zone
);

--
-- Name: ApiKeyUsageDaily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ApiKeyUsageDaily" (
    id text NOT NULL,
    "apiKeyId" text NOT NULL,
    "groupId" text NOT NULL,
    date date NOT NULL,
    "totalRequests" integer DEFAULT 0 NOT NULL,
    "successCount" integer DEFAULT 0 NOT NULL,
    "errorCount" integer DEFAULT 0 NOT NULL,
    "avgResponseTimeMs" integer DEFAULT 0 NOT NULL,
    "totalRequestBytes" bigint DEFAULT 0 NOT NULL,
    "totalResponseBytes" bigint DEFAULT 0 NOT NULL
);

--
-- Name: ApiKeyUsageLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ApiKeyUsageLog" (
    id text NOT NULL,
    "apiKeyId" text NOT NULL,
    "groupId" text NOT NULL,
    method text NOT NULL,
    path text NOT NULL,
    "statusCode" integer NOT NULL,
    "responseTimeMs" integer NOT NULL,
    "requestBodySize" integer DEFAULT 0 NOT NULL,
    "responseBodySize" integer DEFAULT 0 NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: AuditLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AuditLog" (
    id text NOT NULL,
    "groupId" text,
    "userId" text,
    action text NOT NULL,
    "entityType" text,
    "entityId" text,
    details jsonb,
    "ipAddress" text,
    "userAgent" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "prevHash" text,
    "entryHash" text,
    seq integer NOT NULL
);

--
-- Name: AuditLog_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."AuditLog_seq_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: AuditLog_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."AuditLog_seq_seq" OWNED BY public."AuditLog".seq;

--
-- Name: AuthCode; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AuthCode" (
    id text NOT NULL,
    code text NOT NULL,
    "codeHash" text,
    "userId" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "usedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: ControlTestRecord; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ControlTestRecord" (
    id text NOT NULL,
    "controlInfoId" text NOT NULL,
    "testDate" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "testerId" text,
    "testingMethod" public."NodeTestingMethod",
    "sampleSize" integer,
    "exceptionsFound" integer DEFAULT 0 NOT NULL,
    "designEffectiveness" public."NodeControlEffectiveness" NOT NULL,
    "operatingEffectiveness" public."NodeControlEffectiveness" NOT NULL,
    "testConclusion" text,
    "evidenceCollected" text,
    "evidenceUrl" text,
    "remediationRequired" boolean DEFAULT false NOT NULL,
    "remediationNotes" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: CustomEnumValue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CustomEnumValue" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "enumName" text NOT NULL,
    value text NOT NULL,
    label text NOT NULL,
    description text,
    color text,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: CustomField; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CustomField" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "domainCode" text NOT NULL,
    "extensionType" text NOT NULL,
    key text NOT NULL,
    label text NOT NULL,
    type text NOT NULL,
    section text DEFAULT 'Custom Fields'::text NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    options jsonb,
    "isRequired" boolean DEFAULT false NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "helpText" text,
    placeholder text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: CustomFieldDefinition; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CustomFieldDefinition" (
    id text NOT NULL,
    "groupLayerConfigId" text,
    "groupId" text NOT NULL,
    "domainCode" text NOT NULL,
    "fieldKey" text NOT NULL,
    "fieldLabel" text NOT NULL,
    "fieldType" public."CustomFieldType" NOT NULL,
    "isRequired" boolean DEFAULT false NOT NULL,
    "defaultValue" jsonb,
    options jsonb,
    "minLength" integer,
    "maxLength" integer,
    "minValue" double precision,
    "maxValue" double precision,
    pattern text,
    "helpText" text,
    "showInTable" boolean DEFAULT true NOT NULL,
    "showInDetail" boolean DEFAULT true NOT NULL,
    "showInForm" boolean DEFAULT true NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "columnWidth" integer,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: CustomFieldNodeValue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CustomFieldNodeValue" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "customFieldId" text NOT NULL,
    "textValue" text,
    "numberValue" double precision,
    "booleanValue" boolean,
    "dateValue" timestamp(3) without time zone,
    "jsonValue" jsonb
);

--
-- Name: CustomFieldValue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."CustomFieldValue" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "fieldDefinitionId" text NOT NULL,
    value jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: Department; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Department" (
    id text NOT NULL,
    name text NOT NULL,
    scope text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: Document; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Document" (
    id text NOT NULL,
    title text NOT NULL,
    kind text,
    ref text,
    "agentId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: DomainDefinition; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."DomainDefinition" (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    "pluralName" text NOT NULL,
    description text,
    icon text,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "isHierarchical" boolean DEFAULT true NOT NULL,
    "maxLayers" integer DEFAULT 7 NOT NULL,
    "isCore" boolean DEFAULT true NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    floor public."Floor" NOT NULL
);

--
-- Name: DomainPrincipal; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."DomainPrincipal" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "domainId" text NOT NULL,
    "humanOwnerId" text NOT NULL,
    "agenticPrimaryId" text,
    "humanSecondaryId" text,
    "agenticSecondaryId" text,
    "assignedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    rationale text,
    "rationaleUpdatedAt" timestamp(3) without time zone
);

--
-- Name: DomainTemplate; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."DomainTemplate" (
    id text NOT NULL,
    "domainId" text NOT NULL,
    name text NOT NULL,
    description text,
    "recommendedForSize" public."CompanySize"[],
    "recommendedForIndustry" text[],
    "layerConfig" jsonb NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: EmailVerificationToken; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."EmailVerificationToken" (
    id text NOT NULL,
    "tokenHash" text NOT NULL,
    "userId" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "usedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: EvidenceEncryptionKey; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."EvidenceEncryptionKey" (
    id text NOT NULL,
    "attachmentId" text NOT NULL,
    "wrappedDek" text NOT NULL,
    "dekIv" text NOT NULL,
    "dekAuthTag" text NOT NULL,
    provider text NOT NULL,
    "keyVersion" text,
    "destroyedAt" timestamp(3) without time zone,
    "destroyedById" text,
    "shredReason" text,
    "copyDestructionAttestedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: EvidenceQuarantine; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."EvidenceQuarantine" (
    id text NOT NULL,
    "attachmentId" text NOT NULL,
    "groupId" text NOT NULL,
    "expectedSha256" text NOT NULL,
    "actualSha256" text NOT NULL,
    "detectedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "acknowledgedAt" timestamp(3) without time zone,
    "acknowledgedById" text,
    "resolutionNote" text
);

--
-- Name: FloorSteward; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."FloorSteward" (
    id text NOT NULL,
    "userId" text NOT NULL,
    floor public."Floor" NOT NULL,
    "groupId" text NOT NULL,
    "assignedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: Group; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Group" (
    id text NOT NULL,
    name text NOT NULL,
    code text NOT NULL,
    "omnitrexIdPrefix" text,
    description text,
    "primaryContact" text,
    "contactEmail" text,
    "contactPhone" text,
    "streetAddress" text,
    "postalCode" text,
    city text,
    country text,
    "logoUrl" text,
    "vatNumber" text,
    "registrationNumber" text,
    "leiCode" text,
    jurisdiction text,
    "regulatoryBody" text,
    "incorporationDate" timestamp(3) without time zone,
    "isSubsidiary" boolean DEFAULT false NOT NULL,
    "parentCompanyName" text,
    "parentCompanyRegNo" text,
    "parentRelationship" text,
    "companySize" text,
    "employeeIdLabel" text DEFAULT 'Employee ID'::text NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    settings jsonb
);

--
-- Name: GroupDocument; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."GroupDocument" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "fileName" text NOT NULL,
    "fileType" text NOT NULL,
    "fileSize" integer NOT NULL,
    "storagePath" text NOT NULL,
    category public."GroupDocumentCategory" NOT NULL,
    description text,
    "expiryDate" timestamp(3) without time zone,
    "encryptionMetadata" jsonb,
    "isEncrypted" boolean DEFAULT false NOT NULL,
    "uploadedById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: GroupDomainConfig; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."GroupDomainConfig" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "domainId" text NOT NULL,
    "isEnabled" boolean DEFAULT true NOT NULL,
    "customLabel" text,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "goldenSource" public."GoldenSourceType" DEFAULT 'EXTERNAL'::public."GoldenSourceType" NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: GroupLayerConfig; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."GroupLayerConfig" (
    id text NOT NULL,
    "groupDomainConfigId" text NOT NULL,
    level integer NOT NULL,
    code text NOT NULL,
    "singularLabel" text NOT NULL,
    "pluralLabel" text NOT NULL,
    "headLabel" text NOT NULL,
    "extensionType" public."ExtensionType",
    "isEnabled" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: GroupLegalRepresentative; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."GroupLegalRepresentative" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    name text NOT NULL,
    email text,
    phone text,
    role text,
    "isPrimary" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: GroupModuleConfig; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."GroupModuleConfig" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "moduleId" text NOT NULL,
    "isEnabled" boolean DEFAULT true NOT NULL,
    settings jsonb,
    "enabledAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "expiresAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: HiddenSystemEnumValue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."HiddenSystemEnumValue" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "enumName" text NOT NULL,
    value text NOT NULL
);

--
-- Name: InstallLicence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."InstallLicence" (
    id text DEFAULT 'install'::text NOT NULL,
    inst text NOT NULL,
    "lastSeen" timestamp(3) without time zone NOT NULL,
    tokens jsonb DEFAULT '[]'::jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: LayerDefinition; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."LayerDefinition" (
    id text NOT NULL,
    "domainId" text NOT NULL,
    level integer NOT NULL,
    code text NOT NULL,
    "singularLabel" text NOT NULL,
    "pluralLabel" text NOT NULL,
    "headLabel" text NOT NULL,
    description text,
    "extensionType" public."ExtensionType",
    "recommendedFor" public."CompanySize"[],
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: LayerSequenceCounter; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."LayerSequenceCounter" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "domainCode" text NOT NULL,
    "layerCode" text NOT NULL,
    "lastValue" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: ModuleDefinition; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ModuleDefinition" (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    description text,
    icon text,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    category public."ModuleCategory" NOT NULL,
    "isCore" boolean DEFAULT false NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "isBeta" boolean DEFAULT false NOT NULL,
    "requiredDomains" text[],
    "requiredModules" text[],
    "hasSidebarEntry" boolean DEFAULT true NOT NULL,
    "hasConfigPanel" boolean DEFAULT true NOT NULL,
    "hasPublicRoutes" boolean DEFAULT false NOT NULL,
    version text DEFAULT '1.0.0'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: Node; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Node" (
    id text NOT NULL,
    "omnitrexId" text NOT NULL,
    "groupLayerConfigId" text NOT NULL,
    "groupId" text NOT NULL,
    "domainCode" text NOT NULL,
    "layerLevel" integer NOT NULL,
    "layerCode" text,
    "parentId" text,
    name text NOT NULL,
    "sourceId" text NOT NULL,
    "sourceSystem" text,
    description text,
    notes text,
    "descriptionEncrypted" jsonb,
    "notesEncrypted" jsonb,
    region text,
    "orgUnitNodeId" text,
    "headId" text,
    "assigneeId" text,
    "delegateId" text,
    "statusValue" text,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "createdById" text NOT NULL,
    "modifiedById" text NOT NULL,
    "agentAssigneeId" text,
    "recordClass" public."NodeRecordClass" DEFAULT 'RECORD'::public."NodeRecordClass" NOT NULL,
    "informationClassification" public."NodeDataClassification" DEFAULT 'INTERNAL'::public."NodeDataClassification" NOT NULL,
    "piiPresence" public."PiiPresence" DEFAULT 'UNKNOWN'::public."PiiPresence" NOT NULL,
    "legalHold" boolean DEFAULT false NOT NULL,
    "legalHoldReason" text,
    "legalHoldPlacedById" text,
    "legalHoldPlacedAt" timestamp(3) without time zone,
    "agentSecondaryId" text,
    criticality public."NodeCriticality" DEFAULT 'MEDIUM'::public."NodeCriticality" NOT NULL,
    "lawfulBasis" public."NodeLegalBasis",
    "specialCategory" boolean DEFAULT false NOT NULL,
    "specialCategoryTypes" jsonb,
    "priorityComputed" public."NodePriority" DEFAULT 'MEDIUM'::public."NodePriority" NOT NULL,
    "priorityOverride" public."NodePriority",
    "priorityOverrideReason" text,
    "priorityOverrideById" text,
    "priorityOverrideAt" timestamp(3) without time zone
);

--
-- Name: NodeAssetInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeAssetInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "assetType" public."NodeAssetType" DEFAULT 'SYSTEM'::public."NodeAssetType" NOT NULL,
    "systemType" text,
    criticality public."NodeCriticality" DEFAULT 'MEDIUM'::public."NodeCriticality" NOT NULL,
    "acquisitionDate" timestamp(3) without time zone,
    "goLiveDate" timestamp(3) without time zone,
    "endOfLifeDate" timestamp(3) without time zone,
    "actualRetirementDate" timestamp(3) without time zone,
    "assetOwnerId" text,
    "technicalOwnerId" text,
    "dataOwnerId" text,
    value numeric(65,30),
    currency text,
    "valuationDate" timestamp(3) without time zone,
    location text,
    "dataCenter" text,
    "cloudProvider" text,
    "dataClassification" text,
    "retentionPeriod" text,
    "personnelUserId" text,
    "backupPersonId" text,
    rto text,
    rpo text,
    "backupFrequency" text,
    "backupLocation" text,
    "backupRetention" text,
    "disasterRecoveryPlan" boolean DEFAULT false NOT NULL,
    "drPlanUrl" text,
    "lastDrTest" timestamp(3) without time zone,
    "nextDrTest" timestamp(3) without time zone,
    "drTestResults" text,
    "isAiSystem" boolean DEFAULT false NOT NULL,
    "aiRiskCategory" public."NodeAiRiskCategory",
    "aiAnnexCategory" text,
    "aiIntendedPurpose" text,
    "aiLimitations" text,
    "aiModel" text,
    "aiProviderName" text,
    "aiProviderRole" public."NodeAiProviderRole",
    "aiProviderContact" text,
    "aiDeployer" text,
    "aiHumanOversight" boolean DEFAULT false NOT NULL,
    "aiHumanOversightType" public."NodeHumanOversightType",
    "aiHumanOversightMeasures" text,
    "aiTransparency" boolean DEFAULT false NOT NULL,
    "aiTransparencyMeasures" text,
    "aiTransparencyNotice" boolean DEFAULT false NOT NULL,
    "aiOutputDisclosure" boolean DEFAULT false NOT NULL,
    "aiTrainingDataSource" text,
    "aiTrainingDataBias" text,
    "aiDataGovernanceMeasures" text,
    "aiTechnicalDocUrl" text,
    "aiAccuracyMetrics" text,
    "aiRobustnessMeasures" text,
    "aiConformityStatus" public."NodeAiConformityStatus",
    "aiConformityDate" timestamp(3) without time zone,
    "aiCeMarking" boolean DEFAULT false NOT NULL,
    "aiNotifiedBody" text,
    "aiRegistrationNumber" text,
    "aiRegistrationDate" timestamp(3) without time zone,
    "aiRiskAssessmentDate" timestamp(3) without time zone,
    "aiRiskMitigations" text,
    "aiRmsEstablished" boolean DEFAULT false NOT NULL,
    "aiRmsDocUrl" text,
    "aiRmsLastReviewDate" timestamp(3) without time zone,
    "aiRmsNextReviewDate" timestamp(3) without time zone,
    "aiRmsResidualRisk" text,
    "aiRmsRiskThresholds" text,
    "aiRmsMonitoringPlan" text,
    "aiRmsTestingFrequency" text,
    "aiRmsIncidentThresholds" text,
    "aiRmsChangeManagement" text,
    "aiRmsPostMarketPlan" text,
    "aiRmsLifecyclePhase" public."NodeAiLifecyclePhase",
    "aiDatasetType" public."NodeAiDatasetType",
    "aiDataRelevance" text,
    "aiDataRepresentativeness" text,
    "aiDataCompleteness" text,
    "aiDataErrorRate" text,
    "aiDataAnnotationProcess" text,
    "aiDataCleaningProcess" text,
    "aiDataRetentionPolicy" text,
    "aiTechDocVersion" text,
    "aiTechDocLastUpdated" timestamp(3) without time zone,
    "aiTechDocAlgorithmDesc" text,
    "aiTechDocSystemArch" text,
    "aiTechDocInputSpec" text,
    "aiTechDocOutputSpec" text,
    "aiTechDocPerformanceMetrics" text,
    "aiTechDocValidationResults" text,
    "aiOversightDesign" public."NodeAiOversightDesign",
    "aiOversightResponsible" text,
    "aiOversightTraining" boolean DEFAULT false NOT NULL,
    "aiOversightTrainingDate" timestamp(3) without time zone,
    "aiOversightInstructions" text,
    "aiOversightOverrideCapability" boolean DEFAULT false NOT NULL,
    "aiDeployerCompetence" text,
    "aiDeployerInputMonitoring" boolean DEFAULT false NOT NULL,
    "aiDeployerOutputMonitoring" boolean DEFAULT false NOT NULL,
    "aiDeployerLogRetention" text,
    "aiDeployerInformWorkers" boolean DEFAULT false NOT NULL,
    "aiDeployerInfoDate" timestamp(3) without time zone,
    "friaRequired" boolean DEFAULT false NOT NULL,
    "friaStatus" public."NodeFriaStatus",
    "friaCompletionDate" timestamp(3) without time zone,
    "friaDocumentUrl" text,
    "friaNextReviewDate" timestamp(3) without time zone,
    "friaImpactedGroups" jsonb,
    "friaRightsAssessed" jsonb,
    "friaMitigations" text,
    "friaPublicAuthNotified" boolean DEFAULT false NOT NULL,
    "friaPublicAuthDate" timestamp(3) without time zone,
    "aiEmotionRecognition" boolean DEFAULT false NOT NULL,
    "aiBiometricCategorisation" boolean DEFAULT false NOT NULL,
    "aiDeepfakeGeneration" boolean DEFAULT false NOT NULL,
    "aiSyntheticContent" boolean DEFAULT false NOT NULL,
    "aiTransparencyDocUrl" text,
    "aiRegistrationType" public."NodeAiRegistrationType",
    "aiRegistrationAuthority" text,
    "aiRegistrationExpiry" timestamp(3) without time zone,
    "aiRegistrationStatus" text,
    "aiRegistrationDocUrl" text,
    "ictRiskIdentified" boolean DEFAULT false NOT NULL,
    "ictRiskClassification" text,
    "ictRiskOwner" text,
    "ictDependencyMapped" boolean DEFAULT false NOT NULL,
    "ictDependencies" jsonb,
    "ictVulnerabilityAssessment" boolean DEFAULT false NOT NULL,
    "ictLastVulnScan" timestamp(3) without time zone,
    "ictPatchManagement" boolean DEFAULT false NOT NULL,
    "ictPatchFrequency" text,
    "ictChangeManagement" boolean DEFAULT false NOT NULL,
    "ictIncidentHistory" jsonb,
    "nis2EntityType" public."NodeNis2EntityType",
    "nis2InScope" boolean DEFAULT false NOT NULL,
    "nis2RiskAssessment" boolean DEFAULT false NOT NULL,
    "nis2LastAssessmentDate" timestamp(3) without time zone,
    "nis2SupplyChainRisk" text,
    "aiIsGpai" boolean,
    "isLegacySystem" boolean,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "capabilityClasses" text[] DEFAULT ARRAY[]::text[],
    "defaultApproval" boolean DEFAULT false NOT NULL,
    "dualUse" boolean DEFAULT false NOT NULL,
    "frameworkTags" text[] DEFAULT ARRAY[]::text[],
    license text,
    provenance text,
    "confidentialityRating" public."NodeSecurityRating",
    "integrityRating" public."NodeSecurityRating",
    "availabilityRating" public."NodeSecurityRating"
);

--
-- Name: NodeAttachment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeAttachment" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "fileName" text NOT NULL,
    "fileType" text NOT NULL,
    "fileSize" bigint NOT NULL,
    "storagePath" text NOT NULL,
    category public."AttachmentCategory" DEFAULT 'DOCUMENT'::public."AttachmentCategory" NOT NULL,
    description text,
    "encryptionMetadata" jsonb,
    "isEncrypted" boolean DEFAULT false NOT NULL,
    "uploadedById" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "contentSha256" text,
    "deletedAt" timestamp(3) without time zone,
    "deletedById" text,
    version integer DEFAULT 1,
    "supersededById" text,
    "validFrom" timestamp(3) without time zone,
    "validTo" timestamp(3) without time zone,
    "retentionMin" integer NOT NULL,
    "retentionMax" integer,
    "retentionUntil" timestamp(3) without time zone,
    "retentionBasis" public."RetentionBasis",
    "legalHold" boolean DEFAULT false NOT NULL,
    "legalHoldReason" text,
    "legalHoldPlacedById" text,
    "legalHoldPlacedAt" timestamp(3) without time zone,
    "dispositionState" public."DispositionState" DEFAULT 'ACTIVE'::public."DispositionState" NOT NULL,
    "disposedAt" timestamp(3) without time zone,
    "dispositionMethod" public."DispositionMethod",
    "erasureRequestedAt" timestamp(3) without time zone,
    "perRecordKeyId" text,
    "isDerivedRender" boolean DEFAULT false NOT NULL,
    "renderOfAttachmentId" text,
    sha256 text
);

--
-- Name: NodeAuditInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeAuditInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "auditType" public."NodeAuditType" DEFAULT 'INTERNAL'::public."NodeAuditType" NOT NULL,
    "plannedStartDate" timestamp(3) without time zone,
    "plannedEndDate" timestamp(3) without time zone,
    "actualStartDate" timestamp(3) without time zone,
    "actualEndDate" timestamp(3) without time zone,
    scope text,
    objectives text,
    "findingsCount" integer DEFAULT 0 NOT NULL,
    "criticalFindings" integer DEFAULT 0 NOT NULL,
    "reportUrl" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeAuditLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeAuditLog" (
    id text NOT NULL,
    "nodeId" text,
    "groupId" text NOT NULL,
    "userId" text NOT NULL,
    "apiKeyId" text,
    action public."NodeAuditAction" NOT NULL,
    "fieldName" text,
    "oldValue" text,
    "newValue" text,
    "oldValueEncrypted" jsonb,
    "newValueEncrypted" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "aiGenerated" boolean DEFAULT false NOT NULL,
    "aiModel" text,
    "aiSessionId" text,
    "prevHash" text,
    "entryHash" text,
    seq integer NOT NULL,
    "agentId" text,
    "onBehalfOfUserId" text,
    "contentSha256" text
);

--
-- Name: NodeAuditLog_seq_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public."NodeAuditLog_seq_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: NodeAuditLog_seq_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public."NodeAuditLog_seq_seq" OWNED BY public."NodeAuditLog".seq;

--
-- Name: NodeControlInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeControlInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "controlType" public."NodeControlType" DEFAULT 'PREVENTIVE'::public."NodeControlType" NOT NULL,
    "controlNature" public."NodeControlNature" DEFAULT 'MANUAL'::public."NodeControlNature" NOT NULL,
    "controlObjective" text,
    "controlActivity" text,
    "controlOwnerId" text,
    "controlOperatorId" text,
    "maturityLevel" public."NodeControlMaturity" DEFAULT 'LEVEL_1'::public."NodeControlMaturity" NOT NULL,
    "designEffectiveness" public."NodeControlEffectiveness" DEFAULT 'EFFECTIVE'::public."NodeControlEffectiveness" NOT NULL,
    "operatingEffectiveness" public."NodeControlEffectiveness" DEFAULT 'EFFECTIVE'::public."NodeControlEffectiveness" NOT NULL,
    "iso27001Reference" text,
    "soc2Reference" text,
    "nistCsfReference" text,
    "cobitReference" text,
    "testingFrequency" public."NodeTestingFrequency" DEFAULT 'ANNUAL'::public."NodeTestingFrequency" NOT NULL,
    "testingMethod" public."NodeTestingMethod",
    "lastTestDate" timestamp(3) without time zone,
    "nextTestDate" timestamp(3) without time zone,
    "testingProcedure" text,
    "sampleSize" integer,
    "exceptionsFound" integer,
    "testConclusion" text,
    "testerId" text,
    "evidenceRequired" text,
    "evidenceLocation" text,
    "evidenceUrl" text,
    "lastEvidenceDate" timestamp(3) without time zone,
    "procedureDocumentUrl" text,
    "remediationRequired" boolean DEFAULT false NOT NULL,
    "remediationDescription" text,
    "remediationOwnerId" text,
    "remediationDueDate" timestamp(3) without time zone,
    "remediationStatus" public."NodeRemediationStatus" DEFAULT 'NOT_STARTED'::public."NodeRemediationStatus" NOT NULL,
    "automationLevel" public."NodeControlAutomationLevel" DEFAULT 'NONE'::public."NodeControlAutomationLevel" NOT NULL,
    "automationTooling" text,
    "monitoringEnabled" boolean DEFAULT false NOT NULL,
    "alertThreshold" text,
    "isCompensatingControl" boolean DEFAULT false NOT NULL,
    "compensatesForControlId" text,
    "tlptRequired" boolean DEFAULT false NOT NULL,
    "tlptStatus" public."NodeTlptStatus",
    "tlptLastTestDate" timestamp(3) without time zone,
    "tlptNextTestDate" timestamp(3) without time zone,
    "tlptTestProvider" text,
    "tlptScope" text,
    "tlptFindings" text,
    "tlptRemediationPlan" text,
    "tlptRemediationDueDate" timestamp(3) without time zone,
    "tlptRegulatoryApproval" boolean DEFAULT false NOT NULL,
    "nis2RiskAnalysis" boolean DEFAULT false NOT NULL,
    "nis2IncidentHandling" boolean DEFAULT false NOT NULL,
    "nis2BusinessContinuity" boolean DEFAULT false NOT NULL,
    "nis2SupplyChainSecurity" boolean DEFAULT false NOT NULL,
    "nis2NetworkSecurity" boolean DEFAULT false NOT NULL,
    "nis2VulnDisclosure" boolean DEFAULT false NOT NULL,
    "nis2EffectivenessAssessment" boolean DEFAULT false NOT NULL,
    "nis2Cryptography" boolean DEFAULT false NOT NULL,
    "nis2HrSecurity" boolean DEFAULT false NOT NULL,
    "nis2AccessControl" boolean DEFAULT false NOT NULL,
    "soaApplicable" boolean DEFAULT true NOT NULL,
    "soaStatus" public."NodeSoaStatus",
    "soaJustification" text,
    "soaImplementationDate" timestamp(3) without time zone,
    "soaEvidenceUrl" text,
    "ccAccessProvisioning" public."NodeAccessProvisioningMethod",
    "ccAccessReviewFrequency" text,
    "ccAccessReviewDate" timestamp(3) without time zone,
    "ccChangeManagementProcess" boolean DEFAULT false NOT NULL,
    "ccChangeApprovalRequired" boolean DEFAULT false NOT NULL,
    "isoSecurityProperties" jsonb,
    "isoCybersecurityConcepts" jsonb,
    "isoOperationalCapabilities" jsonb,
    "isoSecurityDomains" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeCustomerInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeCustomerInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    company text,
    "jobTitle" text,
    phone text,
    website text,
    source public."CustomerSource" DEFAULT 'OTHER'::public."CustomerSource" NOT NULL,
    notes text,
    tags text[],
    "customerType" public."NodeCustomerType",
    "customerIdentifier" text,
    industry text,
    "countryCode" text,
    "contactName" text,
    "contactEmail" text,
    "contactPhone" text,
    "registrationDate" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeDataInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeDataInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    classification text,
    "classificationLabel" text,
    "classificationReason" text,
    "classificationDate" timestamp(3) without time zone,
    "classifiedById" text,
    "datasetType" text,
    "isCriticalDataElement" boolean,
    "elementDataType" text,
    unit text,
    acronym text,
    "dataType" public."NodeDataElementType",
    "isPersonalData" boolean,
    "isSpecialCategory" boolean,
    "specialCategoryType" text,
    "dataSubjectCategories" jsonb,
    "sensitivityLevel" text,
    "necessityJustification" text,
    "dataOwnerId" text,
    "dataStewardId" text,
    "dataQualityOwnerId" text,
    "dataCustodianId" text,
    "sourceSystem" text,
    "sourceType" text,
    "collectionMethod" text,
    "upstreamDataSets" jsonb,
    "downstreamDataSets" jsonb,
    "dataLineageDescription" text,
    "lifecycleStage" text,
    "retentionPeriod" text,
    "retentionJustification" text,
    "retentionReviewDate" timestamp(3) without time zone,
    "disposalMethod" text,
    "lastDisposalDate" timestamp(3) without time zone,
    "qualityScore" integer,
    "qualityDimensions" jsonb,
    "accuracyMeasures" text,
    "completenessScore" integer,
    "updateFrequency" text,
    "lastQualityReview" timestamp(3) without time zone,
    "qualityIssues" text,
    "storageLocations" jsonb,
    "storageType" text,
    "encryptionAtRest" boolean,
    "encryptionInTransit" boolean,
    "accessControlLevel" text,
    "backupFrequency" text,
    "isTrainingData" boolean,
    "trainingDataPurpose" text,
    "dataSelectionCriteria" text,
    "preprocessingOperations" text,
    "dataAssumptions" text,
    "suitabilityAssessment" text,
    "biasAssessment" boolean,
    "biasFindings" text,
    "biasMitigations" text,
    "isIctCritical" boolean,
    "recoveryTimeObjective" text,
    "recoveryPointObjective" text,
    "businessImpactLevel" text,
    "gdprArticleReferences" jsonb,
    "regulatoryNotes" text,
    "lastComplianceReview" timestamp(3) without time zone,
    "isAuthoritativeSource" boolean,
    "authoritativeSourceRef" text,
    "reconciliationRequired" boolean,
    "reconciliationSource" text,
    "hasManualWorkaround" boolean,
    "manualWorkaroundCriticality" public."NodeWorkaroundCriticality",
    "timelinessTarget" text,
    "stressTimelinessTarget" text,
    "completenessCoverageDimensions" jsonb,
    "businessGlossaryTerm" text,
    "unifiedIdentifier" text,
    "elementSourceField" text,
    "elementTransformationLogic" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeFindingInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeFindingInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "findingType" public."NodeFindingType",
    severity public."NodeSeverity",
    "identifiedDate" timestamp(3) without time zone,
    "dueDate" timestamp(3) without time zone,
    "closedDate" timestamp(3) without time zone,
    "remediationPlan" text,
    recommendation text,
    "rootCause" text,
    "acceptanceJustification" text,
    owner text,
    notes text,
    "notesEncrypted" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeIncidentInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeIncidentInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    severity public."NodeSeverity" DEFAULT 'MEDIUM'::public."NodeSeverity" NOT NULL,
    "occurredAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "detectedAt" timestamp(3) without time zone,
    "resolvedAt" timestamp(3) without time zone,
    "rootCause" text,
    "lessonsLearned" text,
    "affectedSystems" jsonb,
    "affectedUsers" integer,
    "financialImpact" numeric(65,30),
    "isPersonalDataBreach" boolean DEFAULT false NOT NULL,
    "breachType" public."NodeBreachType",
    "breachDescription" text,
    "breachDataCategories" jsonb,
    "breachDataSubjects" jsonb,
    "breachApproxRecords" integer,
    "breachApproxSubjects" integer,
    "breachConsequences" text,
    "breachMeasuresTaken" text,
    "breachMeasuresPlanned" text,
    "supervisoryNotified" boolean DEFAULT false NOT NULL,
    "supervisoryNotifiedDate" timestamp(3) without time zone,
    "supervisoryAuthority" text,
    "supervisoryReference" text,
    "dataSubjectsNotified" boolean DEFAULT false NOT NULL,
    "dataSubjectsNotifiedDate" timestamp(3) without time zone,
    "breachExemption" public."NodeBreachExemption",
    "breachExemptionReason" text,
    "doraClassification" public."NodeDoraIncidentClass",
    "doraCriticalFunction" boolean DEFAULT false NOT NULL,
    "doraFunctionAffected" text,
    "doraServiceAffected" text,
    "doraGeographicScope" jsonb,
    "doraClientImpact" integer,
    "doraFinancialImpact" numeric(65,30),
    "doraDataIntegrity" boolean DEFAULT false NOT NULL,
    "doraReportStage" public."NodeDoraReportStage",
    "doraInitialReportDate" timestamp(3) without time zone,
    "doraIntermediateReportDate" timestamp(3) without time zone,
    "doraFinalReportDate" timestamp(3) without time zone,
    "doraRegulatoryBody" text,
    "doraRegulatoryReference" text,
    "doraRecoveryTime" text,
    "doraRecoveryActions" text,
    "doraRootCauseIdentified" boolean DEFAULT false NOT NULL,
    "doraPreventiveMeasures" text,
    "doraRecurrenceRisk" text,
    "doraExternalProviders" jsonb,
    "doraEscalated" boolean DEFAULT false NOT NULL,
    "doraEscalatedTo" text,
    "doraEscalationDate" timestamp(3) without time zone,
    "doraLessonsImplemented" boolean DEFAULT false NOT NULL,
    "nis2Significant" boolean DEFAULT false NOT NULL,
    "nis2EarlyWarningDate" timestamp(3) without time zone,
    "nis2NotificationDate" timestamp(3) without time zone,
    "nis2FinalReportDate" timestamp(3) without time zone,
    "nis2CrossBorder" boolean DEFAULT false NOT NULL,
    "nis2CsirtNotified" boolean DEFAULT false NOT NULL,
    "nis2CsirtName" text,
    "nis2SectorSpecificNotification" boolean DEFAULT false NOT NULL,
    "rootCauseEncrypted" jsonb,
    "lessonsLearnedEncrypted" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeIndicatorInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeIndicatorInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "indicatorType" public."NodeIndicatorType",
    unit text,
    polarity public."NodeIndicatorPolarity",
    "targetValue" double precision,
    "toleranceBand" double precision,
    "warningThreshold" double precision,
    "criticalThreshold" double precision,
    "measurementFrequency" public."NodeReportingFrequency",
    "aggregationMethod" public."NodeAggregationMethod",
    "currentValue" double precision,
    "currentStatus" public."RAGStatus",
    "dataSource" text,
    owner text,
    notes text,
    "notesEncrypted" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "computationMethod" public."NodeComputationMethod",
    "computationLanguage" public."NodeComputationLanguage"
);

--
-- Name: NodeLegalEntityInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeLegalEntityInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "legalName" text,
    "registrationNumber" text,
    "vatNumber" text,
    "leiCode" text,
    jurisdiction text,
    "regulatoryBody" text,
    "registeredAddress" text,
    city text,
    "postalCode" text,
    country public."NodeCountry",
    "incorporationDate" timestamp(3) without time zone,
    "financialYearEnd" public."CalendarMonth",
    "entityType" public."LegalEntityType",
    "ownershipPercentage" double precision,
    "dataProtectionOfficer" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeLink; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeLink" (
    id text NOT NULL,
    "sourceNodeId" text NOT NULL,
    "targetNodeId" text NOT NULL,
    "linkType" public."NodeLinkType" DEFAULT 'RELATES_TO'::public."NodeLinkType" NOT NULL,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "createdById" text NOT NULL,
    ordinal integer
);

--
-- Name: NodePolicyInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodePolicyInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "policyVersion" text,
    "policyAuthor" text,
    "policyApprover" text,
    "approvalDate" timestamp(3) without time zone,
    "effectiveDate" timestamp(3) without time zone,
    "reviewCycle" public."NodePolicyReviewCycle",
    "nextReviewDate" timestamp(3) without time zone,
    "lastReviewDate" timestamp(3) without time zone,
    "retirementDate" timestamp(3) without time zone,
    "policyDocumentUrl" text,
    "changeLog" text,
    "ismsScope" text,
    "ismsObjectives" text,
    "ismsApplicability" text,
    "ismsRiskMethodology" text,
    "ismsControlRef" text,
    "ismsAuditFrequency" text,
    "ismsContinualImprovement" text,
    "ismsManagementReview" boolean DEFAULT false NOT NULL,
    "ismsLastManagementReview" timestamp(3) without time zone,
    "ismsNonconformities" text,
    "communicationChannels" jsonb,
    "communicationAudience" text,
    "communicationFrequency" text,
    "acknowledgmentRequired" boolean DEFAULT false NOT NULL,
    "acknowledgmentTracking" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodePortfolioInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodePortfolioInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "strategicObjective" text,
    "investmentCategory" public."PortfolioInvestmentCategory",
    "strategicPriority" public."NodePriority",
    "businessDrivers" text,
    "governanceModel" public."PortfolioGovernanceModel",
    "reviewCadence" public."PortfolioReviewCadence",
    "nextReviewDate" timestamp(3) without time zone,
    "escalationPath" text,
    "changeControlRequired" boolean DEFAULT false NOT NULL,
    "decisionAuthorityId" text,
    "overallHealth" public."RAGStatus",
    "scheduleHealth" public."RAGStatus",
    "budgetHealth" public."RAGStatus",
    "resourceHealth" public."RAGStatus",
    "riskHealth" public."RAGStatus",
    "healthNotes" text,
    "totalBudget" numeric(65,30),
    "totalAllocated" numeric(65,30),
    "totalActualSpend" numeric(65,30),
    currency text DEFAULT 'EUR'::text,
    "forecastAtCompletion" numeric(65,30),
    "financialYearEnd" timestamp(3) without time zone,
    "primaryFrameworks" text,
    "complianceTarget" text,
    "keyRegulatoryDeadline" timestamp(3) without time zone,
    "complianceHealth" public."PortfolioComplianceHealth",
    "totalFTE" numeric(65,30),
    "utilizationTarget" integer,
    "capacityNotes" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeProcessInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeProcessInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "processType" public."NodeProcessType" DEFAULT 'SUPPORT'::public."NodeProcessType" NOT NULL,
    criticality public."NodeCriticality" DEFAULT 'MEDIUM'::public."NodeCriticality" NOT NULL,
    frequency public."NodeProcessFrequency",
    "averageDuration" text,
    "automationLevel" public."NodeAutomationLevel" DEFAULT 'MANUAL'::public."NodeAutomationLevel" NOT NULL,
    "hasPersonalData" boolean DEFAULT false NOT NULL,
    "dataClassification" text,
    "processingPurpose" text,
    "legalBasis" public."NodeLegalBasis",
    "dataSubjectCategories" jsonb,
    "personalDataCategories" jsonb,
    "recipientCategories" jsonb,
    "retentionPeriod" text,
    "securityMeasures" text,
    "hasSpecialCategoryData" boolean DEFAULT false NOT NULL,
    "specialCategoryTypes" jsonb,
    "specialCategoryLegalBasis" public."NodeSpecialCategoryLegalBasis",
    "thirdCountryTransfers" boolean DEFAULT false NOT NULL,
    "transferCountries" jsonb,
    "transferMechanism" public."NodeTransferMechanism",
    "transferSafeguards" text,
    "jointController" boolean DEFAULT false NOT NULL,
    "jointControllerDetails" text,
    "lastRopaExportDate" timestamp(3) without time zone,
    "ropaExportedById" text,
    "highRiskProcessing" boolean DEFAULT false NOT NULL,
    "highRiskReason" text,
    "dpiaRequired" boolean DEFAULT false NOT NULL,
    "dpiaCompletionDate" timestamp(3) without time zone,
    "dpiaReviewDate" timestamp(3) without time zone,
    "dpiaDocumentUrl" text,
    "dpoUserId" text,
    "dpoConsulted" boolean DEFAULT false NOT NULL,
    "dpoConsultationDate" timestamp(3) without time zone,
    "dpoConsultationNotes" text,
    "dpoApproval" public."NodeDpoApproval",
    "dpoApprovalDate" timestamp(3) without time zone,
    "dpoApprovalConditions" text,
    "supervisoryAuthorityConsultation" boolean DEFAULT false NOT NULL,
    "supervisoryAuthorityConsultationDate" timestamp(3) without time zone,
    "supervisoryAuthorityName" text,
    "supervisoryAuthorityResponse" public."NodeAuthorityResponse",
    "supervisoryAuthorityResponseDate" timestamp(3) without time zone,
    "supervisoryAuthorityConditions" text,
    "dsrEnabled" boolean DEFAULT false NOT NULL,
    "dsrTypesSupported" jsonb,
    "dsrChannel" public."NodeDsrChannel",
    "dsrResponseDeadlineDays" integer,
    "dsrExtensionAllowed" boolean DEFAULT false NOT NULL,
    "dsrExtensionDays" integer,
    "dsrIdentityVerification" text,
    "dsrProcessDescription" text,
    "dsrAutomated" boolean DEFAULT false NOT NULL,
    "dsrAutomatedTool" text,
    "dsrLogEnabled" boolean DEFAULT false NOT NULL,
    "dsrEscalationProcess" text,
    "dsrDpoInvolved" boolean DEFAULT false NOT NULL,
    "dsrTemplateUrl" text,
    "dsrTotalReceived" integer,
    "dsrTotalFulfilled" integer,
    "dsrTotalRefused" integer,
    "dsrAverageResponseDays" integer,
    "dsrLastRequestDate" timestamp(3) without time zone,
    "dsrReportingPeriod" text,
    "privacyNoticeUrl" text,
    "privacyNoticeVersion" text,
    "privacyNoticeLastUpdated" timestamp(3) without time zone,
    "privacyNoticeLanguages" jsonb,
    "privacyNoticeReviewDate" timestamp(3) without time zone,
    "isProcessor" boolean DEFAULT false NOT NULL,
    "processorControllerName" text,
    "processorControllerContact" text,
    "processorCategories" text,
    "processorSubProcessors" jsonb,
    "processorTransferCountries" jsonb,
    "tiaRequired" boolean DEFAULT false NOT NULL,
    "tiaCompleted" boolean DEFAULT false NOT NULL,
    "tiaCompletionDate" timestamp(3) without time zone,
    "tiaDocumentUrl" text,
    "tiaNextReviewDate" timestamp(3) without time zone,
    "processingPurposeEncrypted" jsonb,
    "dataSubjectCategoriesEncrypted" jsonb,
    "personalDataCategoriesEncrypted" jsonb,
    "securityMeasuresEncrypted" jsonb,
    "transferSafeguardsEncrypted" jsonb,
    "highRiskReasonEncrypted" jsonb,
    "dpoConsultationNotesEncrypted" jsonb,
    "dpoApprovalConditionsEncrypted" jsonb,
    "dsrProcessDescriptionEncrypted" jsonb,
    "dsrEscalationProcessEncrypted" jsonb,
    "jointControllerDetailsEncrypted" jsonb,
    "liaRequired" boolean,
    "liaDocumentUrl" text,
    "consentRecordLocation" text,
    "personalDataSource" public."NodePersonalDataSource",
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeProductInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeProductInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "productType" public."NodeProductType",
    "productCode" text,
    "regulatoryClassification" text,
    "launchDate" timestamp(3) without time zone,
    "retirementDate" timestamp(3) without time zone,
    owner text,
    notes text,
    "notesEncrypted" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeProjectInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeProjectInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    priority public."NodePriority" DEFAULT 'MEDIUM'::public."NodePriority" NOT NULL,
    "plannedStartDate" timestamp(3) without time zone,
    "plannedEndDate" timestamp(3) without time zone,
    "actualStartDate" timestamp(3) without time zone,
    "actualEndDate" timestamp(3) without time zone,
    budget numeric(65,30),
    currency text,
    "actualSpend" numeric(65,30),
    "completionPercentage" integer DEFAULT 0 NOT NULL,
    "isBlocked" boolean DEFAULT false NOT NULL,
    "blockedReason" text,
    "taskType" public."NodeTaskType",
    "acceptanceCriteria" text,
    "dueDate" timestamp(3) without time zone,
    "complianceFramework" text,
    "regulatoryDeadline" timestamp(3) without time zone,
    "complianceStatus" text,
    "complianceLead" text,
    "complianceNotes" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeReportInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeReportInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "reportType" text,
    "regulatoryBody" text,
    "reportCode" text,
    "reportingFrequency" text,
    "reportingDeadline" text,
    "reportingPeriod" text,
    "submissionMethod" text,
    "reportCategory" public."NodeReportCategory",
    "riskAreasCovered" jsonb,
    "includesForwardLooking" boolean,
    "includesRiskAppetiteContext" boolean,
    "reconciledToData" boolean,
    "validationRulesInventory" text,
    "intendedRecipients" text,
    "distributionControls" text,
    "stressProductionFrequency" public."NodeReportingFrequency",
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeRiskInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeRiskInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "riskType" public."NodeRiskType" DEFAULT 'OPERATIONAL'::public."NodeRiskType" NOT NULL,
    "riskSource" text,
    "riskEvent" text,
    "riskConsequence" text,
    "riskVelocity" text,
    "scaleVersion" integer,
    "inherentLikelihood" integer,
    "inherentImpact" integer,
    "inherentRiskScore" integer,
    "inherentBand" text,
    "residualLikelihood" integer,
    "residualImpact" integer,
    "residualRiskScore" integer,
    "residualBand" text,
    "treatmentStrategy" public."NodeTreatmentStrategy" DEFAULT 'MITIGATE'::public."NodeTreatmentStrategy" NOT NULL,
    "treatmentStatus" public."NodeTreatmentStatus" DEFAULT 'NOT_STARTED'::public."NodeTreatmentStatus" NOT NULL,
    "riskAccepted" boolean DEFAULT false NOT NULL,
    "acceptedById" text,
    "acceptedDate" timestamp(3) without time zone,
    "acceptanceJustification" text,
    "acceptanceExpiryDate" timestamp(3) without time zone,
    "hasKri" boolean DEFAULT false NOT NULL,
    "kriDescription" text,
    "kriThreshold" text,
    "kriCurrentValue" text,
    "kriStatus" text,
    "identifiedDate" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastReviewDate" timestamp(3) without time zone,
    "nextReviewDate" timestamp(3) without time zone,
    "reviewFrequency" text,
    "riskAppetiteScore" integer,
    "regulatoryReferences" jsonb,
    "quantifyRisk" boolean,
    "annualLossExpectancy" numeric(65,30),
    "singleLossExpectancy" numeric(65,30),
    "annualRateOccurrence" numeric(65,30),
    "riskSourceEncrypted" jsonb,
    "riskEventEncrypted" jsonb,
    "riskConsequenceEncrypted" jsonb,
    "acceptanceJustificationEncrypted" jsonb,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeSearchDocument; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeSearchDocument" (
    "nodeId" text NOT NULL,
    document tsvector NOT NULL,
    "updatedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: NodeSupplierAccount; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeSupplierAccount" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    label text NOT NULL,
    "keyEncrypted" jsonb,
    enabled boolean DEFAULT true NOT NULL,
    "isDefault" boolean DEFAULT false NOT NULL,
    "sourceSystem" text,
    "sourceId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeTrainingInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeTrainingInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "trainingType" public."NodeTrainingType" DEFAULT 'ONLINE'::public."NodeTrainingType" NOT NULL,
    "isMandatory" boolean DEFAULT false NOT NULL,
    "durationMinutes" integer,
    "validityMonths" integer,
    "passingScore" integer,
    "contentUrl" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeVendorInfo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeVendorInfo" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    "primaryContactName" text,
    "primaryContactEmail" text,
    "primaryContactPhone" text,
    "headquartersCountry" text,
    "contractStartDate" timestamp(3) without time zone,
    "contractEndDate" timestamp(3) without time zone,
    "contractValue" numeric(65,30),
    "contractCurrency" text,
    "vendorTier" public."NodeVendorTier" DEFAULT 'MEDIUM'::public."NodeVendorTier" NOT NULL,
    "vendorCategory" text,
    "lastAssessmentDate" timestamp(3) without time zone,
    "nextAssessmentDate" timestamp(3) without time zone,
    "ictServiceProvider" boolean DEFAULT false NOT NULL,
    "criticalIctProvider" boolean DEFAULT false NOT NULL,
    "supportsCriticalFunction" boolean DEFAULT false NOT NULL,
    "functionSupported" text,
    "ictServicesProvided" jsonb,
    "concentrationRisk" text,
    "substitutionDifficulty" text,
    "concentrationReason" text,
    "alternativeProviders" jsonb,
    "dueDiligenceStatus" text,
    "dueDiligenceDate" timestamp(3) without time zone,
    "dueDiligenceNextDate" timestamp(3) without time zone,
    "dueDiligenceFindings" text,
    "serviceLocations" jsonb,
    "dataProcessingLocations" jsonb,
    "subcontractingAllowed" boolean DEFAULT false NOT NULL,
    subcontractors jsonb,
    "auditRights" boolean DEFAULT false NOT NULL,
    "lastAuditDate" timestamp(3) without time zone,
    "nextAuditDate" timestamp(3) without time zone,
    "exitStrategyDocumented" boolean DEFAULT false NOT NULL,
    "exitStrategyUrl" text,
    "terminationNoticePeriod" text,
    "transitionPeriod" text,
    "dataPortability" boolean DEFAULT false NOT NULL,
    "dataFormat" text,
    "incidentNotificationPeriod" text,
    "incidentContactEmail" text,
    "incidentContactPhone" text,
    "providesAiSystem" boolean DEFAULT false NOT NULL,
    "aiSystemType" text,
    "aiRiskCategory" text,
    "aiComplianceStatus" text,
    "aiAgreementInPlace" boolean DEFAULT false NOT NULL,
    "aiAgreementScope" text,
    "aiProductIntegration" boolean DEFAULT false NOT NULL,
    "securityRequirementsDoc" boolean DEFAULT false NOT NULL,
    "ndaSigned" boolean DEFAULT false NOT NULL,
    "ndaExpiryDate" timestamp(3) without time zone,
    "securityCertifications" jsonb,
    "securityAssessmentScore" integer,
    "nis2InScope" boolean DEFAULT false NOT NULL,
    "supplyChainRiskLevel" text,
    "cybersecurityClauses" boolean DEFAULT false NOT NULL,
    "incidentReportingClause" boolean DEFAULT false NOT NULL,
    "soc2ReportAvailable" boolean DEFAULT false NOT NULL,
    "soc2ReportType" text,
    "soc2ReportDate" timestamp(3) without time zone,
    "soc2TrustCriteria" jsonb,
    "soc2Exceptions" text,
    "isDataProcessor" boolean DEFAULT false NOT NULL,
    "dpaInPlace" boolean DEFAULT false NOT NULL,
    "dpaDate" timestamp(3) without time zone,
    "sccsRequired" boolean DEFAULT false NOT NULL,
    "sccsInPlace" boolean DEFAULT false NOT NULL,
    "tiaCompleted" boolean DEFAULT false NOT NULL,
    "dpaProcessingInstructions" boolean DEFAULT false NOT NULL,
    "dpaConfidentiality" boolean DEFAULT false NOT NULL,
    "dpaSecurityMeasures" boolean DEFAULT false NOT NULL,
    "dpaSubProcessorApproval" boolean DEFAULT false NOT NULL,
    "dpaDataSubjectRights" boolean DEFAULT false NOT NULL,
    "dpaDeletionReturn" boolean DEFAULT false NOT NULL,
    "dpaAuditCooperation" boolean DEFAULT false NOT NULL,
    "dpaComplianceNotes" text,
    "roiContractReference" text,
    "roiEntityLeiCode" text,
    "roiProviderLeiCode" text,
    "roiCriticalityAssessment" text,
    "roiSubstitutionPlan" text,
    "roiLastUpdated" timestamp(3) without time zone,
    "roiSubmittedToRegulator" boolean DEFAULT false NOT NULL,
    "roiSubmissionDate" timestamp(3) without time zone,
    "roiRegulatorFeedback" text,
    "roiDataResidency" jsonb,
    "roiServiceComplexity" text,
    "roiSubOutsourcing" boolean DEFAULT false NOT NULL,
    "functionSupportedEncrypted" jsonb,
    "dueDiligenceFindingsEncrypted" jsonb,
    "concentrationReasonEncrypted" jsonb,
    "roiContractType" public."NodeRoiContractType",
    "roiGoverningLaw" public."NodeCountry",
    "roiProviderType" public."NodeRoiProviderType",
    "roiUltimateParentLei" text,
    "roiProviderPersonType" public."NodePersonType",
    "roiServiceTypeCode" jsonb,
    "roiFunctionIdentifier" text,
    "roiReintegrationPossibility" public."NodeRoiPossibility",
    "roiImpactOfDiscontinuing" public."NodeImpactLevel",
    "roiDataSensitivity" public."NodeDataClassification",
    "roiAnnualExpense" double precision,
    "roiProviderNoticePeriod" text,
    "isCloudService" boolean,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: NodeWorkingDoc; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NodeWorkingDoc" (
    id text NOT NULL,
    "nodeId" text NOT NULL,
    body text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "contentSha256" text NOT NULL,
    "checkedOutById" text,
    "checkedOutByAgentId" text,
    "checkedOutAt" timestamp(3) without time zone,
    "frozenAttachmentId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "createdById" text NOT NULL,
    "modifiedById" text NOT NULL
);

--
-- Name: PasswordResetToken; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."PasswordResetToken" (
    id text NOT NULL,
    "tokenHash" text NOT NULL,
    "userId" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "usedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: Proposal; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Proposal" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    title text NOT NULL,
    description text,
    status public."ProposalStatus" DEFAULT 'PENDING'::public."ProposalStatus" NOT NULL,
    changes jsonb NOT NULL,
    "createdById" text NOT NULL,
    "reviewedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "reviewedAt" timestamp(3) without time zone
);

--
-- Name: RefreshToken; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."RefreshToken" (
    id text NOT NULL,
    token text NOT NULL,
    "tokenHash" text,
    "userId" text NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

--
-- Name: RiskScoringScale; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."RiskScoringScale" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    version integer NOT NULL,
    name text NOT NULL,
    description text,
    "likelihoodLevels" integer DEFAULT 5 NOT NULL,
    "impactLevels" integer DEFAULT 5 NOT NULL,
    "likelihoodLabels" jsonb,
    "impactLabels" jsonb,
    bands jsonb NOT NULL,
    "isDefault" boolean DEFAULT false NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: SequenceCounter; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."SequenceCounter" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "entityType" text NOT NULL,
    "lastValue" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: StatusConfig; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StatusConfig" (
    id text NOT NULL,
    "groupId" text NOT NULL,
    "groupLayerConfigId" text,
    "scopeKey" text NOT NULL,
    value text NOT NULL,
    label text NOT NULL,
    description text,
    "colorKey" text,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "requiresClosureAct" boolean DEFAULT false NOT NULL
);

--
-- Name: Supplier; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Supplier" (
    id text NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    kind public."SupplierKind" DEFAULT 'ai'::public."SupplierKind" NOT NULL,
    "connectorSlug" text,
    sovereignty text,
    edition public."Edition" DEFAULT 'extended'::public."Edition" NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    homepage text,
    notes text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: SupplierAccount; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."SupplierAccount" (
    id text NOT NULL,
    "supplierId" text NOT NULL,
    label text NOT NULL,
    "keyEncrypted" jsonb,
    enabled boolean DEFAULT true NOT NULL,
    "isDefault" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: User; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."User" (
    id text NOT NULL,
    email text NOT NULL,
    "passwordHash" text NOT NULL,
    "firstName" text NOT NULL,
    "lastName" text NOT NULL,
    "isPlatformStaff" boolean DEFAULT false NOT NULL,
    role public."Role" DEFAULT 'VIEWER'::public."Role" NOT NULL,
    "maxClearanceTier" public."NodeSensitivityTier" DEFAULT 'MEDIUM'::public."NodeSensitivityTier" NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "emailVerified" boolean DEFAULT false NOT NULL,
    "emailVerifiedAt" timestamp(3) without time zone,
    "emailVerificationDueAt" timestamp(3) without time zone,
    "deletionScheduledAt" timestamp(3) without time zone,
    "groupId" text,
    "managerId" text,
    "jobTitle" text,
    phone text,
    "employeeId" text,
    "orgUnitScopeNodeId" text,
    "startDate" timestamp(3) without time zone,
    "employmentType" public."EmploymentType",
    "workLocation" text,
    "departmentNodeId" text,
    "statusValue" text,
    "terminatedAt" timestamp(3) without time zone,
    "terminationReason" text,
    "leaveStartDate" timestamp(3) without time zone,
    "leaveEndDate" timestamp(3) without time zone,
    "leaveType" text,
    "emergencyContactName" text,
    "emergencyContactPhone" text,
    "emergencyContactRelation" text,
    "phoneEncrypted" jsonb,
    "emergencyContactNameEncrypted" jsonb,
    "emergencyContactPhoneEncrypted" jsonb,
    "terminationReasonEncrypted" jsonb,
    "avatarUrl" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "lastLoginAt" timestamp(3) without time zone,
    "oauthProvider" text,
    "oauthProviderId" text,
    "accountType" public."AccountType" DEFAULT 'STANDARD'::public."AccountType" NOT NULL,
    "lockedAt" timestamp(3) without time zone,
    "lockReason" text,
    "isOwner" boolean DEFAULT false NOT NULL,
    CONSTRAINT "User_owner_is_active_admin" CHECK (((NOT "isOwner") OR ((role = 'ADMIN'::public."Role") AND "isActive" AND ("groupId" IS NOT NULL))))
);

--
-- Name: UserAgentGrant; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UserAgentGrant" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "agentId" text NOT NULL,
    "groupId" text,
    "grantedById" text,
    "canReshare" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "revokedAt" timestamp(3) without time zone,
    "approvalRequired" boolean DEFAULT false NOT NULL,
    "approvedAt" timestamp(3) without time zone,
    "approvedById" text
);

--
-- Name: UserDomainPermission; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UserDomainPermission" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "domainCode" text NOT NULL,
    role public."DomainRole" DEFAULT 'VIEWER'::public."DomainRole" NOT NULL,
    "groupId" text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "grantedById" text,
    "viaFloor" public."Floor",
    "viaFloorRole" public."DomainRole",
    CONSTRAINT "UserDomainPermission_via_floor_pair" CHECK (((("viaFloor" IS NULL) = ("viaFloorRole" IS NULL)) AND ("viaFloorRole" IS DISTINCT FROM 'NONE'::public."DomainRole")))
);

--
-- Name: UserModulePermission; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UserModulePermission" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "moduleCode" text NOT NULL,
    role public."ModuleRole" DEFAULT 'VIEWER'::public."ModuleRole" NOT NULL,
    "groupId" text NOT NULL,
    "grantedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: UserPreference; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."UserPreference" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "preferenceKey" text NOT NULL,
    "preferenceType" public."PreferenceType" DEFAULT 'TABLE_VIEW'::public."PreferenceType" NOT NULL,
    data jsonb NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

--
-- Name: WebAuthnCredential; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."WebAuthnCredential" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "credentialId" text NOT NULL,
    "publicKey" bytea NOT NULL,
    counter integer DEFAULT 0 NOT NULL,
    transports text[],
    aaguid text,
    "backupEligible" boolean DEFAULT false NOT NULL,
    "backupState" boolean DEFAULT false NOT NULL,
    label text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastUsedAt" timestamp(3) without time zone,
    "revokedAt" timestamp(3) without time zone
);

--
-- Name: _AgentGrc; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."_AgentGrc" (
    "A" text NOT NULL,
    "B" text NOT NULL
);

--
-- Name: _UserNodeAssignment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."_UserNodeAssignment" (
    "A" text NOT NULL,
    "B" text NOT NULL
);

--
-- Name: AgentSpecVersion seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentSpecVersion" ALTER COLUMN seq SET DEFAULT nextval('public."AgentSpecVersion_seq_seq"'::regclass);

--
-- Name: AuditLog seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog" ALTER COLUMN seq SET DEFAULT nextval('public."AuditLog_seq_seq"'::regclass);

--
-- Name: NodeAuditLog seq; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog" ALTER COLUMN seq SET DEFAULT nextval('public."NodeAuditLog_seq_seq"'::regclass);

--
-- Name: AgentDelegation AgentDelegation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentDelegation"
    ADD CONSTRAINT "AgentDelegation_pkey" PRIMARY KEY (id);

--
-- Name: AgentDomainPermission AgentDomainPermission_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentDomainPermission"
    ADD CONSTRAINT "AgentDomainPermission_pkey" PRIMARY KEY (id);

--
-- Name: AgentEvalResult AgentEvalResult_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentEvalResult"
    ADD CONSTRAINT "AgentEvalResult_pkey" PRIMARY KEY (id);

--
-- Name: AgentEvalRun AgentEvalRun_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentEvalRun"
    ADD CONSTRAINT "AgentEvalRun_pkey" PRIMARY KEY (id);

--
-- Name: AgentKnowledge AgentKnowledge_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentKnowledge"
    ADD CONSTRAINT "AgentKnowledge_pkey" PRIMARY KEY (id);

--
-- Name: AgentLifecycleEvent AgentLifecycleEvent_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentLifecycleEvent"
    ADD CONSTRAINT "AgentLifecycleEvent_pkey" PRIMARY KEY (id);

--
-- Name: AgentSpecVersion AgentSpecVersion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentSpecVersion"
    ADD CONSTRAINT "AgentSpecVersion_pkey" PRIMARY KEY (id);

--
-- Name: Agent Agent_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Agent"
    ADD CONSTRAINT "Agent_pkey" PRIMARY KEY (id);

--
-- Name: ApiKeyUsageDaily ApiKeyUsageDaily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKeyUsageDaily"
    ADD CONSTRAINT "ApiKeyUsageDaily_pkey" PRIMARY KEY (id);

--
-- Name: ApiKeyUsageLog ApiKeyUsageLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKeyUsageLog"
    ADD CONSTRAINT "ApiKeyUsageLog_pkey" PRIMARY KEY (id);

--
-- Name: ApiKey ApiKey_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKey"
    ADD CONSTRAINT "ApiKey_pkey" PRIMARY KEY (id);

--
-- Name: AuditLog AuditLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_pkey" PRIMARY KEY (id);

--
-- Name: AuthCode AuthCode_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuthCode"
    ADD CONSTRAINT "AuthCode_pkey" PRIMARY KEY (id);

--
-- Name: ControlTestRecord ControlTestRecord_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ControlTestRecord"
    ADD CONSTRAINT "ControlTestRecord_pkey" PRIMARY KEY (id);

--
-- Name: CustomEnumValue CustomEnumValue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomEnumValue"
    ADD CONSTRAINT "CustomEnumValue_pkey" PRIMARY KEY (id);

--
-- Name: CustomFieldDefinition CustomFieldDefinition_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldDefinition"
    ADD CONSTRAINT "CustomFieldDefinition_pkey" PRIMARY KEY (id);

--
-- Name: CustomFieldNodeValue CustomFieldNodeValue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldNodeValue"
    ADD CONSTRAINT "CustomFieldNodeValue_pkey" PRIMARY KEY (id);

--
-- Name: CustomFieldValue CustomFieldValue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldValue"
    ADD CONSTRAINT "CustomFieldValue_pkey" PRIMARY KEY (id);

--
-- Name: CustomField CustomField_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomField"
    ADD CONSTRAINT "CustomField_pkey" PRIMARY KEY (id);

--
-- Name: Department Department_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Department"
    ADD CONSTRAINT "Department_pkey" PRIMARY KEY (id);

--
-- Name: Document Document_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Document"
    ADD CONSTRAINT "Document_pkey" PRIMARY KEY (id);

--
-- Name: DomainDefinition DomainDefinition_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainDefinition"
    ADD CONSTRAINT "DomainDefinition_pkey" PRIMARY KEY (id);

--
-- Name: DomainPrincipal DomainPrincipal_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_pkey" PRIMARY KEY (id);

--
-- Name: DomainTemplate DomainTemplate_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainTemplate"
    ADD CONSTRAINT "DomainTemplate_pkey" PRIMARY KEY (id);

--
-- Name: EmailVerificationToken EmailVerificationToken_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EmailVerificationToken"
    ADD CONSTRAINT "EmailVerificationToken_pkey" PRIMARY KEY (id);

--
-- Name: EvidenceEncryptionKey EvidenceEncryptionKey_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EvidenceEncryptionKey"
    ADD CONSTRAINT "EvidenceEncryptionKey_pkey" PRIMARY KEY (id);

--
-- Name: EvidenceQuarantine EvidenceQuarantine_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EvidenceQuarantine"
    ADD CONSTRAINT "EvidenceQuarantine_pkey" PRIMARY KEY (id);

--
-- Name: FloorSteward FloorSteward_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."FloorSteward"
    ADD CONSTRAINT "FloorSteward_pkey" PRIMARY KEY (id);

--
-- Name: GroupDocument GroupDocument_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupDocument"
    ADD CONSTRAINT "GroupDocument_pkey" PRIMARY KEY (id);

--
-- Name: GroupDomainConfig GroupDomainConfig_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupDomainConfig"
    ADD CONSTRAINT "GroupDomainConfig_pkey" PRIMARY KEY (id);

--
-- Name: GroupLayerConfig GroupLayerConfig_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupLayerConfig"
    ADD CONSTRAINT "GroupLayerConfig_pkey" PRIMARY KEY (id);

--
-- Name: GroupLegalRepresentative GroupLegalRepresentative_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupLegalRepresentative"
    ADD CONSTRAINT "GroupLegalRepresentative_pkey" PRIMARY KEY (id);

--
-- Name: GroupModuleConfig GroupModuleConfig_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupModuleConfig"
    ADD CONSTRAINT "GroupModuleConfig_pkey" PRIMARY KEY (id);

--
-- Name: Group Group_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Group"
    ADD CONSTRAINT "Group_pkey" PRIMARY KEY (id);

--
-- Name: HiddenSystemEnumValue HiddenSystemEnumValue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HiddenSystemEnumValue"
    ADD CONSTRAINT "HiddenSystemEnumValue_pkey" PRIMARY KEY (id);

--
-- Name: InstallLicence InstallLicence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."InstallLicence"
    ADD CONSTRAINT "InstallLicence_pkey" PRIMARY KEY (id);

--
-- Name: LayerDefinition LayerDefinition_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."LayerDefinition"
    ADD CONSTRAINT "LayerDefinition_pkey" PRIMARY KEY (id);

--
-- Name: LayerSequenceCounter LayerSequenceCounter_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."LayerSequenceCounter"
    ADD CONSTRAINT "LayerSequenceCounter_pkey" PRIMARY KEY (id);

--
-- Name: ModuleDefinition ModuleDefinition_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ModuleDefinition"
    ADD CONSTRAINT "ModuleDefinition_pkey" PRIMARY KEY (id);

--
-- Name: NodeAssetInfo NodeAssetInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAssetInfo"
    ADD CONSTRAINT "NodeAssetInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeAttachment NodeAttachment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_pkey" PRIMARY KEY (id);

--
-- Name: NodeAuditInfo NodeAuditInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditInfo"
    ADD CONSTRAINT "NodeAuditInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeAuditLog NodeAuditLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_pkey" PRIMARY KEY (id);

--
-- Name: NodeControlInfo NodeControlInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeControlInfo"
    ADD CONSTRAINT "NodeControlInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeCustomerInfo NodeCustomerInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeCustomerInfo"
    ADD CONSTRAINT "NodeCustomerInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeDataInfo NodeDataInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeDataInfo"
    ADD CONSTRAINT "NodeDataInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeFindingInfo NodeFindingInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeFindingInfo"
    ADD CONSTRAINT "NodeFindingInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeIncidentInfo NodeIncidentInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeIncidentInfo"
    ADD CONSTRAINT "NodeIncidentInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeIndicatorInfo NodeIndicatorInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeIndicatorInfo"
    ADD CONSTRAINT "NodeIndicatorInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeLegalEntityInfo NodeLegalEntityInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeLegalEntityInfo"
    ADD CONSTRAINT "NodeLegalEntityInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeLink NodeLink_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeLink"
    ADD CONSTRAINT "NodeLink_pkey" PRIMARY KEY (id);

--
-- Name: NodePolicyInfo NodePolicyInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodePolicyInfo"
    ADD CONSTRAINT "NodePolicyInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodePortfolioInfo NodePortfolioInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodePortfolioInfo"
    ADD CONSTRAINT "NodePortfolioInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeProcessInfo NodeProcessInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeProcessInfo"
    ADD CONSTRAINT "NodeProcessInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeProductInfo NodeProductInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeProductInfo"
    ADD CONSTRAINT "NodeProductInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeProjectInfo NodeProjectInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeProjectInfo"
    ADD CONSTRAINT "NodeProjectInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeReportInfo NodeReportInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeReportInfo"
    ADD CONSTRAINT "NodeReportInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeRiskInfo NodeRiskInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeRiskInfo"
    ADD CONSTRAINT "NodeRiskInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeSearchDocument NodeSearchDocument_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeSearchDocument"
    ADD CONSTRAINT "NodeSearchDocument_pkey" PRIMARY KEY ("nodeId");

--
-- Name: NodeSupplierAccount NodeSupplierAccount_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeSupplierAccount"
    ADD CONSTRAINT "NodeSupplierAccount_pkey" PRIMARY KEY (id);

--
-- Name: NodeTrainingInfo NodeTrainingInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeTrainingInfo"
    ADD CONSTRAINT "NodeTrainingInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeVendorInfo NodeVendorInfo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeVendorInfo"
    ADD CONSTRAINT "NodeVendorInfo_pkey" PRIMARY KEY (id);

--
-- Name: NodeWorkingDoc NodeWorkingDoc_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeWorkingDoc"
    ADD CONSTRAINT "NodeWorkingDoc_pkey" PRIMARY KEY (id);

--
-- Name: Node Node_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_pkey" PRIMARY KEY (id);

--
-- Name: PasswordResetToken PasswordResetToken_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PasswordResetToken"
    ADD CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY (id);

--
-- Name: Proposal Proposal_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Proposal"
    ADD CONSTRAINT "Proposal_pkey" PRIMARY KEY (id);

--
-- Name: RefreshToken RefreshToken_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RefreshToken"
    ADD CONSTRAINT "RefreshToken_pkey" PRIMARY KEY (id);

--
-- Name: RiskScoringScale RiskScoringScale_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RiskScoringScale"
    ADD CONSTRAINT "RiskScoringScale_pkey" PRIMARY KEY (id);

--
-- Name: SequenceCounter SequenceCounter_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SequenceCounter"
    ADD CONSTRAINT "SequenceCounter_pkey" PRIMARY KEY (id);

--
-- Name: StatusConfig StatusConfig_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StatusConfig"
    ADD CONSTRAINT "StatusConfig_pkey" PRIMARY KEY (id);

--
-- Name: SupplierAccount SupplierAccount_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SupplierAccount"
    ADD CONSTRAINT "SupplierAccount_pkey" PRIMARY KEY (id);

--
-- Name: Supplier Supplier_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Supplier"
    ADD CONSTRAINT "Supplier_pkey" PRIMARY KEY (id);

--
-- Name: UserAgentGrant UserAgentGrant_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserAgentGrant"
    ADD CONSTRAINT "UserAgentGrant_pkey" PRIMARY KEY (id);

--
-- Name: UserDomainPermission UserDomainPermission_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserDomainPermission"
    ADD CONSTRAINT "UserDomainPermission_pkey" PRIMARY KEY (id);

--
-- Name: UserModulePermission UserModulePermission_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserModulePermission"
    ADD CONSTRAINT "UserModulePermission_pkey" PRIMARY KEY (id);

--
-- Name: UserPreference UserPreference_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserPreference"
    ADD CONSTRAINT "UserPreference_pkey" PRIMARY KEY (id);

--
-- Name: User User_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);

--
-- Name: WebAuthnCredential WebAuthnCredential_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WebAuthnCredential"
    ADD CONSTRAINT "WebAuthnCredential_pkey" PRIMARY KEY (id);

--
-- Name: _AgentGrc _AgentGrc_AB_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."_AgentGrc"
    ADD CONSTRAINT "_AgentGrc_AB_pkey" PRIMARY KEY ("A", "B");

--
-- Name: _UserNodeAssignment _UserNodeAssignment_AB_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."_UserNodeAssignment"
    ADD CONSTRAINT "_UserNodeAssignment_AB_pkey" PRIMARY KEY ("A", "B");

--
-- Name: AgentDelegation_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentDelegation_agentId_idx" ON public."AgentDelegation" USING btree ("agentId");

--
-- Name: AgentDelegation_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentDelegation_groupId_idx" ON public."AgentDelegation" USING btree ("groupId");

--
-- Name: AgentDelegation_tokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AgentDelegation_tokenHash_key" ON public."AgentDelegation" USING btree ("tokenHash");

--
-- Name: AgentDelegation_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentDelegation_userId_idx" ON public."AgentDelegation" USING btree ("userId");

--
-- Name: AgentDomainPermission_agentId_domainCode_groupId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AgentDomainPermission_agentId_domainCode_groupId_key" ON public."AgentDomainPermission" USING btree ("agentId", "domainCode", "groupId");

--
-- Name: AgentDomainPermission_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentDomainPermission_agentId_idx" ON public."AgentDomainPermission" USING btree ("agentId");

--
-- Name: AgentDomainPermission_domainCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentDomainPermission_domainCode_idx" ON public."AgentDomainPermission" USING btree ("domainCode");

--
-- Name: AgentDomainPermission_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentDomainPermission_groupId_idx" ON public."AgentDomainPermission" USING btree ("groupId");

--
-- Name: AgentEvalResult_evalRunId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentEvalResult_evalRunId_idx" ON public."AgentEvalResult" USING btree ("evalRunId");

--
-- Name: AgentEvalRun_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentEvalRun_agentId_idx" ON public."AgentEvalRun" USING btree ("agentId");

--
-- Name: AgentEvalRun_agentId_runId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AgentEvalRun_agentId_runId_key" ON public."AgentEvalRun" USING btree ("agentId", "runId");

--
-- Name: AgentEvalRun_passed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentEvalRun_passed_idx" ON public."AgentEvalRun" USING btree (passed);

--
-- Name: AgentKnowledge_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentKnowledge_agentId_idx" ON public."AgentKnowledge" USING btree ("agentId");

--
-- Name: AgentKnowledge_agentId_path_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AgentKnowledge_agentId_path_key" ON public."AgentKnowledge" USING btree ("agentId", path);

--
-- Name: AgentLifecycleEvent_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentLifecycleEvent_agentId_idx" ON public."AgentLifecycleEvent" USING btree ("agentId");

--
-- Name: AgentSpecVersion_agentId_seq_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AgentSpecVersion_agentId_seq_idx" ON public."AgentSpecVersion" USING btree ("agentId", seq);

--
-- Name: AgentSpecVersion_agentId_version_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AgentSpecVersion_agentId_version_key" ON public."AgentSpecVersion" USING btree ("agentId", version);

--
-- Name: Agent_departmentNodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Agent_departmentNodeId_idx" ON public."Agent" USING btree ("departmentNodeId");

--
-- Name: Agent_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Agent_groupId_idx" ON public."Agent" USING btree ("groupId");

--
-- Name: Agent_humanOwnerId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Agent_humanOwnerId_idx" ON public."Agent" USING btree ("humanOwnerId");

--
-- Name: Agent_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Agent_name_key" ON public."Agent" USING btree (name);

--
-- Name: Agent_one_main_per_group; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Agent_one_main_per_group" ON public."Agent" USING btree ("groupId") WHERE "isMainAgent";

--
-- Name: Agent_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Agent_status_idx" ON public."Agent" USING btree (status);

--
-- Name: ApiKeyUsageDaily_apiKeyId_date_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ApiKeyUsageDaily_apiKeyId_date_key" ON public."ApiKeyUsageDaily" USING btree ("apiKeyId", date);

--
-- Name: ApiKeyUsageDaily_groupId_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKeyUsageDaily_groupId_date_idx" ON public."ApiKeyUsageDaily" USING btree ("groupId", date);

--
-- Name: ApiKeyUsageLog_apiKeyId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKeyUsageLog_apiKeyId_createdAt_idx" ON public."ApiKeyUsageLog" USING btree ("apiKeyId", "createdAt");

--
-- Name: ApiKeyUsageLog_groupId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKeyUsageLog_groupId_createdAt_idx" ON public."ApiKeyUsageLog" USING btree ("groupId", "createdAt");

--
-- Name: ApiKey_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKey_groupId_idx" ON public."ApiKey" USING btree ("groupId");

--
-- Name: ApiKey_isActive_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKey_isActive_idx" ON public."ApiKey" USING btree ("isActive");

--
-- Name: ApiKey_keyPrefix_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKey_keyPrefix_idx" ON public."ApiKey" USING btree ("keyPrefix");

--
-- Name: ApiKey_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ApiKey_userId_idx" ON public."ApiKey" USING btree ("userId");

--
-- Name: AuditLog_action_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_action_idx" ON public."AuditLog" USING btree (action);

--
-- Name: AuditLog_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_createdAt_idx" ON public."AuditLog" USING btree ("createdAt");

--
-- Name: AuditLog_entityType_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_entityType_idx" ON public."AuditLog" USING btree ("entityType");

--
-- Name: AuditLog_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_groupId_idx" ON public."AuditLog" USING btree ("groupId");

--
-- Name: AuditLog_groupId_seq_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_groupId_seq_idx" ON public."AuditLog" USING btree ("groupId", seq);

--
-- Name: AuditLog_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_userId_idx" ON public."AuditLog" USING btree ("userId");

--
-- Name: AuthCode_codeHash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuthCode_codeHash_idx" ON public."AuthCode" USING btree ("codeHash");

--
-- Name: AuthCode_codeHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AuthCode_codeHash_key" ON public."AuthCode" USING btree ("codeHash");

--
-- Name: AuthCode_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuthCode_code_idx" ON public."AuthCode" USING btree (code);

--
-- Name: AuthCode_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "AuthCode_code_key" ON public."AuthCode" USING btree (code);

--
-- Name: AuthCode_expiresAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuthCode_expiresAt_idx" ON public."AuthCode" USING btree ("expiresAt");

--
-- Name: AuthCode_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuthCode_userId_idx" ON public."AuthCode" USING btree ("userId");

--
-- Name: ControlTestRecord_controlInfoId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ControlTestRecord_controlInfoId_idx" ON public."ControlTestRecord" USING btree ("controlInfoId");

--
-- Name: ControlTestRecord_testDate_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ControlTestRecord_testDate_idx" ON public."ControlTestRecord" USING btree ("testDate");

--
-- Name: CustomEnumValue_groupId_enumName_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomEnumValue_groupId_enumName_idx" ON public."CustomEnumValue" USING btree ("groupId", "enumName");

--
-- Name: CustomEnumValue_groupId_enumName_value_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CustomEnumValue_groupId_enumName_value_key" ON public."CustomEnumValue" USING btree ("groupId", "enumName", value);

--
-- Name: CustomFieldDefinition_domainCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldDefinition_domainCode_idx" ON public."CustomFieldDefinition" USING btree ("domainCode");

--
-- Name: CustomFieldDefinition_groupId_domainCode_groupLayerConfigId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CustomFieldDefinition_groupId_domainCode_groupLayerConfigId_key" ON public."CustomFieldDefinition" USING btree ("groupId", "domainCode", "groupLayerConfigId", "fieldKey");

--
-- Name: CustomFieldDefinition_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldDefinition_groupId_idx" ON public."CustomFieldDefinition" USING btree ("groupId");

--
-- Name: CustomFieldDefinition_groupLayerConfigId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldDefinition_groupLayerConfigId_idx" ON public."CustomFieldDefinition" USING btree ("groupLayerConfigId");

--
-- Name: CustomFieldNodeValue_customFieldId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldNodeValue_customFieldId_idx" ON public."CustomFieldNodeValue" USING btree ("customFieldId");

--
-- Name: CustomFieldNodeValue_nodeId_customFieldId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CustomFieldNodeValue_nodeId_customFieldId_key" ON public."CustomFieldNodeValue" USING btree ("nodeId", "customFieldId");

--
-- Name: CustomFieldNodeValue_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldNodeValue_nodeId_idx" ON public."CustomFieldNodeValue" USING btree ("nodeId");

--
-- Name: CustomFieldValue_fieldDefinitionId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldValue_fieldDefinitionId_idx" ON public."CustomFieldValue" USING btree ("fieldDefinitionId");

--
-- Name: CustomFieldValue_nodeId_fieldDefinitionId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CustomFieldValue_nodeId_fieldDefinitionId_key" ON public."CustomFieldValue" USING btree ("nodeId", "fieldDefinitionId");

--
-- Name: CustomFieldValue_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomFieldValue_nodeId_idx" ON public."CustomFieldValue" USING btree ("nodeId");

--
-- Name: CustomField_groupId_domainCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomField_groupId_domainCode_idx" ON public."CustomField" USING btree ("groupId", "domainCode");

--
-- Name: CustomField_groupId_domainCode_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "CustomField_groupId_domainCode_key_key" ON public."CustomField" USING btree ("groupId", "domainCode", key);

--
-- Name: CustomField_groupId_extensionType_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "CustomField_groupId_extensionType_idx" ON public."CustomField" USING btree ("groupId", "extensionType");

--
-- Name: Department_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Department_name_key" ON public."Department" USING btree (name);

--
-- Name: DomainDefinition_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DomainDefinition_code_key" ON public."DomainDefinition" USING btree (code);

--
-- Name: DomainDefinition_floor_sortOrder_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DomainDefinition_floor_sortOrder_key" ON public."DomainDefinition" USING btree (floor, "sortOrder");

--
-- Name: DomainPrincipal_agenticPrimaryId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_agenticPrimaryId_idx" ON public."DomainPrincipal" USING btree ("agenticPrimaryId");

--
-- Name: DomainPrincipal_agenticSecondaryId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_agenticSecondaryId_idx" ON public."DomainPrincipal" USING btree ("agenticSecondaryId");

--
-- Name: DomainPrincipal_assignedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_assignedById_idx" ON public."DomainPrincipal" USING btree ("assignedById");

--
-- Name: DomainPrincipal_domainId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_domainId_idx" ON public."DomainPrincipal" USING btree ("domainId");

--
-- Name: DomainPrincipal_groupId_domainId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DomainPrincipal_groupId_domainId_key" ON public."DomainPrincipal" USING btree ("groupId", "domainId");

--
-- Name: DomainPrincipal_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_groupId_idx" ON public."DomainPrincipal" USING btree ("groupId");

--
-- Name: DomainPrincipal_humanOwnerId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_humanOwnerId_idx" ON public."DomainPrincipal" USING btree ("humanOwnerId");

--
-- Name: DomainPrincipal_humanSecondaryId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DomainPrincipal_humanSecondaryId_idx" ON public."DomainPrincipal" USING btree ("humanSecondaryId");

--
-- Name: DomainTemplate_domainId_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DomainTemplate_domainId_name_key" ON public."DomainTemplate" USING btree ("domainId", name);

--
-- Name: EmailVerificationToken_expiresAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EmailVerificationToken_expiresAt_idx" ON public."EmailVerificationToken" USING btree ("expiresAt");

--
-- Name: EmailVerificationToken_tokenHash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EmailVerificationToken_tokenHash_idx" ON public."EmailVerificationToken" USING btree ("tokenHash");

--
-- Name: EmailVerificationToken_tokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "EmailVerificationToken_tokenHash_key" ON public."EmailVerificationToken" USING btree ("tokenHash");

--
-- Name: EmailVerificationToken_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EmailVerificationToken_userId_idx" ON public."EmailVerificationToken" USING btree ("userId");

--
-- Name: EvidenceEncryptionKey_attachmentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EvidenceEncryptionKey_attachmentId_idx" ON public."EvidenceEncryptionKey" USING btree ("attachmentId");

--
-- Name: EvidenceEncryptionKey_attachmentId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "EvidenceEncryptionKey_attachmentId_key" ON public."EvidenceEncryptionKey" USING btree ("attachmentId");

--
-- Name: EvidenceEncryptionKey_destroyedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EvidenceEncryptionKey_destroyedAt_idx" ON public."EvidenceEncryptionKey" USING btree ("destroyedAt");

--
-- Name: EvidenceEncryptionKey_destroyedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EvidenceEncryptionKey_destroyedById_idx" ON public."EvidenceEncryptionKey" USING btree ("destroyedById");

--
-- Name: EvidenceQuarantine_acknowledgedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EvidenceQuarantine_acknowledgedAt_idx" ON public."EvidenceQuarantine" USING btree ("acknowledgedAt");

--
-- Name: EvidenceQuarantine_attachmentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EvidenceQuarantine_attachmentId_idx" ON public."EvidenceQuarantine" USING btree ("attachmentId");

--
-- Name: EvidenceQuarantine_attachmentId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "EvidenceQuarantine_attachmentId_key" ON public."EvidenceQuarantine" USING btree ("attachmentId");

--
-- Name: EvidenceQuarantine_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "EvidenceQuarantine_groupId_idx" ON public."EvidenceQuarantine" USING btree ("groupId");

--
-- Name: FloorSteward_groupId_floor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "FloorSteward_groupId_floor_idx" ON public."FloorSteward" USING btree ("groupId", floor);

--
-- Name: FloorSteward_userId_floor_groupId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "FloorSteward_userId_floor_groupId_key" ON public."FloorSteward" USING btree ("userId", floor, "groupId");

--
-- Name: GroupDocument_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupDocument_category_idx" ON public."GroupDocument" USING btree (category);

--
-- Name: GroupDocument_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupDocument_groupId_idx" ON public."GroupDocument" USING btree ("groupId");

--
-- Name: GroupDocument_uploadedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupDocument_uploadedById_idx" ON public."GroupDocument" USING btree ("uploadedById");

--
-- Name: GroupDomainConfig_domainId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupDomainConfig_domainId_idx" ON public."GroupDomainConfig" USING btree ("domainId");

--
-- Name: GroupDomainConfig_groupId_domainId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "GroupDomainConfig_groupId_domainId_key" ON public."GroupDomainConfig" USING btree ("groupId", "domainId");

--
-- Name: GroupLayerConfig_groupDomainConfigId_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "GroupLayerConfig_groupDomainConfigId_code_key" ON public."GroupLayerConfig" USING btree ("groupDomainConfigId", code);

--
-- Name: GroupLayerConfig_groupDomainConfigId_level_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupLayerConfig_groupDomainConfigId_level_idx" ON public."GroupLayerConfig" USING btree ("groupDomainConfigId", level);

--
-- Name: GroupLegalRepresentative_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupLegalRepresentative_groupId_idx" ON public."GroupLegalRepresentative" USING btree ("groupId");

--
-- Name: GroupModuleConfig_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupModuleConfig_groupId_idx" ON public."GroupModuleConfig" USING btree ("groupId");

--
-- Name: GroupModuleConfig_groupId_moduleId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "GroupModuleConfig_groupId_moduleId_key" ON public."GroupModuleConfig" USING btree ("groupId", "moduleId");

--
-- Name: GroupModuleConfig_moduleId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "GroupModuleConfig_moduleId_idx" ON public."GroupModuleConfig" USING btree ("moduleId");

--
-- Name: Group_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Group_code_idx" ON public."Group" USING btree (code);

--
-- Name: Group_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Group_code_key" ON public."Group" USING btree (code);

--
-- Name: Group_isActive_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Group_isActive_idx" ON public."Group" USING btree ("isActive");

--
-- Name: Group_omnitrexIdPrefix_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Group_omnitrexIdPrefix_key" ON public."Group" USING btree ("omnitrexIdPrefix");

--
-- Name: HiddenSystemEnumValue_groupId_enumName_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "HiddenSystemEnumValue_groupId_enumName_idx" ON public."HiddenSystemEnumValue" USING btree ("groupId", "enumName");

--
-- Name: HiddenSystemEnumValue_groupId_enumName_value_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "HiddenSystemEnumValue_groupId_enumName_value_key" ON public."HiddenSystemEnumValue" USING btree ("groupId", "enumName", value);

--
-- Name: InstallLicence_inst_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "InstallLicence_inst_key" ON public."InstallLicence" USING btree (inst);

--
-- Name: LayerDefinition_domainId_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "LayerDefinition_domainId_code_key" ON public."LayerDefinition" USING btree ("domainId", code);

--
-- Name: LayerDefinition_domainId_level_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "LayerDefinition_domainId_level_key" ON public."LayerDefinition" USING btree ("domainId", level);

--
-- Name: LayerSequenceCounter_groupId_domainCode_layerCode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "LayerSequenceCounter_groupId_domainCode_layerCode_key" ON public."LayerSequenceCounter" USING btree ("groupId", "domainCode", "layerCode");

--
-- Name: LayerSequenceCounter_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "LayerSequenceCounter_groupId_idx" ON public."LayerSequenceCounter" USING btree ("groupId");

--
-- Name: ModuleDefinition_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ModuleDefinition_code_key" ON public."ModuleDefinition" USING btree (code);

--
-- Name: NodeAssetInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeAssetInfo_nodeId_key" ON public."NodeAssetInfo" USING btree ("nodeId");

--
-- Name: NodeAttachment_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_category_idx" ON public."NodeAttachment" USING btree (category);

--
-- Name: NodeAttachment_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_createdAt_idx" ON public."NodeAttachment" USING btree ("createdAt");

--
-- Name: NodeAttachment_deletedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_deletedById_idx" ON public."NodeAttachment" USING btree ("deletedById");

--
-- Name: NodeAttachment_dispositionState_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_dispositionState_idx" ON public."NodeAttachment" USING btree ("dispositionState");

--
-- Name: NodeAttachment_legalHoldPlacedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_legalHoldPlacedById_idx" ON public."NodeAttachment" USING btree ("legalHoldPlacedById");

--
-- Name: NodeAttachment_legalHold_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_legalHold_idx" ON public."NodeAttachment" USING btree ("legalHold");

--
-- Name: NodeAttachment_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_nodeId_idx" ON public."NodeAttachment" USING btree ("nodeId");

--
-- Name: NodeAttachment_perRecordKeyId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeAttachment_perRecordKeyId_key" ON public."NodeAttachment" USING btree ("perRecordKeyId");

--
-- Name: NodeAttachment_renderOfAttachmentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_renderOfAttachmentId_idx" ON public."NodeAttachment" USING btree ("renderOfAttachmentId");

--
-- Name: NodeAttachment_retentionUntil_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_retentionUntil_idx" ON public."NodeAttachment" USING btree ("retentionUntil");

--
-- Name: NodeAttachment_sha256_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_sha256_idx" ON public."NodeAttachment" USING btree (sha256);

--
-- Name: NodeAttachment_supersededById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_supersededById_idx" ON public."NodeAttachment" USING btree ("supersededById");

--
-- Name: NodeAttachment_uploadedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAttachment_uploadedById_idx" ON public."NodeAttachment" USING btree ("uploadedById");

--
-- Name: NodeAuditInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeAuditInfo_nodeId_key" ON public."NodeAuditInfo" USING btree ("nodeId");

--
-- Name: NodeAuditLog_action_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_action_idx" ON public."NodeAuditLog" USING btree (action);

--
-- Name: NodeAuditLog_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_agentId_idx" ON public."NodeAuditLog" USING btree ("agentId");

--
-- Name: NodeAuditLog_aiGenerated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_aiGenerated_idx" ON public."NodeAuditLog" USING btree ("aiGenerated");

--
-- Name: NodeAuditLog_apiKeyId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_apiKeyId_idx" ON public."NodeAuditLog" USING btree ("apiKeyId");

--
-- Name: NodeAuditLog_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_createdAt_idx" ON public."NodeAuditLog" USING btree ("createdAt");

--
-- Name: NodeAuditLog_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_groupId_idx" ON public."NodeAuditLog" USING btree ("groupId");

--
-- Name: NodeAuditLog_groupId_seq_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_groupId_seq_idx" ON public."NodeAuditLog" USING btree ("groupId", seq);

--
-- Name: NodeAuditLog_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_nodeId_idx" ON public."NodeAuditLog" USING btree ("nodeId");

--
-- Name: NodeAuditLog_onBehalfOfUserId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_onBehalfOfUserId_idx" ON public."NodeAuditLog" USING btree ("onBehalfOfUserId");

--
-- Name: NodeAuditLog_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeAuditLog_userId_idx" ON public."NodeAuditLog" USING btree ("userId");

--
-- Name: NodeControlInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeControlInfo_nodeId_key" ON public."NodeControlInfo" USING btree ("nodeId");

--
-- Name: NodeCustomerInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeCustomerInfo_nodeId_key" ON public."NodeCustomerInfo" USING btree ("nodeId");

--
-- Name: NodeCustomerInfo_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeCustomerInfo_source_idx" ON public."NodeCustomerInfo" USING btree (source);

--
-- Name: NodeDataInfo_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeDataInfo_nodeId_idx" ON public."NodeDataInfo" USING btree ("nodeId");

--
-- Name: NodeDataInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeDataInfo_nodeId_key" ON public."NodeDataInfo" USING btree ("nodeId");

--
-- Name: NodeFindingInfo_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeFindingInfo_nodeId_idx" ON public."NodeFindingInfo" USING btree ("nodeId");

--
-- Name: NodeFindingInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeFindingInfo_nodeId_key" ON public."NodeFindingInfo" USING btree ("nodeId");

--
-- Name: NodeIncidentInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeIncidentInfo_nodeId_key" ON public."NodeIncidentInfo" USING btree ("nodeId");

--
-- Name: NodeIndicatorInfo_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeIndicatorInfo_nodeId_idx" ON public."NodeIndicatorInfo" USING btree ("nodeId");

--
-- Name: NodeIndicatorInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeIndicatorInfo_nodeId_key" ON public."NodeIndicatorInfo" USING btree ("nodeId");

--
-- Name: NodeLegalEntityInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeLegalEntityInfo_nodeId_key" ON public."NodeLegalEntityInfo" USING btree ("nodeId");

--
-- Name: NodeLink_createdById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeLink_createdById_idx" ON public."NodeLink" USING btree ("createdById");

--
-- Name: NodeLink_linkType_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeLink_linkType_idx" ON public."NodeLink" USING btree ("linkType");

--
-- Name: NodeLink_sourceNodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeLink_sourceNodeId_idx" ON public."NodeLink" USING btree ("sourceNodeId");

--
-- Name: NodeLink_sourceNodeId_ordinal_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeLink_sourceNodeId_ordinal_idx" ON public."NodeLink" USING btree ("sourceNodeId", ordinal);

--
-- Name: NodeLink_sourceNodeId_targetNodeId_linkType_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeLink_sourceNodeId_targetNodeId_linkType_key" ON public."NodeLink" USING btree ("sourceNodeId", "targetNodeId", "linkType");

--
-- Name: NodeLink_targetNodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeLink_targetNodeId_idx" ON public."NodeLink" USING btree ("targetNodeId");

--
-- Name: NodePolicyInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodePolicyInfo_nodeId_key" ON public."NodePolicyInfo" USING btree ("nodeId");

--
-- Name: NodePortfolioInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodePortfolioInfo_nodeId_key" ON public."NodePortfolioInfo" USING btree ("nodeId");

--
-- Name: NodeProcessInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeProcessInfo_nodeId_key" ON public."NodeProcessInfo" USING btree ("nodeId");

--
-- Name: NodeProductInfo_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeProductInfo_nodeId_idx" ON public."NodeProductInfo" USING btree ("nodeId");

--
-- Name: NodeProductInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeProductInfo_nodeId_key" ON public."NodeProductInfo" USING btree ("nodeId");

--
-- Name: NodeProjectInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeProjectInfo_nodeId_key" ON public."NodeProjectInfo" USING btree ("nodeId");

--
-- Name: NodeReportInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeReportInfo_nodeId_key" ON public."NodeReportInfo" USING btree ("nodeId");

--
-- Name: NodeRiskInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeRiskInfo_nodeId_key" ON public."NodeRiskInfo" USING btree ("nodeId");

--
-- Name: NodeSearchDocument_document_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeSearchDocument_document_idx" ON public."NodeSearchDocument" USING gin (document);

--
-- Name: NodeSupplierAccount_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeSupplierAccount_nodeId_idx" ON public."NodeSupplierAccount" USING btree ("nodeId");

--
-- Name: NodeSupplierAccount_nodeId_label_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeSupplierAccount_nodeId_label_key" ON public."NodeSupplierAccount" USING btree ("nodeId", label);

--
-- Name: NodeTrainingInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeTrainingInfo_nodeId_key" ON public."NodeTrainingInfo" USING btree ("nodeId");

--
-- Name: NodeVendorInfo_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeVendorInfo_nodeId_key" ON public."NodeVendorInfo" USING btree ("nodeId");

--
-- Name: NodeWorkingDoc_checkedOutById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeWorkingDoc_checkedOutById_idx" ON public."NodeWorkingDoc" USING btree ("checkedOutById");

--
-- Name: NodeWorkingDoc_createdById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeWorkingDoc_createdById_idx" ON public."NodeWorkingDoc" USING btree ("createdById");

--
-- Name: NodeWorkingDoc_frozenAttachmentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeWorkingDoc_frozenAttachmentId_idx" ON public."NodeWorkingDoc" USING btree ("frozenAttachmentId");

--
-- Name: NodeWorkingDoc_modifiedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeWorkingDoc_modifiedById_idx" ON public."NodeWorkingDoc" USING btree ("modifiedById");

--
-- Name: NodeWorkingDoc_nodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NodeWorkingDoc_nodeId_idx" ON public."NodeWorkingDoc" USING btree ("nodeId");

--
-- Name: NodeWorkingDoc_nodeId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NodeWorkingDoc_nodeId_key" ON public."NodeWorkingDoc" USING btree ("nodeId");

--
-- Name: Node_agentAssigneeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_agentAssigneeId_idx" ON public."Node" USING btree ("agentAssigneeId");

--
-- Name: Node_agentSecondaryId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_agentSecondaryId_idx" ON public."Node" USING btree ("agentSecondaryId");

--
-- Name: Node_assigneeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_assigneeId_idx" ON public."Node" USING btree ("assigneeId");

--
-- Name: Node_createdById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_createdById_idx" ON public."Node" USING btree ("createdById");

--
-- Name: Node_delegateId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_delegateId_idx" ON public."Node" USING btree ("delegateId");

--
-- Name: Node_description_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_description_trgm_idx" ON public."Node" USING gin (description public.gin_trgm_ops);

--
-- Name: Node_domainCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_domainCode_idx" ON public."Node" USING btree ("domainCode");

--
-- Name: Node_groupId_domainCode_statusValue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_groupId_domainCode_statusValue_idx" ON public."Node" USING btree ("groupId", "domainCode", "statusValue");

--
-- Name: Node_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_groupId_idx" ON public."Node" USING btree ("groupId");

--
-- Name: Node_groupLayerConfigId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_groupLayerConfigId_idx" ON public."Node" USING btree ("groupLayerConfigId");

--
-- Name: Node_headId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_headId_idx" ON public."Node" USING btree ("headId");

--
-- Name: Node_isActive_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_isActive_idx" ON public."Node" USING btree ("isActive");

--
-- Name: Node_layerCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_layerCode_idx" ON public."Node" USING btree ("layerCode");

--
-- Name: Node_layerLevel_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_layerLevel_idx" ON public."Node" USING btree ("layerLevel");

--
-- Name: Node_legalHoldPlacedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_legalHoldPlacedById_idx" ON public."Node" USING btree ("legalHoldPlacedById");

--
-- Name: Node_legalHold_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_legalHold_idx" ON public."Node" USING btree ("legalHold");

--
-- Name: Node_modifiedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_modifiedById_idx" ON public."Node" USING btree ("modifiedById");

--
-- Name: Node_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_name_idx" ON public."Node" USING btree (name);

--
-- Name: Node_name_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_name_trgm_idx" ON public."Node" USING gin (name public.gin_trgm_ops);

--
-- Name: Node_omnitrexId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Node_omnitrexId_key" ON public."Node" USING btree ("omnitrexId");

--
-- Name: Node_omnitrexId_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_omnitrexId_trgm_idx" ON public."Node" USING gin ("omnitrexId" public.gin_trgm_ops);

--
-- Name: Node_orgUnitNodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_orgUnitNodeId_idx" ON public."Node" USING btree ("orgUnitNodeId");

--
-- Name: Node_parentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_parentId_idx" ON public."Node" USING btree ("parentId");

--
-- Name: Node_sourceId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_sourceId_idx" ON public."Node" USING btree ("sourceId");

--
-- Name: Node_sourceId_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_sourceId_trgm_idx" ON public."Node" USING gin ("sourceId" public.gin_trgm_ops);

--
-- Name: Node_sourceSystem_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_sourceSystem_idx" ON public."Node" USING btree ("sourceSystem");

--
-- Name: Node_statusValue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Node_statusValue_idx" ON public."Node" USING btree ("statusValue");

--
-- Name: PasswordResetToken_expiresAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PasswordResetToken_expiresAt_idx" ON public."PasswordResetToken" USING btree ("expiresAt");

--
-- Name: PasswordResetToken_tokenHash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PasswordResetToken_tokenHash_idx" ON public."PasswordResetToken" USING btree ("tokenHash");

--
-- Name: PasswordResetToken_tokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON public."PasswordResetToken" USING btree ("tokenHash");

--
-- Name: PasswordResetToken_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PasswordResetToken_userId_idx" ON public."PasswordResetToken" USING btree ("userId");

--
-- Name: Proposal_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Proposal_createdAt_idx" ON public."Proposal" USING btree ("createdAt");

--
-- Name: Proposal_createdById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Proposal_createdById_idx" ON public."Proposal" USING btree ("createdById");

--
-- Name: Proposal_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Proposal_groupId_idx" ON public."Proposal" USING btree ("groupId");

--
-- Name: Proposal_reviewedById_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Proposal_reviewedById_idx" ON public."Proposal" USING btree ("reviewedById");

--
-- Name: Proposal_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Proposal_status_idx" ON public."Proposal" USING btree (status);

--
-- Name: RefreshToken_tokenHash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RefreshToken_tokenHash_idx" ON public."RefreshToken" USING btree ("tokenHash");

--
-- Name: RefreshToken_tokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON public."RefreshToken" USING btree ("tokenHash");

--
-- Name: RefreshToken_token_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RefreshToken_token_idx" ON public."RefreshToken" USING btree (token);

--
-- Name: RefreshToken_token_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "RefreshToken_token_key" ON public."RefreshToken" USING btree (token);

--
-- Name: RefreshToken_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RefreshToken_userId_idx" ON public."RefreshToken" USING btree ("userId");

--
-- Name: RiskScoringScale_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "RiskScoringScale_groupId_idx" ON public."RiskScoringScale" USING btree ("groupId");

--
-- Name: RiskScoringScale_groupId_version_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "RiskScoringScale_groupId_version_key" ON public."RiskScoringScale" USING btree ("groupId", version);

--
-- Name: SequenceCounter_groupId_entityType_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "SequenceCounter_groupId_entityType_key" ON public."SequenceCounter" USING btree ("groupId", "entityType");

--
-- Name: SequenceCounter_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "SequenceCounter_groupId_idx" ON public."SequenceCounter" USING btree ("groupId");

--
-- Name: StatusConfig_groupId_scopeKey_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StatusConfig_groupId_scopeKey_idx" ON public."StatusConfig" USING btree ("groupId", "scopeKey");

--
-- Name: StatusConfig_groupId_scopeKey_value_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "StatusConfig_groupId_scopeKey_value_key" ON public."StatusConfig" USING btree ("groupId", "scopeKey", value);

--
-- Name: StatusConfig_groupLayerConfigId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StatusConfig_groupLayerConfigId_idx" ON public."StatusConfig" USING btree ("groupLayerConfigId");

--
-- Name: SupplierAccount_supplierId_label_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "SupplierAccount_supplierId_label_key" ON public."SupplierAccount" USING btree ("supplierId", label);

--
-- Name: Supplier_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Supplier_slug_key" ON public."Supplier" USING btree (slug);

--
-- Name: UserAgentGrant_agentId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserAgentGrant_agentId_idx" ON public."UserAgentGrant" USING btree ("agentId");

--
-- Name: UserAgentGrant_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserAgentGrant_groupId_idx" ON public."UserAgentGrant" USING btree ("groupId");

--
-- Name: UserAgentGrant_userId_agentId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UserAgentGrant_userId_agentId_key" ON public."UserAgentGrant" USING btree ("userId", "agentId");

--
-- Name: UserAgentGrant_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserAgentGrant_userId_idx" ON public."UserAgentGrant" USING btree ("userId");

--
-- Name: UserDomainPermission_domainCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserDomainPermission_domainCode_idx" ON public."UserDomainPermission" USING btree ("domainCode");

--
-- Name: UserDomainPermission_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserDomainPermission_groupId_idx" ON public."UserDomainPermission" USING btree ("groupId");

--
-- Name: UserDomainPermission_userId_domainCode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UserDomainPermission_userId_domainCode_key" ON public."UserDomainPermission" USING btree ("userId", "domainCode");

--
-- Name: UserDomainPermission_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserDomainPermission_userId_idx" ON public."UserDomainPermission" USING btree ("userId");

--
-- Name: UserModulePermission_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserModulePermission_groupId_idx" ON public."UserModulePermission" USING btree ("groupId");

--
-- Name: UserModulePermission_moduleCode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserModulePermission_moduleCode_idx" ON public."UserModulePermission" USING btree ("moduleCode");

--
-- Name: UserModulePermission_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserModulePermission_userId_idx" ON public."UserModulePermission" USING btree ("userId");

--
-- Name: UserModulePermission_userId_moduleCode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UserModulePermission_userId_moduleCode_key" ON public."UserModulePermission" USING btree ("userId", "moduleCode");

--
-- Name: UserPreference_preferenceKey_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserPreference_preferenceKey_idx" ON public."UserPreference" USING btree ("preferenceKey");

--
-- Name: UserPreference_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "UserPreference_userId_idx" ON public."UserPreference" USING btree ("userId");

--
-- Name: UserPreference_userId_preferenceKey_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "UserPreference_userId_preferenceKey_key" ON public."UserPreference" USING btree ("userId", "preferenceKey");

--
-- Name: User_accountType_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_accountType_idx" ON public."User" USING btree ("accountType");

--
-- Name: User_departmentNodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_departmentNodeId_idx" ON public."User" USING btree ("departmentNodeId");

--
-- Name: User_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_email_idx" ON public."User" USING btree (email);

--
-- Name: User_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);

--
-- Name: User_employeeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_employeeId_idx" ON public."User" USING btree ("employeeId");

--
-- Name: User_firstName_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_firstName_trgm_idx" ON public."User" USING gin ("firstName" public.gin_trgm_ops);

--
-- Name: User_groupId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_groupId_idx" ON public."User" USING btree ("groupId");

--
-- Name: User_isPlatformStaff_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_isPlatformStaff_idx" ON public."User" USING btree ("isPlatformStaff");

--
-- Name: User_lastName_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_lastName_trgm_idx" ON public."User" USING gin ("lastName" public.gin_trgm_ops);

--
-- Name: User_managerId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_managerId_idx" ON public."User" USING btree ("managerId");

--
-- Name: User_one_owner_per_group; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "User_one_owner_per_group" ON public."User" USING btree ("groupId") WHERE "isOwner";

--
-- Name: User_orgUnitScopeNodeId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_orgUnitScopeNodeId_idx" ON public."User" USING btree ("orgUnitScopeNodeId");

--
-- Name: User_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_role_idx" ON public."User" USING btree (role);

--
-- Name: User_statusValue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_statusValue_idx" ON public."User" USING btree ("statusValue");

--
-- Name: WebAuthnCredential_credentialId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "WebAuthnCredential_credentialId_key" ON public."WebAuthnCredential" USING btree ("credentialId");

--
-- Name: WebAuthnCredential_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "WebAuthnCredential_userId_idx" ON public."WebAuthnCredential" USING btree ("userId");

--
-- Name: _AgentGrc_B_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "_AgentGrc_B_index" ON public."_AgentGrc" USING btree ("B");

--
-- Name: _UserNodeAssignment_B_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "_UserNodeAssignment_B_index" ON public."_UserNodeAssignment" USING btree ("B");

--
-- Name: NodeWorkingDoc NodeWorkingDoc_search_document_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "NodeWorkingDoc_search_document_trigger" AFTER INSERT OR DELETE OR UPDATE OF body ON public."NodeWorkingDoc" FOR EACH ROW EXECUTE FUNCTION public.neleus_workingdoc_search_trigger();

--
-- Name: Node Node_search_document_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "Node_search_document_trigger" AFTER INSERT OR UPDATE OF name, description, notes ON public."Node" FOR EACH ROW EXECUTE FUNCTION public.neleus_node_search_trigger();

--
-- Name: User User_refuse_owner_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "User_refuse_owner_delete" BEFORE DELETE ON public."User" FOR EACH ROW EXECUTE FUNCTION public.refuse_owner_delete();

--
-- Name: User User_refuse_owner_flag_clear; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "User_refuse_owner_flag_clear" BEFORE UPDATE OF "isOwner" ON public."User" FOR EACH ROW EXECUTE FUNCTION public.refuse_owner_flag_clear();

--
-- Name: AgentDelegation AgentDelegation_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentDelegation"
    ADD CONSTRAINT "AgentDelegation_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentDomainPermission AgentDomainPermission_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentDomainPermission"
    ADD CONSTRAINT "AgentDomainPermission_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentDomainPermission AgentDomainPermission_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentDomainPermission"
    ADD CONSTRAINT "AgentDomainPermission_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentEvalResult AgentEvalResult_evalRunId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentEvalResult"
    ADD CONSTRAINT "AgentEvalResult_evalRunId_fkey" FOREIGN KEY ("evalRunId") REFERENCES public."AgentEvalRun"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentEvalRun AgentEvalRun_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentEvalRun"
    ADD CONSTRAINT "AgentEvalRun_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentKnowledge AgentKnowledge_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentKnowledge"
    ADD CONSTRAINT "AgentKnowledge_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentLifecycleEvent AgentLifecycleEvent_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentLifecycleEvent"
    ADD CONSTRAINT "AgentLifecycleEvent_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AgentSpecVersion AgentSpecVersion_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AgentSpecVersion"
    ADD CONSTRAINT "AgentSpecVersion_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Agent Agent_departmentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Agent"
    ADD CONSTRAINT "Agent_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES public."Department"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Agent Agent_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Agent"
    ADD CONSTRAINT "Agent_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Agent Agent_humanOwnerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Agent"
    ADD CONSTRAINT "Agent_humanOwnerId_fkey" FOREIGN KEY ("humanOwnerId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: ApiKeyUsageDaily ApiKeyUsageDaily_apiKeyId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKeyUsageDaily"
    ADD CONSTRAINT "ApiKeyUsageDaily_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES public."ApiKey"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: ApiKeyUsageLog ApiKeyUsageLog_apiKeyId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKeyUsageLog"
    ADD CONSTRAINT "ApiKeyUsageLog_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES public."ApiKey"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: ApiKey ApiKey_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKey"
    ADD CONSTRAINT "ApiKey_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: ApiKey ApiKey_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ApiKey"
    ADD CONSTRAINT "ApiKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: AuditLog AuditLog_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: AuthCode AuthCode_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuthCode"
    ADD CONSTRAINT "AuthCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: ControlTestRecord ControlTestRecord_controlInfoId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ControlTestRecord"
    ADD CONSTRAINT "ControlTestRecord_controlInfoId_fkey" FOREIGN KEY ("controlInfoId") REFERENCES public."NodeControlInfo"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomEnumValue CustomEnumValue_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomEnumValue"
    ADD CONSTRAINT "CustomEnumValue_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldDefinition CustomFieldDefinition_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldDefinition"
    ADD CONSTRAINT "CustomFieldDefinition_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldDefinition CustomFieldDefinition_groupLayerConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldDefinition"
    ADD CONSTRAINT "CustomFieldDefinition_groupLayerConfigId_fkey" FOREIGN KEY ("groupLayerConfigId") REFERENCES public."GroupLayerConfig"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldNodeValue CustomFieldNodeValue_customFieldId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldNodeValue"
    ADD CONSTRAINT "CustomFieldNodeValue_customFieldId_fkey" FOREIGN KEY ("customFieldId") REFERENCES public."CustomField"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldNodeValue CustomFieldNodeValue_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldNodeValue"
    ADD CONSTRAINT "CustomFieldNodeValue_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldValue CustomFieldValue_fieldDefinitionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldValue"
    ADD CONSTRAINT "CustomFieldValue_fieldDefinitionId_fkey" FOREIGN KEY ("fieldDefinitionId") REFERENCES public."CustomFieldDefinition"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldValue CustomFieldValue_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomFieldValue"
    ADD CONSTRAINT "CustomFieldValue_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomField CustomField_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."CustomField"
    ADD CONSTRAINT "CustomField_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Document Document_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Document"
    ADD CONSTRAINT "Document_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: DomainPrincipal DomainPrincipal_agenticPrimaryId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_agenticPrimaryId_fkey" FOREIGN KEY ("agenticPrimaryId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: DomainPrincipal DomainPrincipal_agenticSecondaryId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_agenticSecondaryId_fkey" FOREIGN KEY ("agenticSecondaryId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: DomainPrincipal DomainPrincipal_assignedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: DomainPrincipal DomainPrincipal_domainId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES public."DomainDefinition"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: DomainPrincipal DomainPrincipal_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: DomainPrincipal DomainPrincipal_humanOwnerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_humanOwnerId_fkey" FOREIGN KEY ("humanOwnerId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: DomainPrincipal DomainPrincipal_humanSecondaryId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainPrincipal"
    ADD CONSTRAINT "DomainPrincipal_humanSecondaryId_fkey" FOREIGN KEY ("humanSecondaryId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: DomainTemplate DomainTemplate_domainId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DomainTemplate"
    ADD CONSTRAINT "DomainTemplate_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES public."DomainDefinition"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: EmailVerificationToken EmailVerificationToken_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EmailVerificationToken"
    ADD CONSTRAINT "EmailVerificationToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: EvidenceEncryptionKey EvidenceEncryptionKey_attachmentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EvidenceEncryptionKey"
    ADD CONSTRAINT "EvidenceEncryptionKey_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES public."NodeAttachment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: EvidenceEncryptionKey EvidenceEncryptionKey_destroyedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EvidenceEncryptionKey"
    ADD CONSTRAINT "EvidenceEncryptionKey_destroyedById_fkey" FOREIGN KEY ("destroyedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: EvidenceQuarantine EvidenceQuarantine_acknowledgedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EvidenceQuarantine"
    ADD CONSTRAINT "EvidenceQuarantine_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: EvidenceQuarantine EvidenceQuarantine_attachmentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."EvidenceQuarantine"
    ADD CONSTRAINT "EvidenceQuarantine_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES public."NodeAttachment"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: FloorSteward FloorSteward_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."FloorSteward"
    ADD CONSTRAINT "FloorSteward_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: FloorSteward FloorSteward_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."FloorSteward"
    ADD CONSTRAINT "FloorSteward_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: GroupDocument GroupDocument_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupDocument"
    ADD CONSTRAINT "GroupDocument_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: GroupDocument GroupDocument_uploadedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupDocument"
    ADD CONSTRAINT "GroupDocument_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: GroupDomainConfig GroupDomainConfig_domainId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupDomainConfig"
    ADD CONSTRAINT "GroupDomainConfig_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES public."DomainDefinition"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: GroupDomainConfig GroupDomainConfig_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupDomainConfig"
    ADD CONSTRAINT "GroupDomainConfig_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: GroupLayerConfig GroupLayerConfig_groupDomainConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupLayerConfig"
    ADD CONSTRAINT "GroupLayerConfig_groupDomainConfigId_fkey" FOREIGN KEY ("groupDomainConfigId") REFERENCES public."GroupDomainConfig"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: GroupLegalRepresentative GroupLegalRepresentative_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupLegalRepresentative"
    ADD CONSTRAINT "GroupLegalRepresentative_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: GroupModuleConfig GroupModuleConfig_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupModuleConfig"
    ADD CONSTRAINT "GroupModuleConfig_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: GroupModuleConfig GroupModuleConfig_moduleId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."GroupModuleConfig"
    ADD CONSTRAINT "GroupModuleConfig_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES public."ModuleDefinition"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: HiddenSystemEnumValue HiddenSystemEnumValue_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."HiddenSystemEnumValue"
    ADD CONSTRAINT "HiddenSystemEnumValue_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: LayerDefinition LayerDefinition_domainId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."LayerDefinition"
    ADD CONSTRAINT "LayerDefinition_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES public."DomainDefinition"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeAssetInfo NodeAssetInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAssetInfo"
    ADD CONSTRAINT "NodeAssetInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeAttachment NodeAttachment_deletedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAttachment NodeAttachment_legalHoldPlacedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_legalHoldPlacedById_fkey" FOREIGN KEY ("legalHoldPlacedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAttachment NodeAttachment_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeAttachment NodeAttachment_perRecordKeyId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_perRecordKeyId_fkey" FOREIGN KEY ("perRecordKeyId") REFERENCES public."EvidenceEncryptionKey"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAttachment NodeAttachment_renderOfAttachmentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_renderOfAttachmentId_fkey" FOREIGN KEY ("renderOfAttachmentId") REFERENCES public."NodeAttachment"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAttachment NodeAttachment_supersededById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES public."NodeAttachment"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAttachment NodeAttachment_uploadedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAttachment"
    ADD CONSTRAINT "NodeAttachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeAuditInfo NodeAuditInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditInfo"
    ADD CONSTRAINT "NodeAuditInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeAuditLog NodeAuditLog_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAuditLog NodeAuditLog_apiKeyId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES public."ApiKey"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAuditLog NodeAuditLog_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeAuditLog NodeAuditLog_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAuditLog NodeAuditLog_onBehalfOfUserId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_onBehalfOfUserId_fkey" FOREIGN KEY ("onBehalfOfUserId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeAuditLog NodeAuditLog_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeAuditLog"
    ADD CONSTRAINT "NodeAuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeControlInfo NodeControlInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeControlInfo"
    ADD CONSTRAINT "NodeControlInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeCustomerInfo NodeCustomerInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeCustomerInfo"
    ADD CONSTRAINT "NodeCustomerInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeDataInfo NodeDataInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeDataInfo"
    ADD CONSTRAINT "NodeDataInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeFindingInfo NodeFindingInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeFindingInfo"
    ADD CONSTRAINT "NodeFindingInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeIncidentInfo NodeIncidentInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeIncidentInfo"
    ADD CONSTRAINT "NodeIncidentInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeIndicatorInfo NodeIndicatorInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeIndicatorInfo"
    ADD CONSTRAINT "NodeIndicatorInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeLegalEntityInfo NodeLegalEntityInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeLegalEntityInfo"
    ADD CONSTRAINT "NodeLegalEntityInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeLink NodeLink_createdById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeLink"
    ADD CONSTRAINT "NodeLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeLink NodeLink_sourceNodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeLink"
    ADD CONSTRAINT "NodeLink_sourceNodeId_fkey" FOREIGN KEY ("sourceNodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeLink NodeLink_targetNodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeLink"
    ADD CONSTRAINT "NodeLink_targetNodeId_fkey" FOREIGN KEY ("targetNodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodePolicyInfo NodePolicyInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodePolicyInfo"
    ADD CONSTRAINT "NodePolicyInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodePortfolioInfo NodePortfolioInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodePortfolioInfo"
    ADD CONSTRAINT "NodePortfolioInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeProcessInfo NodeProcessInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeProcessInfo"
    ADD CONSTRAINT "NodeProcessInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeProductInfo NodeProductInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeProductInfo"
    ADD CONSTRAINT "NodeProductInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeProjectInfo NodeProjectInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeProjectInfo"
    ADD CONSTRAINT "NodeProjectInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeReportInfo NodeReportInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeReportInfo"
    ADD CONSTRAINT "NodeReportInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeRiskInfo NodeRiskInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeRiskInfo"
    ADD CONSTRAINT "NodeRiskInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeSearchDocument NodeSearchDocument_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeSearchDocument"
    ADD CONSTRAINT "NodeSearchDocument_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeSupplierAccount NodeSupplierAccount_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeSupplierAccount"
    ADD CONSTRAINT "NodeSupplierAccount_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeTrainingInfo NodeTrainingInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeTrainingInfo"
    ADD CONSTRAINT "NodeTrainingInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeVendorInfo NodeVendorInfo_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeVendorInfo"
    ADD CONSTRAINT "NodeVendorInfo_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: NodeWorkingDoc NodeWorkingDoc_createdById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeWorkingDoc"
    ADD CONSTRAINT "NodeWorkingDoc_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeWorkingDoc NodeWorkingDoc_frozenAttachmentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeWorkingDoc"
    ADD CONSTRAINT "NodeWorkingDoc_frozenAttachmentId_fkey" FOREIGN KEY ("frozenAttachmentId") REFERENCES public."NodeAttachment"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: NodeWorkingDoc NodeWorkingDoc_modifiedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeWorkingDoc"
    ADD CONSTRAINT "NodeWorkingDoc_modifiedById_fkey" FOREIGN KEY ("modifiedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: NodeWorkingDoc NodeWorkingDoc_nodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NodeWorkingDoc"
    ADD CONSTRAINT "NodeWorkingDoc_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Node Node_agentAssigneeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_agentAssigneeId_fkey" FOREIGN KEY ("agentAssigneeId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_agentSecondaryId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_agentSecondaryId_fkey" FOREIGN KEY ("agentSecondaryId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_assigneeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_createdById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Node Node_delegateId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_delegateId_fkey" FOREIGN KEY ("delegateId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Node Node_groupLayerConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_groupLayerConfigId_fkey" FOREIGN KEY ("groupLayerConfigId") REFERENCES public."GroupLayerConfig"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Node Node_headId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_headId_fkey" FOREIGN KEY ("headId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_legalHoldPlacedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_legalHoldPlacedById_fkey" FOREIGN KEY ("legalHoldPlacedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_modifiedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_modifiedById_fkey" FOREIGN KEY ("modifiedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Node Node_orgUnitNodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_orgUnitNodeId_fkey" FOREIGN KEY ("orgUnitNodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: Node Node_parentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Node"
    ADD CONSTRAINT "Node_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: PasswordResetToken PasswordResetToken_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PasswordResetToken"
    ADD CONSTRAINT "PasswordResetToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Proposal Proposal_createdById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Proposal"
    ADD CONSTRAINT "Proposal_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

--
-- Name: Proposal Proposal_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Proposal"
    ADD CONSTRAINT "Proposal_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: Proposal Proposal_reviewedById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Proposal"
    ADD CONSTRAINT "Proposal_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: RefreshToken RefreshToken_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RefreshToken"
    ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: RiskScoringScale RiskScoringScale_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."RiskScoringScale"
    ADD CONSTRAINT "RiskScoringScale_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: StatusConfig StatusConfig_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StatusConfig"
    ADD CONSTRAINT "StatusConfig_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: StatusConfig StatusConfig_groupLayerConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StatusConfig"
    ADD CONSTRAINT "StatusConfig_groupLayerConfigId_fkey" FOREIGN KEY ("groupLayerConfigId") REFERENCES public."GroupLayerConfig"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: SupplierAccount SupplierAccount_supplierId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."SupplierAccount"
    ADD CONSTRAINT "SupplierAccount_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES public."Supplier"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserAgentGrant UserAgentGrant_agentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserAgentGrant"
    ADD CONSTRAINT "UserAgentGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserAgentGrant UserAgentGrant_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserAgentGrant"
    ADD CONSTRAINT "UserAgentGrant_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserAgentGrant UserAgentGrant_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserAgentGrant"
    ADD CONSTRAINT "UserAgentGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserDomainPermission UserDomainPermission_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserDomainPermission"
    ADD CONSTRAINT "UserDomainPermission_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserDomainPermission UserDomainPermission_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserDomainPermission"
    ADD CONSTRAINT "UserDomainPermission_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserModulePermission UserModulePermission_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserModulePermission"
    ADD CONSTRAINT "UserModulePermission_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserModulePermission UserModulePermission_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserModulePermission"
    ADD CONSTRAINT "UserModulePermission_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: UserPreference UserPreference_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."UserPreference"
    ADD CONSTRAINT "UserPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: User User_groupId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public."Group"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: User User_managerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: User User_orgUnitScopeNodeId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_orgUnitScopeNodeId_fkey" FOREIGN KEY ("orgUnitScopeNodeId") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: WebAuthnCredential WebAuthnCredential_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WebAuthnCredential"
    ADD CONSTRAINT "WebAuthnCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: _AgentGrc _AgentGrc_A_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."_AgentGrc"
    ADD CONSTRAINT "_AgentGrc_A_fkey" FOREIGN KEY ("A") REFERENCES public."Agent"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: _AgentGrc _AgentGrc_B_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."_AgentGrc"
    ADD CONSTRAINT "_AgentGrc_B_fkey" FOREIGN KEY ("B") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: _UserNodeAssignment _UserNodeAssignment_A_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."_UserNodeAssignment"
    ADD CONSTRAINT "_UserNodeAssignment_A_fkey" FOREIGN KEY ("A") REFERENCES public."Node"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: _UserNodeAssignment _UserNodeAssignment_B_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."_UserNodeAssignment"
    ADD CONSTRAINT "_UserNodeAssignment_B_fkey" FOREIGN KEY ("B") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: CustomFieldNodeValue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."CustomFieldNodeValue" ENABLE ROW LEVEL SECURITY;

--
-- Name: Node; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Node" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeAssetInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeAssetInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeAttachment; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeAttachment" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeAuditInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeAuditInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeControlInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeControlInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeCustomerInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeCustomerInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeDataInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeDataInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeFindingInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeFindingInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeIncidentInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeIncidentInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeIndicatorInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeIndicatorInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeLegalEntityInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeLegalEntityInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeLink; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeLink" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodePolicyInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodePolicyInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodePortfolioInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodePortfolioInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeProcessInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeProcessInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeProductInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeProductInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeProjectInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeProjectInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeReportInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeReportInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeRiskInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeRiskInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeSearchDocument; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeSearchDocument" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeTrainingInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeTrainingInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeVendorInfo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeVendorInfo" ENABLE ROW LEVEL SECURITY;

--
-- Name: NodeWorkingDoc; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NodeWorkingDoc" ENABLE ROW LEVEL SECURITY;

--
-- Name: CustomFieldNodeValue cfnv_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY cfnv_del ON public."CustomFieldNodeValue" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "CustomFieldNodeValue"."nodeId"))));

--
-- Name: CustomFieldNodeValue cfnv_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY cfnv_ins ON public."CustomFieldNodeValue" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "CustomFieldNodeValue"."nodeId"))));

--
-- Name: CustomFieldNodeValue cfnv_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY cfnv_read ON public."CustomFieldNodeValue" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "CustomFieldNodeValue"."nodeId"))));

--
-- Name: CustomFieldNodeValue cfnv_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY cfnv_upd ON public."CustomFieldNodeValue" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "CustomFieldNodeValue"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "CustomFieldNodeValue"."nodeId"))));

--
-- Name: NodeAssetInfo nasset_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nasset_del ON public."NodeAssetInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAssetInfo"."nodeId"))));

--
-- Name: NodeAssetInfo nasset_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nasset_ins ON public."NodeAssetInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAssetInfo"."nodeId"))));

--
-- Name: NodeAssetInfo nasset_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nasset_read ON public."NodeAssetInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAssetInfo"."nodeId"))));

--
-- Name: NodeAssetInfo nasset_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nasset_upd ON public."NodeAssetInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAssetInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAssetInfo"."nodeId"))));

--
-- Name: NodeAttachment natt_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY natt_del ON public."NodeAttachment" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAttachment"."nodeId"))));

--
-- Name: NodeAttachment natt_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY natt_ins ON public."NodeAttachment" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAttachment"."nodeId"))));

--
-- Name: NodeAttachment natt_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY natt_read ON public."NodeAttachment" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAttachment"."nodeId"))));

--
-- Name: NodeAttachment natt_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY natt_upd ON public."NodeAttachment" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAttachment"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAttachment"."nodeId"))));

--
-- Name: NodeAuditInfo naudit_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY naudit_del ON public."NodeAuditInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAuditInfo"."nodeId"))));

--
-- Name: NodeAuditInfo naudit_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY naudit_ins ON public."NodeAuditInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAuditInfo"."nodeId"))));

--
-- Name: NodeAuditInfo naudit_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY naudit_read ON public."NodeAuditInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAuditInfo"."nodeId"))));

--
-- Name: NodeAuditInfo naudit_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY naudit_upd ON public."NodeAuditInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAuditInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeAuditInfo"."nodeId"))));

--
-- Name: NodeControlInfo ncontrol_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncontrol_del ON public."NodeControlInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeControlInfo"."nodeId"))));

--
-- Name: NodeControlInfo ncontrol_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncontrol_ins ON public."NodeControlInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeControlInfo"."nodeId"))));

--
-- Name: NodeControlInfo ncontrol_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncontrol_read ON public."NodeControlInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeControlInfo"."nodeId"))));

--
-- Name: NodeControlInfo ncontrol_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncontrol_upd ON public."NodeControlInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeControlInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeControlInfo"."nodeId"))));

--
-- Name: NodeCustomerInfo ncustomer_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncustomer_del ON public."NodeCustomerInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeCustomerInfo"."nodeId"))));

--
-- Name: NodeCustomerInfo ncustomer_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncustomer_ins ON public."NodeCustomerInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeCustomerInfo"."nodeId"))));

--
-- Name: NodeCustomerInfo ncustomer_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncustomer_read ON public."NodeCustomerInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeCustomerInfo"."nodeId"))));

--
-- Name: NodeCustomerInfo ncustomer_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ncustomer_upd ON public."NodeCustomerInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeCustomerInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeCustomerInfo"."nodeId"))));

--
-- Name: NodeDataInfo ndata_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ndata_del ON public."NodeDataInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeDataInfo"."nodeId"))));

--
-- Name: NodeDataInfo ndata_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ndata_ins ON public."NodeDataInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeDataInfo"."nodeId"))));

--
-- Name: NodeDataInfo ndata_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ndata_read ON public."NodeDataInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeDataInfo"."nodeId"))));

--
-- Name: NodeDataInfo ndata_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ndata_upd ON public."NodeDataInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeDataInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeDataInfo"."nodeId"))));

--
-- Name: NodeFindingInfo nfinding_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nfinding_del ON public."NodeFindingInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeFindingInfo"."nodeId"))));

--
-- Name: NodeFindingInfo nfinding_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nfinding_ins ON public."NodeFindingInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeFindingInfo"."nodeId"))));

--
-- Name: NodeFindingInfo nfinding_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nfinding_read ON public."NodeFindingInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeFindingInfo"."nodeId"))));

--
-- Name: NodeFindingInfo nfinding_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nfinding_upd ON public."NodeFindingInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeFindingInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeFindingInfo"."nodeId"))));

--
-- Name: NodeIncidentInfo nincident_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nincident_del ON public."NodeIncidentInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIncidentInfo"."nodeId"))));

--
-- Name: NodeIncidentInfo nincident_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nincident_ins ON public."NodeIncidentInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIncidentInfo"."nodeId"))));

--
-- Name: NodeIncidentInfo nincident_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nincident_read ON public."NodeIncidentInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIncidentInfo"."nodeId"))));

--
-- Name: NodeIncidentInfo nincident_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nincident_upd ON public."NodeIncidentInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIncidentInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIncidentInfo"."nodeId"))));

--
-- Name: NodeIndicatorInfo nindicator_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nindicator_del ON public."NodeIndicatorInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIndicatorInfo"."nodeId"))));

--
-- Name: NodeIndicatorInfo nindicator_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nindicator_ins ON public."NodeIndicatorInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIndicatorInfo"."nodeId"))));

--
-- Name: NodeIndicatorInfo nindicator_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nindicator_read ON public."NodeIndicatorInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIndicatorInfo"."nodeId"))));

--
-- Name: NodeIndicatorInfo nindicator_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nindicator_upd ON public."NodeIndicatorInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIndicatorInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeIndicatorInfo"."nodeId"))));

--
-- Name: NodeLegalEntityInfo nlegalentity_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlegalentity_del ON public."NodeLegalEntityInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeLegalEntityInfo"."nodeId"))));

--
-- Name: NodeLegalEntityInfo nlegalentity_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlegalentity_ins ON public."NodeLegalEntityInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeLegalEntityInfo"."nodeId"))));

--
-- Name: NodeLegalEntityInfo nlegalentity_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlegalentity_read ON public."NodeLegalEntityInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeLegalEntityInfo"."nodeId"))));

--
-- Name: NodeLegalEntityInfo nlegalentity_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlegalentity_upd ON public."NodeLegalEntityInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeLegalEntityInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeLegalEntityInfo"."nodeId"))));

--
-- Name: NodeLink nlink_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlink_del ON public."NodeLink" FOR DELETE USING (((EXISTS ( SELECT 1
   FROM public."Node" s
  WHERE (s.id = "NodeLink"."sourceNodeId"))) AND (EXISTS ( SELECT 1
   FROM public."Node" t
  WHERE (t.id = "NodeLink"."targetNodeId")))));

--
-- Name: NodeLink nlink_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlink_ins ON public."NodeLink" FOR INSERT WITH CHECK (((EXISTS ( SELECT 1
   FROM public."Node" s
  WHERE (s.id = "NodeLink"."sourceNodeId"))) AND (EXISTS ( SELECT 1
   FROM public."Node" t
  WHERE (t.id = "NodeLink"."targetNodeId")))));

--
-- Name: NodeLink nlink_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlink_read ON public."NodeLink" FOR SELECT USING (((EXISTS ( SELECT 1
   FROM public."Node" s
  WHERE (s.id = "NodeLink"."sourceNodeId"))) AND (EXISTS ( SELECT 1
   FROM public."Node" t
  WHERE (t.id = "NodeLink"."targetNodeId")))));

--
-- Name: NodeLink nlink_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nlink_upd ON public."NodeLink" FOR UPDATE USING (((EXISTS ( SELECT 1
   FROM public."Node" s
  WHERE (s.id = "NodeLink"."sourceNodeId"))) AND (EXISTS ( SELECT 1
   FROM public."Node" t
  WHERE (t.id = "NodeLink"."targetNodeId"))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM public."Node" s
  WHERE (s.id = "NodeLink"."sourceNodeId"))) AND (EXISTS ( SELECT 1
   FROM public."Node" t
  WHERE (t.id = "NodeLink"."targetNodeId")))));

--
-- Name: Node node_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY node_del ON public."Node" FOR DELETE USING (("groupId" = current_setting('app.group_id'::text, true)));

--
-- Name: Node node_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY node_ins ON public."Node" FOR INSERT WITH CHECK (("groupId" = current_setting('app.group_id'::text, true)));

--
-- Name: Node node_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY node_read ON public."Node" FOR SELECT USING ((("groupId" = current_setting('app.group_id'::text, true)) AND ((current_setting('app.domains'::text, true) = '*'::text) OR ("domainCode" = 'ORG'::text) OR ("domainCode" = ANY (string_to_array(current_setting('app.domains'::text, true), ','::text))))));

--
-- Name: Node node_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY node_upd ON public."Node" FOR UPDATE USING (("groupId" = current_setting('app.group_id'::text, true))) WITH CHECK (("groupId" = current_setting('app.group_id'::text, true)));

--
-- Name: NodePolicyInfo npolicy_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY npolicy_del ON public."NodePolicyInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePolicyInfo"."nodeId"))));

--
-- Name: NodePolicyInfo npolicy_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY npolicy_ins ON public."NodePolicyInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePolicyInfo"."nodeId"))));

--
-- Name: NodePolicyInfo npolicy_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY npolicy_read ON public."NodePolicyInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePolicyInfo"."nodeId"))));

--
-- Name: NodePolicyInfo npolicy_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY npolicy_upd ON public."NodePolicyInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePolicyInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePolicyInfo"."nodeId"))));

--
-- Name: NodePortfolioInfo nportfolio_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nportfolio_del ON public."NodePortfolioInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePortfolioInfo"."nodeId"))));

--
-- Name: NodePortfolioInfo nportfolio_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nportfolio_ins ON public."NodePortfolioInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePortfolioInfo"."nodeId"))));

--
-- Name: NodePortfolioInfo nportfolio_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nportfolio_read ON public."NodePortfolioInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePortfolioInfo"."nodeId"))));

--
-- Name: NodePortfolioInfo nportfolio_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nportfolio_upd ON public."NodePortfolioInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePortfolioInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodePortfolioInfo"."nodeId"))));

--
-- Name: NodeProcessInfo nprocess_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nprocess_del ON public."NodeProcessInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProcessInfo"."nodeId"))));

--
-- Name: NodeProcessInfo nprocess_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nprocess_ins ON public."NodeProcessInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProcessInfo"."nodeId"))));

--
-- Name: NodeProcessInfo nprocess_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nprocess_read ON public."NodeProcessInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProcessInfo"."nodeId"))));

--
-- Name: NodeProcessInfo nprocess_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nprocess_upd ON public."NodeProcessInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProcessInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProcessInfo"."nodeId"))));

--
-- Name: NodeProductInfo nproduct_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproduct_del ON public."NodeProductInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProductInfo"."nodeId"))));

--
-- Name: NodeProductInfo nproduct_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproduct_ins ON public."NodeProductInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProductInfo"."nodeId"))));

--
-- Name: NodeProductInfo nproduct_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproduct_read ON public."NodeProductInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProductInfo"."nodeId"))));

--
-- Name: NodeProductInfo nproduct_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproduct_upd ON public."NodeProductInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProductInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProductInfo"."nodeId"))));

--
-- Name: NodeProjectInfo nproject_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproject_del ON public."NodeProjectInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProjectInfo"."nodeId"))));

--
-- Name: NodeProjectInfo nproject_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproject_ins ON public."NodeProjectInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProjectInfo"."nodeId"))));

--
-- Name: NodeProjectInfo nproject_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproject_read ON public."NodeProjectInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProjectInfo"."nodeId"))));

--
-- Name: NodeProjectInfo nproject_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nproject_upd ON public."NodeProjectInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProjectInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeProjectInfo"."nodeId"))));

--
-- Name: NodeReportInfo nreport_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nreport_del ON public."NodeReportInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeReportInfo"."nodeId"))));

--
-- Name: NodeReportInfo nreport_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nreport_ins ON public."NodeReportInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeReportInfo"."nodeId"))));

--
-- Name: NodeReportInfo nreport_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nreport_read ON public."NodeReportInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeReportInfo"."nodeId"))));

--
-- Name: NodeReportInfo nreport_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nreport_upd ON public."NodeReportInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeReportInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeReportInfo"."nodeId"))));

--
-- Name: NodeRiskInfo nrisk_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nrisk_del ON public."NodeRiskInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeRiskInfo"."nodeId"))));

--
-- Name: NodeRiskInfo nrisk_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nrisk_ins ON public."NodeRiskInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeRiskInfo"."nodeId"))));

--
-- Name: NodeRiskInfo nrisk_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nrisk_read ON public."NodeRiskInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeRiskInfo"."nodeId"))));

--
-- Name: NodeRiskInfo nrisk_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nrisk_upd ON public."NodeRiskInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeRiskInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeRiskInfo"."nodeId"))));

--
-- Name: NodeSearchDocument nsd_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nsd_del ON public."NodeSearchDocument" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeSearchDocument"."nodeId"))));

--
-- Name: NodeSearchDocument nsd_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nsd_ins ON public."NodeSearchDocument" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeSearchDocument"."nodeId"))));

--
-- Name: NodeSearchDocument nsd_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nsd_read ON public."NodeSearchDocument" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeSearchDocument"."nodeId"))));

--
-- Name: NodeSearchDocument nsd_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nsd_upd ON public."NodeSearchDocument" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeSearchDocument"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeSearchDocument"."nodeId"))));

--
-- Name: NodeTrainingInfo ntraining_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ntraining_del ON public."NodeTrainingInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeTrainingInfo"."nodeId"))));

--
-- Name: NodeTrainingInfo ntraining_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ntraining_ins ON public."NodeTrainingInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeTrainingInfo"."nodeId"))));

--
-- Name: NodeTrainingInfo ntraining_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ntraining_read ON public."NodeTrainingInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeTrainingInfo"."nodeId"))));

--
-- Name: NodeTrainingInfo ntraining_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY ntraining_upd ON public."NodeTrainingInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeTrainingInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeTrainingInfo"."nodeId"))));

--
-- Name: NodeVendorInfo nvendor_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nvendor_del ON public."NodeVendorInfo" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeVendorInfo"."nodeId"))));

--
-- Name: NodeVendorInfo nvendor_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nvendor_ins ON public."NodeVendorInfo" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeVendorInfo"."nodeId"))));

--
-- Name: NodeVendorInfo nvendor_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nvendor_read ON public."NodeVendorInfo" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeVendorInfo"."nodeId"))));

--
-- Name: NodeVendorInfo nvendor_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nvendor_upd ON public."NodeVendorInfo" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeVendorInfo"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeVendorInfo"."nodeId"))));

--
-- Name: NodeWorkingDoc nwd_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nwd_del ON public."NodeWorkingDoc" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeWorkingDoc"."nodeId"))));

--
-- Name: NodeWorkingDoc nwd_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nwd_ins ON public."NodeWorkingDoc" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeWorkingDoc"."nodeId"))));

--
-- Name: NodeWorkingDoc nwd_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nwd_read ON public."NodeWorkingDoc" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeWorkingDoc"."nodeId"))));

--
-- Name: NodeWorkingDoc nwd_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nwd_upd ON public."NodeWorkingDoc" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeWorkingDoc"."nodeId")))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public."Node" n
  WHERE (n.id = "NodeWorkingDoc"."nodeId"))));

--
-- PostgreSQL database dump complete
--
