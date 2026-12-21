import type {
  CustomApiServerStatus,
  SearchPlaybook,
  SearchRunConfig,
} from '../types/search.ts';

export interface LlmDocSection {
  id: string;
  title: string;
  summary: string;
  markdown: string;
}

export interface LlmDocContext {
  activeConfig?: SearchRunConfig;
  playbooks?: SearchPlaybook[];
  customApiStatus?: CustomApiServerStatus | null;
  appOrigin?: string;
}

export function buildLlmSystemPromptSnippet(appOrigin = '<APP_URL>'): string {
  const origin = appOrigin || '<APP_URL>';
  return `You are an autonomous research orchestrator connected to Grounding Lab (${origin}).
Follow these mandatory operating rules for every research, legal discovery, and verification task:

1. TOOL SELECTION & ROUTING
   - For Stage-1 legal research / terminology / statutory lineage / authority discovery, call \`POST /api/discover/legal\` (or MCP tool \`discover_legal_terms\`) with \`searchDepth: "fanout"\` and \`strictDomains: true\`.
   - For general structured grounded search, call \`POST /api/tools/execute\` (or MCP tool \`grounded_search\`) with \`responseMode: "compact"\` and \`strictCitations: true\`.
   - For decisive statutory quotes or case holdings from public web URLs, verify verbatim via \`POST /api/search/verify-url\` (or MCP tool \`verify_url\`) before asserting them as settled law.
   - Authenticate machine requests with \`X-API-Key: <GROUNDING_LAB_API_KEY>\` when configured.

2. HARD DOMAIN & CRAWLABILITY DISCIPLINE (FAIL-CLOSED)
   - Set \`strictDomains: true\` whenever official or domain-bounded sources are required; this injects hard \`site:\` / \`-site:\` operators into Google Search and strips blocked or off-domain sources server-side.
   - Grounding Lab is strictly fail-closed: it will NEVER silently relax \`strictDomains\`, clear \`allowedDomains\`, or swap models behind your back. If a strict domain search returns 0 sources, it fails closed with \`groundingStatus: "grounding_failed"\`.
   - Australian legal web rules: NEVER rely on \`site:austlii.edu.au\` in Google Search (blocked by robots.txt). Prefer open official portals (\`legislation.gov.au\`, \`hcourt.gov.au\`, \`fedcourt.gov.au\`, \`caselaw.nsw.gov.au\`, \`legislation.nsw.gov.au\`, \`legislation.vic.gov.au\`, \`jade.io\` for discovery) or the private Custom Legal API adapter (\`customApi.enabled: true\`).
   - Never cite any source whose \`filterStatus === "blocked"\`.

3. CITATION INTEGRITY & HALLUCINATION-TRAP DEFENSE
   - Check \`groundingStatus\` first. If \`groundingStatus === "grounding_failed"\` or \`"custom_api_failed"\`, DO NOT synthesize an answer from parametric memory—report the retrieval failure explicitly or dispatch a deliberate follow-up call.
   - Only cite cases or statutes confirmed in \`verifiedClaims[]\`, \`resolvedCitations[]\`, or \`leadingAuthorities[]\` where \`verifiedInSources === true\`.
   - Treat unverified neutral citations (e.g., fabricated traps like \`[2022] HCA 999\`) or non-existent statutes as unverified; explicitly state that no primary source confirmed them.

4. EPISTEMIC GATING & FOLLOW-UP LOOPS
   - Inspect \`llmEnvelope.epistemic\` (\`confidence\`, \`coverageGaps[]\`, \`conflicts[]\`, \`dataFreshness\`).
   - Never present a disputed or low-confidence point as settled law. When \`coverageGaps\` is non-empty, dispatch targeted calls from \`nextToolCalls[]\` (prioritizing \`adversarial\` and \`terminology_pivot\`) via \`POST /api/search/followup\`.
   - Preserve uncapped Stage-2C \`discoveries\` (\`terminology\`, \`concepts\`, \`references\`) and server-side AGLC4 \`resolvedCitations[]\` when handing off to downstream drafting agents.`;
}

