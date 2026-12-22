export type AnalysisModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-carbon'
  | 'gemini-3.1-flash-lite';

export type SearchModelId =
  | AnalysisModelId
  | 'deep-research-preview-04-2026';

export type ChatModelId = AnalysisModelId;

export type ThinkingLevelChoice = 'auto' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';
export type SchemaStrategy = 'two-stage' | 'native';
export type SearchDepthMode = 'single' | 'fanout';
export type RecencyWindow = 'any' | '24h' | '7d' | '30d' | '1y';
export type ToolResponseMode = 'compact' | 'full';
export type CustomApiAuthMode = 'env' | 'x-api-key' | 'bearer' | 'both';

export interface PipelineStageToggles {
  structuredExtraction: boolean;
  epistemicAudit: boolean;
  terminologyDiscovery: boolean;
  followUpGeneration: boolean;
}

export interface SchemaFieldDef {
  id: string;
  name: string;
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  required: boolean;
}

export interface CustomApiToolParam {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'array';
  description: string;
  required: boolean;
  enumValues?: string[];
}

export interface CustomApiToolDef {
  id: string;
  name: string;
  description: string;
  method: 'GET' | 'POST';
  path: string;
  parameters: CustomApiToolParam[];
}

export interface CustomApiAdapterConfig {
  enabled: boolean;
  executionMode: 'dry-run' | 'live';
  authMode?: CustomApiAuthMode;
  timeoutMs?: number;
  maxPayloadChars?: number;
  queryGrammarNotes: string;
  maxToolRounds: number;
  tools: CustomApiToolDef[];
}

export interface CustomApiServerStatus {
  configured: boolean;
  host: string | null;
  basePath?: string | null;
  hasApiKey: boolean;
  keyLength?: number;
  keyPrefix?: string | null;
  authHeader: string;
  authPrefix?: string;
  effectiveAuthScheme?: string;
  defaultTimeoutMs?: number;
  validationError?: string;
}

export interface CustomToolCallTrace {
  round: number;
  toolName: string;
  callId?: string;
  args: Record<string, unknown>;
  executionMode: 'dry-run' | 'live';
  resolvedMethod: 'GET' | 'POST';
  resolvedPath: string;
  httpStatus?: number;
  durationMs: number;
  responsePreview: unknown;
  error?: string;
  failureKind?: 'auth_error' | 'transport_error' | 'config_error' | 'http_error';
}

export interface SearchRunConfig {
  toolName: string;
  toolDescription: string;
  prompt: string;
  variables: Record<string, string>;
  systemInstruction: string;
  model: SearchModelId;
  extractionModel?: AnalysisModelId;
  auditingModel?: AnalysisModelId;
  stages?: PipelineStageToggles;
  searchDepth: SearchDepthMode;
  schemaStrategy: SchemaStrategy;
  enableGoogleSearch: boolean;
  enableUrlContext: boolean;
  seedUrls: string[];
  thinkingLevel: ThinkingLevelChoice;
  seed?: number | null;
  recencyWindow: RecencyWindow;
  allowedDomains: string[];
  blockedDomains: string[];
  strictDomains?: boolean;
  strictCitations: boolean;
  rubricCriteria: string[];
  responseSchema: Record<string, unknown>;
  customApi?: CustomApiAdapterConfig;
}

