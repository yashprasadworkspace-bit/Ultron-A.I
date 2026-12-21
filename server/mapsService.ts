/**
 * ULTRON AI V1 — Provider-Independent Maps & Location Intelligence Service
 *
 * Architecture & Hardening Guarantees:
 * 1. Provider Independence: Decouples location intelligence via `PlacesProvider` and
 *    `RoutingProvider` interfaces (`GoogleMapsProvider`, `OpenSourceRoutingProvider`,
 *    and `OpenStreetMapProvider`).
 * 2. Server-Only Google Maps Key Boundary: `GoogleMapsProvider` reads ONLY server-side
 *    `process.env.GOOGLE_MAPS_API_KEY` (never falling back to browser-exposed `VITE_*` vars)
 *    and never leaks key material in logs, error messages, or client payloads.
 * 3. Policy-Compliant Serialized Nominatim Queue (`SerializedRateLimitQueue`):
 *    - Enforces strict >= 1 req/sec spacing between outbound request starts (FIFO ordered).
 *    - Deduplicates identical concurrent in-flight queries so N identical callers share 1 request.
 *    - Supports `AbortSignal` cancellation while waiting in queue or during active fetch.
 *    - Bounds queue depth (`maxQueueSize`) to prevent unbounded memory growth under burst load.
 *    - Uses an injectable clock/scheduler (`nowFn`, `sleepFn`) for fast deterministic unit tests.
 *    - Requires explicit valid `NOMINATIM_USER_AGENT` / `GEOCODING_USER_AGENT` (rejecting
 *      placeholder `.local` / `example.com` values) and explicit `NOMINATIM_BASE_URL` or
 *      `ALLOW_PUBLIC_NOMINATIM=true` before contacting public Nominatim servers.
 * 4. Honest Routing Provenance:
 *    - `verified_provider_route`: Real road network geometry, distance, and duration returned by
 *      Google Routes API or a configured open-source routing service (`OSRM_BASE_URL` /
 *      `OPEN_ROUTING_BASE_URL`).
 *    - `estimated_geodesic`: Mathematical Haversine straight-line distance between coordinates
 *      when no routing engine is configured. Never fabricates road multipliers, highway names,
 *      or fake turn-by-turn steps.
 *    - `external_navigation_handoff`: Direct Google Maps directions URL (`utm_source` attributed).
 */

export type MapsProviderKind = 'google_maps' | 'open_source_routing' | 'openstreetmap';
export type TravelMode = 'driving' | 'walking' | 'transit' | 'bicycling';

export type RouteProvenance =
  | 'verified_provider_route'
  | 'estimated_geodesic'
  | 'external_navigation_handoff';

export interface GeoCoordinates {
  lat: number;
  lng: number;
}

export interface PlaceResultCard {
  id: string;
  markerNumber: number;
  name: string;
  category: string;
  address: string;
  coordinates: GeoCoordinates;
  summary?: string;
  distanceKm?: number;
  distanceText?: string;
  rating?: number;
  userRatingCount?: number;
  openNow?: boolean;
  openingHoursText?: string;
  phone?: string;
  website?: string;
  googleMapsUrl: string;
  directionsUrl: string;
  sourceProvider: MapsProviderKind;
  dataVerificationNote?: string;
}

export interface RouteStepSummary {
  instruction: string;
  distanceText: string;
  durationText: string;
}

export interface RouteSummaryResult {
  originName: string;
  originCoordinates: GeoCoordinates;
  destinationName: string;
  destinationCoordinates: GeoCoordinates;
  travelMode: TravelMode;
  provenance: RouteProvenance;
  travelModeSupported: boolean;
  distanceKm: number;
  distanceText: string;
  durationMinutes: number | null;
  durationText: string;
  routeSummary: string;
  isEstimatedGeodesic: boolean;
  geometryCoordinates?: GeoCoordinates[];
  steps: RouteStepSummary[];
  googleMapsDirectionsUrl: string;
  sourceProvider: MapsProviderKind;
  attribution: string;
  notice?: string;
}

export interface MapPayload {
  kind: 'places' | 'route' | 'places_and_route';
  query: string;
  title: string;
  subtitle: string;
  center: GeoCoordinates;
  zoom: number;
  userLocation?: GeoCoordinates;
  requiresLocationPermission?: boolean;
  locationPermissionPrompt?: string;
  places: PlaceResultCard[];
  route?: RouteSummaryResult;
  provider: MapsProviderKind;
  attribution: string;
  googleMapsExploreUrl: string;
  limitationsNotice?: string;
}

export interface PlacesSearchRequest {
  query: string;
  category?: string;
  nearCity?: string;
  userLocation?: GeoCoordinates;
  radiusKm?: number;
  limit?: number;
}

export interface RoutingRequest {
  origin: string | GeoCoordinates;
  destination: string | GeoCoordinates;
  travelMode?: TravelMode;
}

export interface PlacesProvider {
  readonly kind: MapsProviderKind;
  readonly attribution: string;
  isConfigured(): boolean;
  searchPlaces(req: PlacesSearchRequest, signal?: AbortSignal): Promise<PlaceResultCard[]>;
  geocodeLocation(
    query: string,
    signal?: AbortSignal,
  ): Promise<{
    name: string;
    address: string;
    coordinates: GeoCoordinates;
  } | null>;
}

export interface RoutingProvider {
  readonly kind: MapsProviderKind;
  readonly attribution: string;
  isConfigured(): boolean;
  computeRoute(req: RoutingRequest, signal?: AbortSignal): Promise<RouteSummaryResult>;
}

export interface NominatimConfigStatus {
  configured: boolean;
  baseUrl: string;
  isPublicNominatim: boolean;
  userAgentValid: boolean;
  statusReason: string;
}

export interface MapProviderConfig {
  activeProvider: MapsProviderKind;
  googleMapsConfigured: boolean;
  openSourceRoutingConfigured: boolean;
  nominatimStatus: NominatimConfigStatus;
  fallbackProvider: MapsProviderKind;
  attribution: string;
  tileUrlTemplate: string;
  tileAttributionHtml: string;
  supportsLiveTrafficRouting: boolean;
  supportsVerifiedRoadGeometry: boolean;
  supportsVerifiedRatings: boolean;
}

const GMP_ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';
const OSM_ATTRIBUTION_TEXT = '© OpenStreetMap contributors';
const OSM_TILE_URL_TEMPLATE = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const PUBLIC_NOMINATIM_DEFAULT_URL = 'https://nominatim.openstreetmap.org';

export function isValidCoordinates(coords: unknown): coords is GeoCoordinates {
  if (!coords || typeof coords !== 'object') return false;
  const c = coords as Record<string, unknown>;
  return (
    typeof c.lat === 'number' &&
    typeof c.lng === 'number' &&
    Number.isFinite(c.lat) &&
    Number.isFinite(c.lng) &&
    c.lat >= -90 &&
    c.lat <= 90 &&
    c.lng >= -180 &&
    c.lng <= 180
  );
}

/**
 * Calculates great-circle (geodesic) distance between two WGS84 coordinates in kilometers.
 */
export function computeHaversineDistanceKm(a: GeoCoordinates, b: GeoCoordinates): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371; // Earth mean radius in km
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Number((R * c).toFixed(2));
}

export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '';
  if (km < 1) {
    return `${Math.max(50, Math.round(km * 1000))} m`;
  }
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export function formatDurationMinutes(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

/**
 * Decodes a Google / OSRM precision-5 encoded polyline into WGS84 coordinates.
 */
export function decodeEncodedPolyline(encoded: string): GeoCoordinates[] {
  if (!encoded || typeof encoded !== 'string') return [];
  const coordinates: GeoCoordinates[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      if (index >= encoded.length) return coordinates;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const deltaLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += deltaLat;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return coordinates;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const deltaLng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += deltaLng;

    const point: GeoCoordinates = {
      lat: Number((lat / 1e5).toFixed(5)),
      lng: Number((lng / 1e5).toFixed(5)),
    };
    if (isValidCoordinates(point)) {
      coordinates.push(point);
    }
  }
  return coordinates;
}

export function buildGoogleMapsSearchUrl(query: string, coords?: GeoCoordinates): string {
  const url = new URL('https://www.google.com/maps/search/');
  url.searchParams.set('api', '1');
  if (coords && isValidCoordinates(coords)) {
    url.searchParams.set('query', `${query} (${coords.lat.toFixed(5)},${coords.lng.toFixed(5)})`);
  } else {
    url.searchParams.set('query', query.trim() || 'Map');
  }
  url.searchParams.set('utm_source', GMP_ATTRIBUTION_ID);
  return url.toString();
}

export function buildGoogleMapsDirectionsUrl(params: {
  origin?: string | GeoCoordinates;
  destination: string | GeoCoordinates;
  travelMode?: TravelMode;
}): string {
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  if (params.origin) {
    const o =
      typeof params.origin === 'string'
        ? params.origin
        : `${params.origin.lat.toFixed(5)},${params.origin.lng.toFixed(5)}`;
    url.searchParams.set('origin', o);
  }
  const d =
    typeof params.destination === 'string'
      ? params.destination
      : `${params.destination.lat.toFixed(5)},${params.destination.lng.toFixed(5)}`;
  url.searchParams.set('destination', d);
  if (params.travelMode) {
    url.searchParams.set('travelmode', params.travelMode);
  }
  url.searchParams.set('utm_source', GMP_ATTRIBUTION_ID);
  return url.toString();
}

// ============================================================================
// PHASE B: NOMINATIM PROVIDER COMPLIANCE & SERIALIZED REQUEST QUEUE
// ============================================================================

const FORBIDDEN_PLACEHOLDER_PATTERNS = [
  /\.local\b/i,
  /\bexample\.com\b/i,
  /\bexample\.org\b/i,
  /\byour[-_]?email\b/i,
  /\bplaceholder\b/i,
  /\bchangeme\b/i,
  /^mozilla\/5\.0/i,
  /^curl\//i,
  /^node-fetch/i,
  /^undici/i,
];

/**
 * Validates that a configured Nominatim / Geocoding User-Agent identifies the application
 * and includes real operator contact information (email or URL), rejecting fake `.local`
 * or `example.com` placeholders and generic browser/HTTP library strings.
 */
export function validateGeocodingUserAgent(rawUserAgent: string | undefined): {
  valid: boolean;
  userAgent: string;
  reason: string;
} {
  const trimmed = (rawUserAgent || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      userAgent: '',
      reason:
        'Missing NOMINATIM_USER_AGENT (or GEOCODING_USER_AGENT). Public Nominatim policy requires an application User-Agent with valid operator contact information.',
    };
  }
  if (trimmed.length < 14 || trimmed.length > 240) {
    return {
      valid: false,
      userAgent: '',
      reason: 'User-Agent must be between 14 and 240 characters.',
    };
  }
  for (const pattern of FORBIDDEN_PLACEHOLDER_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        valid: false,
        userAgent: '',
        reason: `User-Agent rejected because it contains a placeholder or generic identifier matching ${pattern}.`,
      };
    }
  }
  const hasContactOrUrl =
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(trimmed) ||
    /https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed);
  if (!hasContactOrUrl) {
    return {
      valid: false,
      userAgent: '',
      reason:
        'User-Agent must include a valid operator contact email or public project URL per Nominatim Usage Policy.',
    };
  }
  return {
    valid: true,
    userAgent: trimmed,
    reason: 'Compliant application User-Agent configured.',
  };
}

