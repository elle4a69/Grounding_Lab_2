# Grounding Lab

Grounding Lab is a full-stack legal and research grounding workbench, API server, and MCP tool host built on **React + Vite + TypeScript**, **Express**, **PostgreSQL (Drizzle ORM)**, and the **Gemini API (`@google/genai`)**.

It pairs an interactive inspection UI with machine-callable REST and Model Context Protocol (MCP) endpoints so both human researchers and autonomous orchestrators (such as NEXUS or LangGraph controllers) can execute grounded searches, run structured legal discovery, audit claims against primary sources, resolve Australian (AGLC4) citations server-side, and benchmark models apples-to-apples against repeatable standards suites.

---

## Key Capabilities

### 1. Multi-Stage Grounding Pipeline (Stages 1 & 2A–2D)
Every search and discovery run executes a transparent, configurable pipeline with per-stage model overrides, timings, and token estimates:
- **Stage 1 — Grounded Retrieval (`single` or `3x fanout`)**: Executes Google Search grounding (plus optional URL Context and Custom Legal API calls).
  - **Hard Domain Filtering (`strictDomains: true`)**: Injects `site:` allowlist and `-site:` exclusion operators directly into search queries and strips any disallowed domains from returned sources.
- **Stage 2A — Structured Extraction**: Extracts schema-validated JSON strictly from retrieved evidence.
- **Stage 2B — Epistemic Audit & Faithfulness**: Maps claims to source indices, flags unsupported assertions, and checks grounding integrity.
- **Stage 2C — Terminology, Concept Discovery & AGLC4 Citation Resolution**: Captures uncapped legal/domain terminology, concepts, and references (retained in full even in `compact` response mode), and runs the **server-side AGLC4 citation resolver** to return structured `resolvedCitations[]` with `.gov.au` / `jade.io` verification flags.
- **Stage 2D — Actionable Follow-Ups**: Generates targeted `nextToolCalls[]` and factually relevant follow-up queries to close coverage gaps.

### 2. Dedicated Australian Common Law, Equity & Statutory Legal Discovery (`POST /api/discover/legal`)
A fail-closed Stage-1/Stage-3 legal discovery server (3x fan-out + optional hybrid local AusLaw `:9025` JADE/AustLII retrieval + Stages 2A–2D + deterministic citator enrichment & fail-closed citation quarantine) supporting all Australian jurisdictions (`cth`, `nsw`, `vic`, `qld`, `wa`, `sa`, `tas`, `act`, `nt`), `claimType` (`auto | statutory | common_law | equity | mixed`), `asAtDate` (`YYYY-MM-DD`), and `enableAuslawAdapter`.

All additive doctrinal fields are returned in **compact mode by default** (~1.5k–3k tokens/call) with zero fabricated citations:
- **Core Discovery**: `legalTerms[]`, `searchPhrases[]`, `searchCombinations[]`, `alternativeTerminology[]`, `jurisdictions[]`, `legislation[]`, `statutoryLineage[]`, `doctrines[]`, `defencesAndExceptions[]`, `limitationPeriods[]`, `excludeTerms[]`, `factuallyRelevantQueries[]`, `commentary[]`, `coverageGaps[]`, `nextToolCalls[]`
- **Stage-3 Common Law & Equity Matrix (`ELM-###`)**:
  - `causesOfAction[]` (`id`, `name`, `category`, `jurisdiction`, `elements[]` with `elementKey`, `label`, `legalTest`, `burdenOfProof`, `standardOfProof: "balance_of_probabilities" | "briginshaw_s140_2"`, `requiredFactualPredicate`, `verifiedAuthorities[]`, `causationAndRemotenessTest`, `concurrentOrAlternativeTo[]`)
  - `equitableInterests[]` (`id`, `name`, `interestType: "personal" | "proprietary" | "hybrid"`, `elements[]`, `thresholdRequirements[]`, `priorityAndNoticeRules`)
  - `precedentLineage[]` (`authority`, `citation`, `court`, `year`, `role`, `proposition`, `pinpointParagraph`, `verifiedUrl`, `citatorVerified`, `judicialTreatment`, `bindingStatus`)
  - `jurisdictionalDivergences[]` (explicit Australia-vs-UK/overseas and interstate divergence flags — *Farah Constructions*, *Breen v Williams*, *Giumelli*, *Muschinski v Dodds*, *Sullivan v Moody*, *Garcia v NAB*)
  - `equitableBarsAndDefences[]` (laches, acquiescence, unclean hands, change of position, BFPFVWN, hardship, contributory negligence, proportionate liability, illegality, exclusion clauses vs ACL s 18)
  - `remediesAndPriorities[]` (personal vs proprietary, election requirements, double-recovery bars, Torrens/PPSA priorities)
  - `statutoryOverlays[]` (statutes modifying non-statutory claims, optionally verified point-in-time via `:9025` `POST /v1/extract-sections`)
  - `limitationPeriodDetails[]` (jurisdiction-specific statutory limitation periods, equitable laches/analogy, accrual trigger, fraud/concealment postponement)
