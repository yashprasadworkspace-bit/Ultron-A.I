# ULTRON AI V1 — UI/UX & Conversational Experience Specification

**Date:** December 2026  
**Design System:** Three-Pane Adaptive Studio with Calm Progressive Disclosure

---

## 1. Core UX Principles

1. **Conversation First:** The user talks naturally to ULTRON without configuring technical flags, providers, or routing modes.
2. **Adaptive Response Rendering:** Every answer is rendered in its most useful visual format—structured markdown, comparison tables, syntax-highlighted code blocks, interactive maps with synchronized place cards, 5-agent Council verdicts, or editable workspace documents.
3. **Progressive Disclosure:** Advanced capabilities (AI Prompt Enhancer, Visual Region Search, Approved Skill Catalog, Creation Workspace, Task Approval Gates) are accessible in one click without cluttering the primary reading column.

---

## 2. Layout & Surface Hierarchy

### 2.1 Collapsible Left Sidebar (`src/components/Sidebar.tsx`)
- **Primary Action:** Prominent `+ New Chat` button (`⌘K`).
- **Thread Organization:**
  - **Pinned Chats:** Top priority section for pinned conversations.
  - **Recent / Active vs. Archived Toggle:** 1-click pill switcher to view active threads or archived history.
  - **Inline Thread Actions:** Hover/focus action bar on every thread supporting **Rename**, **Pin/Unpin**, **Archive/Restore**, **Color Label**, and **Delete with confirmation**.
  - **Full-Text Search:** Instant client-side search across thread titles and message bodies with sender filters (`All`, `You`, `Ultron`).

### 2.2 Main Conversation Stage & Unified CommandDock (`src/App.tsx`, `src/components/CommandDock.tsx`)
- **Readable Measure:** Centered `820px` max-width conversation column with generous line height and typographic hierarchy.
- **Unified Composer (`CommandDock`):**
  - Multiline auto-expanding textarea with clipboard paste and drag-and-drop support.
  - `+` Attachment Menu: Upload File, Upload Image, Camera Photo, Attach Web URL, Attach from Google Drive, and **Visual Region Search**.
  - **Polish & Enhance Controls:** 1-click inline `Polish` + `Enhance` button opening `PromptEnhancerModal` for side-by-side `Light`, `Detailed`, `Professional`, and `Technical` prompt comparison.
  - **Voice Controls:** Web Speech API microphone dictation, MediaRecorder backup transcription, auto-voice toggle, and full-screen `LiveVoiceOrb`.

### 2.3 Interactive Map & Place Cards (`src/components/InteractiveMapCard.tsx`)
- **Synchronized Split View:**
  - Left/Top: Interactive pan/zoom OpenStreetMap tile canvas + SVG vector route & numbered pin overlay (`1`, `2`, `3`...).
  - Right/Bottom: Scrollable place cards showing Name, Category, Rating, Open/Closed badge, Distance (`km`/`m`), Address, `Directions` handoff link, and `Ask ULTRON` follow-up trigger.
- **Explicit Location Controls:** `Use My Location` button + manual city/address search input + `Open Now` filter toggle + visible `© OpenStreetMap contributors` / `Google Maps` attribution.

### 2.4 Right Context Panel & Creation Workspace (`src/components/RightContextPanel.tsx`)
- **Dual-Tab Header:**
  - **Explorer Tab:** Active attachments, token budget meter (`estimatedContextTokens / 128,000`), and workspace structure.
  - **Workspace Tab:** Editable Creation & Document Workspace supporting:
    - **Markdown Document Mode:** Live editable proposal/report canvas with split `Edit` | `Preview` modes, `.md` download, clipboard copy, and `Ask ULTRON to Refine`.
    - **HTML/SVG Interactive Artifact Mode:** Live code editor + sandboxed `<iframe sandbox="allow-scripts">` widget preview (e.g., interactive calculator, chart, or tool).
- **1-Click Message Handoff:** Every assistant response includes a **Workspace** action button that opens the response directly in the editable Creation Workspace.