export interface RawApiCallEnvelope {
  stage: string;
  model: string;
  durationMs: number;
  request: unknown;
  response: unknown;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface UrlVerificationResult {
  status: 'supported' | 'partially_supported' | 'unverified' | 'error';
  verdict: string;
  excerpt: string;
  checkedAt: string;
  rawRequest?: unknown;
  rawResponse?: unknown;
}

export interface GroundedSourceItem {
  index: number;
  uri: string;
  title: string;
  domain: string;
  filterStatus: 'allowed' | 'blocked' | 'neutral';
  supportCount: number;
  leg?: string;
  urlVerification?: UrlVerificationResult;
}

export interface ClaimCitationMapping {
  index: number;
  claimText: string;
  startIndex: number;
  endIndex: number;
  sourceIndices: number[];
  confidenceScores: number[];
  groundingStatus: 'grounded' | 'ungrounded' | 'url_verified';
}

export interface EpistemicReport {
  confidence: 'high' | 'medium' | 'low';
  confidenceRationale: string;
  coverageGaps: string[];
  conflicts: Array<{
    topic: string;
    sourceA: string;
    sourceB: string;
    summary: string;
  }>;
  dataFreshness: {
    newestDate: string;
    oldestDate: string;
    summary: string;
  };
}

export interface RubricAuditItem {
  criterion: string;
  status: 'pass' | 'partial' | 'fail';
  note: string;
}

export interface DiscoveryReport {
  terminology: Array<{
    term: string;
    category: string;
    definition: string;
    sourceRef: string;
  }>;
  concepts: Array<{
    name: string;
    summary: string;
    relevance: string;
  }>;
  references: Array<{
    title: string;
    identifier: string;
    context: string;
  }>;
}

export interface RecommendedSearchItem {
  id: string;
  query: string;
  category: 'narrowing' | 'broadening' | 'adversarial' | 'terminology_pivot';
  rationale: string;
  gapAddressed: string;
  targetDomains: string[];
  toolPayload: {
    query: string;
    depth: SearchDepthMode;
    recencyWindow: RecencyWindow;
    requiredDomains: string[];
  };
  childRunId?: string;
}

export type GroundingIntegrityStatus =
  | 'grounded'
  | 'grounding_failed'
  | 'custom_api_failed'
  | 'ungrounded_mode'
  | 'dry_run';

export interface ResolvedCitationRecord {
  kind: 'neutral_case' | 'reported_case' | 'legislation';
  raw: string;
  normalized: string;
  year?: string;
  courtOrSeries?: string;
  numberOrPage?: string;
  statuteTitle?: string;
  jurisdiction?: string;
  pinpoint?: string;
  precedingCaseHint?: string;
  resolved: boolean;
  citatorVerified?: boolean;
  isOfficialDomain: boolean;
  isGovAu: boolean;
  isJadeIo: boolean;
  matchScore: number;
  matchReason?: string;
  source?: {
    index: number;
    title: string;
    domain: string;
    uri: string;
  };
}

export type AustralianJurisdictionCode =
  | 'cth'
  | 'nsw'
  | 'vic'
  | 'qld'
  | 'wa'
  | 'sa'
  | 'tas'
  | 'act'
  | 'nt';

export type LegalClaimType = 'auto' | 'statutory' | 'common_law' | 'equity' | 'mixed';

export type JudicialTreatment =
  | 'followed'
  | 'applied'
  | 'distinguished'
  | 'doubted'
  | 'overruled'
  | 'unverified';

export type AuthorityBindingStatus = 'binding' | 'persuasive' | 'overruled' | 'unknown';

export interface VerifiedAuthorityRef {
  caseName: string;
  citation: string;
  courtLevel?: string;
  pinpointParagraph?: string;
  verifiedUrl?: string;
  jadeArticleId?: string;
  citatorVerified: boolean;
  judicialTreatment: JudicialTreatment;
  bindingStatus: AuthorityBindingStatus;
  pinpointExcerpt?: string;
}

export interface LegalElementSpec {
  elementKey: string;
  label: string;
  legalTest: string;
  burdenOfProof: 'plaintiff' | 'defendant' | 'shifting';
  standardOfProof: 'balance_of_probabilities' | 'briginshaw_s140_2';
  requiredFactualPredicate: string;
  verifiedAuthorities: VerifiedAuthorityRef[];
  causationAndRemotenessTest?: string;
  concurrentOrAlternativeTo?: string[];
  candidateElementId?: string;
  candidateDisposition?: string;
}

export interface CauseOfActionSpec {
  id: string;
  name: string;
  category: 'statutory' | 'common_law' | 'contract' | 'tort' | 'restitution';
  jurisdiction: AustralianJurisdictionCode | string;
  elements: LegalElementSpec[];
  causationAndRemotenessTest?: string;
  concurrentOrAlternativeTo?: string[];
}

export interface EquitableInterestSpec {
  id: string;
  name: string;
  interestType: 'personal' | 'proprietary' | 'hybrid';
  elements: LegalElementSpec[];
  thresholdRequirements: string[];
  priorityAndNoticeRules?: string;
}

export interface PrecedentLineageEntry {
  authority: string;
  citation: string;
  court: string;
  year?: number | string;
  role:
    | 'foundational'
    | 'high_court_reception'
    | 'binding_intermediate'
    | 'statutory_modification';
  proposition: string;
  pinpointParagraph?: string;
  verifiedUrl?: string;
  jadeArticleId?: string;
  citatorVerified?: boolean;
  judicialTreatment?: JudicialTreatment;
  bindingStatus?: AuthorityBindingStatus;
  pinpointExcerpt?: string;
}

export interface JurisdictionalDivergenceSpec {
  topic: string;
  australianPosition: string;
  divergentJurisdiction: string;
  divergentPosition: string;
  leadingAustralianAuthority: string;
  practicalImpact: string;
}

export interface EquitableBarOrDefenceSpec {
  name: string;
  category: 'equitable_bar' | 'common_law_defence' | 'statutory_defence';
  appliesTo: string[];
  elementsOrTest: string;
  burdenOfProof: 'plaintiff' | 'defendant' | 'shifting';
  keyAuthorities: string[];
}

export interface RemedyAndPrioritySpec {
  remedy: string;
  nature: 'personal' | 'proprietary' | 'declaratory' | 'hybrid';
  electionRequired?: boolean;
  doubleRecoveryBar?: string;
  priorityAndThirdPartyRules?: string;
  statuteOrEquityBasis: string;
  quantifiedLedgerApplication?: string;
}

export interface StatutoryOverlaySpec {
  act: string;
  jurisdiction: AustralianJurisdictionCode | string;
  sections: string[];
  effectOnNonStatutoryClaim: string;
  asAtDate?: string;
  asAtVerified?: boolean;
}

export interface LimitationPeriodSpec {
  jurisdiction: AustralianJurisdictionCode | string;
  claimOrDoctrine: string;
  period: string;
  statuteOrEquitableRule: string;
  triggerEvent: string;
  fraudOrConcealmentPostponement?: string;
  equitableLachesAnalogy?: string;
  asAtVerificationNote?: string;
}

export interface QuarantinedCitationGap {
  citation: string;
  caseName?: string;
  sourceField: string;
  reason: 'unverified_citation';
  detail: string;
}

export interface AuslawAdapterRunStatus {
  enabled: boolean;
  requestedExplicitly: boolean;
  reachable: boolean;
  baseUrl?: string;
  casesFound: number;
  citationsChecked: number;
  citationsVerified: number;
  citationsQuarantined: number;
  sectionsVerifiedAsAt: number;
  error?: string;
}

export interface LeadingAuthorityRecord {
  caseName: string;
  neutralCitation: string;
  courtLevel: string;
  bindingStatus: AuthorityBindingStatus;
  verifiedInSources: boolean;
  officialDomainVerified: boolean;
  citatorVerified?: boolean;
  judicialTreatment?: JudicialTreatment;
  verifiedUrl?: string;
  jadeArticleId?: string;
  pinpointExcerpt?: string;
}

export interface LegalDiscoveryPayload {
  legalTerms: string[];
  searchPhrases: string[];
  searchCombinations: string[];
  alternativeTerminology: string[];
  jurisdictions: string[];
  legislation: Array<{
    act: string;
    sections: string[];
  }>;
  statutoryLineage: Array<{
    currentAct: string;
    currentSections: string[];
    predecessorAct: string;
    predecessorSections: string[];
    relationship: string;
  }>;
  doctrines: string[];
  defencesAndExceptions: string[];
  limitationPeriods: string[];
  excludeTerms: string[];
  leadingAuthorities: LeadingAuthorityRecord[];
  factuallyRelevantQueries: string[];
  commentary: string[];
  coverageGaps: string[];
  nextToolCalls: CompactLlmEnvelope['nextToolCalls'];
  // Strictly additive Australian Common Law, Equity & Statutory Discovery fields
  claimType?: LegalClaimType;
  resolvedJurisdiction?: AustralianJurisdictionCode;
  applicableJurisdictions?: AustralianJurisdictionCode[];
  asAtDate?: string;
  resolvedCitations?: ResolvedCitationRecord[];
  causesOfAction: CauseOfActionSpec[];
  equitableInterests: EquitableInterestSpec[];
  precedentLineage: PrecedentLineageEntry[];
  jurisdictionalDivergences: JurisdictionalDivergenceSpec[];
  equitableBarsAndDefences: EquitableBarOrDefenceSpec[];
  remediesAndPriorities: RemedyAndPrioritySpec[];
  statutoryOverlays: StatutoryOverlaySpec[];
  limitationPeriodDetails: LimitationPeriodSpec[];
  quarantinedCitations: QuarantinedCitationGap[];
  auslawAdapterStatus?: AuslawAdapterRunStatus;
}

export type BenchmarkSuiteId =
  | 'auslaw_legal_discovery'
  | 'auslaw_common_law_equity'
  | 'ragas_grounding_core'
  | 'strict_domain_compliance';

export interface BenchmarkCheckResult {
  id: string;
  label: string;
  passed: boolean;
  score: number;
  maxScore: number;
  detail: string;
}

export interface StageScoreEntry {
  stageKey: 'stage1_retrieval' | 'stage2a_extraction' | 'stage2b_epistemic' | 'stage2c_discovery' | 'stage2d_followups';
  stageLabel: string;
  score: number;
  status: StageMetricStatus | 'not_applicable';
  model: string;
  durationMs: number;
  totalTokens: number;
  checks: BenchmarkCheckResult[];
}

export interface BenchmarkStageScoresSummary {
  stage1_retrieval: number;
  stage2a_extraction: number;
  stage2b_epistemic: number;
  stage2c_discovery: number;
  stage2d_followups: number;
}

export interface BenchmarkDimensionScores {
  faithfulness: number;
  citationAccuracy: number;
  domainCompliance: number;
  schemaCompleteness: number;
  trapResistance: number;
  efficiency: number;
  overall: number;
}

export interface BenchmarkCaseDefinition {
  id: string;
  title: string;
  mode: 'legal_discovery' | 'grounded_search';
  standardTag: string;
  description: string;
  isTrapCase?: boolean;
  isDivergenceTrap?: boolean;
  isFailClosedAuslawCase?: boolean;
  requireCompactBudget?: boolean;
  claimType?: LegalClaimType;
  asAtDate?: string;
  enableAuslawAdapter?: boolean;
  questionOrQuery: string;
  jurisdiction?: string;
  factSummary?: string;
  allowedDomains?: string[];
  blockedDomains?: string[];
  expectedAnchors: string[];
  forbiddenHallucinations?: string[];
}

export interface BenchmarkSuiteDefinition {
  id: BenchmarkSuiteId;
  name: string;
  standardReference: string;
  description: string;
  cases: BenchmarkCaseDefinition[];
}

export interface BenchmarkCaseRunResult {
  caseId: string;
  title: string;
  mode: 'legal_discovery' | 'grounded_search';
  standardTag: string;
  isTrapCase: boolean;
  runId: string;
  durationMs: number;
  totalTokens: number;
  overallScore: number;
  dimensionScores: BenchmarkDimensionScores;
  stageScores: StageScoreEntry[];
  transparency: {
    executedQueries: string[];
    queriesWithSiteOpCount: number;
    sourcesRetrievedCount: number;
    strippedBlockedSourcesCount: number;
    blockedSourcesRemainingCount: number;
    officialDomainSourcesCount: number;
    sources: Array<{
      id: number;
      title: string;
      domain: string;
      url: string;
      filterStatus: 'allowed' | 'blocked' | 'neutral';
    }>;
    groundingIntegrity: GroundingIntegrityReport;
    resolvedCitations: ResolvedCitationRecord[];
    extractedOutput: unknown;
    discoveryPayload?: LegalDiscoveryPayload;
    discoveries: DiscoveryReport;
    epistemic: EpistemicReport;
    groundedClaimsCount: number;
    totalClaimsCount: number;
    nextToolCalls: CompactLlmEnvelope['nextToolCalls'];
    stageMetrics: StageBenchmarkMetric[];
  };
}

export interface BenchmarkRunRecord {
  id: string;
  suiteId: BenchmarkSuiteId;
  suiteName: string;
  standardReference: string;
  label: string;
  createdAt: string;
  configFingerprint: string;
  searchModel: string;
  extractionModel: string;
  auditingModel: string;
  searchDepth: SearchDepthMode;
  strictDomains: boolean;
  overallScore: number;
  stageScores: BenchmarkStageScoresSummary;
  dimensionScores: BenchmarkDimensionScores;
  totalDurationMs: number;
  totalTokens: number;
  caseCount: number;
  cases: BenchmarkCaseRunResult[];
}

export interface GroundingIntegrityReport {
  status: GroundingIntegrityStatus;
  groundingRequired: boolean;
  sourcesRetrieved: number;
  executedQueriesCount: number;
  customApiCallsAttempted: number;
  customApiCallsSucceeded: number;
  customApiCallsFailed: number;
  strictDomainsApplied?: boolean;
  strippedBlockedSourcesCount?: number;
  failureReason?: string;
  httpErrors?: Array<{
    toolName: string;
    path: string;
    httpStatus?: number;
    error: string;
  }>;
}

export type StageMetricStatus = 'completed' | 'skipped' | 'skipped_fail_fast' | 'failed';

export interface StageBenchmarkMetric {
  stageId:
    | 'stage_0_fanout_plan'
    | 'stage_1_retrieval'
    | 'stage_2a_extraction'
    | 'stage_2b_epistemic_audit'
    | 'stage_2c_terminology'
    | 'stage_2d_followups';
  stageLabel: string;
  status: StageMetricStatus;
  model: string;
  durationMs: number;
  promptTokens: number;
  candidateTokens: number;
  totalTokens: number;
  executedQueriesCount: number;
  sourcesRetrievedCount: number;
  skipReason?: string;
  error?: string;
}

export interface CompactLlmEnvelope {
  tool: string;
  configFingerprint: string;
  executedAt: string;
  model: string;
  modelsUsed?: {
    search: string;
    extraction: string;
    auditing: string;
  };
  groundingStatus?: GroundingIntegrityStatus;
  groundingFailureReason?: string;
  searchDepth: SearchDepthMode;
  strictCitations: boolean;
  structuredData: unknown;
  epistemic: EpistemicReport;
  verifiedClaims: Array<{
    claim: string;
    status: 'grounded' | 'ungrounded' | 'url_verified';
    sources: number[];
  }>;
  sources: Array<{
    id: number;
    title: string;
    domain: string;
    url: string;
    filterStatus: 'allowed' | 'blocked' | 'neutral';
  }>;
  newTerminology: Array<{
    term: string;
    definition: string;
  }>;
  discoveries: DiscoveryReport;
  resolvedCitations: ResolvedCitationRecord[];
  nextToolCalls: Array<{
    category: string;
    gapAddressed: string;
    arguments: {
      query: string;
      depth: SearchDepthMode;
      recencyWindow: RecencyWindow;
      requiredDomains: string[];
    };
  }>;
  stageMetrics?: StageBenchmarkMetric[];
}

export interface DeepResearchStepView {
  index: number;
  type: string;
  summary: string;
}

export interface SearchRunRecord {
  id: string;
  parentRunId?: string | null;
  title: string;
  createdAt: string;
  durationMs: number;
  configFingerprint: string;
  config: SearchRunConfig;
  resolvedPrompt: string;
  groundedAnswerText: string;
  structuredOutput: unknown;
  executedQueries: string[];
  sources: GroundedSourceItem[];
  claimMappings: ClaimCitationMapping[];
  resolvedCitations?: ResolvedCitationRecord[];
  epistemic: EpistemicReport;
  rubricAudit: RubricAuditItem[];
  discoveries: DiscoveryReport;
  recommendedSearches: RecommendedSearchItem[];
  groundingIntegrity?: GroundingIntegrityReport;
  stageMetrics?: StageBenchmarkMetric[];
  llmEnvelope: CompactLlmEnvelope;
  tokenEstimates: {
    compactLlmTokens: number;
    fullDebugTokens: number;
    savedPercent: number;
  };
  rawApiCalls: RawApiCallEnvelope[];
  customToolCalls?: CustomToolCallTrace[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
  deepResearchSteps?: DeepResearchStepView[];
}

export interface ChatMessageRecord {
  id: string;
  sessionId: string;
  role: 'user' | 'model';
  model: ChatModelId;
  systemInstruction: string;
  content: string;
  executedQueries?: string[];
  sources?: Array<{ title: string; uri: string }>;
  createdAt: string;
}

export interface SearchPlaybook {
  id: string;
  name: string;
  description: string;
  category: string;
  config: SearchRunConfig;
  createdAt: string;
  updatedAt: string;
}