- **Fail-Closed Citator Verification & Quarantine**:
  - Deterministic post-extraction cross-check against retrieved primary/official portals (`.gov.au`, `jade.io`, `bailii.org`, `supremecourt.uk`, `caselaw.nationalarchives.gov.uk`, `nzlii.org`) and verified local AusLaw `:9025` citator routes (`/api/citations/validate`, `/api/citations/search`, `/api/citations/citing-cases`, `/api/jade/case/{article_id}`, `/api/fetch/excerpt`).
  - Deterministically computes Australian `bindingStatus` (`binding | persuasive | overruled | unknown`) including the *Farah Constructions* interstate intermediate appellate rule and UK/NZ persuasive-only rule.
  - **100% Quarantine**: Any authority that cannot be verified is stripped from `leadingAuthorities[]`, `precedentLineage[]`, and `elements[].verifiedAuthorities[]` and quarantined into `quarantinedCitations[]` and `coverageGaps[]` with `reason: "unverified_citation"`. If strict retrieval returns 0 grounded sources (or explicit `enableAuslawAdapter: true` cannot reach `:9025`), returns `groundingStatus: "grounding_failed"`, `structuredData: null`, and explicit diagnostic `coverageGaps[]`.

### 3. Repeatable Standards Benchmark Suite (**Standards** Tab + `/api/benchmarks/*`)
Run repeatable apples-to-apples benchmarks across models, depths, and domain policies with full step-by-step transparency:
- **4 Curated Stock Suites**:
  1. `auslaw_legal_discovery` — Australian Legal Discovery + AGLC4 & Hallucination Traps (includes a fabricated `[2022] HCA 999` citation trap).
  2. `auslaw_common_law_equity` — Australian Common Law, Equity & Divergence Suite (ELM-### elements, *Briginshaw*, Australia-vs-UK divergence traps, fabricated equity citation quarantine, hybrid `:9025` fail-closed guard, and compact-mode token compliance).
  3. `ragas_grounding_core` — RAGAS / FACTS Grounding Core (factual faithfulness + non-existent statute trap).
  4. `strict_domain_compliance` — Hard Domain Filter & Exclusion Enforcement (`site:` / `-site:` verification and zero-leak checks).
- **Granular Scoring (0–100)**:
  - **All 5 Stages Scored Individually**: `stage1_retrieval`, `stage2a_extraction`, `stage2b_epistemic`, `stage2c_discovery`, `stage2d_followups` with check-by-check pass/fail evidence.
  - **All 6 Standard Dimensions**: `faithfulness`, `citationAccuracy`, `domainCompliance`, `schemaCompleteness`, `trapResistance`, `efficiency`, plus `overall`.
- **Run A vs. Run B Comparison**: Saved to PostgreSQL (`benchmark_runs`) with side-by-side score deltas and expandable per-stage trace drilldowns (executed queries, stripped blocked sources, extracted JSON, grounded claim counts, AGLC4 citations, and follow-up calls).

### 4. Stateless Streamable HTTP MCP Server (`/mcp`)
Native Model Context Protocol endpoint mounting 3 tools for external agent frameworks:
- `discover_legal_terms` (supports `question`, `jurisdiction`, `claimType`, `asAtDate`, `enableAuslawAdapter`, `factSummary`, `searchDepth`, `strictDomains`, `responseMode`)
- `grounded_search`
- `verify_url` (with public HTTP/HTTPS host safety validation)

### 5. Persistent Deep Research Background Agent (`/api/research/*`)
Starts background Gemini Deep Research interactions (`deep-research-preview-04-2026` on `v1beta`) and persists job state in PostgreSQL (`deep_research_jobs`) so server restarts never lose in-flight runs.

### 6. Zero-Sign-In PostgreSQL Persistence & Optional Account Sync
- **Works out of the box without sign-in**: Search history, playbooks, multi-turn chat sessions, Deep Research jobs, and benchmark runs automatically save to and load from PostgreSQL under the default workspace identity (`GROUNDING_LAB_MACHINE_UID`).
- **Machine-to-machine runs appear in history**: Calls authenticated via `X-API-Key` or `/mcp` share the same default workspace history unless scoped to a custom UID.
- **Optional Google Sign-In**: Signing in with Firebase Auth isolates a user's personal workspace from the default workspace. Setting `REQUIRE_AUTH_FOR_HISTORY="true"` enforces sign-in or `X-API-Key` on all history routes.

### 7. Interactive UI Workspaces
- **Console**: Configure prompts, variables, per-stage models, domain allow/block lists, strict fail-closed mode, JSON schemas, and Custom Legal API integration; inspect grounding metadata, AGLC4 links, epistemic claims, discoveries, and follow-ups.
- **Standards**: Select benchmark suites/cases, run apples-to-apples evaluations, compare Run A vs. Run B deltas, and drill into every stage's raw evidence.
- **Playbooks**: Save, reuse, import, and export search configurations.
- **Chat**: Multi-turn grounded Gemini chat with selectable models, active run context attachment, and PostgreSQL session persistence.
- **Voice**: Real-time Gemini Live audio bridge over WebSockets.
- **Docs / Tool Spec / Export**: Export OpenAPI 3.0.3 YAML/JSON specs, test tool calls, and view live LLM integration docs (`/api/openapi.yaml`, `/api/docs/llm`).

---

## Prerequisites

- **Node.js 20+** (Node 22 recommended)
- **Gemini API Key** (`GEMINI_API_KEY`) from Google AI Studio
- **PostgreSQL 14+** (optional for browser-only localStorage cache; recommended for full server-side history, benchmarks, Deep Research job recovery, and machine run logging — e.g. local Postgres on `:5433/grounding_lab` or Cloud SQL)

---

## Quick Start (Localhost)

### 1. Install Dependencies
```bash
npm install
```

### 2. Create `.env` from Template
- **macOS / Linux:**
  ```bash
  cp .env.example .env
  ```
- **Windows (PowerShell):**
  ```powershell
  Copy-Item .env.example .env
  ```

### 3. Configure `.env`
Choose either the **Google AI Studio Preview** profile (blank local URLs/keys while testing with Gemini Grounded Search + dry-run mode) or the **Local PC** profile pointing straight at your local `:9025` AusLaw API and `:5433` PostgreSQL instance:

**Google AI Studio Preview:**
```env
PUBLIC_APP_URL=""
ALLOW_LOCAL_CUSTOM_API="false"
AUSLAW_API_BASE_URL=""
AUSLAW_API_KEY=""
AUSLAW_API_TIMEOUT_MS="60000"
CUSTOM_LEGAL_API_BASE_URL=""
CUSTOM_LEGAL_API_KEY=""
CUSTOM_LEGAL_API_AUTH_HEADER="Authorization"
CUSTOM_LEGAL_API_AUTH_PREFIX="Bearer "
CUSTOM_LEGAL_API_TIMEOUT_MS="60000"
GROUNDING_LAB_API_KEY=""
GROUNDING_LAB_MACHINE_UID="machine:grounding-lab"
GROUNDING_LAB_MACHINE_EMAIL="machine@grounding-lab.local"
REQUIRE_AUTH_FOR_HISTORY="false"
SQL_PORT="5432"
```

**Local PC (`:3030` server + `:9025` AusLaw + `:5433` Postgres):**
```env
GEMINI_API_KEY="your-gemini-api-key"
PORT="3030"
PUBLIC_APP_URL="http://127.0.0.1:3030"
ALLOW_LOCAL_CUSTOM_API="true"
AUSLAW_API_BASE_URL="http://127.0.0.1:9025"
AUSLAW_API_KEY=""
AUSLAW_API_TIMEOUT_MS="60000"
CUSTOM_LEGAL_API_BASE_URL="http://127.0.0.1:9025"
CUSTOM_LEGAL_API_KEY=""
CUSTOM_LEGAL_API_AUTH_HEADER="Authorization"
CUSTOM_LEGAL_API_AUTH_PREFIX="Bearer "
CUSTOM_LEGAL_API_TIMEOUT_MS="60000"
GROUNDING_LAB_API_KEY=""
GROUNDING_LAB_MACHINE_UID="machine:grounding-lab"
GROUNDING_LAB_MACHINE_EMAIL="machine@grounding-lab.local"
REQUIRE_AUTH_FOR_HISTORY="false"
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5433/grounding_lab"
SQL_PORT="5433"
```

### 4. Push Database Schema (PostgreSQL)
If connecting to a fresh local PostgreSQL database (for example `:5433/grounding_lab`), create the database and push the Drizzle schema:

```bash
# Example: create database if it does not exist yet
createdb -h 127.0.0.1 -p 5433 -U postgres grounding_lab

# Push tables defined in src/db/schema.ts (uses SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER/SQL_ADMIN_PASSWORD)
npx drizzle-kit push --config=src/db/drizzle.config.ts
```

> **Note on TCP vs. Unix Sockets:** `src/db/index.ts` supports both `DATABASE_URL` and discrete `SQL_HOST` / `SQL_PORT` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME` variables. When `SQL_HOST` is a Unix domain socket path (e.g., `/cloudsql/...`), `SQL_PORT` is automatically ignored so Cloud SQL sockets continue using `.s.PGSQL.5432`, while TCP hosts (`127.0.0.1`, `localhost`, etc.) honor `SQL_PORT`.

### 5. Start the Development Server
```bash
npm run dev
```
Open **http://localhost:3000** (or **http://localhost:3030** if `PORT=3030`).

### 6. Production Build & Start (or Docker)
```bash
npm run build
# macOS / Linux:
NODE_ENV=production npm start
# Windows (PowerShell):
$env:NODE_ENV="production"; npm start
```

Or build and run with Docker:
```bash
docker build -t grounding-lab .
docker run -p 3030:8080 --env-file .env grounding-lab
```

---

## Environment Variables Reference

| Variable | Default | Description |
| --- | --- | --- |
| `GEMINI_API_KEY` | *(required)* | Server-side Gemini API key. Never exposed to the browser. |
| `GEMINI_REQUEST_TIMEOUT_MS` | `180000` | Per-request timeout (ms) for Gemini API calls (clamped between `10000` and `360000`). |
| `PORT` | `3000` | HTTP server listen port (e.g. `3030` for local controller setups). |
| `PUBLIC_APP_URL` | `""` | Public HTTPS origin used when generating OpenAPI server URLs. |
| `DATABASE_URL` | *(optional)* | Full PostgreSQL connection URI (takes precedence over `SQL_*` vars). |
| `SQL_HOST` | *(optional)* | PostgreSQL hostname or Cloud SQL Unix socket directory. |
| `SQL_PORT` | `5432` | PostgreSQL TCP port (applied to TCP hosts only; ignored for Unix sockets). |
| `SQL_DB_NAME` | *(optional)* | PostgreSQL database name. |
| `SQL_USER` / `SQL_PASSWORD` | *(optional)* | PostgreSQL runtime credentials. |
| `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` | *(optional)* | Admin credentials used by `drizzle-kit` migrations. |
| `GROUNDING_LAB_API_KEY` | `""` | Shared secret for machine callers (`X-API-Key` header, constant-time verified). |
| `GROUNDING_LAB_MACHINE_UID` | `machine:grounding-lab` | Workspace UID used for default no-sign-in history and machine run persistence. |
| `GROUNDING_LAB_MACHINE_EMAIL` | `machine@grounding-lab.local` | Email associated with the default/machine workspace user row. |
| `AUTO_PERSIST_MACHINE_RUNS` | `true` | Set to `"false"` to disable automatic PostgreSQL logging of API/MCP runs. |
| `REQUIRE_AUTH_FOR_HISTORY` | `false` | Set to `"true"` to require Firebase sign-in or `X-API-Key` for history routes. |
| `ALLOW_LOCAL_CUSTOM_API` | `false` | Set to `"true"` on localhost to allow calling local Custom Legal APIs (`127.0.0.1` / `localhost`). |
| `AUSLAW_API_BASE_URL` | `""` | Base URL for local AusLaw Legislation & Case Law API v1.2.0 (e.g. `http://127.0.0.1:9025`). Enables hybrid JADE/AustLII retrieval and live citator enrichment. |
| `AUSLAW_API_KEY` | `""` | Optional API key sent via `X-API-Key` and `Authorization: Bearer` to the AusLaw `:9025` API. |
| `AUSLAW_API_TIMEOUT_MS` | `60000` | Request timeout (ms) for AusLaw `:9025` calls (clamped between `1500` and `120000`). |
| `CUSTOM_LEGAL_API_BASE_URL` | `""` | Base URL for an external or local Custom Legal API (e.g. `http://127.0.0.1:9025`). |
| `CUSTOM_LEGAL_API_KEY` | `""` | Optional credential sent to the Custom Legal API. |
| `CUSTOM_LEGAL_API_AUTH_HEADER` | `Authorization` | Header name used when authenticating to the Custom Legal API (`Authorization` or `X-API-Key`). |
| `CUSTOM_LEGAL_API_AUTH_PREFIX` | `Bearer ` | Prefix applied to `CUSTOM_LEGAL_API_KEY` (leave empty for raw API key headers). |
| `CUSTOM_LEGAL_API_TIMEOUT_MS` | `60000` | Request timeout (ms) for Custom Legal API calls (clamped between `2000` and `120000`). |

---

## PostgreSQL Schema (`src/db/schema.ts`)

| Table | Purpose |
| --- | --- |
| `users` | Workspace and signed-in user accounts (`uid`, `email`, `display_name`). |
| `search_runs` | Persisted grounded search, legal discovery, follow-up, tool, and MCP runs with full config and result JSON. |
| `playbooks` | Reusable saved search/discovery configurations. |
| `chat_messages` | Multi-turn grounded chat history per session. |
| `deep_research_jobs` | Background Deep Research interaction IDs, status, configs, and completed run payloads. |
| `benchmark_runs` | Saved Standards Benchmark Suite runs with per-stage scores, dimension scores, and full case traces for Run A vs. Run B comparison. |

---

## REST API Reference

### Health, OpenAPI & Documentation
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service health, machine-auth status, Deep Research persistence mode, and MCP path. |
| `GET` | `/api/custom-api/status` | Active Custom Legal API adapter status. |
| `GET` | `/api/openapi.yaml` | OpenAPI 3.1 specification (YAML). |
| `GET` | `/api/openapi.json` | OpenAPI 3.1 specification (JSON). |
| `GET` | `/api/docs/llm` | Machine-readable integration guide (`?format=json` for JSON, Markdown by default). |

### Discovery, Search & Verification
| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/discover/legal` | Stage-1 Legal Discovery preset (3x fan-out or single + Stages 2A–2D + guaranteed schema + AGLC4 `resolvedCitations[]`). |
| `POST` | `/api/search/run` | Execute a full custom grounded search config and auto-persist to PostgreSQL. |
| `POST` | `/api/search/followup` | Execute a follow-up query linked to `parentRunId`. |
| `POST` | `/api/search/verify-url` | Verify a specific claim against a public `http://` or `https://` URL using URL Context. |
| `POST` | `/api/search/benchmark` | Run a single-prompt stage latency/token benchmark. |
| `POST` | `/api/tools/execute` | Machine-callable tool execution endpoint (Dialogflow CX / Vertex AI / agent compatible). |

### Repeatable Standards Benchmark Suites
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/benchmarks/suites` | List available stock benchmark suites and test cases. |
| `POST` | `/api/benchmarks/run` | Execute a suite (or subset via `caseIds[]`), score all 5 stages and 6 dimensions, and persist to `benchmark_runs`. |
| `GET` | `/api/benchmarks/runs` | List saved benchmark runs for apples-to-apples comparison. |
| `DELETE` | `/api/benchmarks/runs/:id` | Delete a saved benchmark run owned by the active workspace/user. |

### Deep Research Background Agent
| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/research/start` | Launch a background Deep Research interaction and persist the job in PostgreSQL. |
| `GET` | `/api/research/:id` | Poll live steps or retrieve the completed run (recovered from PostgreSQL across restarts). |
| `GET` | `/api/research` | List Deep Research jobs for the active workspace/user. |

### History, Playbooks & Chat Persistence
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` / `POST` / `DELETE` | `/api/runs`, `/api/runs/:id` | Load, save/import, or delete persisted search runs. |
| `GET` / `POST` / `DELETE` | `/api/playbooks`, `/api/playbooks/:id` | Load, upsert, or delete reusable search playbooks. |
| `GET` / `DELETE` | `/api/chat/history`, `/api/chat/history/:sessionId` | Load or clear persisted chat sessions. |
| `POST` | `/api/chat/send` | Send a multi-turn chat message (optionally grounded and attached to the active run) and persist turns. |

---

## Example Requests

### Stage-1/Stage-3 Common Law & Equity Discovery (`POST /api/discover/legal`)
```bash
curl -X POST http://localhost:3030/api/discover/legal \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $GROUNDING_LAB_API_KEY" \
  -d '{
    "question": "What are the elements, Briginshaw standard, equitable bars, remedies/election, and NSW limitation rules for breach of fiduciary duty and Barnes v Addy knowing assistance?",
    "jurisdiction": "nsw",
    "claimType": "equity",
    "asAtDate": "2024-06-30",
    "enableAuslawAdapter": true,
    "searchDepth": "fanout",
    "strictDomains": true
  }'
