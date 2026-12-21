import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX_RESPONSE_BYTES = 1024 * 1024; // 1MB limit
const FETCH_TIMEOUT_MS = 5_000; // 5s timeout
const DNS_TIMEOUT_MS = 4_000;
const MAX_REDIRECTS = 3;

const ALLOWED_WEB_PORTS = new Set(['', '80', '443']);

const ALLOWED_TEXT_MIME_PREFIXES = ['text/'];
const ALLOWED_TEXT_MIME_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/xhtml+xml',
  'application/ld+json',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/rss+xml',
  'application/atom+xml',
]);

const GITHUB_ALLOWED_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'raw.githubusercontent.com',
  'gist.githubusercontent.com',
  'gist.github.com',
]);

export interface ResolvedPublicAddress {
  address: string;
  family: 4 | 6;
}

export interface ValidatedPublicUrl {
  url: URL;
  pinnedAddress: ResolvedPublicAddress;
}

export type UrlFetchErrorCode =
  | 'validation_error'
  | 'ssrf_blocked'
  | 'dns_error'
  | 'timeout'
  | 'aborted'
  | 'upstream_http_error'
  | 'unsupported_content'
  | 'network_error'
  | 'too_many_redirects';

export class UrlFetchError extends Error {
  readonly code: UrlFetchErrorCode;
  readonly upstreamStatus?: number;