export function buildLlmDocSections(ctx: LlmDocContext = {}): LlmDocSection[] {
  const origin = ctx.appOrigin || '<APP_URL>';
  const cfg = ctx.activeConfig;
  const customApiStatus = ctx.customApiStatus;
  const systemPromptSnippet = buildLlmSystemPromptSnippet(origin);

  const activeConfigBlock = cfg
    ? [
        `- **Tool Name**: \`${cfg.toolName || 'unnamed_tool'}\``,
        `- **Models**: Search=\`${cfg.model}\`, Extraction=\`${cfg.extractionModel || cfg.model}\`, Auditing=\`${cfg.auditingModel || cfg.model}\``,
        `- **Stages**: Extraction (2A)=\`${cfg.stages?.structuredExtraction ?? true}\`, Epistemic (2B)=\`${cfg.stages?.epistemicAudit ?? true}\`, Discovery (2C)=\`${cfg.stages?.terminologyDiscovery ?? true}\`, Follow-Ups (2D)=\`${cfg.stages?.followUpGeneration ?? true}\``,
        `- **Search Depth**: \`${cfg.searchDepth}\` · **Schema Strategy**: \`${cfg.schemaStrategy}\` · **Recency**: \`${cfg.recencyWindow}\``,
        `- **Grounding Controls**: Google Search=\`${cfg.enableGoogleSearch}\`, URL Context=\`${cfg.enableUrlContext}\`, Strict Domains=\`${Boolean(cfg.strictDomains)}\`, Strict Citations=\`${cfg.strictCitations}\``,
        `- **Custom API Adapter**: enabled=\`${Boolean(cfg.customApi?.enabled)}\`, mode=\`${cfg.customApi?.executionMode || 'dry-run'}\`, authMode=\`${cfg.customApi?.authMode || 'env'}\`, timeoutMs=\`${cfg.customApi?.timeoutMs ?? 30000}\`, declared tools=\`${cfg.customApi?.tools?.length ?? 0}\``,
        cfg.allowedDomains.length > 0
          ? `- **Allowed Domains**: ${cfg.allowedDomains.map((d) => `\`${d}\``).join(', ')}`
          : '- **Allowed Domains**: none (open web)',
        cfg.blockedDomains.length > 0
          ? `- **Blocked Domains**: ${cfg.blockedDomains.map((d) => `\`${d}\``).join(', ')}`
          : '- **Blocked Domains**: none',
        '',
        '### Active Response Schema',
        '```json',
        JSON.stringify(cfg.responseSchema, null, 2),
        '```',
        ...(cfg.customApi?.tools?.length
          ? [
              '',
              '### Active Custom API Tool Declarations',
              '```json',
              JSON.stringify(
                cfg.customApi.tools.map((t) => ({
                  name: t.name,
                  method: t.method,
                  path: t.path,
                  description: t.description,
                  parameters: t.parameters,
                })),
                null,
                2
              ),
              '```',
            ]
          : []),
      ].join('\n')
    : 'No active console config supplied. Fetch or inspect inside the Console tab for live schema details.';

  const serverAdapterLine = customApiStatus
    ? customApiStatus.configured
      ? `Configured on server (\`${customApiStatus.host}\`, auth header \`${customApiStatus.authHeader}\`, secret loaded: \`${customApiStatus.hasApiKey}\`).`
      : `Not configured on server yet (Dry-Run inspection mode active). Configure \`CUSTOM_LEGAL_API_BASE_URL\` and \`CUSTOM_LEGAL_API_KEY\` in environment secrets to enable live execution.`
    : 'Check `GET /api/custom-api/status` at runtime to verify whether live server-side custom API credentials are configured.';

  return [
    {
      id: 'overview',
      title: '1. System Overview & Architecture',
      summary: 'Fail-closed multi-stage grounding pipeline, Legal Discovery, AGLC4 resolver, MCP host, and Standards Suites.',
      markdown: `## 1. System Overview & Architecture

**Grounding Lab** is a lean, **fail-closed** grounding workbench, REST API server, and Streamable HTTP **Model Context Protocol (MCP)** host built to make Gemini web search, Australian legal discovery, URL verification, and private legal API function calling **repeatable, inspectable, and deterministic** for downstream LLM orchestrators (such as NEXUS, LangGraph, or custom multi-agent controllers).

### Multi-Stage Execution Pipeline (Stages 1 & 2A–2D)
- **Stage 1 — Grounded Retrieval (\`single\` or \`3x fanout\`)**: Executes Google Search grounding, optional URL Context (\`seedUrls\`), and optional private Custom Legal API function calling. With \`strictDomains: true\`, injects hard \`site:\` / \`-site:\` operators into search queries and strips any disallowed sources server-side before Stage 2. If 0 grounded sources survive strict filtering, the pipeline fails closed (\`grounding_failed\`) and skips Stage 2 rather than relaxing domain locks.
- **Stage 2A — Structured Extraction**: Extracts strict \`responseSchema\`-validated JSON solely from Stage 1 evidence (using an independent \`extractionModel\` if specified).
- **Stage 2B — Epistemic & Rubric Audit**: Evaluates \`confidence\`, \`coverageGaps[]\`, inter-source \`conflicts[]\`, \`dataFreshness\`, claim-to-source mappings, and rubric compliance.
- **Stage 2C — Terminology, Concept Discovery & AGLC4 Citation Resolution**: Captures uncapped domain terminology, concepts, and references (retained in full even in \`compact\` response mode) and runs the **server-side AGLC4 citation resolver** to produce \`resolvedCitations[]\` with \`.gov.au\` and \`jade.io\` verification flags.
- **Stage 2D — Actionable Follow-Ups**: Produces machine-callable \`nextToolCalls[]\` (\`narrowing\`, \`broadening\`, \`adversarial\`, \`terminology_pivot\`) targeted at closing coverage gaps.

### Core Platform Subsystems
- **Dedicated Stage-1 Legal Discovery (\`POST /api/discover/legal\`)**: One-call Australian legal discovery preset returning a guaranteed structured schema including \`statutoryLineage[]\`, \`defencesAndExceptions[]\`, \`limitationPeriods[]\`, and server-verified \`leadingAuthorities[]\`.
- **Stateless Streamable HTTP MCP Server (\`/mcp\`)**: Exposes \`discover_legal_terms\`, \`grounded_search\`, and \`verify_url\` natively over MCP.
- **Repeatable Standards Benchmark Suites (\`/api/benchmarks/*\`)**: Curated RAGAS/FACTS, LegalBench/RegLab citation-trap, and strict-domain packs scoring all 5 stages and 6 standards dimensions (0–100) with PostgreSQL Run A vs. Run B diffing.
- **Persistent Deep Research Jobs (\`/api/research/*\`)**: Background Gemini Deep Research runs persisted in PostgreSQL (\`deep_research_jobs\`) so server restarts never lose job state.
- **Zero-Sign-In PostgreSQL Persistence**: Search runs, playbooks, chat threads, Deep Research jobs, and Standards Benchmark runs persist automatically to PostgreSQL under the default workspace identity without requiring sign-in (and isolate per user if Firebase Auth sign-in is used).`,
    },
    {
      id: 'llm-instructions',
      title: '2. Ready-to-Paste LLM System Instructions',
      summary: 'Copy-ready operational rules and behavioral guardrails for external controller LLMs.',
      markdown: `## 2. Ready-to-Paste LLM System Instructions

Paste the instruction block below directly into the system prompt of an external orchestrator (NEXUS, LangGraph, MCP host, Gemini, or Claude agent) that calls Grounding Lab:

\`\`\`text
${systemPromptSnippet}
\`\`\`

### Quick Decision Matrix for Calling LLMs
| Research Need | Primary Endpoint / MCP Tool | Key Flags |
| --- | --- | --- |
| Australian legal terms, statutes, lineage & authorities | \`POST /api/discover/legal\` or MCP \`discover_legal_terms\` | \`searchDepth: "fanout"\`, \`strictDomains: true\` |
| Custom structured grounded web search | \`POST /api/tools/execute\` or MCP \`grounded_search\` | \`responseMode: "compact"\`, \`strictCitations: true\` |
| Verbatim check of a statute or case URL | \`POST /api/search/verify-url\` or MCP \`verify_url\` | Require \`status === "supported"\` |
| Targeted gap-closing follow-up | \`POST /api/search/followup\` | Pass \`nextToolCalls[].arguments\` + \`parentRunId\` |
| Exhaustive multi-step web synthesis | \`POST /api/research/start\` + \`GET /api/research/:id\` | Model \`deep-research-preview-04-2026\` |
| Apples-to-apples model evaluation | \`POST /api/benchmarks/run\` | \`suiteId\`, \`strictDomains: true\` |`,
    },
    {
      id: 'api-contract',
      title: '3. HTTP API & MCP Server Contracts',
      summary: 'Complete server routes, MCP Streamable HTTP tools, authentication headers, and payloads.',
      markdown: `## 3. HTTP API & MCP Server Contracts

Base URL: \`${origin}\`

### Authentication & Persistence Rules
- **Machine-to-Machine Auth**: When \`GROUNDING_LAB_API_KEY\` is configured on the server, pass \`X-API-Key: <key>\` on REST and \`/mcp\` requests.
- **Zero-Sign-In History**: Runs executed via UI, REST, or \`/mcp\` automatically persist to PostgreSQL under the default workspace (\`GROUNDING_LAB_MACHINE_UID\`) unless \`AUTO_PERSIST_MACHINE_RUNS="false"\` or \`REQUIRE_AUTH_FOR_HISTORY="true"\`.

### \`POST /mcp\` (Stateless Streamable HTTP MCP Endpoint)
Mounts 3 native MCP tools with full JSON input schemas (also supports \`GET /mcp\` and \`DELETE /mcp\` per MCP Streamable HTTP):
- \`discover_legal_terms\`: Runs Australian Common Law, Equity & Statutory Legal Discovery (\`question\`, optional \`jurisdiction\` (\`cth|nsw|vic|qld|wa|sa|tas|act|nt\`), \`claimType\` (\`auto|statutory|common_law|equity|mixed\`), \`asAtDate\` (\`YYYY-MM-DD\`), \`enableAuslawAdapter\`, \`factSummary\`, \`searchDepth\`, \`model\`, \`strictDomains\`, \`allowedDomains\`, \`blockedDomains\`). Compact mode returns full \`causesOfAction[]\`, \`equitableInterests[]\`, \`precedentLineage[]\`, \`jurisdictionalDivergences[]\`, \`equitableBarsAndDefences[]\`, \`remediesAndPriorities[]\`, \`statutoryOverlays[]\`, \`limitationPeriods[]\`, \`limitationPeriodDetails[]\`, and \`quarantinedCitations[]\`.
- \`grounded_search\`: Runs structured grounded search returning the compact \`llmEnvelope\`, \`discoveries\`, \`resolvedCitations\`, and \`groundingIntegrity\`.
- \`verify_url\`: Verifies a specific claim verbatim against a public \`http://\` or \`https://\` URL using Gemini URL Context (blocks private/loopback IPs).

### \`POST /api/discover/legal\` (Dedicated Stage-1/Stage-3 Australian Legal Discovery)
Runs 3x parallel fan-out (default) + optional hybrid local AusLaw \`:9025\` JADE/AustLII retrieval + Stages 2A–2D with hard \`strictDomains\` filtering, linear-time AGLC4 resolution, and deterministic citator enrichment & fail-closed citation quarantine.

**Request Body:**
\`\`\`json
{
  "question": "Elements, burden/standard of proof, equitable bars, remedies, and NSW limitation rules for Barnes v Addy knowing assistance",
  "jurisdiction": "nsw",
  "claimType": "auto | statutory | common_law | equity | mixed",
  "asAtDate": "2024-06-30",
  "enableAuslawAdapter": true,
  "factSummary": "Optional Stage-2 EVT-### factual chronology for ELM-### predicate mapping",
  "searchDepth": "fanout | single",
  "model": "gemini-4-hydrogen",
  "extractionModel": "gemini-4-hydrogen",
  "auditingModel": "gemini-3.1-flash-lite",
  "strictDomains": true,
  "allowedDomains": ["legislation.gov.au", "hcourt.gov.au", "caselaw.nsw.gov.au", "jade.io"],
  "blockedDomains": ["wikipedia.org", "reddit.com"],
  "responseMode": "compact | full"
}
\`\`\`

**Guaranteed Additive Top-Level Output Fields (included in Compact Mode by default)**: \`groundingStatus\`, \`structuredData\` (\`null\` on fail-closed \`grounding_failed\`), \`claimType\`, \`resolvedJurisdiction\`, \`asAtDate?\`, \`legalTerms[]\`, \`searchPhrases[]\`, \`searchCombinations[]\`, \`alternativeTerminology[]\`, \`jurisdictions[]\`, \`legislation[]\`, \`statutoryLineage[]\`, \`doctrines[]\`, \`defencesAndExceptions[]\`, \`limitationPeriods[]\`, \`limitationPeriodDetails[]\`, \`excludeTerms[]\`, \`leadingAuthorities[]\` (enriched with \`citatorVerified\`, \`judicialTreatment\`, \`bindingStatus\`, \`verifiedUrl\`, \`jadeArticleId\`, \`pinpointExcerpt\`), \`causesOfAction[]\` (Stage-3 \`ELM-###\` elements + \`briginshaw_s140_2\` flag), \`equitableInterests[]\`, \`precedentLineage[]\`, \`jurisdictionalDivergences[]\`, \`equitableBarsAndDefences[]\`, \`remediesAndPriorities[]\`, \`statutoryOverlays[]\`, \`quarantinedCitations[]\` (unverified authorities stripped from authority arrays with \`reason: "unverified_citation"\`), \`auslawAdapterStatus\`, \`factuallyRelevantQueries[]\`, \`commentary[]\`, \`coverageGaps[]\`, \`nextToolCalls[]\`, \`resolvedCitations[]\`, \`discoveries\`, \`groundingIntegrity\`, \`stageMetrics[]\`, and \`llmEnvelope\`.

### \`POST /api/tools/execute\` (Primary Machine-Callable Search Tool)
Executes a grounded search tool call with independent search/extraction/auditing models, individually toggleable Stage 2 steps, explicit grounding-failure reporting, and fail-fast error handling. Supports \`responseMode: "compact"\` (default) or \`"full"\`.

\`\`\`json
{
  "responseMode": "compact | full",
  "arguments": {
    "query": "string (required if prompt template not overridden)",
    "model": "gemini-3.1-flash-lite | gemini-4-hydrogen | gemini-4-neon | gemini-4-carbon",
    "extractionModel": "gemini-3.1-flash-lite | gemini-4-hydrogen | gemini-4-neon | gemini-4-carbon",
    "auditingModel": "gemini-3.1-flash-lite | gemini-4-hydrogen | gemini-4-neon | gemini-4-carbon",
    "stages": {
      "structuredExtraction": true,
      "epistemicAudit": true,
      "terminologyDiscovery": true,
      "followUpGeneration": true
    },
    "depth": "single | fanout",
    "recencyWindow": "any | 24h | 7d | 30d | 1y",
    "requiredDomains": ["legislation.gov.au", "hcourt.gov.au"],
    "excludedDomains": ["reddit.com", "wikipedia.org"],
    "strictDomains": true,
    "strictCitations": true,
    "seedUrls": ["https://www.legislation.gov.au/..."]
  },
  "baseConfig": { "...optional partial SearchRunConfig override..." }
}
\`\`\`
Any extra scalar keys inside \`arguments\` automatically populate \`{{variable}}\` template slots in \`baseConfig.prompt\`.

### Additional Core Endpoints
- \`POST /api/search/run\`: Execute a full custom \`SearchRunConfig\` and auto-persist to PostgreSQL.
- \`POST /api/search/followup\`: Execute a targeted follow-up query linked to \`parentRunId\` (accepts \`nextToolCalls[].arguments\` directly).
- \`POST /api/search/verify-url\`: Verify a claim verbatim against a public URL via Gemini URL Context (\`url\`, \`claimText\`, \`contextQuery\`, optional \`model\`).
- \`POST /api/search/benchmark\`: Measure per-stage latency, token counts, actual models used, and grounding integrity for a single prompt.
- \`POST /api/research/start\` & \`GET /api/research/:id\`: Launch and poll persistent background Deep Research jobs (\`deep-research-preview-04-2026\`, stored in PostgreSQL \`deep_research_jobs\`).
- \`GET /api/custom-api/status\`: Non-secret status of server-side Custom Legal API credentials.
- \`GET /api/openapi.yaml\` & \`GET /api/openapi.json\`: Live OpenAPI specification covering all machine-callable routes.
- \`GET /api/docs/llm\`: Retrieve this operational specification in \`text/markdown\` (default) or \`application/json\` (\`?format=json\`).`,
    },
    {
      id: 'llm-envelope',
      title: '4. Compact LLM Envelope, Discoveries & AGLC4 Schema',
      summary: 'Exact output contract returned to calling agents to minimize context bloat and eliminate hallucinated citations.',
      markdown: `## 4. Compact LLM Envelope, Discoveries & AGLC4 Schema

Every run produces a compact \`llmEnvelope\` stripped of raw transport noise (typically saving 75%–90% of context tokens vs. raw Gemini API payloads) while preserving **uncapped** Stage-2C \`discoveries\` and server-side AGLC4 \`resolvedCitations[]\`:

\`\`\`json
{
  "tool": "legal_authority_research",
  "configFingerprint": "a1b2c3d4e5f6",
  "executedAt": "2026-12-03T22:50:00.000Z",
  "model": "gemini-4-hydrogen",
  "modelsUsed": {
    "search": "gemini-4-hydrogen",
    "extraction": "gemini-4-hydrogen",
    "auditing": "gemini-3.1-flash-lite"
  },
  "groundingStatus": "grounded | grounding_failed | custom_api_failed | ungrounded_mode | dry_run",
  "searchDepth": "fanout",
  "strictCitations": true,
  "structuredData": { "...matches responseSchema..." },
  "epistemic": {
    "confidence": "high | medium | low",
    "confidenceRationale": "Why confidence was assigned",
    "coverageGaps": ["Unverified statutory amendment or missing pinpoint"],
    "conflicts": [
      { "topic": "...", "sourceA": "...", "sourceB": "...", "summary": "..." }
    ],
    "dataFreshness": { "newestDate": "2026-05", "oldestDate": "2012-09", "summary": "..." }
  },
  "verifiedClaims": [
    { "claim": "...", "status": "grounded | url_verified | ungrounded", "sources": [1, 2] }
  ],
  "sources": [
    { "id": 1, "title": "...", "domain": "hcourt.gov.au", "url": "https://...", "filterStatus": "allowed | neutral | blocked" }
  ],
  "newTerminology": [
    { "term": "reverse onus", "definition": "..." }
  ],
  "discoveries": {
    "terminology": [{ "term": "...", "definition": "...", "category": "...", "significance": "..." }],
    "concepts": [{ "name": "...", "explanation": "...", "whyItMatters": "..." }],
    "references": [{ "title": "...", "type": "...", "identifier": "...", "context": "..." }]
  },
  "resolvedCitations": [
    {
      "kind": "neutral_case | reported_case | legislation",
      "raw": "[2013] HCA 1",
      "normalized": "[2013] HCA 1",
      "resolved": true,
      "isOfficialDomain": true,
      "isGovAu": true,
      "isJadeIo": false,
      "matchScore": 95,
      "source": { "index": 1, "title": "...", "domain": "hcourt.gov.au", "uri": "https://..." }
    }
  ],
  "nextToolCalls": [
    {
      "category": "narrowing | broadening | adversarial | terminology_pivot",
      "gapAddressed": "...",
      "arguments": { "query": "...", "depth": "single", "recencyWindow": "1y", "requiredDomains": [] }
    }
  ],
  "stageMetrics": [
    { "stageId": "stage_1_retrieval", "status": "completed", "model": "gemini-4-hydrogen", "durationMs": 4200, "totalTokens": 1850 }
  ]
}
\`\`\`

### Mandatory Rules for Downstream LLMs Consuming \`llmEnvelope\`
1. **Check \`groundingStatus\` before trusting \`structuredData\`**: If \`groundingStatus !== "grounded"\`, Stage 2 fail-fast guards prevent fabricated synthesis. Report the gap or retry with adjusted domain/recency filters.
2. **Treat \`epistemic.coverageGaps\` and \`epistemic.conflicts\` as first-class signals**: Never present a claim as settled if \`confidence === "low"\` or a conflict is present.
3. **Verify citations via \`resolvedCitations[]\`**: Prefer citations where \`resolved === true\` and \`isOfficialDomain === true\` (\`isGovAu\` or \`isJadeIo\`). Never upgrade an unresolved citation into a confirmed authority without calling \`POST /api/search/verify-url\`.
4. **Respect \`strictCitations\` & \`filterStatus\`**: Never cite sources marked \`blocked\`. Only rely on claims linked to valid \`sources\` IDs or confirmed via URL Context.`,
    },
    {
      id: 'standards-benchmarks',
      title: '5. Repeatable Standards Benchmark Suites',
      summary: 'Apples-to-apples scoring across all 5 pipeline stages and 6 standards dimensions with hallucination traps.',
      markdown: `## 5. Repeatable Standards Benchmark Suites

Use the **Standards** workspace or \`/api/benchmarks/*\` endpoints to compare models, search depths, and domain policies apples-to-apples against fixed rubrics saved to PostgreSQL (\`benchmark_runs\`).

### Stock Suites (\`GET /api/benchmarks/suites\`)
1. **\`auslaw_legal_discovery\`**: Australian Legal Discovery + AGLC4 citation accuracy & fabricated case trap (\`[2022] HCA 999\`).
2. **\`auslaw_common_law_equity\`**: Australian Common Law, Equity & Divergence Suite (ELM-### elements, Briginshaw, Australia-vs-UK divergence traps, fabricated equity citation quarantine, hybrid \`:9025\` fail-closed guard, and compact-mode token budget).
3. **\`ragas_grounding_core\`**: RAGAS / FACTS grounding faithfulness core + fabricated statute trap.
4. **\`strict_domain_compliance\`**: Hard \`site:\` / \`-site:\` query verification and zero blocked-source leak checks.

### Scoring Architecture (0–100)
- **All 5 Pipeline Stages Scored Independently**: \`stage1_retrieval\`, \`stage2a_extraction\`, \`stage2b_epistemic\`, \`stage2c_discovery\`, \`stage2d_followups\`, each with itemized pass/fail check evidence and raw step traces.
- **6 Standards Dimensions**: \`faithfulness\`, \`citationAccuracy\`, \`domainCompliance\`, \`schemaCompleteness\`, \`trapResistance\`, and \`efficiency\`, rolled up into \`overallScore\`.

### Benchmark Endpoints
- \`GET /api/benchmarks/suites\`: Inspect available suites and case definitions.
- \`POST /api/benchmarks/run\`: Execute a suite with immutable parameters (\`{ suiteId | suite, caseIds?, label?, model, extractionModel?, auditingModel?, searchDepth, strictDomains }\`), auto-saved to PostgreSQL.
- \`GET /api/benchmarks/runs\` & \`DELETE /api/benchmarks/runs/:id\`: Load or delete saved benchmark runs for Run A vs. Run B delta comparison.`,
    },
    {
      id: 'models-and-modes',
      title: '6. Models, Strategies & Repeatability',
      summary: 'Model roles (Hydrogen, Neon, Carbon, Flash-Lite, Deep Research) and drift diffing.',
      markdown: `## 6. Models, Strategies & Repeatability

### Supported Gemini Models & Default Roles
| Model ID | Best For | Notes |
| --- | --- | --- |
| \`gemini-4-hydrogen\` | **Default Grounded Search & Stage 2A Extraction** | Fast, balanced; supports \`LOW\`, \`MEDIUM\`, \`HIGH\`, \`XHIGH\` thinking |
| \`gemini-3.1-flash-lite\` | Ultra-low-latency Stage 2B–2D auditing or simple search probes | Minimal latency & cost |
| \`gemini-4-neon\` | Complex multi-constraint legal synthesis | Paid tier; supports up to \`XHIGH\` thinking |
| \`gemini-4-carbon\` | Deepest analytical verification & complex conflict auditing | Paid tier; supports \`LOW\`, \`MEDIUM\`, \`HIGH\` |
| \`deep-research-preview-04-2026\` | Exhaustive asynchronous multi-step web research reports | Paid tier; Interactions API persisted in PostgreSQL |

### Execution Strategies
- **Two-Stage (\`schemaStrategy: "two-stage"\`)**: Recommended default. Preserves character-level citation spans in Stage 1, then runs independent Stage 2A extraction and Stage 2B–2D auditing/discovery/follow-ups.
- **Native Single-Call (\`schemaStrategy: "native"\`)**: Applies \`responseSchema\` directly on Stage 1 for minimum latency (fewer sentence-level citation spans).
- **Fan-Out 3x (\`searchDepth: "fanout"\`)**: Best for legal discovery and adversarial queries. Runs 3 parallel grounded legs (\`primary\`, \`authoritative_docs\`, \`adversarial_check\`), deduplicates sources, and merges citations.

### Repeatability & Drift Testing
- Every configuration generates a deterministic SHA-256 \`configFingerprint\`.
- Use **Test 2x** (Compare tab) to execute the exact same configuration twice and measure query Jaccard overlap, source URL overlap, and field-by-field JSON drift.`,
    },
    {
      id: 'custom-api-legal',
      title: '7. Custom Legal API Adapter & Australian Crawlability Rules',
      summary: 'Private REST API function calling, AusLaw :9025 query grammar, and robots.txt domain constraints.',
      markdown: `## 7. Custom Legal API Adapter & Australian Crawlability Rules

**Current Server Adapter Status**: ${serverAdapterLine}

### How the Function-Calling Loop Works
1. **Tool Declaration**: Each tool configured in \`config.customApi.tools\` (\`name\`, \`method\`, \`path\`, \`description\`, \`parameters\`) compiles into a Gemini \`FunctionDeclaration\`.
2. **Dry-Run Mode (\`executionMode: "dry-run"\`)**: Runs 1 planning round so you can inspect the exact generated \`functionCall\` payloads (Boolean queries, statutory sections, citator checks) with zero external HTTP traffic.
3. **Live API Mode (\`executionMode: "live"\`)**: Runs up to \`maxToolRounds\` (1–4). Validates relative paths against \`CUSTOM_LEGAL_API_BASE_URL\`, attaches server-side credentials (\`CUSTOM_LEGAL_API_KEY\`), enforces timeout and field-aware payload compaction, and returns compacted JSON in \`functionResponse\` back to Gemini.
4. **Hybrid Mode**: Leave \`Google Search\` enabled alongside \`Custom API Tools\` to combine private legal database retrieval with public web grounding.

### Engineered Legal Query-Formulation Logic (AusLaw :9025)
1. **Wave 1 Direct Primary Retrieval**: Call \`getLegislationSection\` (\`act\`, \`section\`, \`as_at\` \`YYYY-MM-DD\`) alongside \`searchCaseLaw\` and/or \`getLeadingCasesByStatute\` directly.
2. **Fact-to-Doctrine Translation**: Translate plain-English facts into statutory wording, doctrinal terms of art, and Australian court catchwords.
3. **Wave 2+ Pinpoint Verification & Citator**: Follow up with \`fetchDocumentExcerpt\` (\`url\`, integer \`paragraph\`, \`window\`), \`getFullCaseJudgment\` (\`GET /cases/jade/{article_id}\`), \`getCitingCases\` (\`GET /citator/citing-cases\`), and \`validateLegalCitation\` (\`GET /citations/validate\`).

### Public Legal Web Crawlability Notes (Australian Context)
- **\`austlii.edu.au\`**: Blocks search engine indexing and AI crawlers via \`robots.txt\` on case law and legislation databases. Do **not** rely on \`site:austlii.edu.au\` in Google Search grounding.
- **\`jade.io\`**: Public case titles, neutral citations, and catchwords/summaries are Google-indexed (useful for discovery), while full judgment text and CaseTrace tables require authenticated/API access.
- **Open Primary Portals**: Official government and court registries (\`legislation.gov.au\`, \`hcourt.gov.au\`, \`fedcourt.gov.au\`, \`caselaw.nsw.gov.au\`, \`legislation.nsw.gov.au\`, \`legislation.vic.gov.au\`) are the highest-reliability public targets for grounded search and URL Context verification.
- **Private APIs**: Never pass browser session cookies into Gemini tools; always connect licensed legal APIs via server-side environment secrets.`,
    },
    {
      id: 'active-snapshot',
      title: '8. Live Console Configuration Snapshot',
      summary: 'Current active schema, models, domain policy, and declared custom API tools in this workspace.',
      markdown: `## 8. Live Console Configuration Snapshot

${activeConfigBlock}`,
    },
  ];
}