export function getNominatimConfigStatus(env: Record<string, string | undefined> = process.env): NominatimConfigStatus {
  const rawBaseUrl = (env.NOMINATIM_BASE_URL || '').trim() || PUBLIC_NOMINATIM_DEFAULT_URL;
  const isPublicNominatim = /nominatim\.openstreetmap\.org/i.test(rawBaseUrl);
  const rawUa = env.NOMINATIM_USER_AGENT || env.GEOCODING_USER_AGENT;
  const uaValidation = validateGeocodingUserAgent(rawUa);
  const publicOptIn = env.ALLOW_PUBLIC_NOMINATIM === 'true' || env.ALLOW_PUBLIC_NOMINATIM === '1';

  if (!uaValidation.valid) {
    return {
      configured: false,
      baseUrl: rawBaseUrl,
      isPublicNominatim,
      userAgentValid: false,
      statusReason: uaValidation.reason,
    };
  }

  if (isPublicNominatim && !publicOptIn) {
    return {
      configured: false,
      baseUrl: rawBaseUrl,
      isPublicNominatim: true,
      userAgentValid: true,
      statusReason:
        'Public OSM Nominatim requires explicit opt-in (ALLOW_PUBLIC_NOMINATIM=true) or a self-hosted NOMINATIM_BASE_URL.',
    };
  }

  return {
    configured: true,
    baseUrl: rawBaseUrl.replace(/\/+$/, ''),
    isPublicNominatim,
    userAgentValid: true,
    statusReason: isPublicNominatim
      ? 'Configured for public OSM Nominatim with compliant User-Agent and rate-limited serialized queue.'
      : `Configured for custom Nominatim endpoint (${rawBaseUrl}) with serialized queue.`,
  };
}

export interface SerializedQueueOptions {
  minIntervalMs?: number;
  maxQueueSize?: number;
  nowFn?: () => number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SerializedQueueStats {
  pendingCount: number;
  inFlightKeys: number;
  totalExecuted: number;
  totalDeduplicated: number;
  totalAbortedInQueue: number;
  totalRejectedOverflow: number;
  lastRequestStartAt: number;
}

interface QueuedTask<T> {
  dedupKey: string;
  execute: (signal: AbortSignal) => Promise<T>;
  subscribers: Array<{
    resolve: (val: T) => void;
    reject: (err: unknown) => void;
    signal?: AbortSignal;
    aborted: boolean;
    cleanupAbort?: () => void;
  }>;
  taskController: AbortController;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Request aborted while waiting for rate-limit slot.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Request aborted while waiting for rate-limit slot.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Serialized FIFO rate-limiting request queue with:
 * - Strict minimum interval (`minIntervalMs`) between request starts.
 * - In-flight deduplication by `dedupKey` (concurrent callers for the same query share one outbound request).
 * - `AbortSignal` support for both queued and active requests (if one subscriber aborts, others still receive the result; if all subscribers abort, the queued item is removed without consuming rate capacity or the active fetch is aborted).
 * - Clean recovery after provider errors or timeouts.
 * - Bounded queue size (`maxQueueSize`) to prevent memory exhaustion under heavy concurrency.
 */
export class SerializedRateLimitQueue {
  private readonly minIntervalMs: number;
  private readonly maxQueueSize: number;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  private readonly queue: Array<QueuedTask<unknown>> = [];
  private readonly inFlightByKey = new Map<string, QueuedTask<unknown>>();
  private processing = false;
  private lastRequestStartAt = 0;

  private totalExecuted = 0;
  private totalDeduplicated = 0;
  private totalAbortedInQueue = 0;
  private totalRejectedOverflow = 0;

  constructor(options: SerializedQueueOptions = {}) {
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 1100);
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? 50);
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  getStats(): SerializedQueueStats {
    return {
      pendingCount: this.queue.length,
      inFlightKeys: this.inFlightByKey.size,
      totalExecuted: this.totalExecuted,
      totalDeduplicated: this.totalDeduplicated,
      totalAbortedInQueue: this.totalAbortedInQueue,
      totalRejectedOverflow: this.totalRejectedOverflow,
      lastRequestStartAt: this.lastRequestStartAt,
    };
  }

  resetForTesting(): void {
    this.queue.length = 0;
    this.inFlightByKey.clear();
    this.processing = false;
    this.lastRequestStartAt = 0;
    this.totalExecuted = 0;
    this.totalDeduplicated = 0;
    this.totalAbortedInQueue = 0;
    this.totalRejectedOverflow = 0;
  }

  enqueue<T>(
    dedupKey: string,
    execute: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new Error('Request aborted before entering queue.'));
    }

    const normalizedKey = dedupKey.trim().toLowerCase();
    const existingTask = normalizedKey ? (this.inFlightByKey.get(normalizedKey) as QueuedTask<T> | undefined) : undefined;

    if (existingTask) {
      this.totalDeduplicated += 1;
      return this.attachSubscriber(existingTask, signal);
    }

    if (this.queue.length >= this.maxQueueSize) {
      this.totalRejectedOverflow += 1;
      return Promise.reject(
        new Error(`Geocoding rate-limit queue capacity (${this.maxQueueSize}) exceeded.`),
      );
    }

    const newTask: QueuedTask<T> = {
      dedupKey: normalizedKey,
      execute,
      subscribers: [],
      taskController: new AbortController(),
    };

    if (normalizedKey) {
      this.inFlightByKey.set(normalizedKey, newTask as QueuedTask<unknown>);
    }

    this.queue.push(newTask as QueuedTask<unknown>);
    const promise = this.attachSubscriber(newTask, signal);
    void this.pump();
    return promise;
  }

  private attachSubscriber<T>(task: QueuedTask<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const sub: QueuedTask<T>['subscribers'][number] = {
        resolve,
        reject,
        signal,
        aborted: false,
      };

      if (signal) {
        const onAbort = () => {
          if (sub.aborted) return;
          sub.aborted = true;
          sub.reject(new Error('Geocoding request aborted by caller.'));

          const hasActiveSubscriber = task.subscribers.some((s) => !s.aborted);
          if (!hasActiveSubscriber) {
            const queueIdx = this.queue.indexOf(task as QueuedTask<unknown>);
            if (queueIdx !== -1) {
              this.queue.splice(queueIdx, 1);
              this.totalAbortedInQueue += 1;
              if (task.dedupKey) {
                this.inFlightByKey.delete(task.dedupKey);
              }
            }
            task.taskController.abort();
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        sub.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      task.subscribers.push(sub);
    });
  }

  private async pump(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const nextTask = this.queue[0]!;
        const activeSubscribers = nextTask.subscribers.filter((s) => !s.aborted);
        if (activeSubscribers.length === 0) {
          this.queue.shift();
          if (nextTask.dedupKey) {
            this.inFlightByKey.delete(nextTask.dedupKey);
          }
          continue;
        }

        if (this.lastRequestStartAt > 0 && this.minIntervalMs > 0) {
          const elapsed = this.nowFn() - this.lastRequestStartAt;
          const waitMs = this.minIntervalMs - elapsed;
          if (waitMs > 0) {
            try {
              await this.sleepFn(waitMs, nextTask.taskController.signal);
            } catch {
              // Task was aborted by all subscribers while sleeping for its rate-limit slot
              const idx = this.queue.indexOf(nextTask);
              if (idx !== -1) {
                this.queue.splice(idx, 1);
              }
              if (nextTask.dedupKey) {
                this.inFlightByKey.delete(nextTask.dedupKey);
              }
              continue;
            }
          }
        }

        // Re-check that the task is still at head and not aborted during sleep
        if (this.queue[0] !== nextTask) {
          continue;
        }
        this.queue.shift();

        if (!nextTask.subscribers.some((s) => !s.aborted)) {
          if (nextTask.dedupKey) {
            this.inFlightByKey.delete(nextTask.dedupKey);
          }
          continue;
        }

        this.lastRequestStartAt = this.nowFn();
        this.totalExecuted += 1;

        try {
          const result = await nextTask.execute(nextTask.taskController.signal);
          for (const sub of nextTask.subscribers) {
            sub.cleanupAbort?.();
            if (!sub.aborted) {
              sub.resolve(result);
            }
          }
        } catch (err) {
          for (const sub of nextTask.subscribers) {
            sub.cleanupAbort?.();
            if (!sub.aborted) {
              sub.reject(err);
            }
          }
        } finally {
          if (nextTask.dedupKey) {
            this.inFlightByKey.delete(nextTask.dedupKey);
          }
        }
      }
    } finally {
      this.processing = false;
      if (this.queue.length > 0) {
        void this.pump();
      }
    }
  }
}

const defaultNominatimQueue = new SerializedRateLimitQueue({
  minIntervalMs: 1100,
  maxQueueSize: 50,
});

export function getDefaultNominatimQueue(): SerializedRateLimitQueue {
  return defaultNominatimQueue;
}

// --- Verified Curated Open Geodata Atlas (Zero-Key & Offline/Hermetic Fallback) ---
// NOTE: OpenStreetMap and our curated open atlas provide verified coordinates, addresses,
// and categories ONLY. They never populate synthetic ratings, review counts, or live openNow flags.

interface CuratedAtlasPlace {
  id: string;
  name: string;
  city: string;
  cityAliases: string[];
  category: string;
  tags: string[];
  address: string;
  coordinates: GeoCoordinates;
  summary: string;
  website?: string;
}

const VERIFIED_CITY_CENTERS: Record<
  string,
  { name: string; country: string; coordinates: GeoCoordinates; defaultZoom: number }
