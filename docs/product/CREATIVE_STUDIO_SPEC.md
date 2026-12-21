# Creative & Development Studio — Specification

## 1. Marketing Studio (`/api/studios/creative/brand-extract` & `/api/studios/creative/marketing`)
- **Explicit External Fetch Approval Gate**:
  - When a user supplies an external brand website URL, the backend checks `userApprovedExternalFetch === true`.
  - If `userApprovedExternalFetch` is `false` or omitted, the server immediately rejects the request with HTTP `403` (`EXTERNAL_FETCH_APPROVAL_REQUIRED`) before any outbound network connection is attempted.
  - Even when approved, outbound URLs are restricted to public HTTP/HTTPS hosts (blocking `localhost`, `127.0.0.1`, `169.254.169.254`, `.internal`, and private RFC1918 ranges).
- **Multi-Format Campaign Generation**:
  - Supports all 7 required formats: `instagram_post`, `short_video_script`, `youtube_description`, `linkedin_post`, `ad_copy`, `marketing_email`, and `content_calendar`.

## 2. Development Studio (`/api/studios/creative/development`)
- **Conversational Spec & Code Generator**:
  - Generates structured project specifications (`targetAudience`, `pages`, `components`) and complete self-contained HTML, CSS, and JavaScript bundles.
- **Sandboxed Preview Isolation**:
  - Rendered inside the UI using `<iframe sandbox="allow-scripts">` (`sandboxPolicy: 'allow-scripts'`), preventing access to parent origin storage, cookies, or top-level navigation.
  - No arbitrary server-side code execution is performed.
- **Revision History & Diffing**:
  - Updating an existing project (`existingProjectId`) appends a new `DevelopmentRevision` and computes a line-by-line diff summary (`+added / -removed lines`) against the prior revision.

## 3. Visual Studio (`/api/studios/creative/visual`)
- Generates structured moodboards, color palettes, typography recommendations, composition rules, and structured image generation prompts ready for copy/export, clearly distinguishing local studio synthesis from external GPU image rendering.