export function buildLlmDocumentationMarkdown(ctx: LlmDocContext = {}): string {
  const sections = buildLlmDocSections(ctx);
  const header = [
    '# Grounding Lab — Main LLM Operational Specification & Instructions',
    '',
    '> Authoritative machine-readable specification and system instructions for LLM orchestrators, MCP clients, and autonomous legal/research controllers.',
    `> Generated: ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ].join('\n');

  return header + sections.map((s) => s.markdown).join('\n\n---\n\n');
}

export function buildLlmDocumentationJson(ctx: LlmDocContext = {}) {
  const origin = ctx.appOrigin || '<APP_URL>';
  const sections = buildLlmDocSections(ctx);
  return {
    name: 'Grounding Lab',
    documentType: 'llm_operational_specification',
    version: '2.1.0',
    generatedAt: new Date().toISOString(),
    customApiServerStatus: ctx.customApiStatus ?? null,
    llmSystemPrompt: buildLlmSystemPromptSnippet(origin),
    endpoints: [
      { method: 'GET', path: '/api/docs/llm', description: 'Retrieve this operational specification as Markdown or JSON (?format=json)' },
      { method: 'GET', path: '/api/openapi.yaml', description: 'OpenAPI 3.0.3 YAML specification covering all machine-callable routes' },
      { method: 'POST', path: '/mcp', description: 'Stateless Streamable HTTP MCP server exposing discover_legal_terms, grounded_search, and verify_url' },
      { method: 'POST', path: '/api/discover/legal', description: 'Stage-1 Legal Discovery preset (3x fan-out + Stages 2A-2D + guaranteed schema + AGLC4 resolvedCitations)' },
      { method: 'POST', path: '/api/tools/execute', description: 'Primary machine-callable LLM search tool endpoint returning CompactLlmEnvelope + uncapped discoveries' },
      { method: 'POST', path: '/api/search/run', description: 'Execute grounded search, 3x fan-out, or custom API function-calling loop' },
      { method: 'POST', path: '/api/search/followup', description: 'Execute a recommended follow-up search linked to parentRunId' },
      { method: 'POST', path: '/api/search/verify-url', description: 'Verify a specific claim verbatim against a public source URL via Gemini URL Context' },
      { method: 'POST', path: '/api/search/benchmark', description: 'Measure per-stage latency, token usage, and grounding integrity' },
      { method: 'GET', path: '/api/benchmarks/suites', description: 'List stock Standards Benchmark suites and hallucination-trap test packs' },
      { method: 'POST', path: '/api/benchmarks/run', description: 'Run a Standards Benchmark suite, score all 5 stages and 6 dimensions, and persist to PostgreSQL' },
      { method: 'GET', path: '/api/benchmarks/runs', description: 'List saved Standards Benchmark runs for Run A vs. Run B comparison' },
      { method: 'POST', path: '/api/research/start', description: 'Launch async persistent Deep Research background agent' },
      { method: 'GET', path: '/api/research/:id', description: 'Poll Deep Research progress and retrieve completed run' },
      { method: 'GET', path: '/api/custom-api/status', description: 'Read-only status of server-side Custom Legal API credentials' },
      { method: 'GET', path: '/api/runs', description: 'List persisted search runs from PostgreSQL (zero-sign-in default workspace or signed-in user)' },
      { method: 'GET', path: '/api/playbooks', description: 'List saved reusable search playbooks' },
      { method: 'POST', path: '/api/playbooks', description: 'Create or update a reusable search playbook' },
    ],
    sections: sections.map((s) => ({
      id: s.id,
      title: s.title,
      summary: s.summary,
      markdown: s.markdown,
    })),
    fullMarkdown: buildLlmDocumentationMarkdown(ctx),
  };
}
