# Free Technology & Open-Source Licensing Matrix

ULTRON AI prioritizes free-to-build technologies, browser-native capabilities, open public datasets, and permissively licensed open-source software.

| Capability Area | Technology / Service Used | License / Cost Tier | Fallback & Provenance Behavior |
| :--- | :--- | :--- | :--- |
| **Frontend Framework & UI** | React 19, Vite, Tailwind CSS, Lucide Icons, Motion | MIT / ISC (100% Free & Open Source) | Local bundle; zero paid UI kit dependencies. |
| **Rich Text, Markdown & Diagrams** | `react-markdown`, `remark-gfm`, `mermaid`, `three` | MIT (100% Free & Open Source) | Browser-native rendering. |
| **Voice Input & Speech Output** | Browser Web Speech API (`SpeechRecognition` & `speechSynthesis`) | Browser-Native (100% Free) | Graceful fallback message when unsupported by user browser. |
| **World Intelligence & Geocoding** | OpenStreetMap Nominatim & Overpass API | ODbL / Free Public API | Protected by `SerializedRateLimitQueue` (`1100ms` spacing) + `BoundedTtlCache` + verified city catalog fallback. |
| **Road Routing** | OSRM Public Demo API (`router.project-osrm.org`) + Haversine Geodesic Fallback | BSD-2-Clause / Free Public API | Explicit `RouteProvenance` (`road_geometry_verified: true/false`) and visual dashed geodesic fallback in `InteractiveMapCard.tsx`. |
| **GitHub Repository Intelligence** | Official GitHub REST API (`api.github.com`) | Free Unauthenticated / Public Tier | SSRF-validated `owner/repo` lookup with 30-min `BoundedTtlCache` and catalog metadata fallback. |
| **Development Studio Sandbox** | HTML5 `<iframe sandbox="allow-scripts">` | Browser-Native (100% Free) | Zero external cloud sandbox dependency; isolated client preview. |
| **Spaced Repetition & Memory** | Local SuperMemo-2 (SM-2) TypeScript implementation | Clean-room implementation | Deterministic scheduling without external API calls. |
| **Trading Indicators & Backtester** | Clean-room TypeScript OHLCV math (inspired by MIT/Apache-2.0 Jesse & LEAN conventions) | Clean-room MIT/Apache-2.0 compatible | **Zero `GPL-3.0-only` (Freqtrade) code copied or linked.** |