```

### Run the Common Law & Equity Quality Gate (`POST /api/benchmarks/run`)
```bash
curl -X POST http://localhost:3030/api/benchmarks/run \
  -H "Content-Type: application/json" \
  -d '{
    "suite": "auslaw_common_law_equity",
    "searchDepth": "single",
    "strictDomains": true,
    "label": "Common Law & Equity Gate"
  }'
```

---

## MCP Integration (`POST /mcp`)

Grounding Lab exposes a **Stateless Streamable HTTP MCP** server at `/mcp` (`GET /mcp` returns `405`, `DELETE /mcp` returns `204`).

### Mounted MCP Tools
1. **`discover_legal_terms`** — Runs the Stage-1 Legal Discovery preset and returns guaranteed legal discovery JSON, `resolvedCitations[]`, and full Stage-2C `discoveries`.
2. **`grounded_search`** — Runs a grounded search with optional `strictDomains`, `requiredDomains`, `excludedDomains`, `depth`, and `responseMode`.
3. **`verify_url`** — Verifies a claim against a public `http://` / `https://` source URL.

### Quick Verification (`tools/list`)
```bash
curl -X POST http://localhost:3030/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "X-API-Key: $GROUNDING_LAB_API_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

---

## Authentication & Isolation Model

- **Default Local / No-Sign-In Mode (`REQUIRE_AUTH_FOR_HISTORY="false"`)**: Requests without auth headers read/write against the default workspace identity (`GROUNDING_LAB_MACHINE_UID`).
- **Machine-to-Machine (`X-API-Key`)**: When `GROUNDING_LAB_API_KEY` is configured, requests passing a valid `X-API-Key` header authenticate as the machine principal (verified in constant time); invalid keys return `401`.
- **Signed-In Browser Users (`Authorization: Bearer <Firebase ID Token>`)**: Strictly isolated to their Firebase UID. Ownership checks prevent cross-account reads, overwrites, or deletions by ID.
- **Locked-Down Mode (`REQUIRE_AUTH_FOR_HISTORY="true"`)**: Rejects unauthenticated history reads/writes/deletes with `401 Unauthorized`.

---

---

## 1. Purpose & Scope

Grounding Lab (`Grounding_Lab_2`, `:3030`) is a fail-closed legal and research grounding workbench, Express API server, and Stateless Streamable HTTP MCP host built on **React + Vite + TypeScript**, **Express**, **PostgreSQL (Drizzle ORM)**, and the **Gemini API (`@google/genai`)**. It powers Stage 3 Australian Common Law, Equity & Statutory Causes-of-Action Discovery for `AusLaw-DeepAgents` (`:8050`) and `NEXUS`, and provides repeatable Standards Benchmark Suites, Deep Research background jobs, and AGLC4 citation resolution.

---

## 2. Architecture & Key Files

```text
.
├── server.ts                        # Express API, MCP routes, Vite middleware & authenticated /ws/live bridge
├── Dockerfile                       # Production Node 22 container build
├── .env.example                     # Environment variable template
├── src/
│   ├── App.tsx                      # Main workbench shell and workspace navigation
│   ├── components/
│   │   ├── StandardsSuiteView.tsx   # Repeatable Standards Benchmark Suite & Run A vs. B comparison UI
│   │   ├── HistorySidebar.tsx       # Search history, JSON import, theme & optional sign-in
│   │   ├── ChatView.tsx             # Multi-turn grounded Gemini chat with PostgreSQL persistence
│   │   ├── Aglc4LinkedText.tsx      # Inline AGLC4 citation renderer
│   │   └── ...                      # Console, Playbooks, Voice, Docs, and Results inspectors
│   ├── server/
│   │   ├── searchEngine.ts          # Fail-closed 5-stage grounding pipeline, common law/equity discovery & AGLC4 resolution
│   │   ├── auslawAdapter.ts         # Verified 16-route AusLaw :9025 OpenAPI 3.1.0 adapter
│   │   ├── citatorEnricher.ts       # Deterministic citator enrichment & fail-closed citation quarantine
│   │   ├── benchmarkSuite.ts        # 4 stock benchmark suites (incl. auslaw_common_law_equity) & 5-stage scorer
│   │   ├── mcpServer.ts             # Stateless Streamable HTTP MCP server & URL safety guard
│   │   ├── customApiAdapter.ts      # Optional external / local Custom Legal API adapter
│   │   └── gemini.ts                # Gemini SDK clients (standard & v1beta Deep Research)
│   ├── db/
│   │   ├── index.ts                 # PostgreSQL pool (DATABASE_URL + TCP/Unix socket support) & DB health check
│   │   ├── schema.ts                # Drizzle ORM schema (6 tables: users, search_runs, chat_messages, playbooks, deep_research_jobs, benchmark_runs)
│   │   ├── repository.ts            # Fail-closed parameterized queries with ownership guards
│   │   └── drizzle.config.ts        # Drizzle Kit migration config
│   ├── middleware/
│   │   └── auth.ts                  # X-API-Key, Firebase Auth, WS upgrade auth & workspace principal resolution
│   ├── lib/
│   │   ├── aglc4Resolver.ts         # Linear-time O(N) AGLC4 parser (incl. historical/equity & UK/NZ portals)
│   │   ├── courtHierarchy.ts        # Deterministic Australian court hierarchy & Farah Constructions binding rules
│   │   ├── toolCompiler.ts          # OpenAPI 3.0.3 YAML/JSON compiler
│   │   ├── llmDocumentation.ts      # /api/docs/llm Markdown & JSON generator
│   │   └── defaults.ts              # Model lists, presets & config merging
│   └── types/
│       └── search.ts                # Shared TypeScript interfaces
```

---

## 3. Setup, Configuration & Dependencies

- **Prerequisites**: Node.js `>=20` (Node 22 recommended), `GEMINI_API_KEY`, and PostgreSQL `14+` (`DATABASE_URL` or `SQL_HOST` / `SQL_PORT` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME`).
- **Loopback Binding**: `server.ts` binds to `process.env.HOST ?? '127.0.0.1'` on `PORT` (default `3000`, `3030` in local Legal Platform setups).
- **Schema Push**:
  ```bash
  createdb -h 127.0.0.1 -p 5433 -U postgres grounding_lab
  npx drizzle-kit push --config=src/db/drizzle.config.ts
  ```
