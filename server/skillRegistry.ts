import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { analyzeSkillInjectionRisk } from './urlSafety.ts';
import { loadSkillsEnvelopeCloud, saveSkillsEnvelopeCloud } from './cloudStore.ts';
import { isVercelRuntime } from './ledger.ts';

export type SkillPermission =
  | 'read_files'
  | 'write_files'
  | 'network_access'
  | 'conversation_context'
  | 'attachments'
  | 'location';

export type SkillTrustLevel =
  | 'verified_builtin'
  | 'approved_catalog'
  | 'user_imported'
  | 'untrusted';

export type SkillCategory =
  | 'engineering'
  | 'research'
  | 'education'
  | 'location'
  | 'productivity'
  | 'security';

export interface SkillSecurityReport {
  isSafe: boolean;
  passed: boolean;
  riskLevel: 'low' | 'medium' | 'high';
  warnings: string[];
  blockedPatterns: string[];
  issues: string[];
  hasExecutableScriptAttempt: boolean;
}

export interface SkillPackageManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  category: SkillCategory;
  description: string;
  sourceUrl: string;
  trustLevel: SkillTrustLevel;
  permissions: SkillPermission[];
  content: string;
  integrityHash: string;
  compatible: boolean;
  compatibilityNote?: string;
}

export interface SkillRegistryEntry extends SkillPackageManifest {
  ownerKey?: string;
  installed: boolean;
  enabled: boolean;
  installedAt?: number;
  updatedAt?: number;
  revision?: number;
  previousSnapshot?: {
    version: string;
    content: string;
    integrityHash: string;
    permissions: SkillPermission[];
  };
  securityReport: SkillSecurityReport;
}

export class SkillValidationError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(message: string, httpStatus = 400, code = 'SKILL_VALIDATION_ERROR') {
    super(message);
    this.name = 'SkillValidationError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export const ALLOWED_V1_SKILL_PERMISSIONS = new Set<SkillPermission>([
  'read_files',
  'write_files',
  'network_access',
  'conversation_context',
  'attachments',
  'location',
]);