> = {
  delhi: {
    name: 'New Delhi, India',
    country: 'India',
    coordinates: { lat: 28.6139, lng: 77.209 },
    defaultZoom: 12,
  },
  'new delhi': {
    name: 'New Delhi, India',
    country: 'India',
    coordinates: { lat: 28.6139, lng: 77.209 },
    defaultZoom: 12,
  },
  'connaught place': {
    name: 'Connaught Place, New Delhi',
    country: 'India',
    coordinates: { lat: 28.6315, lng: 77.2167 },
    defaultZoom: 14,
  },
  noida: {
    name: 'Noida, Uttar Pradesh, India',
    country: 'India',
    coordinates: { lat: 28.5355, lng: 77.391 },
    defaultZoom: 12,
  },
  gurgaon: {
    name: 'Gurugram (Gurgaon), Haryana, India',
    country: 'India',
    coordinates: { lat: 28.4595, lng: 77.0266 },
    defaultZoom: 12,
  },
  gurugram: {
    name: 'Gurugram (Gurgaon), Haryana, India',
    country: 'India',
    coordinates: { lat: 28.4595, lng: 77.0266 },
    defaultZoom: 12,
  },
  indiranagar: {
    name: 'Indiranagar, Bengaluru, India',
    country: 'India',
    coordinates: { lat: 12.9784, lng: 77.6408 },
    defaultZoom: 14,
  },
  agra: {
    name: 'Agra, Uttar Pradesh, India',
    country: 'India',
    coordinates: { lat: 27.1767, lng: 78.0081 },
    defaultZoom: 13,
  },
  jaipur: {
    name: 'Jaipur, Rajasthan, India',
    country: 'India',
    coordinates: { lat: 26.9124, lng: 75.7873 },
    defaultZoom: 12,
  },
  mumbai: {
    name: 'Mumbai, Maharashtra, India',
    country: 'India',
    coordinates: { lat: 19.076, lng: 72.8777 },
    defaultZoom: 12,
  },
  bengaluru: {
    name: 'Bengaluru, Karnataka, India',
    country: 'India',
    coordinates: { lat: 12.9716, lng: 77.5946 },
    defaultZoom: 12,
  },
  bangalore: {
    name: 'Bengaluru, Karnataka, India',
    country: 'India',
    coordinates: { lat: 12.9716, lng: 77.5946 },
    defaultZoom: 12,
  },
  paris: {
    name: 'Paris, France',
    country: 'France',
    coordinates: { lat: 48.8566, lng: 2.3522 },
    defaultZoom: 13,
  },
  tokyo: {
    name: 'Tokyo, Japan',
    country: 'Japan',
    coordinates: { lat: 35.6762, lng: 139.6503 },
    defaultZoom: 12,
  },
  london: {
    name: 'London, United Kingdom',
    country: 'United Kingdom',
    coordinates: { lat: 51.5072, lng: -0.1276 },
    defaultZoom: 12,
  },
  'new york': {
    name: 'New York City, NY, USA',
    country: 'USA',
    coordinates: { lat: 40.7128, lng: -74.006 },
    defaultZoom: 12,
  },
  nyc: {
    name: 'New York City, NY, USA',
    country: 'USA',
    coordinates: { lat: 40.7128, lng: -74.006 },
    defaultZoom: 12,
  },
  'san francisco': {
    name: 'San Francisco, CA, USA',
    country: 'USA',
    coordinates: { lat: 37.7749, lng: -122.4194 },
    defaultZoom: 13,
  },
  singapore: {
    name: 'Singapore',
    country: 'Singapore',
    coordinates: { lat: 1.3521, lng: 103.8198 },
    defaultZoom: 12,
  },
  dubai: {
    name: 'Dubai, UAE',
    country: 'UAE',
    coordinates: { lat: 25.2048, lng: 55.2708 },
    defaultZoom: 12,
  },
  sydney: {
    name: 'Sydney, Australia',
    country: 'Australia',
    coordinates: { lat: -33.8688, lng: 151.2093 },
    defaultZoom: 12,
  },
};