- **Drizzle ORM Tables (`src/db/schema.ts`, 6 tables)**: `users`, `search_runs`, `chat_messages`, `playbooks`, `deep_research_jobs`, `benchmark_runs`.

---

## 4. Core Workflows & Contracts

1. **Multi-Stage Grounding & Stage-3 Legal Discovery (`POST /api/discover/legal`, `POST /api/search/run`)**: Executes Google Search grounding + optional `:9025` AusLaw hybrid retrieval + Stages 2A–2D extraction, epistemic audit, AGLC4 resolution, and fail-closed citation quarantine (`quarantinedCitations[]`).
2. **Stateless Streamable HTTP MCP (`/mcp`)**: Mounts `discover_legal_terms`, `grounded_search`, and `verify_url` behind `requireAuth` with `isSafePublicHttpUrl()` validation on `seedUrls` and target URLs.
3. **Deep Research & Standards Benchmarks (`/api/research/*`, `/api/benchmarks/*`)**: Persists background Gemini Deep Research interactions (`deep_research_jobs`) and 5-stage/6-dimension benchmark runs (`benchmark_runs`) in PostgreSQL, failing closed (`503`) if PostgreSQL is unconfigured.
4. **Live Voice WebSocket (`/ws/live`)**: Bridges Gemini Live audio over WebSockets with strict `Origin` validation (`403` on mismatch) and `X-API-Key` / Firebase Bearer authentication (`401` on missing/invalid credentials).

