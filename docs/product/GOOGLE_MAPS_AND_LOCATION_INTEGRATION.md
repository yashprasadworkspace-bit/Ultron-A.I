# ULTRON AI V1 — Google Maps Platform & Free Open-Source Location Intelligence Integration

**Date:** December 2026  
**Modules:** `server/mapsService.ts`, `src/components/InteractiveMapCard.tsx`, `src/lib/debateSse.ts`, `server.ts`

---

## 1. Provider Architecture & Routing Provenance

ULTRON AI V1 implements a provider-independent location intelligence layer that works out-of-the-box using free open-source geodata while optionally integrating with Google Maps Platform APIs (`GOOGLE_MAPS_API_KEY`) or a configured open-source routing service (`OSRM_BASE_URL` / `OPEN_ROUTING_BASE_URL`).

### 1.1 Provider Interfaces (`server/mapsService.ts`)
- `PlacesProvider`:
  - `isConfigured(): boolean`
  - `searchPlaces(query, options): Promise<PlaceResultCard[]>`
  - `geocodeLocation(locationQuery): Promise<GeoCoordinate | null>`
- `RoutingProvider`:
  - `isConfigured(): boolean`
  - `computeRoute(origin, destination, mode): Promise<RouteSummaryResult>`

### 1.2 Explicit Route Provenance (`RouteProvenance`)
Every route response explicitly declares its provenance (`route.provenance`) so the UI and user never confuse a straight-line geodesic estimate with a computed road route:
1. **`verified_provider_route`**: Returned ONLY when a real routing provider (`GoogleMapsProvider` Routes API or `OpenSourceRoutingProvider` via `OSRM_BASE_URL` / `OPEN_ROUTING_BASE_URL`) computes actual road/path geometry, road distance, and travel duration.
2. **`estimated_geodesic`**: Returned when no external road routing provider is configured or reachable. Computes exact spherical Haversine straight-line distance (`straightLineKm`) without fabricated road-distance multipliers (`1.24x` / `233 km` are strictly eliminated), omits fake turn-by-turn steps (`steps: []`), sets `durationMinutes: null`, and renders a dashed geodesic line on `InteractiveMapCard` labeled **"Straight-Line Geodesic Estimate (No Road Route Computed)"**.
3. **`external_navigation_handoff`**: Every route card includes an honest external handoff link labeled **"Open directions in Google Maps"**.

### 1.3 `GoogleMapsProvider` (Optional Official Integration — Server-Side Key Only)
- **Server-Only Key Isolation:** Reads ONLY server-side `process.env.GOOGLE_MAPS_API_KEY`. `VITE_GOOGLE_MAPS_API_KEY` is never accepted by `GoogleMapsProvider` so server-side web service keys are never exposed in client bundles.
- **Places API (New):** POSTs to `https://places.googleapis.com/v1/places:searchText` with minimal field mask (`places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.regularOpeningHours.openNow,places.primaryTypeDisplayName,places.websiteUri,places.internationalPhoneNumber,places.googleMapsUri`).
- **Routes API:** POSTs to `https://routes.googleapis.com/directions/v2:computeRoutes` with field mask `routes.distanceMeters,routes.duration,routes.description,routes.polyline.encodedPolyline` and decodes the encoded polyline into `geometryCoordinates` for road rendering.
- **Commercial Terms & Quotas Disclosure:** Google Maps Platform requires a billing-enabled Google Cloud project, enforces metered per-request pricing beyond monthly credit allowances, and requires API restriction + attribution compliance (`Google Maps` attribution + `utm_source=gmp_mcp_codeassist_v1_aistudio` on external handoff URLs).

### 1.4 `OpenSourceRoutingProvider` (Optional Self-Hosted / Configured Open-Source Routing)
- Supports self-hosted or configured OSRM-compatible endpoints via `OSRM_BASE_URL` or `OPEN_ROUTING_BASE_URL`.
- Returns `provenance: 'verified_provider_route'` with real GeoJSON road geometry (`geometryCoordinates`), road distance, duration, and turn steps for `driving`, `walking`, and `bicycling`.
- Explicitly rejects `transit` mode (`UNSUPPORTED_TRAVEL_MODE`) rather than fabricating transit schedules, falling back cleanly to an honest geodesic estimate + external Google Maps transit handoff link.

### 1.5 `OpenStreetMapProvider` & Serialized Nominatim Throttling
- **Serialized FIFO Rate-Limit Queue (`SerializedRateLimitQueue`):**
  - Enforces a strict minimum interval (`>= 1100 ms` by default) between outbound Nominatim HTTP requests instead of dropping concurrent requests.
  - Preserves FIFO ordering, deduplicates identical in-flight queries so concurrent callers share a single upstream promise, honors `AbortSignal` cancellation for both queued and active requests without breaking the queue chain, and enforces a bounded queue size (`maxQueueSize`).
  - Checks `nominatimQueryCache` (10-minute TTL LRU cache) **before** entering the rate-limit queue so cache hits consume zero rate-limit capacity.
- **Nominatim Usage Policy & User-Agent Compliance:**
  - The placeholder `contact@ultron-ai.local` User-Agent has been completely removed.
  - Live public Nominatim calls require an explicit, valid `NOMINATIM_USER_AGENT` environment variable (validated by `validateGeocodingUserAgent` to reject `.local`, `example.com`, `localhost`, or invalid strings) or a self-hosted `NOMINATIM_BASE_URL`.
- **Honest Place Metadata:**
  - OpenStreetMap place cards do **not** fabricate commercial star ratings, review counts, or real-time opening hours. `normalizeMapPayload` strips any unverified rating/openNow fields unless `source === 'google_maps'`.
  - Every map and place card rendered by `OpenStreetMapProvider` displays `© OpenStreetMap contributors`.

---

## 2. Privacy & Geolocation Permission Model

1. **Zero Silent Location Tracking:** ULTRON never calls `navigator.geolocation` on page load.
2. **Explicit User Initiation:** Geolocation is requested only when the user clicks **"Use My Location"** inside `InteractiveMapCard`.
3. **Graceful Denial & Manual Fallback:** If the user denies browser location permission or geolocation times out, `InteractiveMapCard` displays a calm status notice and focuses the manual city/address search bar.