const VERIFIED_GLOBAL_PLACES_ATLAS: CuratedAtlasPlace[] = [
  // Delhi Hospitals
  {
    id: 'osm-delhi-aiims',
    name: 'All India Institute of Medical Sciences (AIIMS)',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi', 'ncr'],
    category: 'Hospital & Medical Institute',
    tags: ['hospital', 'hospitals', 'medical', 'emergency', 'clinic', 'doctor', 'healthcare', 'aiims'],
    address: 'Sri Aurobindo Marg, Ansari Nagar, New Delhi, Delhi 110029, India',
    coordinates: { lat: 28.5672, lng: 77.21 },
    summary: 'Premier public medical research university and tertiary referral hospital in New Delhi.',
    website: 'https://www.aiims.edu',
  },
  {
    id: 'osm-delhi-apollo',
    name: 'Indraprastha Apollo Hospital',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi', 'ncr'],
    category: 'Multi-Specialty Hospital',
    tags: ['hospital', 'hospitals', 'medical', 'emergency', 'healthcare', 'apollo', 'cardiology'],
    address: 'Sarita Vihar, Delhi Mathura Road, New Delhi, Delhi 110076, India',
    coordinates: { lat: 28.5407, lng: 77.2833 },
    summary: 'JCI-accredited multi-specialty tertiary care hospital in South Delhi.',
  },
  {
    id: 'osm-delhi-gangaram',
    name: 'Sir Ganga Ram Hospital',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi', 'connaught place'],
    category: 'Multi-Specialty Hospital',
    tags: ['hospital', 'hospitals', 'medical', 'emergency', 'healthcare', 'ganga ram'],
    address: 'Sir Ganga Ram Hospital Marg, Old Rajinder Nagar, New Delhi, Delhi 110060, India',
    coordinates: { lat: 28.6387, lng: 77.1892 },
    summary: 'Leading multi-specialty care and clinical research hospital in Central Delhi.',
  },
  {
    id: 'osm-delhi-max-saket',
    name: 'Max Super Speciality Hospital, Saket',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi', 'saket'],
    category: 'Super-Specialty Hospital',
    tags: ['hospital', 'hospitals', 'medical', 'emergency', 'healthcare', 'max'],
    address: '1, 2, Press Enclave Marg, Saket Institutional Area, Saket, New Delhi, Delhi 110017, India',
    coordinates: { lat: 28.5276, lng: 77.2116 },
    summary: 'Major super-specialty tertiary hospital facility located in Saket, South Delhi.',
  },
  {
    id: 'osm-delhi-fortis-okhla',
    name: 'Fortis Escorts Heart Institute',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi', 'okhla'],
    category: 'Cardiac & Multi-Specialty Hospital',
    tags: ['hospital', 'hospitals', 'medical', 'cardiac', 'heart', 'healthcare', 'fortis'],
    address: 'Okhla Road, Sukhdev Vihar Metro Station, New Delhi, Delhi 110025, India',
    coordinates: { lat: 28.5603, lng: 77.2738 },
    summary: 'Renowned cardiac care and surgical center in New Delhi.',
  },

  // Connaught Place / Delhi Restaurants & Cafes
  {
    id: 'osm-cp-united-coffee',
    name: 'United Coffee House',
    city: 'Connaught Place',
    cityAliases: ['connaught place', 'delhi', 'new delhi', 'cp'],
    category: 'Heritage Restaurant & Cafe',
    tags: ['restaurant', 'restaurants', 'food', 'dining', 'cafe', 'coffee', 'lunch', 'dinner'],
    address: 'E-15, Inner Circle, Connaught Place, New Delhi, Delhi 110001, India',
    coordinates: { lat: 28.6328, lng: 77.2197 },
    summary: 'Iconic 1942 heritage dining room in Connaught Place Inner Circle.',
  },
  {
    id: 'osm-cp-saravana-bhavan',
    name: 'Saravana Bhavan (Janpath, Connaught Place)',
    city: 'Connaught Place',
    cityAliases: ['connaught place', 'delhi', 'new delhi', 'cp', 'janpath'],
    category: 'South Indian Vegetarian Restaurant',
    tags: ['restaurant', 'restaurants', 'food', 'dining', 'vegetarian', 'breakfast', 'lunch', 'dinner'],
    address: '46, Janpath Road, Connaught Place, New Delhi, Delhi 110001, India',
    coordinates: { lat: 28.6289, lng: 77.2192 },
    summary: 'Popular destination near Connaught Place for authentic South Indian dosas and filter coffee.',
  },
  {
    id: 'osm-cp-wenger',
    name: "Wenger's Bakery & Confectionery",
    city: 'Connaught Place',
    cityAliases: ['connaught place', 'delhi', 'new delhi', 'cp'],
    category: 'Heritage Bakery & Cafe',
    tags: ['restaurant', 'restaurants', 'bakery', 'cafe', 'food', 'coffee', 'snacks'],
    address: 'A-16, Inner Circle, Connaught Place, New Delhi, Delhi 110001, India',
    coordinates: { lat: 28.6335, lng: 77.2182 },
    summary: 'Historic Connaught Place bakery serving pastries, savories, and coffee since 1926.',
  },
  {
    id: 'osm-cp-kwality',
    name: 'Kwality Restaurant',
    city: 'Connaught Place',
    cityAliases: ['connaught place', 'delhi', 'new delhi', 'cp'],
    category: 'North Indian & Continental Restaurant',
    tags: ['restaurant', 'restaurants', 'food', 'dining', 'indian', 'dinner', 'lunch'],
    address: '7, Regal Building, Sansad Marg, Connaught Place, New Delhi, Delhi 110001, India',
    coordinates: { lat: 28.6298, lng: 77.2155 },
    summary: 'Classic North Indian and Continental restaurant located in the Regal Building at Connaught Place.',
  },

  // Delhi Landmarks & Attractions
  {
    id: 'osm-delhi-indiagate',
    name: 'India Gate',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi'],
    category: 'National Monument & Landmark',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'monument', 'park'],
    address: 'Kartavya Path, India Gate, New Delhi, Delhi 110001, India',
    coordinates: { lat: 28.6129, lng: 77.2295 },
    summary: '42-meter triumphal arch war memorial at the eastern end of Kartavya Path.',
  },
  {
    id: 'osm-delhi-qutub',
    name: 'Qutub Minar UNESCO World Heritage Site',
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi'],
    category: 'UNESCO World Heritage Monument',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'unesco', 'history'],
    address: 'Seth Sarai, Mehrauli, New Delhi, Delhi 110030, India',
    coordinates: { lat: 28.5245, lng: 77.1855 },
    summary: '73-meter tapering red-sandstone victory tower and historic complex in Mehrauli.',
  },
  {
    id: 'osm-delhi-humayun',
    name: "Humayun's Tomb",
    city: 'Delhi',
    cityAliases: ['delhi', 'new delhi'],
    category: 'UNESCO World Heritage Monument',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'unesco', 'garden'],
    address: 'Mathura Road, Nizamuddin East, New Delhi, Delhi 110013, India',
    coordinates: { lat: 28.5933, lng: 77.2507 },
    summary: '16th-century Mughal garden tomb that inspired the architectural design of the Taj Mahal.',
  },

  // Jaipur Attractions
  {
    id: 'osm-jaipur-amer',
    name: 'Amer Fort (Amber Palace)',
    city: 'Jaipur',
    cityAliases: ['jaipur', 'rajasthan'],
    category: 'Hilltop Fort & UNESCO Heritage Site',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'fort', 'palace', 'landmark', 'popular'],
    address: 'Devisinghpura, Amer, Jaipur, Rajasthan 302001, India',
    coordinates: { lat: 26.9855, lng: 75.8513 },
    summary: 'Majestic sandstone and marble hilltop fortress overlooking Maota Lake.',
  },
  {
    id: 'osm-jaipur-hawamahal',
    name: 'Hawa Mahal (Palace of Winds)',
    city: 'Jaipur',
    cityAliases: ['jaipur', 'rajasthan'],
    category: 'Historic Royal Palace',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'palace', 'landmark', 'popular'],
    address: 'Hawa Mahal Rd, Badi Choupad, J.D.A. Market, Pink City, Jaipur, Rajasthan 302002, India',
    coordinates: { lat: 26.9239, lng: 75.8267 },
    summary: 'Iconic five-story pink sandstone facade featuring 953 intricate jharokha lattice windows.',
  },
  {
    id: 'osm-jaipur-citypalace',
    name: 'City Palace, Jaipur',
    city: 'Jaipur',
    cityAliases: ['jaipur', 'rajasthan'],
    category: 'Royal Residence & Museum Complex',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'palace', 'museum', 'popular'],
    address: 'Tulsi Marg, Gangori Bazaar, J.D.A. Market, Pink City, Jaipur, Rajasthan 302002, India',
    coordinates: { lat: 26.9258, lng: 75.8237 },
    summary: 'Historic royal complex housing courtyards, gardens, Chandra Mahal, and Mubarak Mahal.',
  },
  {
    id: 'osm-jaipur-jantarmantar',
    name: 'Jantar Mantar Astronomical Observatory',
    city: 'Jaipur',
    cityAliases: ['jaipur', 'rajasthan'],
    category: 'UNESCO World Heritage Observatory',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'unesco', 'science', 'popular'],
    address: 'Gangori Bazaar, J.D.A. Market, Pink City, Jaipur, Rajasthan 302002, India',
    coordinates: { lat: 26.9248, lng: 75.8246 },
    summary: '18th-century astronomical observation site featuring the world’s largest stone sundial.',
  },

  // Agra Attractions
  {
    id: 'osm-agra-tajmahal',
    name: 'Taj Mahal',
    city: 'Agra',
    cityAliases: ['agra', 'uttar pradesh'],
    category: 'UNESCO World Heritage Monument',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'unesco', 'trip', 'popular'],
    address: 'Dharmapuri, Forest Colony, Tajganj, Agra, Uttar Pradesh 282001, India',
    coordinates: { lat: 27.1751, lng: 78.0421 },
    summary: 'World-renowned ivory-white marble mausoleum on the south bank of the Yamuna river.',
  },
  {
    id: 'osm-agra-fort',
    name: 'Agra Fort',
    city: 'Agra',
    cityAliases: ['agra', 'uttar pradesh'],
    category: 'UNESCO World Heritage Fortress',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'fort', 'unesco', 'trip', 'popular'],
    address: 'Agra Fort, Rakabganj, Agra, Uttar Pradesh 282003, India',
    coordinates: { lat: 27.1795, lng: 78.0211 },
    summary: 'Historical 16th-century red sandstone Mughal fortress and royal residence in Agra.',
  },
  {
    id: 'osm-agra-mehtab',
    name: 'Mehtab Bagh (Moonlight Garden)',
    city: 'Agra',
    cityAliases: ['agra', 'uttar pradesh'],
    category: 'Heritage Riverside Garden',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'garden', 'viewpoint', 'trip'],
    address: 'Nagla Devjit, Agra, Uttar Pradesh 282006, India',
    coordinates: { lat: 27.18, lng: 78.0421 },
    summary: 'Charbagh garden complex directly across the Yamuna River offering sunset views of the Taj Mahal.',
  },

  // Paris Attractions
  {
    id: 'osm-paris-eiffel',
    name: 'Eiffel Tower (Tour Eiffel)',
    city: 'Paris',
    cityAliases: ['paris', 'france'],
    category: 'Monument & Observation Landmark',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'popular', 'eiffel'],
    address: 'Champ de Mars, 5 Av. Anatole France, 75007 Paris, France',
    coordinates: { lat: 48.8584, lng: 2.2945 },
    summary: 'Iconic 330-meter wrought-iron lattice tower on the Champ de Mars in Paris.',
    website: 'https://www.toureiffel.paris',
  },
  {
    id: 'osm-paris-louvre',
    name: 'Louvre Museum (Musée du Louvre)',
    city: 'Paris',
    cityAliases: ['paris', 'france'],
    category: 'Art Museum & Historic Palace',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'museum', 'art', 'popular', 'louvre'],
    address: 'Rue de Rivoli, 75001 Paris, France',
    coordinates: { lat: 48.8606, lng: 2.3376 },
    summary: 'World’s largest art museum and historic monument on the Right Bank of the Seine.',
    website: 'https://www.louvre.fr',
  },
  {
    id: 'osm-paris-orsay',
    name: "Musée d'Orsay",
    city: 'Paris',
    cityAliases: ['paris', 'france'],
    category: 'Impressionist & Post-Impressionist Museum',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'museum', 'art', 'popular'],
    address: "Esplanade Valéry Giscard d'Estaing, 75007 Paris, France",
    coordinates: { lat: 48.86, lng: 2.3266 },
    summary: 'Renowned museum housed in the former Gare d’Orsay Beaux-Arts railway station.',
  },
  {
    id: 'osm-paris-sacrecoeur',
    name: 'Basilique du Sacré-Cœur de Montmartre',
    city: 'Paris',
    cityAliases: ['paris', 'france'],
    category: 'Historic Basilica & Panorama Viewpoint',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'montmartre', 'popular'],
    address: '35 Rue du Chevalier de la Barre, 75018 Paris, France',
    coordinates: { lat: 48.8867, lng: 2.3431 },
    summary: 'White-domed basilica crowning the summit of Montmartre hill with sweeping views over Paris.',
  },

  // Tokyo Attractions
  {
    id: 'osm-tokyo-sensoji',
    name: 'Sensō-ji Temple (Asakusa)',
    city: 'Tokyo',
    cityAliases: ['tokyo', 'japan', 'asakusa'],
    category: 'Historic Buddhist Temple',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'temple', 'landmark', 'popular'],
    address: '2-3-1 Asakusa, Taito City, Tokyo 111-0032, Japan',
    coordinates: { lat: 35.7148, lng: 139.7967 },
    summary: 'Tokyo’s oldest and most significant Buddhist temple, approached via the Kaminarimon Gate and Nakamise-dori.',
  },
  {
    id: 'osm-tokyo-skytree',
    name: 'Tokyo Skytree',
    city: 'Tokyo',
    cityAliases: ['tokyo', 'japan', 'sumida'],
    category: 'Observation & Broadcasting Tower',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'tower', 'landmark', 'popular'],
    address: '1-1-2 Oshiage, Sumida City, Tokyo 131-0045, Japan',
    coordinates: { lat: 35.7101, lng: 139.8107 },
    summary: '634-meter broadcasting and observation tower offering panoramic views across the Kanto plain.',
  },
  {
    id: 'osm-tokyo-meiji',
    name: 'Meiji Jingu Shrine',
    city: 'Tokyo',
    cityAliases: ['tokyo', 'japan', 'shibuya', 'harajuku'],
    category: 'Shinto Shrine & Forest Sanctuary',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'shrine', 'park', 'popular'],
    address: '1-1 Yoyogikamizonocho, Shibuya City, Tokyo 151-8557, Japan',
    coordinates: { lat: 35.6764, lng: 139.6993 },
    summary: 'Tranquil forested Shinto shrine in Shibuya adjacent to Yoyogi Park and Harajuku.',
  },
  {
    id: 'osm-tokyo-shibuya',
    name: 'Shibuya Scramble Crossing & Shibuya Sky',
    city: 'Tokyo',
    cityAliases: ['tokyo', 'japan', 'shibuya'],
    category: 'Urban Landmark & Rooftop Observatory',
    tags: ['attraction', 'attractions', 'visit', 'places', 'tourism', 'landmark', 'observatory', 'popular'],
    address: '2-24-12 Shibuya, Shibuya City, Tokyo 150-0002, Japan',
    coordinates: { lat: 35.6595, lng: 139.7004 },
    summary: 'World-famous pedestrian intersection and open-air 360-degree rooftop observation deck.',
  },
];

// --- Bounded LRU Cache for Places, Geocoding & Routes ---

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class BoundedTtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  constructor(
    private readonly maxEntries = 200,
    private readonly ttlMs = 15 * 60 * 1000,
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}

const placesSearchCache = new BoundedTtlCache<PlaceResultCard[]>(250, 15 * 60 * 1000);
const geocodeCache = new BoundedTtlCache<{
  name: string;
  address: string;
  coordinates: GeoCoordinates;
}>(250, 30 * 60 * 1000);
const nominatimQueryCache = new BoundedTtlCache<PlaceResultCard[]>(250, 15 * 60 * 1000);

export function clearMapsCachesForTesting(): void {
  placesSearchCache.clear();
  geocodeCache.clear();
  nominatimQueryCache.clear();
  defaultNominatimQueue.resetForTesting();
}

export function getMapsCacheStats(): {
  placesEntries: number;
  geocodeEntries: number;
  nominatimEntries: number;
} {
  return {
    placesEntries: placesSearchCache.size(),
    geocodeEntries: geocodeCache.size(),
    nominatimEntries: nominatimQueryCache.size(),
  };
}

/**
 * Deduplicates place cards by normalized name and proximate coordinates (<120m).
 */
export function deduplicateAndRankPlaces(
  places: PlaceResultCard[],
  referenceCoords?: GeoCoordinates,
  limit = 6,
): PlaceResultCard[] {
  const unique: PlaceResultCard[] = [];
  for (const candidate of places) {
    if (!candidate.name.trim() || !isValidCoordinates(candidate.coordinates)) continue;
    const normName = candidate.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const isDuplicate = unique.some((existing) => {
      const existingNorm = existing.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const distKm = computeHaversineDistanceKm(existing.coordinates, candidate.coordinates);
      return (existingNorm === normName && distKm < 2.5) || distKm < 0.08;
    });
    if (!isDuplicate) {
      const distanceKm =
        referenceCoords && isValidCoordinates(referenceCoords)
          ? computeHaversineDistanceKm(referenceCoords, candidate.coordinates)
          : candidate.distanceKm;
      unique.push({
        ...candidate,
        ...(typeof distanceKm === 'number'
          ? {
              distanceKm,
              distanceText: formatDistanceKm(distanceKm),
            }
          : {}),
      });
    }
  }

  if (referenceCoords && isValidCoordinates(referenceCoords)) {
    unique.sort((a, b) => (a.distanceKm ?? 99999) - (b.distanceKm ?? 99999));
  }

  return unique.slice(0, Math.max(1, Math.min(12, limit))).map((place, idx) => ({
    ...place,
    markerNumber: idx + 1,
  }));
}