const MALICIOUS_SCRIPT_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /<script\b[^>]*>[\s\S]*?<\/script>/i,
    reason: 'Embedded <script> tag execution attempt',
  },
  {
    pattern: /\b(?:child_process|execSync|spawnSync|eval\s*\(|Function\s*\()/i,
    reason: 'Arbitrary code/process execution directive',
  },
  {
    pattern: /\b(?:process\.env\.[A-Z0-9_]+|localStorage\.getItem|document\.cookie)\b/i,
    reason: 'Credential or environment secret harvesting pattern',
  },
];

export function computeSkillIntegrityHash(content: string): string {
  const normalized = (content || '').replace(/\r\n/g, '\n').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function inspectSkillSecurity(
  content: string,
  requestedPermissions: SkillPermission[] = [],
): SkillSecurityReport {
  const injectionWarnings = analyzeSkillInjectionRisk(content || '');
  const blockedPatterns: string[] = [];
  let hasExecutableScriptAttempt = false;

  for (const check of MALICIOUS_SCRIPT_PATTERNS) {
    if (check.pattern.test(content || '')) {
      blockedPatterns.push(check.reason);
      hasExecutableScriptAttempt = true;
    }
  }

  const warnings = [...injectionWarnings];
  if (requestedPermissions.includes('write_files')) {
    warnings.push('Skill declares write_files permission — gated by explicit user approval.');
  }
  if (requestedPermissions.includes('network_access')) {
    warnings.push('Skill declares network_access permission — restricted to SSRF-safe public HTTPS endpoints.');
  }

  const isSafe = blockedPatterns.length === 0 && injectionWarnings.length === 0;
  const riskLevel: SkillSecurityReport['riskLevel'] =
    blockedPatterns.length > 0
      ? 'high'
      : injectionWarnings.length > 0
        ? 'medium'
        : 'low';

  return {
    isSafe,
    passed: isSafe,
    riskLevel,
    warnings,
    blockedPatterns,
    issues: [...blockedPatterns, ...injectionWarnings],
    hasExecutableScriptAttempt,
  };
}

const RAW_APPROVED_CATALOG: Array<
  Omit<SkillPackageManifest, 'integrityHash' | 'compatible'>
> = [
  {
    id: 'skill-clean-code-reviewer',
    name: 'Clean Code Reviewer',
    version: '1.2.0',
    author: 'ULTRON Core Engineering',
    category: 'engineering',
    description:
      'Flags readability bottlenecks, hidden side effects, N+1 queries, and proposes idiomatic TypeScript refactors.',
    sourceUrl: 'preset://ultron/clean-code-reviewer/SKILL.md',
    trustLevel: 'verified_builtin',
    permissions: ['conversation_context', 'attachments'],
    content: `# Clean Code Reviewer
- Flag readability bottlenecks, hidden side effects, N+1 queries, and brittle error handling.
- Propose concise, idiomatic refactors with clear before/after diffs.
- Prioritize maintainability, clear naming, and strict TypeScript types over clever one-liners.`,
  },
  {
    id: 'skill-socratic-tutor',
    name: 'Socratic Tutor',
    version: '1.1.0',
    author: 'ULTRON Education Lab',
    category: 'education',
    description:
      'Breaks unfamiliar concepts into intuitive mental models, analogies, and 1–2 guided check-for-understanding prompts.',
    sourceUrl: 'preset://ultron/socratic-tutor/SKILL.md',
    trustLevel: 'verified_builtin',
    permissions: ['conversation_context'],
    content: `# Socratic Tutor
- Break unfamiliar concepts into intuitive mental models and concrete everyday analogies.
- Check understanding with 1–2 thoughtful follow-up prompts at the end of explanations.
- Encourage active reasoning rather than dumping dense walls of jargon.`,
  },
  {
    id: 'skill-system-design-architect',
    name: 'System Design Architect',
    version: '1.3.0',
    author: 'ULTRON Core Engineering',
    category: 'engineering',
    description:
      'Structures distributed system designs around capacity estimates, data models, API contracts, and failure modes.',
    sourceUrl: 'preset://ultron/system-design-architect/SKILL.md',
    trustLevel: 'verified_builtin',
    permissions: ['conversation_context', 'attachments'],
    content: `# System Design Architect
- Structure technical designs around Requirements, Capacity Estimates, Data Model, API Contract, Bottlenecks, and Failure Modes.
- Include crisp ASCII architecture diagrams when illustrating distributed flows.
- Explicitly analyze latency, consistency vs. availability trade-offs, and observability.`,
  },
  {
    id: 'skill-location-travel-navigator',
    name: 'Location & Travel Navigator',
    version: '1.0.0',
    author: 'ULTRON Maps Intelligence',
    category: 'location',
    description:
      'Organizes place recommendations, neighborhood itineraries, transit options, and practical travel logistics.',
    sourceUrl: 'catalog://ultron/location-travel-navigator/SKILL.md',
    trustLevel: 'approved_catalog',
    permissions: ['conversation_context', 'location'],
    content: `# Location & Travel Navigator
- Group recommended places logically by neighborhood or time-of-day itinerary so the user minimizes backtracking.
- Always state distance, travel mode options, and practical visiting tips.
- Never invent ratings, phone numbers, or opening hours when relying on open geodata.`,
  },
  {
    id: 'skill-deep-research-synthesizer',
    name: 'Deep Research Synthesizer',
    version: '1.1.0',
    author: 'ULTRON Research Lab',
    category: 'research',
    description:
      'Synthesizes multi-source evidence with claim-level attribution, contradiction analysis, and explicit confidence levels.',
    sourceUrl: 'catalog://ultron/deep-research-synthesizer/SKILL.md',
    trustLevel: 'approved_catalog',
    permissions: ['conversation_context', 'network_access', 'attachments'],
    content: `# Deep Research Synthesizer
- Distinguish clearly between verified external sources and general model knowledge.
- Surface contradictions across sources rather than smoothing them over.
- Structure research reports with an Executive Summary, Evidence Matrix, Caveats, and Actionable Takeaways.`,
  },
  {
    id: 'skill-security-owasp-auditor',
    name: 'OWASP Security Auditor',
    version: '1.0.0',
    author: 'ULTRON Security Team',
    category: 'security',
    description:
      'Audits code and architectures against OWASP Top 10, SSRF, XSS, injection, and least-privilege access controls.',
    sourceUrl: 'catalog://ultron/security-owasp-auditor/SKILL.md',
    trustLevel: 'approved_catalog',
    permissions: ['conversation_context', 'attachments'],
    content: `# OWASP Security Auditor
- Audit code and API contracts for broken object-level authorization, SSRF, injection, XSS, and secret exposure.
- Classify findings by severity (Critical, High, Medium, Low) with concrete remediation code.
- Enforce defense-in-depth and strict server-side input validation.`,
  },
  {
    id: 'skill-executive-document-drafter',
    name: 'Executive Document & Proposal Drafter',
    version: '1.0.0',
    author: 'ULTRON Productivity Studio',
    category: 'productivity',
    description:
      'Drafts structured project proposals, PRDs, RFCs, and executive briefs ready for the Creation Workspace.',
    sourceUrl: 'catalog://ultron/executive-document-drafter/SKILL.md',
    trustLevel: 'approved_catalog',
    permissions: ['conversation_context', 'attachments'],
    content: `# Executive Document & Proposal Drafter
- Structure deliverables with clear headings: Objective, Scope, Timeline, Milestones, Risks, and Success Metrics.
- Write in crisp, decision-ready prose suitable for immediate export or editing in the workspace.`,
  },
];

export const APPROVED_SKILL_CATALOG: SkillPackageManifest[] = RAW_APPROVED_CATALOG.map((item) => ({
  ...item,
  integrityHash: computeSkillIntegrityHash(item.content),
  compatible: true,
}));

export function discoverApprovedSkills(params?: {
  query?: string;
  category?: string;
}): SkillPackageManifest[] {
  const q = (params?.query || '').trim().toLowerCase();
  const cat = (params?.category || '').trim().toLowerCase();

  return APPROVED_SKILL_CATALOG.filter((skill) => {
    if (cat && cat !== 'all' && skill.category !== cat) return false;
    if (!q) return true;
    const hay = `${skill.name} ${skill.description} ${skill.category} ${skill.author}`.toLowerCase();
    return hay.includes(q);
  });
}

export function inspectSkillPackage(input: {
  id?: string;
  name: string;
  version?: string;
  author?: string;
  category?: SkillCategory;
  description?: string;
  sourceUrl: string;
  permissions?: string[];
  content: string;
  expectedIntegrityHash?: string;
}): {
  manifest: SkillPackageManifest;
  securityReport: SkillSecurityReport;
  canInstall: boolean;
  rejectionReason?: string;
} {
  const cleanName = (input.name || '').trim().slice(0, 120);
  const cleanContent = (input.content || '').replace(/\r\n/g, '\n').trim();
  const cleanSourceUrl = (input.sourceUrl || '').trim().slice(0, 600);

  const rawPermissions = Array.isArray(input.permissions) ? input.permissions : ['conversation_context'];
  const unsupportedPermissions = rawPermissions.filter(
    (p) => !ALLOWED_V1_SKILL_PERMISSIONS.has(p as SkillPermission),
  );
  const normalizedPermissions: SkillPermission[] = rawPermissions.filter((p): p is SkillPermission =>
    ALLOWED_V1_SKILL_PERMISSIONS.has(p as SkillPermission),
  );
  if (normalizedPermissions.length === 0) {
    normalizedPermissions.push('conversation_context');
  }

  const catalogMatch = APPROVED_SKILL_CATALOG.find(
    (c) => c.id === input.id || c.sourceUrl === cleanSourceUrl,
  );

  const trustLevel: SkillTrustLevel = catalogMatch
    ? catalogMatch.trustLevel
    : cleanSourceUrl.startsWith('https://raw.githubusercontent.com/') ||
        cleanSourceUrl.startsWith('https://github.com/')
      ? 'user_imported'
      : 'untrusted';

  const computedHash = computeSkillIntegrityHash(cleanContent);
  const securityReport = inspectSkillSecurity(cleanContent, normalizedPermissions);
  const compatible =
    cleanName.length >= 2 &&
    cleanContent.length >= 10 &&
    cleanContent.length <= 24_000 &&
    unsupportedPermissions.length === 0;

  let rejectionReason: string | undefined;
  if (!cleanName || cleanName.length < 2) {
    rejectionReason = 'Skill package must have a valid name (at least 2 characters).';
  } else if (cleanContent.length < 10) {
    rejectionReason = 'Skill package content is too short or empty.';
  } else if (cleanContent.length > 24_000) {
    rejectionReason = 'Skill package exceeds the 24,000-character safety budget.';
  } else if (unsupportedPermissions.length > 0) {
    rejectionReason = `Skill requests unsupported permissions: ${unsupportedPermissions.join(', ')}`;
  } else if (
    typeof input.expectedIntegrityHash === 'string' &&
    input.expectedIntegrityHash.trim().length > 0 &&
    input.expectedIntegrityHash.trim() !== computedHash
  ) {
    rejectionReason = `Skill integrity hash mismatch (expected ${input.expectedIntegrityHash.trim().slice(0, 12)}, got ${computedHash.slice(0, 12)}).`;
  } else if (securityReport.hasExecutableScriptAttempt || !securityReport.isSafe) {
    const reasons =
      securityReport.issues.length > 0
        ? securityReport.issues.join('; ')
        : securityReport.blockedPatterns.join('; ');
    rejectionReason = `Skill blocked by security policy: ${reasons}`;
  }

  const manifest: SkillPackageManifest = {
    id:
      (input.id ? input.id.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 96) : '') ||
      catalogMatch?.id ||
      `skill-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
    name: cleanName || 'Unnamed Skill',
    version: (input.version || catalogMatch?.version || '1.0.0').slice(0, 32),
    author: (input.author || catalogMatch?.author || 'Community Contributor').slice(0, 80),
    category: input.category || catalogMatch?.category || 'productivity',
    description:
      (input.description || catalogMatch?.description || cleanContent.split('\n')[0] || '')
        .replace(/^#+\s*/, '')
        .slice(0, 240),
    sourceUrl: cleanSourceUrl,
    trustLevel,
    permissions: normalizedPermissions,
    content: cleanContent,
    integrityHash: computedHash,
    compatible,
    ...(rejectionReason ? { compatibilityNote: rejectionReason } : {}),
  };

  return {
    manifest,
    securityReport,
    canInstall: compatible && !rejectionReason && securityReport.isSafe,
    ...(rejectionReason ? { rejectionReason } : {}),
  };
}

export interface ConcurrencyExpectation {
  expectedVersion?: string;
  expectedUpdatedAt?: number;
  expectedRevision?: number;
}

/**
 * Caller-scoped Skill Lifecycle Manager supporting install, enable, disable,
 * update, rollback, uninstall, optimistic concurrency control, and disk persistence.
 * Skills are declarative Markdown instruction packages ONLY; server-side code execution is never allowed.
 */
export class SkillLifecycleRegistry {
  private readonly entries = new Map<string, SkillRegistryEntry>();
  private readonly ownerKey: string;
  private readonly persistFilePath?: string;

  constructor(
    preloadBuiltIns = true,
    options?: {
      ownerKey?: string;
      persistFilePath?: string;
    },
  ) {
    this.ownerKey = options?.ownerKey || 'anonymous';
    this.persistFilePath = options?.persistFilePath;

    const loadedFromDisk = this.loadFromDisk();
    if (!loadedFromDisk && preloadBuiltIns) {
      const now = Date.now();
      for (const item of APPROVED_SKILL_CATALOG) {
        if (item.trustLevel === 'verified_builtin') {
          this.entries.set(item.id, {
            ...item,
            ownerKey: this.ownerKey,
            installed: true,
            enabled: false,
            installedAt: now,
            updatedAt: now,
            revision: 1,
            securityReport: inspectSkillSecurity(item.content, item.permissions),
          });
        }
      }
      this.saveToDisk();
    }
  }

  private loadFromDisk(): boolean {
    if (!this.persistFilePath) return false;
    try {
      if (!fs.existsSync(this.persistFilePath)) return false;
      const raw = fs.readFileSync(this.persistFilePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        ownerKey?: string;
        entries?: SkillRegistryEntry[];
      };
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
        return false;
      }
      if (parsed.ownerKey && parsed.ownerKey !== this.ownerKey) {
        return false;
      }
      this.replaceEntries(parsed.entries);
      return this.entries.size > 0;
    } catch {
      return false;
    }
  }

  hydrateFromCloud(entries: unknown): void {
    if (!Array.isArray(entries)) {
      throw new SkillValidationError(
        'Persisted skill data is malformed and could not be loaded.',
        500,
        'INVALID_SKILL_CLOUD_STATE',
      );
    }
    this.replaceEntries(entries);
  }

  private replaceEntries(entries: unknown[]): void {
    this.entries.clear();
    for (const rawEntry of entries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      if (
        typeof entry.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,120}$/.test(entry.id) ||
        typeof entry.name !== 'string' ||
        typeof entry.version !== 'string' ||
        typeof entry.author !== 'string' ||
        typeof entry.description !== 'string' ||
        typeof entry.sourceUrl !== 'string' ||
        typeof entry.content !== 'string' ||
        typeof entry.integrityHash !== 'string' ||
        typeof entry.compatible !== 'boolean' ||
        typeof entry.installed !== 'boolean' ||
        typeof entry.enabled !== 'boolean' ||
        !Array.isArray(entry.permissions)
      ) {
        continue;
      }
      if (entry.ownerKey && entry.ownerKey !== this.ownerKey) continue;
      if (
        entry.category !== 'engineering' &&
        entry.category !== 'research' &&
        entry.category !== 'education' &&
        entry.category !== 'location' &&
        entry.category !== 'productivity' &&
        entry.category !== 'security'
      ) {
        continue;
      }
      if (
        entry.trustLevel !== 'verified_builtin' &&
        entry.trustLevel !== 'approved_catalog' &&
        entry.trustLevel !== 'user_imported' &&
        entry.trustLevel !== 'untrusted'
      ) {
        continue;
      }
      const content = entry.content;
      const permissions = entry.permissions.filter(
        (permission): permission is SkillPermission =>
          typeof permission === 'string' &&
          ALLOWED_V1_SKILL_PERMISSIONS.has(permission as SkillPermission),
      );
      if (computeSkillIntegrityHash(content) !== entry.integrityHash) continue;
      const secReport = inspectSkillSecurity(content, permissions);
      if (!secReport.isSafe || secReport.hasExecutableScriptAttempt) continue;
      let previousSnapshot: SkillRegistryEntry['previousSnapshot'];
      if (entry.previousSnapshot && typeof entry.previousSnapshot === 'object') {
        const snapshot = entry.previousSnapshot as Record<string, unknown>;
        if (
          typeof snapshot.version === 'string' &&
          typeof snapshot.content === 'string' &&
          typeof snapshot.integrityHash === 'string' &&
          Array.isArray(snapshot.permissions)
        ) {
          const snapshotPermissions = snapshot.permissions.filter(
            (permission): permission is SkillPermission =>
              typeof permission === 'string' &&
              ALLOWED_V1_SKILL_PERMISSIONS.has(permission as SkillPermission),
          );
          const snapshotSecurity = inspectSkillSecurity(snapshot.content, snapshotPermissions);
          if (
            computeSkillIntegrityHash(snapshot.content) === snapshot.integrityHash &&
            snapshotSecurity.isSafe &&
            !snapshotSecurity.hasExecutableScriptAttempt
          ) {
            previousSnapshot = {
              version: snapshot.version,
              content: snapshot.content,
              integrityHash: snapshot.integrityHash,
              permissions: snapshotPermissions,
            };
          }
        }
      }
      const normalized: SkillRegistryEntry = {
        id: entry.id,
        name: entry.name,
        version: entry.version,
        author: entry.author,
        category: entry.category,
        description: entry.description,
        sourceUrl: entry.sourceUrl,
        trustLevel: entry.trustLevel,
        permissions,
        content,
        integrityHash: entry.integrityHash,
        compatible: entry.compatible,
        ...(typeof entry.compatibilityNote === 'string'
          ? { compatibilityNote: entry.compatibilityNote }
          : {}),
        ownerKey: this.ownerKey,
        installed: entry.installed,
        enabled: entry.enabled,
        ...(typeof entry.installedAt === 'number' ? { installedAt: entry.installedAt } : {}),
        ...(typeof entry.updatedAt === 'number' ? { updatedAt: entry.updatedAt } : {}),
        ...(previousSnapshot ? { previousSnapshot } : {}),
        revision:
          typeof entry.revision === 'number' && Number.isFinite(entry.revision)
            ? entry.revision
            : 1,
        securityReport: secReport,
      };
      this.entries.set(normalized.id, normalized);
    }
  }

  private saveToDisk(): void {
    if (!this.persistFilePath) return;
    try {
      const dir = path.dirname(this.persistFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tempPath = `${this.persistFilePath}.${process.pid}.${Date.now()}.tmp`;
      const payload = JSON.stringify(
        {
          ownerKey: this.ownerKey,
          updatedAt: Date.now(),
          entries: Array.from(this.entries.values()),
        },
        null,
        2,
      );
      fs.writeFileSync(tempPath, payload, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tempPath, this.persistFilePath);
    } catch {
      // Non-fatal if running on a read-only filesystem
    }
  }

  private assertConcurrency(existing: SkillRegistryEntry, expectation?: ConcurrencyExpectation): void {
    if (!expectation) return;
    if (
      expectation.expectedVersion !== undefined &&
      expectation.expectedVersion !== existing.version
    ) {
      throw new SkillValidationError(
        `Skill "${existing.id}" was modified concurrently (expected version ${expectation.expectedVersion}, current is ${existing.version}).`,
        409,
        'SKILL_CONCURRENCY_CONFLICT',
      );
    }
    if (
      expectation.expectedUpdatedAt !== undefined &&
      expectation.expectedUpdatedAt !== existing.updatedAt
    ) {
      throw new SkillValidationError(
        `Skill "${existing.id}" was modified concurrently (stale updatedAt timestamp).`,
        409,
        'SKILL_CONCURRENCY_CONFLICT',
      );
    }
    if (
      expectation.expectedRevision !== undefined &&
      expectation.expectedRevision !== (existing.revision ?? 1)
    ) {
      throw new SkillValidationError(
        `Skill "${existing.id}" was modified concurrently (expected revision ${expectation.expectedRevision}, current is ${existing.revision ?? 1}).`,
        409,
        'SKILL_CONCURRENCY_CONFLICT',
      );
    }
  }

  listInstalled(): SkillRegistryEntry[] {
    return Array.from(this.entries.values());
  }

  getSkill(id: string): SkillRegistryEntry | undefined {
    return this.entries.get(id);
  }

  async persistToCloud(): Promise<void> {
    if (!isVercelRuntime()) this.saveToDisk();
    await saveSkillsEnvelopeCloud(this.ownerKey, {
      entries: this.listInstalled(),
    });
  }

  install(
    input: Parameters<typeof inspectSkillPackage>[0],
    enableImmediately = true,
  ): SkillRegistryEntry {
    const inspection = inspectSkillPackage(input);
    if (!inspection.canInstall) {
      throw new SkillValidationError(
        inspection.rejectionReason || 'Skill package failed validation.',
        400,
        'SKILL_REJECTED',
      );
    }
    const now = Date.now();
    const existing = this.entries.get(inspection.manifest.id);
    const entry: SkillRegistryEntry = {
      ...inspection.manifest,
      ownerKey: this.ownerKey,
      installed: true,
      enabled: enableImmediately,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
      revision: (existing?.revision ?? 0) + 1,
      ...(existing
        ? {
            previousSnapshot: {
              version: existing.version,
              content: existing.content,
              integrityHash: existing.integrityHash,
              permissions: existing.permissions,
            },
          }
        : {}),
      securityReport: inspection.securityReport,
    };
    this.entries.set(entry.id, entry);
    this.saveToDisk();
    return entry;
  }

  setEnabled(
    id: string,
    enabled: boolean,
    expectation?: ConcurrencyExpectation,
  ): SkillRegistryEntry {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new SkillValidationError(`Skill "${id}" is not installed.`, 404, 'SKILL_NOT_FOUND');
    }
    this.assertConcurrency(existing, expectation);
    const integrity = this.validateIntegrity(id);
    if (!integrity.valid) {
      throw new SkillValidationError(
        `Cannot enable skill "${id}": ${integrity.reason}`,
        400,
        'SKILL_INTEGRITY_ERROR',
      );
    }
    const updated: SkillRegistryEntry = {
      ...existing,
      enabled,
      updatedAt: Date.now(),
      revision: (existing.revision ?? 1) + 1,
    };
    this.entries.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  update(
    id: string,
    patch: {
      version: string;
      content: string;
      permissions?: SkillPermission[];
      expectedIntegrityHash?: string;
    },
    expectation?: ConcurrencyExpectation,
  ): SkillRegistryEntry {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new SkillValidationError(`Skill "${id}" is not installed.`, 404, 'SKILL_NOT_FOUND');
    }
    this.assertConcurrency(existing, expectation);
    const inspection = inspectSkillPackage({
      id: existing.id,
      name: existing.name,
      version: patch.version,
      author: existing.author,
      category: existing.category,
      description: existing.description,
      sourceUrl: existing.sourceUrl,
      permissions: patch.permissions ?? existing.permissions,
      content: patch.content,
      expectedIntegrityHash: patch.expectedIntegrityHash,
    });
    if (!inspection.canInstall) {
      throw new SkillValidationError(
        inspection.rejectionReason || 'Skill update failed security validation.',
        400,
        'SKILL_UPDATE_REJECTED',
      );
    }
    const updated: SkillRegistryEntry = {
      ...existing,
      version: inspection.manifest.version,
      content: inspection.manifest.content,
      permissions: inspection.manifest.permissions,
      integrityHash: inspection.manifest.integrityHash,
      updatedAt: Date.now(),
      revision: (existing.revision ?? 1) + 1,
      previousSnapshot: {
        version: existing.version,
        content: existing.content,
        integrityHash: existing.integrityHash,
        permissions: existing.permissions,
      },
      securityReport: inspection.securityReport,
    };
    this.entries.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  rollback(id: string, expectation?: ConcurrencyExpectation): SkillRegistryEntry {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new SkillValidationError(`Skill "${id}" is not installed.`, 404, 'SKILL_NOT_FOUND');
    }
    this.assertConcurrency(existing, expectation);
    if (!existing.previousSnapshot) {
      throw new SkillValidationError(
        `No previous version snapshot available to roll back skill "${id}".`,
        400,
        'SKILL_NO_SNAPSHOT',
      );
    }
    const snap = existing.previousSnapshot;
    const snapHash = computeSkillIntegrityHash(snap.content);
    if (snapHash !== snap.integrityHash) {
      throw new SkillValidationError(
        `Previous snapshot for skill "${id}" failed integrity verification.`,
        400,
        'SKILL_INTEGRITY_ERROR',
      );
    }
    const restored: SkillRegistryEntry = {
      ...existing,
      version: snap.version,
      content: snap.content,
      integrityHash: snap.integrityHash,
      permissions: snap.permissions,
      updatedAt: Date.now(),
      revision: (existing.revision ?? 1) + 1,
      previousSnapshot: undefined,
      securityReport: inspectSkillSecurity(snap.content, snap.permissions),
    };
    this.entries.set(id, restored);
    this.saveToDisk();
    return restored;
  }

  uninstall(id: string, expectation?: ConcurrencyExpectation): boolean {
    const existing = this.entries.get(id);
    if (!existing) return false;
    this.assertConcurrency(existing, expectation);
    if (existing.trustLevel === 'verified_builtin') {
      // Built-in starter skills can be disabled rather than permanently deleted
      this.entries.set(id, {
        ...existing,
        enabled: false,
        updatedAt: Date.now(),
        revision: (existing.revision ?? 1) + 1,
      });
      this.saveToDisk();
      return true;
    }
    const removed = this.entries.delete(id);
    if (removed) {
      this.saveToDisk();
    }
    return removed;
  }

  validateIntegrity(id: string): { valid: boolean; reason?: string } {
    const existing = this.entries.get(id);
    if (!existing) return { valid: false, reason: 'Skill not found' };
    const actualHash = computeSkillIntegrityHash(existing.content);
    if (actualHash !== existing.integrityHash) {
      return {
        valid: false,
        reason: `Integrity hash mismatch (expected ${existing.integrityHash.slice(0, 12)}, got ${actualHash.slice(0, 12)})`,
      };
    }
    return { valid: true };
  }
}

let skillStoreBaseDir = ((process.env.VERCEL === '1' || process.env.VERCEL === 'true') ? path.join('/tmp', '.ultron-skills-store') : path.resolve(process.cwd(), '.ultron-skills-store'));
const callerSkillRegistries = new Map<string, SkillLifecycleRegistry>();

function callerKeyToSafeFilename(callerKey: string): string {
  const hash = crypto.createHash('sha256').update(callerKey, 'utf8').digest('hex').slice(0, 32);
  const prefix = callerKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
  return `${prefix}_${hash}.json`;
}

export function getCallerSkillRegistry(callerKey: string): SkillLifecycleRegistry {
  const normalizedCaller = (callerKey || '').trim();
  if (!normalizedCaller) {
    throw new SkillValidationError('Authenticated caller identity is required.', 401, 'SKILL_AUTH_REQUIRED');
  }
  const existing = callerSkillRegistries.get(normalizedCaller);
  if (existing) {
    return existing;
  }
  const persistFilePath = isVercelRuntime()
    ? undefined
    : path.join(skillStoreBaseDir, callerKeyToSafeFilename(normalizedCaller));
  const registry = new SkillLifecycleRegistry(true, {
    ownerKey: normalizedCaller,
    persistFilePath,
  });
  callerSkillRegistries.set(normalizedCaller, registry);
  return registry;
}

export function configureSkillStoreDirForTesting(customDir?: string): void {
  callerSkillRegistries.clear();
  skillStoreBaseDir = customDir
    ? path.resolve(customDir)
    : ((process.env.VERCEL === '1' || process.env.VERCEL === 'true') ? path.join('/tmp', '.ultron-skills-store') : path.resolve(process.cwd(), '.ultron-skills-store'));
}

export function reloadSkillStoreFromDisk(): void {
  callerSkillRegistries.clear();
}

export async function getCallerSkillRegistryAsync(callerKey: string): Promise<SkillLifecycleRegistry> {
  const registry = getCallerSkillRegistry(callerKey);
  const cloudState = await loadSkillsEnvelopeCloud<{ entries?: SkillRegistryEntry[] }>(callerKey);
  if (cloudState) registry.hydrateFromCloud(cloudState.entries);
  return registry;
}
