# ULTRON AI V1 — Product & Systems Architecture

**Date:** December 2026  
**Architecture Paradigm:** Unified Conversational AI Assistant with Provider-Independent Intelligence Layers

---

## 1. High-Level System Architecture

```
+-----------------------------------------------------------------------------------+
|                           ULTRON AI V1 CLIENT (React 19)                          |
|                                                                                   |
|  +-----------------+  +-----------------------------------+  +-----------------+  |
|  |   Left Sidebar  |  |      Main Conversation Stage      |  |  Right Context  |  |
|  | - Pinned Chats  |  | - 60fps StreamRevealBuffer        |  |     Panel       |  |
|  | - Active/Archive|  | - MarkdownRenderer & Code Blocks  |  | - File Explorer |  |
|  | - Inline Rename |  | - InteractiveMapCard (Lazy)       |  | - Editable Doc  |  |
|  | - Thread Search |  | - DebateVerdictCard (5-Agent)     |  |   & HTML/SVG    |  |
|  | - Role/Skill Nav|  | - TaskExecutionPanel (Approval)   |  |   Workspace     |  |
|  +-----------------+  | - GroundedCitationsBar            |  +-----------------+  |
|                       +-----------------------------------+                       |
|                                         |                                         |
|  +-----------------------------------------------------------------------------+  |
|  |                         Unified CommandDock Composer                        |  |
|  | - Text / Multiline  - Voice Dictation & LiveVoiceOrb  - File/Image/Camera   |  |
|  | - PromptEnhancerModal (4 Levels)   - VisualRegionSearchModal (Canvas Crop)  |  |
|  +-----------------------------------------------------------------------------+  |
+-----------------------------------------|-----------------------------------------+
                                          | REST + Server-Sent Events (SSE)
+-----------------------------------------v-----------------------------------------+
|                        ULTRON AI V1 BACKEND (Express / Node)                      |
|                                                                                   |
|  +------------------------+  +-------------------------+  +--------------------+  |
|  |   AI Engine & Router   |  |  Maps & Location Layer  |  | Skill & Task Layer |  |
|  |  (server/aiEngine.ts)  |  | (server/mapsService.ts) |  | (skillRegistry.ts, |  |
|  | - 4 Approved V1 Models |  | - detectLocationIntent  |  |  taskEngine.ts,    |  |
|  | - 5-Agent Debate Engine|  | - GoogleMapsProvider    |  |  taskStore.ts)     |  |
|  | - Web Grounding & Cite |  | - OpenStreetMapProvider |  | - Approved Catalog |  |
|  | - Multi-Level Prompt   |  | - 1 req/s Rate Limiter  |  | - Security Scanner |  |
|  |   Enhancer + Intent    |  | - BoundedTtlCache       |  | - SHA-256 Checksum |  |
|  |   Preservation Check   |  | - Haversine & Atlas     |  | - Approval Tokens  |  |
|  +------------------------+  +-------------------------+  +--------------------+  |
+-----------------------------------------------------------------------------------+
```

---

## 2. Core Architectural Subsystems

### 2.1 Conversational & Multimodal Orchestration (`server/aiEngine.ts`)
- **Implicit Intent Routing:** The user never needs to configure internal flags. When a user asks a location question (e.g., *"Find good restaurants near Connaught Place"* or *"Best hospitals in Delhi"*), `detectLocationIntent` triggers `resolveConversationalMapPayload` in parallel with the conversational stream, emitting a `map_payload` SSE event and enriching the model's grounding context with verified place coordinates, ratings, and distances.
- **Evidence Provenance:** Every response tracks `groundingRequested`, `groundingUsed`, `citations`, `researchReport`, and `attachmentReport`.

### 2.2 Provider-Independent Location Intelligence (`server/mapsService.ts`)
- **Interfaces:** `PlacesProvider` and `RoutingProvider`.
- **Implementations:**
  1. `GoogleMapsProvider`: Uses Google Places API (New) (`places.googleapis.com/v1/places:searchText`) and Google Routes API (`routes.googleapis.com/directions/v2:computeRoutes`) when `GOOGLE_MAPS_API_KEY` is configured.
  2. `OpenStreetMapProvider`: Uses policy-compliant Nominatim geocoding (`1 req/sec` throttle + custom User-Agent + `BoundedTtlCache`) combined with `VERIFIED_GLOBAL_PLACES_ATLAS` and Haversine distance/travel-time synthesis.
- **Automatic Failover:** `executePlacesSearchWithFallback` and `executeRouteCalculationWithFallback` transparently fall back from `GoogleMapsProvider` to `OpenStreetMapProvider` if no key is configured or if an upstream network/quota error occurs.

### 2.3 Skill Ecosystem & Security Boundary (`server/skillRegistry.ts`)
- **Discovery & Inspection:** `discoverApprovedSkills` searches `APPROVED_SKILL_CATALOG`. `inspectSkillPackage` validates metadata, permissions (`read_files`, `write_files`, `network_access`, `conversation_context`, `attachments`, `location`), and runs `inspectSkillSecurity` to block prompt-injection directives (`ignore previous instructions`, `<script>`, `eval()`, `child_process`, etc.).
- **Lifecycle Management:** `SkillLifecycleRegistry` supports `install`, `enable`, `disable`, `update`, `rollback` (using `previousVersionSnapshot`), `uninstall`, and SHA-256 integrity verification (`validateIntegrity`).

### 2.4 Task Execution & Tamper-Evident Persistence (`server/taskEngine.ts`, `server/providers/taskStore.ts`)
- **6 V1 Executable Capabilities:** `web_research`, `document_analysis`, `structured_calculation`, `artifact_generation`, `memory_retrieval`, `connector_action`.
- **Integrity Verification:** `computePlanChecksum` computes a SHA-256 digest over all integrity-sensitive `TaskPlan` fields (`taskId`, `threadId`, `ownerId`, `goal`, `status`, `createdAt`, `requiresApproval`, `capabilityBadges`, and canonicalized `steps`). Any tampered `.task.json` record is rejected and quarantined on load.