// ============================================================================
// GOOGLE MAPS PLATFORM PROVIDER (STRICT SERVER-ONLY KEY BOUNDARY)
// ============================================================================

export class GoogleMapsProvider implements PlacesProvider, RoutingProvider {
  readonly kind: MapsProviderKind = 'google_maps';
  readonly attribution = 'Google Maps';

  constructor(
    private readonly fetchImpl: typeof fetch = (...args: Parameters<typeof fetch>) =>
      globalThis.fetch(...args),
  ) {}

  /**
   * Strictly reads server-side `process.env.GOOGLE_MAPS_API_KEY` only.
   * Never reads `VITE_GOOGLE_MAPS_API_KEY` as a server secret.
   */
  private getApiKey(): string {
    return (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  }

  isConfigured(): boolean {
    const key = this.getApiKey();
    return Boolean(key && key.length >= 16 && !key.includes('YOUR_'));
  }

  async searchPlaces(
    req: PlacesSearchRequest,
    signal?: AbortSignal,
  ): Promise<PlaceResultCard[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Server-side GOOGLE_MAPS_API_KEY is not configured.');
    }
    const textQuery = [req.query, req.category, req.nearCity]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (!textQuery) return [];

    const cacheKey = `gmp:${textQuery.toLowerCase()}:${req.userLocation ? `${req.userLocation.lat.toFixed(3)},${req.userLocation.lng.toFixed(3)}` : ''}`;
    const cached = placesSearchCache.get(cacheKey);
    if (cached) return cached;

    const body: Record<string, unknown> = {
      textQuery,
      maxResultCount: Math.min(10, req.limit ?? 6),
    };
    if (req.userLocation && isValidCoordinates(req.userLocation)) {
      body.locationBias = {
        circle: {
          center: {
            latitude: req.userLocation.lat,
            longitude: req.userLocation.lng,
          },
          radius: Math.min(50000, (req.radiusKm ?? 10) * 1000),
        },
      };
    }

    const res = await this.fetchImpl('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.formattedAddress,places.location,places.primaryTypeDisplayName,places.rating,places.userRatingCount,places.regularOpeningHours.openNow,places.websiteUri,places.nationalPhoneNumber,places.googleMapsUri',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      throw new Error(`Google Places API returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      places?: Array<{
        id?: string;
        displayName?: { text?: string };
        formattedAddress?: string;
        location?: { latitude?: number; longitude?: number };
        primaryTypeDisplayName?: { text?: string };
        rating?: number;
        userRatingCount?: number;
        regularOpeningHours?: { openNow?: boolean };
        websiteUri?: string;
        nationalPhoneNumber?: string;
        googleMapsUri?: string;
      }>;
    };

    const rawPlaces = Array.isArray(data.places) ? data.places : [];
    const cards: PlaceResultCard[] = [];

    for (let i = 0; i < rawPlaces.length; i++) {
      const p = rawPlaces[i]!;
      const name = p.displayName?.text?.trim() || '';
      const lat = p.location?.latitude;
      const lng = p.location?.longitude;
      if (!name || typeof lat !== 'number' || typeof lng !== 'number') continue;
      const coordinates: GeoCoordinates = { lat, lng };
      const address = p.formattedAddress?.trim() || name;
      cards.push({
        id: p.id || `gmp-${i + 1}`,
        markerNumber: i + 1,
        name,
        category: p.primaryTypeDisplayName?.text || req.category || 'Place',
        address,
        coordinates,
        ...(typeof p.rating === 'number' ? { rating: Number(p.rating.toFixed(1)) } : {}),
        ...(typeof p.userRatingCount === 'number'
          ? { userRatingCount: p.userRatingCount }
          : {}),
        ...(typeof p.regularOpeningHours?.openNow === 'boolean'
          ? { openNow: p.regularOpeningHours.openNow }
          : {}),
        ...(p.nationalPhoneNumber ? { phone: p.nationalPhoneNumber } : {}),
        ...(p.websiteUri ? { website: p.websiteUri } : {}),
        googleMapsUrl:
          p.googleMapsUri || buildGoogleMapsSearchUrl(`${name}, ${address}`, coordinates),
        directionsUrl: buildGoogleMapsDirectionsUrl({
          origin: req.userLocation,
          destination: coordinates,
        }),
        sourceProvider: 'google_maps',
      });
    }

    const ranked = deduplicateAndRankPlaces(cards, req.userLocation, req.limit ?? 6);
    placesSearchCache.set(cacheKey, ranked);
    return ranked;
  }

  async geocodeLocation(
    query: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; address: string; coordinates: GeoCoordinates } | null> {
    const results = await this.searchPlaces({ query, limit: 1 }, signal);
    if (results.length === 0) return null;
    return {
      name: results[0]!.name,
      address: results[0]!.address,
      coordinates: results[0]!.coordinates,
    };
  }

  async computeRoute(
    req: RoutingRequest,
    signal?: AbortSignal,
  ): Promise<RouteSummaryResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Server-side GOOGLE_MAPS_API_KEY is not configured.');
    }

    const osmHelper = new OpenStreetMapProvider();
    const resolveEndpoint = async (endpoint: string | GeoCoordinates) => {
      if (typeof endpoint !== 'string') {
        if (!isValidCoordinates(endpoint)) return null;
        return {
          name: `${endpoint.lat.toFixed(4)}, ${endpoint.lng.toFixed(4)}`,
          address: 'Coordinates',
          coordinates: endpoint,
        };
      }
      try {
        const gmpResolved = await this.geocodeLocation(endpoint, signal);
        if (gmpResolved) return gmpResolved;
      } catch {
        // Fall through to open atlas / geocoder resolution
      }
      return osmHelper.geocodeLocation(endpoint, signal);
    };

    const originResolved = await resolveEndpoint(req.origin);
    const destResolved = await resolveEndpoint(req.destination);

    if (!originResolved) {
      throw new Error(
        `Could not resolve origin location "${typeof req.origin === 'string' ? req.origin : 'coordinates'}".`,
      );
    }
    if (!destResolved) {
      throw new Error(
        `Could not resolve destination location "${typeof req.destination === 'string' ? req.destination : 'coordinates'}".`,
      );
    }

    const modeMap: Record<TravelMode, string> = {
      driving: 'DRIVE',
      walking: 'WALK',
      bicycling: 'BICYCLE',
      transit: 'TRANSIT',
    };
    const travelMode = req.travelMode ?? 'driving';

    const res = await this.fetchImpl(
      'https://routes.googleapis.com/directions/v2:computeRoutes',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask':
            'routes.distanceMeters,routes.duration,routes.description,routes.polyline.encodedPolyline',
        },
        body: JSON.stringify({
          origin: {
            location: {
              latLng: {
                latitude: originResolved.coordinates.lat,
                longitude: originResolved.coordinates.lng,
              },
            },
          },
          destination: {
            location: {
              latLng: {
                latitude: destResolved.coordinates.lat,
                longitude: destResolved.coordinates.lng,
              },
            },
          },
          travelMode: modeMap[travelMode] || 'DRIVE',
        }),
        signal,
      },
    );

    if (!res.ok) {
      throw new Error(`Google Routes API returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      routes?: Array<{
        distanceMeters?: number;
        duration?: string;
        description?: string;
        polyline?: { encodedPolyline?: string };
      }>;
    };
    const first = data.routes?.[0];
    if (!first || typeof first.distanceMeters !== 'number') {
      throw new Error('Google Routes API returned no route for the requested endpoints.');
    }

    const distanceKm = Number((first.distanceMeters / 1000).toFixed(1));
    const secMatch = /^(\d+)(?:\.\d+)?s$/.exec(first.duration || '');
    const durationMinutes = secMatch
      ? Math.max(1, Math.round(Number(secMatch[1]) / 60))
      : null;

    const decodedGeometry = first.polyline?.encodedPolyline
      ? decodeEncodedPolyline(first.polyline.encodedPolyline)
      : [];
    const geometryCoordinates =
      decodedGeometry.length >= 2
        ? decodedGeometry
        : [originResolved.coordinates, destResolved.coordinates];

    return {
      originName: originResolved.name,
      originCoordinates: originResolved.coordinates,
      destinationName: destResolved.name,
      destinationCoordinates: destResolved.coordinates,
      travelMode,
      provenance: 'verified_provider_route',
      travelModeSupported: true,
      distanceKm,
      distanceText: formatDistanceKm(distanceKm),
      durationMinutes,
      durationText:
        durationMinutes !== null ? formatDurationMinutes(durationMinutes) : 'Duration unavailable',
      routeSummary: first.description
        ? `Verified route via ${first.description}`
        : `Verified ${travelMode} route from ${originResolved.name} to ${destResolved.name}`,
      isEstimatedGeodesic: false,
      geometryCoordinates,
      steps: first.description
        ? [
            {
              instruction: `Route via ${first.description}`,
              distanceText: formatDistanceKm(distanceKm),
              durationText:
                durationMinutes !== null ? formatDurationMinutes(durationMinutes) : '',
            },
          ]
        : [],
      googleMapsDirectionsUrl: buildGoogleMapsDirectionsUrl({
        origin: typeof req.origin === 'string' ? req.origin : originResolved.coordinates,
        destination:
          typeof req.destination === 'string'
            ? req.destination
            : destResolved.coordinates,
        travelMode,
      }),
      sourceProvider: 'google_maps',
      attribution: this.attribution,
    };
  }
}

// ============================================================================
// OPEN-SOURCE ROUTING ENGINE PROVIDER (OSRM / OPEN_ROUTING_BASE_URL)
// ============================================================================

export class OpenSourceRoutingProvider implements RoutingProvider {
  readonly kind: MapsProviderKind = 'open_source_routing';
  readonly attribution = `${OSM_ATTRIBUTION_TEXT} · Open-Source Routing Engine`;

  constructor(
    private readonly fetchImpl: typeof fetch = (...args: Parameters<typeof fetch>) =>
      globalThis.fetch(...args),
    private readonly customBaseUrl?: string,
  ) {}

  private getBaseUrl(): string {
    return (
      this.customBaseUrl ??
      process.env.OSRM_BASE_URL ??
      process.env.OPEN_ROUTING_BASE_URL ??
      ''
    )
      .trim()
      .replace(/\/+$/, '');
  }