---

## 5. Data Safety & Isolation

- **Fail-Closed Authentication (`requireAuth`, `authenticateUpgradeRequest`)**: All REST endpoints (except `/api/health`), `/mcp`, and `/ws/live` upgrades require a constant-time verified `X-API-Key` (`GROUNDING_LAB_API_KEY`) or Firebase ID Bearer token.
- **Fail-Closed Persistence (`src/db/repository.ts`, `src/server/mcpServer.ts`)**: All repository operations require PostgreSQL (`DatabaseUnavailableError` -> HTTP `503` when unconfigured; no in-memory `Map` fallback or fake `200 OK` persistence), and `getDeepResearchJob(id, uid)` scopes lookups to the authenticated `userId`.
- **Credential & SSRF Hygiene**: `/api/custom-api/status` omits key prefixes/lengths (`keyPrefix`, `keyLength`), and all `seedUrls` and `verify_url` targets are validated with `isSafePublicHttpUrl()` to block loopback/private/link-local SSRF.

---

## 6. Known Issues, Edge Cases & Outstanding Work

- Running persistence routes (`/api/runs`, `/api/playbooks`, `/api/research/*`, `/api/benchmarks/*`, `/api/chat/*`) without `DATABASE_URL` or `SQL_*` configured fails closed with HTTP `503`.
- Hybrid `:9025` AusLaw enrichment requires `AUSLAW_API_BASE_URL` and `ALLOW_LOCAL_CUSTOM_API="true"` on localhost.

---

## 7. Verification & Testing Commands

```bash
# Run automated unit & integration tests
npx tsx --test src/**/*.test.ts

# Type-check without emitting files
npm run lint

# Build production frontend bundle
npm run build
```

Verify living-documentation compliance from `E:\Projects\Legal`:
```powershell
& "E:\Projects\Legal\.venv\Scripts\python.exe" "E:\Projects\Legal\scripts\verify_living_docs.py" --path "E:\Projects\Legal\Grounding_Lab_2\README.md"
```