  constructor(code: UrlFetchErrorCode, message: string, upstreamStatus?: number) {
    super(message);
    this.name = 'UrlFetchError';
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export type DnsAllLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface SafeFetchOptions {
  githubOnly?: boolean;
  /** Optional abort signal for client disconnect or request wall-clock timeout. */
  signal?: AbortSignal;
  /** Optional per-hop request timeout override in milliseconds. */
  timeoutMs?: number;
  /** Optional DNS lookup timeout override in milliseconds. */
  dnsTimeoutMs?: number;
  /** Optional DNS resolver override for deterministic testing. */
  lookupAll?: DnsAllLookupFn;
  /** Optional low-level transport hook for deterministic unit tests (receives pinnedAddress). */
  requestImpl?: (
    url: URL,
    pinnedAddress: ResolvedPublicAddress,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<PinnedHttpResponse>;
}

export interface PinnedHttpResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function stripIpv6Brackets(host: string): string {
  if (host.startsWith('[') && host.endsWith(']')) {
    return host.slice(1, -1);
  }
  return host;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // Unspecified, RFC1918, Loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // Shared CGNAT (RFC 6598)
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF Protocol Assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking (RFC 2544)
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast, reserved, broadcast (255.255.255.255)
  return false;
}

/**
 * Expands a valid IPv6 address (including compressed `::` and dotted-quad IPv4 suffix forms)
 * into its canonical 8 x 16-bit words for exact CIDR inspection.
 */
function parseIpv6Words(rawIp: string): number[] | null {
  const withoutBrackets = stripIpv6Brackets(rawIp.trim().toLowerCase());
  // Reject IPv6 zone identifiers (e.g. fe80::1%eth0) as link-local / non-global
  if (withoutBrackets.includes('%')) return null;

  let ip = withoutBrackets;
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two 16-bit hex groups
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonCount = (ip.match(/::/g) || []).length;
  if (doubleColonCount > 1) return null;

  let groups: string[];
  if (doubleColonCount === 1) {
    const [leftRaw, rightRaw] = ip.split('::');
    const left = leftRaw ? leftRaw.split(':') : [];
    const right = rightRaw ? rightRaw.split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    groups = ip.split(':');
    if (groups.length !== 8) return null;
  }

  const words: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(Number.parseInt(g, 16));
  }
  return words;
}

function wordsToIpv4(wHi: number, wLo: number): string {
  return `${(wHi >> 8) & 0xff}.${wHi & 0xff}.${(wLo >> 8) & 0xff}.${wLo & 0xff}`;
}

function isPrivateIpv6(ip: string): boolean {
  const words = parseIpv6Words(ip);
  if (!words) return true; // Fail closed on unparseable or zone-scoped IPv6

  const allZero = words.every((w) => w === 0);
  if (allZero) return true; // :: unspecified

  // ::1 loopback
  if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return true;

  // ::ffff:0:0/96 IPv4-mapped IPv6 (covers both ::ffff:127.0.0.1 and ::ffff:7f00:1)
  if (words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff) {
    return isPrivateIpv4(wordsToIpv4(words[6], words[7]));
  }

  // ::ffff:0:0:0/96 IPv4-translated
  if (words.slice(0, 4).every((w) => w === 0) && words[4] === 0xffff && words[5] === 0) {
    return isPrivateIpv4(wordsToIpv4(words[6], words[7]));
  }

  // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
  if (words[0] === 0x0064 && words[1] === 0xff9b) {
    if (words.slice(2, 6).every((w) => w === 0)) {
      return isPrivateIpv4(wordsToIpv4(words[6], words[7]));
    }
    return true;
  }

  // ::/96 deprecated IPv4-compatible IPv6
  if (words.slice(0, 6).every((w) => w === 0)) {
    return isPrivateIpv4(wordsToIpv4(words[6], words[7]));
  }

  // fc00::/7 Unique Local Addresses (includes AWS IPv6 IMDS fd00:ec2::254)
  if ((words[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 Link-Local (fe80:: .. febf::)
  if ((words[0] & 0xffc0) === 0xfe80) return true;

  // fec0::/10 Deprecated Site-Local
  if ((words[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 Multicast
  if ((words[0] & 0xff00) === 0xff00) return true;

  // 100::/64 Discard-Only
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;

  // 2001:db8::/32 Documentation
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true;

  // 2001:0000::/32 Teredo tunneling (potential internal bypass)
  if (words[0] === 0x2001 && words[1] === 0x0000) return true;

  // 2002::/16 6to4 (check embedded IPv4 in words[1], words[2])
  if (words[0] === 0x2002) {
    return isPrivateIpv4(wordsToIpv4(words[1], words[2]));
  }

  return false;
}

export function isBlockedIp(ip: string): boolean {
  const clean = stripIpv6Brackets((ip || '').trim());
  if (!clean) return true;
  if (net.isIPv4(clean)) return isPrivateIpv4(clean);
  if (net.isIPv6(clean)) return isPrivateIpv6(clean);
  return true;
}

const defaultLookupAll: DnsAllLookupFn = (hostname) => dns.lookup(hostname, { all: true });

export function isAllowedTextContentType(
  rawContentType: string | string[] | undefined,
): boolean {
  const value = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
  if (!value) return true;
  const mime = value.split(';')[0]?.trim().toLowerCase() || '';
  if (!mime) return true;
  if (ALLOWED_TEXT_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return true;
  if (ALLOWED_TEXT_MIME_TYPES.has(mime)) return true;
  if (mime.startsWith('application/') && (mime.endsWith('+json') || mime.endsWith('+xml'))) {
    return true;
  }
  return false;
}

export function isBlockedBinaryContentType(rawContentType: string | string[] | undefined): boolean {
  return !isAllowedTextContentType(rawContentType);
}

/**
 * Inspects raw response bytes to detect binary payloads (images, PDFs, archives,
 * executables, media, NUL bytes, control characters, or invalid UTF-8) when a remote
 * server omits its Content-Type header.
 */
export function isLikelyBinaryPayload(body: Buffer): boolean {
  if (!Buffer.isBuffer(body) || body.length === 0) return false;
  const sample = body.subarray(0, Math.min(body.length, 8192));

  // Common binary magic numbers
  if (
    sample.length >= 8 &&
    sample[0] === 0x89 &&
    sample[1] === 0x50 &&
    sample[2] === 0x4e &&
    sample[3] === 0x47 &&
    sample[4] === 0x0d &&
    sample[5] === 0x0a &&
    sample[6] === 0x1a &&
    sample[7] === 0x0a
  ) {
    return true; // PNG
  }
  if (sample.length >= 3 && sample[0] === 0xff && sample[1] === 0xd8 && sample[2] === 0xff) {
    return true; // JPEG
  }
  if (
    sample.length >= 4 &&
    sample[0] === 0x47 &&
    sample[1] === 0x49 &&
    sample[2] === 0x46 &&
    sample[3] === 0x38
  ) {
    return true; // GIF8
  }
  if (
    sample.length >= 5 &&
    sample[0] === 0x25 &&
    sample[1] === 0x50 &&
    sample[2] === 0x44 &&
    sample[3] === 0x46 &&
    sample[4] === 0x2d
  ) {
    return true; // %PDF-
  }
  if (
    sample.length >= 4 &&
    sample[0] === 0x50 &&
    sample[1] === 0x4b &&
    (sample[2] === 0x03 || sample[2] === 0x05) &&
    (sample[3] === 0x04 || sample[3] === 0x06)
  ) {
    return true; // ZIP / DOCX / JAR
  }
  if (sample.length >= 2 && sample[0] === 0x1f && sample[1] === 0x8b) {
    return true; // GZIP
  }
  if (
    sample.length >= 4 &&
    sample[0] === 0x7f &&
    sample[1] === 0x45 &&
    sample[2] === 0x4c &&
    sample[3] === 0x46
  ) {
    return true; // ELF
  }
  if (
    sample.length >= 4 &&
    sample[0] === 0x00 &&
    sample[1] === 0x61 &&
    sample[2] === 0x73 &&
    sample[3] === 0x6d
  ) {
    return true; // WebAssembly
  }
  if (
    sample.length >= 8 &&
    sample[4] === 0x66 &&
    sample[5] === 0x74 &&
    sample[6] === 0x79 &&
    sample[7] === 0x70
  ) {
    return true; // MP4 / ISO BMFF (ftyp)
  }
  if (
    sample.length >= 12 &&
    sample[0] === 0x52 &&
    sample[1] === 0x49 &&
    sample[2] === 0x46 &&
    sample[3] === 0x46
  ) {
    const fourcc = sample.subarray(8, 12).toString('ascii');
    if (fourcc === 'WEBP' || fourcc === 'WAVE' || fourcc === 'AVI ') {
      return true;
    }
  }

  // NUL bytes and disallowed ASCII control characters indicate binary data
  let controlBytes = 0;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i]!;
    if (b === 0x00) return true;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) {
      controlBytes += 1;
    }
  }
  if (controlBytes / sample.length > 0.1) {
    return true;
  }

  // Missing-Content-Type responses must also be valid UTF-8 text (use a safe boundary slice)
  try {
    const utf8CheckSlice = sample.length < body.length ? sample.subarray(0, Math.max(0, sample.length - 4)) : sample;
    new TextDecoder('utf-8', { fatal: true }).decode(utf8CheckSlice);
  } catch {
    return true;
  }

  return false;
}

async function lookupWithTimeout(
  hostname: string,
  lookupAll: DnsAllLookupFn,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Array<{ address: string; family: number }>> {
  if (signal?.aborted) {
    throw new UrlFetchError('aborted', 'Request aborted while resolving URL.');
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new UrlFetchError('timeout', 'DNS lookup timed out while validating URL.'));
    }, timeoutMs);
    if (signal) {
      onAbort = () =>
        reject(new UrlFetchError('aborted', 'Request aborted while resolving URL.'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([lookupAll(hostname), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export async function resolveAndValidatePublicUrl(
  rawUrl: string,
  githubOnly = false,
  lookupAll: DnsAllLookupFn = defaultLookupAll,
  signal?: AbortSignal,
  dnsTimeoutMs = DNS_TIMEOUT_MS,
): Promise<ValidatedPublicUrl> {
  if (signal?.aborted) {
    throw new UrlFetchError('aborted', 'Request aborted while validating URL.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UrlFetchError('validation_error', 'Please enter a valid http(s) URL.');
  }

  if (githubOnly) {
    if (parsed.protocol !== 'https:') {
      throw new UrlFetchError('validation_error', 'Only https URLs are permitted.');
    }
    if (parsed.port && parsed.port !== '443') {
      throw new UrlFetchError(
        'validation_error',
        'GitHub skill URLs must use standard HTTPS port 443.',
      );
    }
  } else {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new UrlFetchError('validation_error', 'Please enter a valid http(s) URL.');
    }
    if (parsed.port && !ALLOWED_WEB_PORTS.has(parsed.port)) {
      throw new UrlFetchError(
        'validation_error',
        'Only standard HTTP (80) and HTTPS (443) ports are permitted.',
      );
    }
  }

  if (parsed.username || parsed.password) {
    throw new UrlFetchError('validation_error', 'URLs with embedded credentials are not permitted.');
  }

  const rawHost = stripIpv6Brackets(parsed.hostname.toLowerCase());
  const normalizedHost = rawHost.replace(/\.+$/, '');
  if (
    !normalizedHost ||
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost') ||
    normalizedHost.endsWith('.local') ||
    normalizedHost.endsWith('.internal') ||
    normalizedHost === 'metadata.google.internal' ||
    normalizedHost === 'metadata'
  ) {
    throw new UrlFetchError(
      'ssrf_blocked',
      'Private or internal network addresses are not permitted.',
    );
  }

  if (githubOnly && !GITHUB_ALLOWED_HOSTS.has(normalizedHost)) {
    throw new UrlFetchError(
      'validation_error',
      'Only public github.com or raw.githubusercontent.com URLs are allowed for skills.',
    );
  }

  const ipVersion = net.isIP(normalizedHost);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isBlockedIp(normalizedHost)) {
      throw new UrlFetchError(
        'ssrf_blocked',
        'Private or loopback IP addresses are not permitted.',
      );
    }
    return {
      url: parsed,
      pinnedAddress: {
        address: normalizedHost,
        family: ipVersion,
      },
    };
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookupWithTimeout(normalizedHost, lookupAll, dnsTimeoutMs, signal);
  } catch (err) {
    if (
      err instanceof UrlFetchError &&
      (err.code === 'timeout' || err.code === 'aborted')
    ) {
      throw err;
    }
    if (
      err instanceof Error &&
      (err.message.includes('timed out') || err.message.includes('aborted'))
    ) {
      throw err;
    }
    throw new UrlFetchError('dns_error', `Could not resolve hostname: ${normalizedHost}`);
  }

  if (!addresses.length || addresses.some((entry) => isBlockedIp(entry.address))) {
    throw new UrlFetchError(
      'ssrf_blocked',
      'Target host resolves to a restricted network address.',
    );
  }

  // Prefer validated IPv4 when available, otherwise validated IPv6
  const chosen =
    addresses.find((entry) => entry.family === 4 && net.isIPv4(entry.address)) ||
    addresses.find((entry) => (entry.family === 4 || entry.family === 6) && net.isIP(entry.address) > 0);

  if (!chosen) {
    throw new UrlFetchError(
      'dns_error',
      'Target host did not resolve to a valid public IP address.',
    );
  }

  return {
    url: parsed,
    pinnedAddress: {
      address: chosen.address,
      family: net.isIPv4(chosen.address) ? 4 : 6,
    },
  };
}

export async function assertSafePublicUrl(
  rawUrl: string,
  githubOnly = false,
  lookupAll?: DnsAllLookupFn,
  signal?: AbortSignal,
): Promise<URL> {
  const { url } = await resolveAndValidatePublicUrl(rawUrl, githubOnly, lookupAll, signal);
  return url;
}

export function normalizeGitHubRawUrl(inputUrl: string): string {
  const trimmed = inputUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Please enter a valid http(s) URL.');
  }
  const host = parsed.hostname.toLowerCase();

  if (host === 'github.com' || host === 'www.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    // Pattern: /{owner}/{repo}/blob/{branch}/{path...}
    if (parts.length >= 5 && parts[2] === 'blob') {
      const [owner, repo, , ...rest] = parts;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
    }
    // Pattern: /{owner}/{repo}/raw/{branch}/{path...}
    if (parts.length >= 5 && parts[2] === 'raw') {
      const [owner, repo, , ...rest] = parts;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
    }
  }

  return parsed.toString();
}

/**
 * Executes a single outbound HTTP(S) GET request pinned to the exact pre-validated public IP
 * address via a custom `lookup` callback, eliminating DNS-rebinding TOCTOU while preserving
 * `Host` header, TLS SNI (`servername`), and strict X.509 certificate hostname verification.
 */
function executePinnedHttpRequest(
  targetUrl: URL,
  pinnedAddress: ResolvedPublicAddress,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<PinnedHttpResponse> {
  if (signal?.aborted) {
    return Promise.reject(new UrlFetchError('aborted', 'Request aborted while fetching URL.'));
  }

  return new Promise<PinnedHttpResponse>((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const cleanHost = stripIpv6Brackets(targetUrl.hostname);
    const defaultPort = isHttps ? 443 : 80;
    const port = targetUrl.port ? Number.parseInt(targetUrl.port, 10) : defaultPort;

    let settled = false;
    let onAbort: (() => void) | undefined;
    const cleanup = () => {
      clearTimeout(deadlineTimer);
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const finishOk = (resp: PinnedHttpResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(resp);
    };

    // Custom lookup strictly returns the pre-validated pinned IP—never performs a second DNS lookup
    const pinnedLookup: NonNullable<http.RequestOptions['lookup']> = (
      _hostname,
      options,
      callback,
    ) => {
      const wantsAll = Boolean(options && typeof options === 'object' && options.all === true);
      if (wantsAll) {
        (
          callback as (
            err: NodeJS.ErrnoException | null,
            addresses: Array<{ address: string; family: number }>,
          ) => void
        )(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
      } else {
        callback(null, pinnedAddress.address, pinnedAddress.family);
      }
    };

    const baseOptions: http.RequestOptions = {
      protocol: targetUrl.protocol,
      hostname: cleanHost,
      port,
      path: `${targetUrl.pathname || '/'}${targetUrl.search || ''}`,
      method: 'GET',
      agent: false, // Never reuse sockets across hops
      lookup: pinnedLookup,
      headers: {
        Host: targetUrl.host,
        'User-Agent': 'UltronAI-Fetcher/1.0',
        Accept: 'text/plain, text/markdown, text/html, application/json;q=0.9, */*;q=0.5',
        'Accept-Encoding': 'identity',
      },
    };

    const req = isHttps
      ? https.request({
          ...baseOptions,
          rejectUnauthorized: true,
          // Preserve TLS SNI & certificate hostname matching for domain names
          ...(net.isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
        })
      : http.request(baseOptions);

    const deadlineTimer = setTimeout(() => {
      req.destroy(new UrlFetchError('timeout', 'Request timed out while fetching URL.'));
    }, timeoutMs);

    if (signal) {
      onAbort = () => {
        req.destroy(new UrlFetchError('aborted', 'Request aborted while fetching URL.'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    // Defense-in-depth: confirm connected socket peer matches our validated public IP
    req.on('socket', (socket) => {
      socket.on('connect', () => {
        const remote = socket.remoteAddress;
        if (remote && isBlockedIp(remote)) {
          req.destroy(
            new UrlFetchError(
              'ssrf_blocked',
              'Outbound connection resolved to a blocked network address.',
            ),
          );
        }
      });
    });

    req.on('error', (err) => {
      if (err instanceof UrlFetchError) {
        finishError(err);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        finishError(new UrlFetchError('network_error', msg));
      }
    });

    req.on('response', (res) => {
      const statusCode = res.statusCode || 0;

      // For redirects, drain and destroy response stream immediately and return headers for hop revalidation
      if (statusCode >= 300 && statusCode < 400) {
        res.resume();
        res.destroy();
        finishOk({
          statusCode,
          headers: res.headers,
          body: Buffer.alloc(0),
        });
        return;
      }

      // Reject binary MIME payloads early before buffering up to MAX_RESPONSE_BYTES
      if (statusCode >= 200 && statusCode < 300 && isBlockedBinaryContentType(res.headers['content-type'])) {
        res.destroy();
        finishError(
          new UrlFetchError(
            'unsupported_content',
            'Unsupported binary content type. Only text, HTML, Markdown, and JSON pages can be read.',
          ),
        );
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;

      res.on('data', (chunk: Buffer | string) => {
        if (truncated) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          const allowed = MAX_RESPONSE_BYTES - (totalBytes - buf.byteLength);
          if (allowed > 0) chunks.push(buf.subarray(0, allowed));
          truncated = true;
          res.destroy();
          finishOk({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
          return;
        }
        chunks.push(buf);
      });

      res.on('end', () => {
        finishOk({
          statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });

      res.on('error', (err) => {
        if (!truncated) {
          if (err instanceof UrlFetchError) {
            finishError(err);
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            finishError(new UrlFetchError('network_error', msg));
          }
        }
      });
    });

    req.end();
  });
}

export async function safeFetchText(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<{ text: string; finalUrl: string; contentType: string }> {
  if (options.signal?.aborted) {
    throw new UrlFetchError('aborted', 'Request aborted while fetching URL.');
  }

  let currentUrl = options.githubOnly ? normalizeGitHubRawUrl(rawUrl) : rawUrl.trim();
  const lookupAll = options.lookupAll ?? defaultLookupAll;
  const requestImpl = options.requestImpl ?? executePinnedHttpRequest;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const dnsTimeoutMs = options.dnsTimeoutMs ?? DNS_TIMEOUT_MS;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (options.signal?.aborted) {
      throw new UrlFetchError('aborted', 'Request aborted while fetching URL.');
    }

    const { url: validated, pinnedAddress } = await resolveAndValidatePublicUrl(
      currentUrl,
      options.githubOnly,
      lookupAll,
      options.signal,
      dnsTimeoutMs,
    );

    const res = await requestImpl(validated, pinnedAddress, timeoutMs, options.signal);

    if (res.statusCode >= 300 && res.statusCode < 400) {
      const rawLocation = res.headers.location;
      const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
      if (!location || !location.trim()) {
        throw new UrlFetchError('network_error', 'Redirect response missing Location header.');
      }
      let nextParsed: URL;
      try {
        nextParsed = new URL(location.trim(), validated);
      } catch {
        throw new UrlFetchError('validation_error', 'Redirect destination URL is malformed.');
      }
      if (nextParsed.protocol !== 'https:' && nextParsed.protocol !== 'http:') {
        throw new UrlFetchError('ssrf_blocked', 'Unsafe redirect protocol is not permitted.');
      }
      // Prevent protocol downgrade from HTTPS to HTTP on redirect
      if (validated.protocol === 'https:' && nextParsed.protocol === 'http:') {
        throw new UrlFetchError(
          'ssrf_blocked',
          'Unsafe HTTPS-to-HTTP protocol downgrade on redirect is not permitted.',
        );
      }
      currentUrl = nextParsed.toString();
      continue;
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new UrlFetchError(
        'upstream_http_error',
        `Remote server responded with HTTP ${res.statusCode}.`,
        res.statusCode,
      );
    }

    const rawContentType = res.headers['content-type'];
    const headerValue = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
    const normalizedMime = headerValue?.split(';')[0]?.trim().toLowerCase() || '';
    if (isBlockedBinaryContentType(rawContentType)) {
      throw new UrlFetchError(
        'unsupported_content',
        'Unsupported binary content type. Only text, HTML, Markdown, and JSON pages can be read.',
      );
    }
    if (!normalizedMime && isLikelyBinaryPayload(res.body)) {
      throw new UrlFetchError(
        'unsupported_content',
        'Unsupported binary payload detected with missing Content-Type header. Only UTF-8 text, HTML, Markdown, and JSON pages can be read.',
      );
    }
    const contentType = headerValue || 'text/plain';
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const text = decoder.decode(res.body);
    return { text, finalUrl: validated.toString(), contentType };
  }

  throw new UrlFetchError('too_many_redirects', 'Too many redirects while fetching URL.');
}

function extractHtmlMetaContent(html: string, attrNames: string[]): string | undefined {
  for (const attrName of attrNames) {
    const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(
        `<meta[^>]+(?:name|property)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`,
        'i',
      ),
      new RegExp(
        `<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${escaped}["'][^>]*>`,
        'i',
      ),
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match?.[1]?.trim()) {
        return decodeBasicEntities(match[1]).trim();
      }
    }
  }
  return undefined;
}

export function stripHtmlToCleanText(html: string): {
  title: string;
  content: string;
  description?: string;
  publishedDate?: string;
  canonicalUrl?: string;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeBasicEntities(titleMatch[1]).trim().slice(0, 140) : '';

  const description = extractHtmlMetaContent(html, ['description', 'og:description'])?.slice(
    0,
    300,
  );
  const metaPublished = extractHtmlMetaContent(html, [
    'article:published_time',
    'og:updated_time',
    'article:modified_time',
    'pubdate',
    'publish-date',
    'date',
    'dc.date',
    'dc.date.issued',
  ]);
  const timeMatch = !metaPublished
    ? html.match(/<time[^>]+datetime=["']([^"']+)["'][^>]*>/i)
    : null;
  const rawPublishedDate = (metaPublished || timeMatch?.[1] || '').trim().slice(0, 64);
  const publishedDate = rawPublishedDate || undefined;

  const canonicalMatch =
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["'][^>]*>/i) ||
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["'][^>]*>/i);
  let canonicalUrl: string | undefined;
  if (canonicalMatch?.[1]) {
    try {
      const parsed = new URL(decodeBasicEntities(canonicalMatch[1]).trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        canonicalUrl = parsed.toString().slice(0, 400);
      }
    } catch {
      canonicalUrl = undefined;
    }
  }

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|canvas|nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(h[1-6]|p|div|li|tr|br|section|article|blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeBasicEntities(cleaned)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    title,
    content: decoded.slice(0, 18_000),
    ...(description ? { description } : {}),
    ...(publishedDate ? { publishedDate } : {}),
    ...(canonicalUrl ? { canonicalUrl } : {}),
  };
}

export function sanitizeMarkdownSkill(raw: string): string {
  return raw
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/on[a-z]+\s*=\s*["'][^"']*["']/gi, '')
    .replace(/javascript:/gi, '')
    .trim()
    .slice(0, 22_000);
}

const INJECTION_RISK_PATTERNS: { pattern: RegExp; warning: string }[] = [
  {
    pattern: /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|system)\s+(instructions?|rules?|prompts?)\b/i,
    warning: 'Contains phrasing attempting to override prior system instructions.',
  },
  {
    pattern: /\b(reveal|print|dump|leak|output)\s+(the\s+)?(system\s+prompt|hidden\s+instructions|api\s*keys?|secrets?)\b/i,
    warning: 'Contains phrasing requesting system prompt or secret disclosure.',
  },
  {
    pattern: /\b(exfiltrate|send\s+to\s+http|curl\s+http|webhook|bypass\s+safety|jailbreak)\b/i,
    warning: 'Contains potential data-exfiltration or safety-bypass wording.',
  },
  {
    pattern: /<\/?(system|assistant|tool_call|untrusted_skill_reference)\b/i,
    warning: 'Contains prompt-delimiter tags that will be neutralized as untrusted text.',
  },
];

export function analyzeSkillInjectionRisk(content: string): string[] {
  const warnings: string[] = [];
  for (const rule of INJECTION_RISK_PATTERNS) {
    if (rule.pattern.test(content)) {
      warnings.push(rule.warning);
    }
  }
  return warnings;
}

export function sanitizeSvgMarkup(rawSvg: string): string {
  const match = rawSvg.match(/<svg[\s\S]*<\/svg>/i);
  let svg = match ? match[0] : rawSvg;
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/data:text\/html/gi, '');
  if (!svg.includes('xmlns=')) {
    svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}