  isConfigured(): boolean {
    const base = this.getBaseUrl();
    return Boolean(base && /^https?:\/\//i.test(base));
  }

  async computeRoute(
    req: RoutingRequest,
    signal?: AbortSignal,
  ): Promise<RouteSummaryResult> {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      throw new Error('Open-source routing endpoint (OSRM_BASE_URL) is not configured.');
    }

    const travelMode: TravelMode = req.travelMode ?? 'driving';
    if (travelMode === 'transit') {
      throw new Error(
        'UNSUPPORTED_TRAVEL_MODE: Open-source road routing engine supports driving, walking, and bicycling, not public transit schedules.',
      );
    }

    const osmGeocoder = new OpenStreetMapProvider(this.fetchImpl);
    const originResolved =
      typeof req.origin === 'string'
        ? await osmGeocoder.geocodeLocation(req.origin, signal)
        : isValidCoordinates(req.origin)
          ? {
              name: `${req.origin.lat.toFixed(4)}, ${req.origin.lng.toFixed(4)}`,
              address: 'Origin coordinates',
              coordinates: req.origin,
            }
          : null;

    const destResolved =
      typeof req.destination === 'string'
        ? await osmGeocoder.geocodeLocation(req.destination, signal)
        : isValidCoordinates(req.destination)
          ? {
              name: `${req.destination.lat.toFixed(4)}, ${req.destination.lng.toFixed(4)}`,
              address: 'Destination coordinates',
              coordinates: req.destination,
            }
          : null;

    if (!originResolved) {
      throw new Error(
        `Could not resolve origin location "${typeof req.origin === 'string' ? req.origin : 'coordinates'}".`,
      );
    }
    if (!destResolved) {
      throw new Error(
        `Could not resolve destination location "${typeof req.destination === 'string' ? req.destination : 'coordinates'}".`,
      );
    }

    const profileMap: Record<Exclude<TravelMode, 'transit'>, string> = {
      driving: 'driving',
      walking: 'foot',
      bicycling: 'bike',
    };
    const profile = profileMap[travelMode];
    const coordsPair = `${originResolved.coordinates.lng},${originResolved.coordinates.lat};${destResolved.coordinates.lng},${destResolved.coordinates.lat}`;
    const url = `${baseUrl}/route/v1/${profile}/${coordsPair}?overview=full&geometries=geojson&steps=true`;

    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });

    if (!res.ok) {
      throw new Error(`Open-source routing service returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{
        distance?: number;
        duration?: number;
        geometry?: {
          type?: string;
          coordinates?: Array<[number, number]>;
        } | string;
        legs?: Array<{
          summary?: string;
          steps?: Array<{
            name?: string;
            distance?: number;
            duration?: number;
            maneuver?: { type?: string; modifier?: string };
          }>;
        }>;
      }>;
    };

    const routeObj = data.routes?.[0];
    if (!routeObj || typeof routeObj.distance !== 'number' || typeof routeObj.duration !== 'number') {
      throw new Error('Open-source routing service returned no valid route.');
    }

    const distanceKm = Number((routeObj.distance / 1000).toFixed(1));
    const durationMinutes = Math.max(1, Math.round(routeObj.duration / 60));

    let geometryCoordinates: GeoCoordinates[] = [];
    if (typeof routeObj.geometry === 'string') {
      geometryCoordinates = decodeEncodedPolyline(routeObj.geometry);
    } else if (routeObj.geometry && Array.isArray(routeObj.geometry.coordinates)) {
      geometryCoordinates = routeObj.geometry.coordinates
        .map(([lon, lat]) => ({ lat: Number(lat), lng: Number(lon) }))
        .filter((pt) => isValidCoordinates(pt));
    }

    const rawSteps = routeObj.legs?.[0]?.steps ?? [];
    const steps: RouteStepSummary[] = rawSteps
      .filter((s) => typeof s.name === 'string' && s.name.trim().length > 0)
      .slice(0, 8)
      .map((s) => ({
        instruction: `${s.maneuver?.type ? `${s.maneuver.type} onto ` : ''}${s.name}`,
        distanceText: formatDistanceKm((s.distance ?? 0) / 1000),
        durationText: formatDurationMinutes(Math.max(1, Math.round((s.duration ?? 60) / 60))),
      }));

    const legSummary = routeObj.legs?.[0]?.summary?.trim();

    return {
      originName: originResolved.name,
      originCoordinates: originResolved.coordinates,
      destinationName: destResolved.name,
      destinationCoordinates: destResolved.coordinates,
      travelMode,
      provenance: 'verified_provider_route',
      travelModeSupported: true,
      distanceKm,
      distanceText: formatDistanceKm(distanceKm),
      durationMinutes,
      durationText: formatDurationMinutes(durationMinutes),
      routeSummary: legSummary
        ? `Verified road route via ${legSummary}`
        : `Verified ${travelMode} route (${formatDistanceKm(distanceKm)})`,
      isEstimatedGeodesic: false,
      ...(geometryCoordinates.length >= 2 ? { geometryCoordinates } : {}),
      steps,
      googleMapsDirectionsUrl: buildGoogleMapsDirectionsUrl({
        origin: typeof req.origin === 'string' ? req.origin : originResolved.coordinates,
        destination:
          typeof req.destination === 'string'
            ? req.destination
            : destResolved.coordinates,
        travelMode,
      }),
      sourceProvider: 'open_source_routing',
      attribution: this.attribution,
    };
  }
}

// ============================================================================
// OPENSTREETMAP / CURATED ATLAS PROVIDER & HONEST GEODESIC FALLBACK
// ============================================================================

export class OpenStreetMapProvider implements PlacesProvider, RoutingProvider {
  readonly kind: MapsProviderKind = 'openstreetmap';
  readonly attribution = OSM_ATTRIBUTION_TEXT;

  constructor(
    private readonly fetchImpl: typeof fetch = (...args: Parameters<typeof fetch>) =>
      globalThis.fetch(...args),
    private readonly queue: SerializedRateLimitQueue = defaultNominatimQueue,
  ) {}

  isConfigured(): boolean {
    return true; // Curated atlas + Haversine geodesic fallback are always available
  }

  private searchCuratedAtlas(req: PlacesSearchRequest): PlaceResultCard[] {
    const rawQuery = [req.query, req.category, req.nearCity]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const tokens = rawQuery
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(
        (t) =>
          t.length >= 2 &&
          ![
            'find',
            'the',
            'best',
            'good',
            'top',
            'popular',
            'near',
            'in',
            'to',
            'for',
            'me',
            'places',
            'visit',
            'show',
            'search',
          ].includes(t),
      );

    const matchedCity = Object.keys(VERIFIED_CITY_CENTERS).find((cityKey) =>
      rawQuery.includes(cityKey),
    );

    const wantsHospital =
      /\b(hospital|hospitals|medical|clinic|doctor|emergency|healthcare|aiims)\b/i.test(rawQuery);
    const wantsRestaurant =
      /\b(restaurant|restaurants|food|cafe|coffee|dining|bakery|eat|lunch|dinner|breakfast)\b/i.test(
        rawQuery,
      );
    const wantsAttraction =
      /\b(attraction|attractions|visit|sightseeing|monument|landmark|fort|palace|museum|temple|shrine|tour|tourist|trip|places)\b/i.test(
        rawQuery,
      );

    const scored: Array<{ place: CuratedAtlasPlace; score: number }> = [];

    for (const item of VERIFIED_GLOBAL_PLACES_ATLAS) {
      let score = 0;

      if (matchedCity) {
        const cityMatch =
          item.city.toLowerCase() === matchedCity ||
          item.cityAliases.some(
            (alias) => alias === matchedCity || matchedCity.includes(alias),
          );
        if (!cityMatch) continue;
        score += 10;
      } else if (req.userLocation && isValidCoordinates(req.userLocation)) {
        const dist = computeHaversineDistanceKm(req.userLocation, item.coordinates);
        const maxRad = req.radiusKm ?? 35;
        if (dist <= maxRad) {
          score += Math.max(2, 12 - dist / 3);
        } else {
          continue;
        }
      }

      if (wantsHospital) {
        if (item.tags.includes('hospital')) score += 15;
        else continue;
      } else if (wantsRestaurant) {
        if (item.tags.includes('restaurant') || item.tags.includes('cafe')) score += 15;
        else continue;
      } else if (wantsAttraction) {
        if (item.tags.includes('attraction')) score += 12;
      }

      const searchable =
        `${item.name} ${item.city} ${item.category} ${item.tags.join(' ')} ${item.address}`.toLowerCase();
      for (const tok of tokens) {
        if (searchable.includes(tok)) {
          score += 4;
        }
      }

      if (score >= 8) {
        scored.push({ place: item, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);

    const cards: PlaceResultCard[] = scored.map(({ place }, idx) => ({
      id: place.id,
      markerNumber: idx + 1,
      name: place.name,
      category: place.category,
      address: place.address,
      coordinates: place.coordinates,
      summary: place.summary,
      ...(place.website ? { website: place.website } : {}),
      googleMapsUrl: buildGoogleMapsSearchUrl(
        `${place.name}, ${place.address}`,
        place.coordinates,
      ),
      directionsUrl: buildGoogleMapsDirectionsUrl({
        origin: req.userLocation,
        destination: place.coordinates,
      }),
      sourceProvider: 'openstreetmap',
      dataVerificationNote:
        'Verified coordinates & address via OpenStreetMap / Ultron Open Atlas (commercial ratings & real-time opening hours are not provided by OpenStreetMap).',
    }));

    return deduplicateAndRankPlaces(cards, req.userLocation, req.limit ?? 6);
  }

  /**
   * Executes a policy-compliant Nominatim search using the serialized request queue.
   * - Checks `nominatimQueryCache` BEFORE entering the rate-limit queue so cache hits
   *   never consume rate capacity.
   * - Validates `getNominatimConfigStatus()` before making any outbound call; never sends
   *   a placeholder User-Agent (`contact@ultron-ai.local`).
   */
  async queryNominatimWithQueue(
    searchText: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PlaceResultCard[]> {
    const cleanSearch = (searchText || '').trim();
    if (!cleanSearch) return [];

    const clampedLimit = Math.min(8, Math.max(1, limit));
    const cacheKey = `nom:${cleanSearch.toLowerCase()}:${clampedLimit}`;
    const cached = nominatimQueryCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    if (process.env.ULTRON_HERMETIC_MAPS === '1') {
      return [];
    }

    const configStatus = getNominatimConfigStatus();
    if (!configStatus.configured) {
      return [];
    }

    const uaValidation = validateGeocodingUserAgent(
      process.env.NOMINATIM_USER_AGENT || process.env.GEOCODING_USER_AGENT,
    );
    if (!uaValidation.valid) {
      return [];
    }

    return this.queue.enqueue<PlaceResultCard[]>(
      cacheKey,
      async (queueSignal) => {
        const cachedInsideQueue = nominatimQueryCache.get(cacheKey);
        if (cachedInsideQueue) {
          return cachedInsideQueue;
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const onParentAbort = () => controller.abort();
        queueSignal.addEventListener('abort', onParentAbort, { once: true });

        try {
          const url = new URL(`${configStatus.baseUrl}/search`);
          url.searchParams.set('q', cleanSearch);
          url.searchParams.set('format', 'jsonv2');
          url.searchParams.set('addressdetails', '1');
          url.searchParams.set('limit', String(clampedLimit));

          const res = await this.fetchImpl(url.toString(), {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'User-Agent': uaValidation.userAgent,
            },
            signal: controller.signal,
          });

          if (!res.ok) {
            throw new Error(`Nominatim provider returned HTTP ${res.status}`);
          }

          const items = (await res.json()) as Array<{
            place_id?: number | string;
            name?: string;
            display_name?: string;
            lat?: string;
            lon?: string;
            type?: string;
            category?: string;
          }>;
          if (!Array.isArray(items)) return [];

          const out: PlaceResultCard[] = [];
          for (let i = 0; i < items.length; i++) {
            const item = items[i]!;
            const lat = Number(item.lat);
            const lng = Number(item.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
            const displayName = (item.display_name || '').trim();
            const name = (item.name || displayName.split(',')[0] || '').trim();
            if (!name) continue;
            const categoryRaw = (item.type || item.category || 'Place').replace(/_/g, ' ');
            const category = categoryRaw.charAt(0).toUpperCase() + categoryRaw.slice(1);
            const coordinates: GeoCoordinates = { lat, lng };
            out.push({
              id: `nominatim-${item.place_id ?? i + 1}`,
              markerNumber: i + 1,
              name,
              category,
              address: displayName || name,
              coordinates,
              googleMapsUrl: buildGoogleMapsSearchUrl(displayName || name, coordinates),
              directionsUrl: buildGoogleMapsDirectionsUrl({ destination: coordinates }),
              sourceProvider: 'openstreetmap',
              dataVerificationNote:
                'Geodata retrieved from OpenStreetMap Nominatim (commercial ratings and real-time opening hours are not provided by OSM).',
            });
          }

          nominatimQueryCache.set(cacheKey, out);
          return out;
        } finally {
          clearTimeout(timer);
          queueSignal.removeEventListener('abort', onParentAbort);
        }
      },
      signal,
    );
  }

  async searchPlaces(
    req: PlacesSearchRequest,
    signal?: AbortSignal,
  ): Promise<PlaceResultCard[]> {
    const cleanQuery = (req.query || '').trim();
    if (!cleanQuery && !req.userLocation) {
      return [];
    }

    const cacheKey = `osm:${cleanQuery.toLowerCase()}:${req.category || ''}:${req.nearCity || ''}:${req.userLocation ? `${req.userLocation.lat.toFixed(3)},${req.userLocation.lng.toFixed(3)}` : ''}:${req.limit ?? 6}`;
    const cached = placesSearchCache.get(cacheKey);
    if (cached) return cached;

    const curated = this.searchCuratedAtlas(req);
    if (curated.length >= 2) {
      placesSearchCache.set(cacheKey, curated);
      return curated;
    }

    const searchText = [cleanQuery, req.category, req.nearCity].filter(Boolean).join(' ').trim();
    let liveOsm: PlaceResultCard[] = [];
    if (searchText) {
      try {
        liveOsm = await this.queryNominatimWithQueue(searchText, req.limit ?? 6, signal);
      } catch {
        // Recover cleanly to curated results if live Nominatim errors or is aborted
        liveOsm = [];
      }
    }

    const merged = deduplicateAndRankPlaces(
      [...curated, ...liveOsm],
      req.userLocation,
      req.limit ?? 6,
    );

    placesSearchCache.set(cacheKey, merged);
    return merged;
  }

  async geocodeLocation(
    query: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; address: string; coordinates: GeoCoordinates } | null> {
    const clean = (query || '').trim().toLowerCase();
    if (!clean) return null;

    const cached = geocodeCache.get(clean);
    if (cached) return cached;

    // 1. Check verified city centers first (cache hit / local lookup never touches Nominatim queue)
    for (const [key, city] of Object.entries(VERIFIED_CITY_CENTERS)) {
      if (clean === key || clean.includes(key)) {
        const result = {
          name: city.name,
          address: city.name,
          coordinates: city.coordinates,
        };
        geocodeCache.set(clean, result);
        return result;
      }
    }

    // 2. Check curated places atlas
    const atlasMatch = VERIFIED_GLOBAL_PLACES_ATLAS.find(
      (p) =>
        p.name.toLowerCase().includes(clean) ||
        clean.includes(p.name.toLowerCase()),
    );
    if (atlasMatch) {
      const result = {
        name: atlasMatch.name,
        address: atlasMatch.address,
        coordinates: atlasMatch.coordinates,
      };
      geocodeCache.set(clean, result);
      return result;
    }

    // 3. Query serialized Nominatim queue if configured & compliant
    try {
      const live = await this.queryNominatimWithQueue(query, 1, signal);
      if (live.length > 0) {
        const first = live[0]!;
        const result = {
          name: first.name,
          address: first.address,
          coordinates: first.coordinates,
        };
        geocodeCache.set(clean, result);
        return result;
      }
    } catch {
      return null;
    }

    return null;
  }

  /**
   * Computes an honest mathematical straight-line geodesic distance estimate (`estimated_geodesic`)
   * plus an external Google Maps navigation handoff URL.
   * Never fabricates road multipliers, highway names, or synthetic turn-by-turn directions.
   */
  async computeRoute(
    req: RoutingRequest,
    signal?: AbortSignal,
  ): Promise<RouteSummaryResult> {
    const originResolved =
      typeof req.origin === 'string'
        ? await this.geocodeLocation(req.origin, signal)
        : isValidCoordinates(req.origin)
          ? {
              name: `${req.origin.lat.toFixed(4)}, ${req.origin.lng.toFixed(4)}`,
              address: 'Origin coordinates',
              coordinates: req.origin,
            }
          : null;

    const destResolved =
      typeof req.destination === 'string'
        ? await this.geocodeLocation(req.destination, signal)
        : isValidCoordinates(req.destination)
          ? {
              name: `${req.destination.lat.toFixed(4)}, ${req.destination.lng.toFixed(4)}`,
              address: 'Destination coordinates',
              coordinates: req.destination,
            }
          : null;

    if (!originResolved) {
      throw new Error(
        `Could not resolve origin location "${typeof req.origin === 'string' ? req.origin : 'coordinates'}". Please specify a recognized city, landmark, or coordinates.`,
      );
    }
    if (!destResolved) {
      throw new Error(
        `Could not resolve destination location "${typeof req.destination === 'string' ? req.destination : 'coordinates'}". Please specify a recognized city, landmark, or coordinates.`,
      );
    }

    const travelMode: TravelMode = req.travelMode ?? 'driving';
    const straightLineKm = computeHaversineDistanceKm(
      originResolved.coordinates,
      destResolved.coordinates,
    );

    return {
      originName: originResolved.name,
      originCoordinates: originResolved.coordinates,
      destinationName: destResolved.name,
      destinationCoordinates: destResolved.coordinates,
      travelMode,
      provenance: 'estimated_geodesic',
      travelModeSupported: false,
      distanceKm: straightLineKm,
      distanceText: `${formatDistanceKm(straightLineKm)} (straight-line geodesic)`,
      durationMinutes: null,
      durationText: 'Road duration requires routing provider',
      routeSummary: `Straight-line geodesic distance between ${originResolved.name} and ${destResolved.name} (no road network route computed)`,
      isEstimatedGeodesic: true,
      steps: [],
      googleMapsDirectionsUrl: buildGoogleMapsDirectionsUrl({
        origin: typeof req.origin === 'string' ? req.origin : originResolved.coordinates,
        destination:
          typeof req.destination === 'string'
            ? req.destination
            : destResolved.coordinates,
        travelMode,
      }),
      sourceProvider: 'openstreetmap',
      attribution: this.attribution,
      notice: `Showing mathematical straight-line (Haversine) geodesic distance (${formatDistanceKm(straightLineKm)}). No road-network routing provider is configured for ${travelMode} directions; use "Open directions in Google Maps" for actual road routing and travel times.`,
    };
  }
}

// ============================================================================
// UNIFIED MAPS ORCHESTRATION & CONVERSATIONAL INTENT RESOLVER
// ============================================================================

const googleMapsProvider = new GoogleMapsProvider();
const openSourceRoutingProvider = new OpenSourceRoutingProvider();
const openStreetMapProvider = new OpenStreetMapProvider();

export function getActiveMapsProviderConfig(): MapProviderConfig {
  const gmpReady = googleMapsProvider.isConfigured();
  const osrmReady = openSourceRoutingProvider.isConfigured();
  const nominatimStatus = getNominatimConfigStatus();

  return {
    activeProvider: gmpReady
      ? 'google_maps'
      : osrmReady
        ? 'open_source_routing'
        : 'openstreetmap',
    googleMapsConfigured: gmpReady,
    openSourceRoutingConfigured: osrmReady,
    nominatimStatus,
    fallbackProvider: 'openstreetmap',
    attribution: gmpReady
      ? `Google Maps · Fallback: ${OSM_ATTRIBUTION_TEXT}`
      : osrmReady
        ? openSourceRoutingProvider.attribution
        : OSM_ATTRIBUTION_TEXT,
    tileUrlTemplate: OSM_TILE_URL_TEMPLATE,
    tileAttributionHtml: OSM_ATTRIBUTION_TEXT,
    supportsLiveTrafficRouting: gmpReady,
    supportsVerifiedRoadGeometry: gmpReady || osrmReady,
    supportsVerifiedRatings: gmpReady,
  };
}

export async function executePlacesSearchWithFallback(
  req: PlacesSearchRequest,
  signal?: AbortSignal,
): Promise<{
  places: PlaceResultCard[];
  providerUsed: MapsProviderKind;
  fallbackUsed: boolean;
  attribution: string;
}> {
  const cleanQuery = (req.query || '').trim();
  if (!cleanQuery && !req.userLocation) {
    throw new Error('Search query or user coordinates are required.');
  }
  if (cleanQuery.length > 300) {
    throw new Error('Location search query exceeds maximum length of 300 characters.');
  }

  if (googleMapsProvider.isConfigured()) {
    try {
      const places = await googleMapsProvider.searchPlaces(req, signal);
      if (places.length > 0) {
        return {
          places,
          providerUsed: 'google_maps',
          fallbackUsed: false,
          attribution: googleMapsProvider.attribution,
        };
      }
    } catch {
      // Automatically fall back to OpenStreetMapProvider on GMP quota/network/key failure
    }
  }

  const places = await openStreetMapProvider.searchPlaces(req, signal);
  return {
    places,
    providerUsed: 'openstreetmap',
    fallbackUsed: googleMapsProvider.isConfigured(),
    attribution: openStreetMapProvider.attribution,
  };
}

export async function executeRouteCalculationWithFallback(
  req: RoutingRequest,
  signal?: AbortSignal,
  customProviders?: {
    googleProvider?: GoogleMapsProvider;
    openRoutingProvider?: OpenSourceRoutingProvider;
    osmFallbackProvider?: OpenStreetMapProvider;
  },
): Promise<RouteSummaryResult> {
  const gmp = customProviders?.googleProvider ?? googleMapsProvider;
  const osrm = customProviders?.openRoutingProvider ?? openSourceRoutingProvider;
  const osm = customProviders?.osmFallbackProvider ?? openStreetMapProvider;

  let unsupportedModeNotice: string | undefined;

  if (gmp.isConfigured()) {
    try {
      return await gmp.computeRoute(req, signal);
    } catch {
      // Fall through to open-source routing engine or geodesic fallback
    }
  }

  if (osrm.isConfigured()) {
    try {
      return await osrm.computeRoute(req, signal);
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNSUPPORTED_TRAVEL_MODE')) {
        unsupportedModeNotice = err.message.replace(/^UNSUPPORTED_TRAVEL_MODE:\s*/, '');
      }
      // Fall through to honest geodesic fallback
    }
  }

  const geodesic = await osm.computeRoute(req, signal);
  if (unsupportedModeNotice) {
    return {
      ...geodesic,
      notice: `${unsupportedModeNotice} Falling back to straight-line geodesic distance (${formatDistanceKm(geodesic.distanceKm)}).`,
    };
  }
  return geodesic;
}

export interface DetectedLocationIntent {
  isLocationQuery: boolean;
  intentKind: 'near_me' | 'place_search' | 'route_trip' | 'none';
  searchQuery: string;
  nearCity?: string;
  category?: string;
  originCity?: string;
  destinationCity?: string;
  travelMode?: TravelMode;
}

/**
 * Detects whether a user's conversational prompt is asking for places, nearby discovery,
 * hospitals/restaurants/attractions, or route/trip planning between cities.
 */
export function detectLocationIntent(prompt: string): DetectedLocationIntent {
  const text = (prompt || '').trim();
  if (!text || text.length < 4) {
    return { isLocationQuery: false, intentKind: 'none', searchQuery: '' };
  }

  const lower = text.toLowerCase();

  if (
    /\b(typescript|javascript|python|sql|react|component|dockerfile|regex|compiler|prisma|firestore|hashmap|array\.map)\b/i.test(
      lower,
    )
  ) {
    return { isLocationQuery: false, intentKind: 'none', searchQuery: '' };
  }

  const howFarFromMatch =
    /\bhow\s+far\s+is\s+([a-zA-Z\s]{2,40}?)\s+from\s+([a-zA-Z\s]{2,40}?)(?:[?.!,]|$|\s+(?:and|by|via|with|in))/i.exec(
      text,
    );
  const routeFromToMatch =
    !howFarFromMatch &&
    /\b(?:plan\s+a\s+trip|trip|route|directions?|distance|drive|travel|how\s+to\s+reach|how\s+far)\b.*?\bfrom\s+([a-zA-Z\s]{2,40}?)\s+to\s+([a-zA-Z\s]{2,40}?)(?:[?.!,]|$|\s+(?:by|via|with|and|in))/i.exec(
      text,
    );
  const routeMatch = howFarFromMatch || routeFromToMatch;
  if (routeMatch && routeMatch[1] && routeMatch[2]) {
    const originCity = (howFarFromMatch ? routeMatch[2] : routeMatch[1]).trim();
    const destinationCity = (howFarFromMatch ? routeMatch[1] : routeMatch[2]).trim();
    const travelMode: TravelMode = /\bwalk/i.test(lower)
      ? 'walking'
      : /\b(train|transit|bus|metro)\b/i.test(lower)
        ? 'transit'
        : /\b(bike|bicycle|cycling)\b/i.test(lower)
          ? 'bicycling'
          : 'driving';
    return {
      isLocationQuery: true,
      intentKind: 'route_trip',
      searchQuery: `Places to visit in ${destinationCity}`,
      originCity,
      destinationCity,
      nearCity: destinationCity,
      travelMode,
    };
  }

  const isNearMe = /\b(near\s+me|nearby|around\s+me|closest\s+to\s+me|in\s+my\s+area)\b/i.test(
    lower,
  );
  const explicitCity = Object.keys(VERIFIED_CITY_CENTERS).find((c) => lower.includes(c));

  if (isNearMe && !explicitCity) {
    const catMatch =
      /\b(hospitals?|restaurants?|cafes?|coffee|hotels?|pharmacies|pharmacy|parks?|atms?|museums?|clinics?)\b/i.exec(
        lower,
      );
    const category = catMatch ? catMatch[1] : 'places';
    return {
      isLocationQuery: true,
      intentKind: 'near_me',
      searchQuery: text,
      category,
    };
  }

  const hasPlaceKeyword =
    /\b(hospitals?|clinics?|pharmacies|pharmacy|restaurants?|cafes?|coffee|hotels?|places?\s+to\s+visit|things\s+to\s+do|attractions?|landmarks?|monuments?|museums?|temples?|shrines?|forts?|palaces?|itinerary|map\s+locations?|tour|visit|explore|where\s+is|show\s+on\s+map|map\s+of|directions?\s+to)\b/i.test(
      lower,
    );

  if (hasPlaceKeyword && explicitCity) {
    const catMatch =
      /\b(hospitals?|restaurants?|cafes?|hotels?|attractions?|landmarks?|monuments?|museums?|temples?|forts?|palaces?)\b/i.exec(
        lower,
      );
    return {
      isLocationQuery: true,
      intentKind: 'place_search',
      searchQuery: text,
      nearCity: explicitCity,
      ...(catMatch ? { category: catMatch[1] } : {}),
    };
  }

  return { isLocationQuery: false, intentKind: 'none', searchQuery: '' };
}

/**
 * Builds a complete `MapPayload` for a conversational prompt or explicit map search.
 */
export async function resolveConversationalMapPayload(
  prompt: string,
  userLocation?: GeoCoordinates,
  signal?: AbortSignal,
): Promise<MapPayload | null> {
  const intent = detectLocationIntent(prompt);
  if (!intent.isLocationQuery) return null;

  const config = getActiveMapsProviderConfig();

  if (intent.intentKind === 'near_me' && (!userLocation || !isValidCoordinates(userLocation))) {
    const defaultCenter = VERIFIED_CITY_CENTERS['connaught place']!.coordinates;
    const sampleResult = await executePlacesSearchWithFallback(
      {
        query: `${intent.category || 'restaurants'} Connaught Place New Delhi`,
        category: intent.category,
        nearCity: 'Connaught Place',
        limit: 4,
      },
      signal,
    );
    return {
      kind: 'places',
      query: prompt,
      title: `Nearby ${(intent.category || 'Places').charAt(0).toUpperCase() + (intent.category || 'Places').slice(1)} Discovery`,
      subtitle: 'Share your browser location or enter a city/neighborhood to see exact distances',
      center: defaultCenter,
      zoom: 14,
      requiresLocationPermission: true,
      locationPermissionPrompt:
        'To find places near your exact position, click "Use My Location" (requires browser permission) or type any city/neighborhood in the search bar.',
      places: sampleResult.places,
      provider: sampleResult.providerUsed,
      attribution: sampleResult.attribution,
      googleMapsExploreUrl: buildGoogleMapsSearchUrl(prompt),
      limitationsNotice:
        sampleResult.providerUsed === 'openstreetmap'
          ? 'Showing verified OpenStreetMap / Open Atlas results (defaulting to New Delhi until location is shared).'
          : undefined,
    };
  }

  if (intent.intentKind === 'route_trip' && intent.originCity && intent.destinationCity) {
    const route = await executeRouteCalculationWithFallback(
      {
        origin: intent.originCity,
        destination: intent.destinationCity,
        travelMode: intent.travelMode ?? 'driving',
      },
      signal,
    );
    const destPlaces = await executePlacesSearchWithFallback(
      {
        query: `places to visit in ${intent.destinationCity}`,
        nearCity: intent.destinationCity,
        userLocation: route.destinationCoordinates,
        limit: 4,
      },
      signal,
    );
    const subtitle =
      route.provenance === 'verified_provider_route'
        ? `${route.distanceText} · ${route.durationText} (${route.travelMode})`
        : `${route.distanceText} · Straight-line geodesic estimate`;

    return {
      kind: destPlaces.places.length > 0 ? 'places_and_route' : 'route',
      query: prompt,
      title: `Trip Route: ${route.originName} → ${route.destinationName}`,
      subtitle,
      center: route.destinationCoordinates,
      zoom: 11,
      places: destPlaces.places,
      route,
      provider: route.sourceProvider,
      attribution: route.attribution,
      googleMapsExploreUrl: route.googleMapsDirectionsUrl,
      limitationsNotice: route.notice,
    };
  }

  const searchOutcome = await executePlacesSearchWithFallback(
    {
      query: intent.searchQuery,
      category: intent.category,
      nearCity: intent.nearCity,
      userLocation,
      limit: 5,
    },
    signal,
  );

  const cityMeta = intent.nearCity ? VERIFIED_CITY_CENTERS[intent.nearCity] : undefined;
  const center =
    userLocation && isValidCoordinates(userLocation)
      ? userLocation
      : searchOutcome.places[0]?.coordinates ??
        cityMeta?.coordinates ??
        VERIFIED_CITY_CENTERS.delhi!.coordinates;

  return {
    kind: 'places',
    query: prompt,
    title: cityMeta
      ? `Location Intelligence · ${cityMeta.name}`
      : 'Location & Place Intelligence',
    subtitle: `${searchOutcome.places.length} verified ${searchOutcome.places.length === 1 ? 'location' : 'locations'} mapped`,
    center,
    zoom: cityMeta?.defaultZoom ?? 13,
    ...(userLocation ? { userLocation } : {}),
    places: searchOutcome.places,
    provider: searchOutcome.providerUsed,
    attribution: searchOutcome.attribution,
    googleMapsExploreUrl: buildGoogleMapsSearchUrl(prompt, center),
    limitationsNotice:
      searchOutcome.providerUsed === 'openstreetmap'
        ? `Powered by ${config.attribution}. Coordinates and addresses are verified; live commercial ratings and real-time opening hours are only displayed when Google Places API is active.`
        : undefined,
  };
}
