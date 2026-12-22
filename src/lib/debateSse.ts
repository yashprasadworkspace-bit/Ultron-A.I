import type { ActiveTurnIndicator } from '../components/ThinkingBar';
import type {
  AttachmentContextReport,
  AttachmentContextReportItem,
  CapabilityBadgeUI,
  CouncilMemberId,
  GroundedCitation,
  MapPayloadUI,
  MediaType,
  PlaceResultCardUI,
  ResearchGroundingReport,
  ResearchGroundingStatus,
  RouteSummaryResultUI,
  TaskCompletionReportUI,
  TaskPlanUI,
  TaskStepUI,
  ThinkingStep,
} from '../types/ultron';
import { inferMemberId } from './voiceEngine';

export interface DebateStreamReducerState {
  liveStage: string;
  thinkingLabel: string;
  thinkingSteps: ThinkingStep[];
  activeReasoningIds: CouncilMemberId[];
  activeTurns: ActiveTurnIndicator[];
  citations: GroundedCitation[];
  usedMemories: string[];
  accumulatedText: string;
  mediaType: MediaType;
  mediaPayload?: string;
  mediaBadge?: string;
  fallbackUsed: boolean;
  groundingRequested?: boolean;
  groundingUsed?: boolean;
  groundingUnavailable?: boolean;
  judgeGroundingUnavailable?: boolean;
  groundingNotice?: string;
  researchReport?: ResearchGroundingReport;
  attachmentReport?: AttachmentContextReport;
  capabilityBadges?: CapabilityBadgeUI[];
  taskPlan?: TaskPlanUI;
  mapPayload?: MapPayloadUI;
}

export interface StreamingCouncilVoiceCue {
  speakerId: CouncilMemberId;
  role: string;
  round?: 1 | 2;
  replyTo?: string;
  turnId?: string;
  summary: string;
}

export interface DebateSseSideEffects {
  enqueueCouncilStep?: StreamingCouncilVoiceCue;
  resetReveal?: boolean;
  initVoiceSession?: boolean;
  deltaPiece?: string;
  streamVoiceCumulativeText?: string;
  finishVoiceWithText?: string;
  doneFullText?: string;
  firstTokenStage?: string;
  errorMessage?: string;
  errorCode?: string;
  canRetryWithoutWebSearch?: boolean;
}

function parseCouncilMemberId(rawId: unknown, role: string): CouncilMemberId | undefined {
  if (
    rawId === 'logic' ||
    rawId === 'challenger' ||
    rawId === 'verifier' ||
    rawId === 'judge' ||
    rawId === 'fast'
  ) {
    return rawId;
  }
  if (role) {
    return inferMemberId(role);
  }
  return undefined;
}

function parseRound(rawRound: unknown): 1 | 2 | undefined {
  if (rawRound === 1) return 1;
  if (rawRound === 2) return 2;
  return undefined;
}

export function stepTurnKey(step: ThinkingStep): string {
  const id = step.id || (step.role ? inferMemberId(step.role) : undefined);
  if (step.turnId && step.turnId.trim()) return step.turnId.trim();
  if (id === 'judge') return 'judge-verdict';
  if (id) return `r${step.round ?? 1}-${id}`;
  return `${step.round ?? 1}-${step.role}`;
}

/**
 * Normalizes both wrapped `{ step: ThinkingStep }` and flat orchestrator
 * `model_done` payloads `{ turnId, id, role, model, round, replyTo, summary, text, fallbackUsed, citations }`.
 */
export function normalizeModelDoneStep(
  parsed: Record<string, unknown>,
): ThinkingStep | undefined {
  const candidate =
    parsed.step && typeof parsed.step === 'object'
      ? (parsed.step as Record<string, unknown>)
      : parsed;

  const role = typeof candidate.role === 'string' ? candidate.role.trim() : '';
  const id = parseCouncilMemberId(candidate.id, role);
  const round = parseRound(candidate.round);
  const summaryFromField =
    typeof candidate.summary === 'string' ? candidate.summary : '';
  const textFallback = typeof candidate.text === 'string' ? candidate.text : '';
  const summary = summaryFromField.trim() ? summaryFromField : textFallback;
  const model = typeof candidate.model === 'string' ? candidate.model : '';
  const replyTo =
    typeof candidate.replyTo === 'string' && candidate.replyTo.trim()
      ? candidate.replyTo.trim()
      : undefined;

  if (!role && !id) {
    return undefined;
  }

  const resolvedRole =
    role ||
    (id === 'judge'
      ? 'Final Judge (Ultron)'
      : id === 'challenger'
        ? 'Critical Challenger'
        : id === 'verifier'
          ? 'Fact & Code Verifier'
          : id === 'fast'
            ? 'Direct AI'
            : 'Logic Checker');

  const turnId =
    typeof candidate.turnId === 'string' && candidate.turnId.trim()
      ? candidate.turnId.trim()
      : id === 'judge'
        ? 'judge-verdict'
        : id
          ? `r${round ?? 1}-${id}`
          : undefined;

  const citations = Array.isArray(candidate.citations)
    ? (candidate.citations as GroundedCitation[])
    : undefined;

  return {
    ...(turnId ? { turnId } : {}),
    ...(id ? { id } : {}),
    role: resolvedRole,
    model,
    summary,
    ...(round ? { round } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(candidate.fallbackUsed === true ? { fallbackUsed: true } : {}),
    ...(citations && citations.length > 0 ? { citations } : {}),
  };
}

export function extractTraceSteps(parsed: Record<string, unknown>): ThinkingStep[] {
  if (Array.isArray(parsed.thinkingSteps)) {
    return parsed.thinkingSteps as ThinkingStep[];
  }
  if (Array.isArray(parsed.steps)) {
    return parsed.steps as ThinkingStep[];
  }
  return [];
}

function parseResearchStatus(raw: unknown): ResearchGroundingStatus | undefined {
  if (
    raw === 'grounded' ||
    raw === 'grounded_no_sources' ||
    raw === 'partial' ||
    raw === 'unavailable' ||
    raw === 'not_requested'
  ) {
    return raw;
  }
  return undefined;
}

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeResearchReport(raw: unknown): ResearchGroundingReport | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const status = parseResearchStatus(obj.status);
  if (!status) return undefined;
  return {
    status,
    searchExecuted: obj.searchExecuted === true,
    searchQueries: parseStringArray(obj.searchQueries),
    verifiedSourceCount:
      typeof obj.verifiedSourceCount === 'number' && Number.isFinite(obj.verifiedSourceCount)
        ? obj.verifiedSourceCount
        : 0,
    duplicateSourcesFiltered:
      typeof obj.duplicateSourcesFiltered === 'number' &&
      Number.isFinite(obj.duplicateSourcesFiltered)
        ? obj.duplicateSourcesFiltered
        : 0,
    unsafeSourcesRejected:
      typeof obj.unsafeSourcesRejected === 'number' && Number.isFinite(obj.unsafeSourcesRejected)
        ? obj.unsafeSourcesRejected
        : 0,
    supportedClaimCount:
      typeof obj.supportedClaimCount === 'number' && Number.isFinite(obj.supportedClaimCount)
        ? obj.supportedClaimCount
        : 0,
    unverifiedUrlsInText: parseStringArray(obj.unverifiedUrlsInText),
    retrievedEvidenceDomains: parseStringArray(obj.retrievedEvidenceDomains),
    attachedUrlSources: parseStringArray(obj.attachedUrlSources),
  };
}

function normalizeAttachmentReport(raw: unknown): AttachmentContextReport | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: AttachmentContextReportItem[] = rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      name: typeof entry.name === 'string' ? entry.name : 'Attachment',
      type: entry.type === 'url' ? 'url' : 'file',
      kind:
        entry.kind === 'image' ||
        entry.kind === 'image_placeholder' ||
        entry.kind === 'pdf' ||
        entry.kind === 'docx' ||
        entry.kind === 'text' ||
        entry.kind === 'code' ||
        entry.kind === 'url'
          ? entry.kind
          : 'text',
      ...(typeof entry.mimeType === 'string' ? { mimeType: entry.mimeType } : {}),
      ...(typeof entry.width === 'number' ? { width: entry.width } : {}),
      ...(typeof entry.height === 'number' ? { height: entry.height } : {}),
      ...(typeof entry.pageCount === 'number' ? { pageCount: entry.pageCount } : {}),
      ...(typeof entry.sectionCount === 'number' ? { sectionCount: entry.sectionCount } : {}),
      originalChars: typeof entry.originalChars === 'number' ? entry.originalChars : 0,
      includedChars: typeof entry.includedChars === 'number' ? entry.includedChars : 0,
      omittedChars: typeof entry.omittedChars === 'number' ? entry.omittedChars : 0,
      truncated: entry.truncated === true,
      omittedCompletely: entry.omittedCompletely === true,
      ...(typeof entry.imageBytesDelivered === 'boolean'
        ? { imageBytesDelivered: entry.imageBytesDelivered }
        : {}),
      ...(Array.isArray(entry.warnings)
        ? { warnings: parseStringArray(entry.warnings) }
        : {}),
    }));

  return {
    totalAttachments:
      typeof obj.totalAttachments === 'number' ? obj.totalAttachments : items.length,
    validatedImagesCount:
      typeof obj.validatedImagesCount === 'number' ? obj.validatedImagesCount : 0,
    placeholderImagesCount:
      typeof obj.placeholderImagesCount === 'number' ? obj.placeholderImagesCount : 0,
    documentsCount: typeof obj.documentsCount === 'number' ? obj.documentsCount : 0,
    urlsCount: typeof obj.urlsCount === 'number' ? obj.urlsCount : 0,
    truncatedCount: typeof obj.truncatedCount === 'number' ? obj.truncatedCount : 0,
    omittedCount: typeof obj.omittedCount === 'number' ? obj.omittedCount : 0,
    imageUnderstandingUsed: obj.imageUnderstandingUsed === true,
    warnings: parseStringArray(obj.warnings),
    items,
  };
}

function normalizeCapabilityBadges(raw: unknown): CapabilityBadgeUI[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const badges: CapabilityBadgeUI[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const cap = typeof obj.capability === 'string' ? obj.capability.trim() : '';
    if (!cap) continue;
    const intent = typeof obj.intent === 'string' ? obj.intent.trim() : undefined;
    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim()
        : intent || cap.replace(/_/g, ' ');
    const toolsUsed = Array.isArray(obj.toolsUsed)
      ? obj.toolsUsed.filter((t): t is string => typeof t === 'string')
      : undefined;
    const risk = obj.risk === 'consequential' ? 'consequential' : obj.risk === 'safe' ? 'safe' : undefined;
    const isUnsupported = cap === 'unsupported_external' || obj.supported === false;
    badges.push({
      capability: cap,
      label,
      ...(intent ? { intent } : {}),
      ...(toolsUsed ? { toolsUsed } : {}),
      ...(risk ? { risk } : {}),
      active: obj.active !== undefined ? obj.active === true : !isUnsupported,
      supported: !isUnsupported,
      ...(typeof obj.reason === 'string' ? { reason: obj.reason } : {}),
    });
  }
  return badges.length > 0 ? badges : undefined;
}

function normalizeTaskStep(raw: unknown): TaskStepUI | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return undefined;
  const statusRaw = obj.status;
  const status: TaskStepUI['status'] =
    statusRaw === 'pending' ||
    statusRaw === 'running' ||
    statusRaw === 'waiting_approval' ||
    statusRaw === 'paused' ||
    statusRaw === 'completed' ||
    statusRaw === 'failed' ||
    statusRaw === 'cancelled' ||
    statusRaw === 'unknown_outcome'
      ? statusRaw
      : 'pending';
  const risk: TaskStepUI['risk'] = obj.risk === 'safe' ? 'safe' : 'consequential';
  const capability =
    typeof obj.capability === 'string' && obj.capability.trim()
      ? obj.capability.trim()
      : undefined;
  const dependsOn = Array.isArray(obj.dependsOn)
    ? obj.dependsOn
        .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
        .map((d) => d.trim())
    : undefined;
  const reconciledBy =
    obj.reconciledBy === 'server_ledger' ||
    obj.reconciledBy === 'state_probe' ||
    obj.reconciledBy === 'manual_failure_ack'
      ? obj.reconciledBy
      : undefined;

  return {
    id: obj.id,
    title: typeof obj.title === 'string' ? obj.title : 'Step',
    description: typeof obj.description === 'string' ? obj.description : '',
    actionType: typeof obj.actionType === 'string' ? obj.actionType : 'action',
    ...(capability ? { capability } : {}),
    ...(typeof obj.executable === 'boolean' ? { executable: obj.executable } : {}),
    ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
    risk,
    status,
    params:
      obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
        ? (obj.params as Record<string, unknown>)
        : {},
    ...(typeof obj.result === 'string' ? { result: obj.result } : {}),
    ...(typeof obj.error === 'string' ? { error: obj.error } : {}),
    ...(typeof obj.retryCount === 'number' ? { retryCount: obj.retryCount } : {}),
    ...(typeof obj.maxRetries === 'number' ? { maxRetries: obj.maxRetries } : {}),
    ...(typeof obj.approvalToken === 'string' ? { approvalToken: obj.approvalToken } : {}),
    ...(typeof obj.approvalExpiresAt === 'number'
      ? { approvalExpiresAt: obj.approvalExpiresAt }
      : {}),
    ...(typeof obj.executionReceipt === 'string'
      ? { executionReceipt: obj.executionReceipt }
      : {}),
    ...(reconciledBy ? { reconciledBy } : {}),
    ...(typeof obj.startedAt === 'number' ? { startedAt: obj.startedAt } : {}),
    ...(typeof obj.completedAt === 'number' ? { completedAt: obj.completedAt } : {}),
    ...(typeof obj.updatedAt === 'number' ? { updatedAt: obj.updatedAt } : {}),
  };
}

function normalizeCompletionReport(raw: unknown): TaskCompletionReportUI | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const accomplished = Array.isArray(obj.accomplished)
    ? obj.accomplished.filter((x): x is string => typeof x === 'string')
    : undefined;
  const outputsProduced = Array.isArray(obj.outputsProduced)
    ? obj.outputsProduced.filter((x): x is string => typeof x === 'string')
    : undefined;
  const failures = Array.isArray(obj.failures)
    ? obj.failures.filter((x): x is string => typeof x === 'string')
    : undefined;
  const remainingWork = Array.isArray(obj.remainingWork)
    ? obj.remainingWork.filter((x): x is string => typeof x === 'string')
    : undefined;

  if (typeof obj.summary !== 'string' && !accomplished && !failures && !remainingWork) {
    return undefined;
  }

  const statusRaw = obj.status;
  const status: TaskCompletionReportUI['status'] =
    statusRaw === 'planning' ||
    statusRaw === 'running' ||
    statusRaw === 'waiting_approval' ||
    statusRaw === 'paused' ||
    statusRaw === 'completed' ||
    statusRaw === 'failed' ||
    statusRaw === 'cancelled'
      ? statusRaw
      : failures && failures.length > 0
        ? 'failed'
        : 'completed';

  const completedSteps =
    typeof obj.completedSteps === 'number'
      ? obj.completedSteps
      : accomplished
        ? accomplished.length
        : 0;
  const failedSteps =
    typeof obj.failedSteps === 'number' ? obj.failedSteps : failures ? failures.length : 0;
  const pendingSteps =
    typeof obj.pendingSteps === 'number'
      ? obj.pendingSteps
      : remainingWork
        ? remainingWork.length
        : 0;
  const unknownOutcomeSteps =
    typeof obj.unknownOutcomeSteps === 'number' ? obj.unknownOutcomeSteps : 0;
  const totalSteps =
    typeof obj.totalSteps === 'number'
      ? obj.totalSteps
      : completedSteps + failedSteps + pendingSteps + unknownOutcomeSteps;

  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim()
      : accomplished && accomplished.length > 0
        ? `Completed ${completedSteps} step(s): ${accomplished.join(' · ')}`
        : failures && failures.length > 0
          ? `Encountered ${failedSteps} issue(s): ${failures.join(' · ')}`
          : `Task finished (${completedSteps}/${totalSteps} steps completed).`;

  return {
    ...(typeof obj.taskId === 'string' ? { taskId: obj.taskId } : {}),
    ...(typeof obj.goal === 'string' ? { goal: obj.goal } : {}),
    status,
    completedSteps,
    failedSteps,
    unknownOutcomeSteps,
    pendingSteps,
    totalSteps,
    summary,
    ...(accomplished ? { accomplished } : {}),
    ...(outputsProduced ? { outputsProduced } : {}),
    ...(failures ? { failures } : {}),
    ...(remainingWork ? { remainingWork } : {}),
    ...(typeof obj.completedAt === 'number' ? { completedAt: obj.completedAt } : {}),
  };
}

export function normalizeTaskPlan(raw: unknown): TaskPlanUI | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.taskId !== 'string' || !obj.taskId.trim()) return undefined;
  const statusRaw = obj.status;
  const status: TaskPlanUI['status'] =
    statusRaw === 'planning' ||
    statusRaw === 'running' ||
    statusRaw === 'waiting_approval' ||
    statusRaw === 'paused' ||
    statusRaw === 'completed' ||
    statusRaw === 'failed' ||
    statusRaw === 'cancelled'
      ? statusRaw
      : 'planning';
  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  const steps = rawSteps
    .map((s) => normalizeTaskStep(s))
    .filter((s): s is TaskStepUI => Boolean(s));
  const capabilityBadges = normalizeCapabilityBadges(obj.capabilityBadges);
  const completionReport = normalizeCompletionReport(obj.completionReport);

  return {
    taskId: obj.taskId,
    ...(typeof obj.threadId === 'string' ? { threadId: obj.threadId } : {}),
    goal: typeof obj.goal === 'string' ? obj.goal : 'Task Plan',
    status,
    ...(typeof obj.planVersion === 'number' ? { planVersion: obj.planVersion } : {}),
    steps,
    currentStepIndex:
      typeof obj.currentStepIndex === 'number' ? obj.currentStepIndex : 0,
    ...(capabilityBadges ? { capabilityBadges } : {}),
    ...(typeof obj.pauseReason === 'string' ? { pauseReason: obj.pauseReason } : {}),
    ...(completionReport ? { completionReport } : {}),
    ...(typeof obj.createdAt === 'number' ? { createdAt: obj.createdAt } : {}),
    ...(typeof obj.updatedAt === 'number' ? { updatedAt: obj.updatedAt } : {}),
  };
}

export function normalizeMapPayload(raw: unknown): MapPayloadUI | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const centerRaw =
    obj.center && typeof obj.center === 'object'
      ? (obj.center as Record<string, unknown>)
      : null;
  const lat =
    centerRaw && typeof centerRaw.latitude === 'number'
      ? centerRaw.latitude
      : centerRaw && typeof centerRaw.lat === 'number'
        ? centerRaw.lat
        : NaN;
  const lng =
    centerRaw && typeof centerRaw.longitude === 'number'
      ? centerRaw.longitude
      : centerRaw && typeof centerRaw.lng === 'number'
        ? centerRaw.lng
        : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;

  const rawPlaces = Array.isArray(obj.places) ? obj.places : [];
  const places: PlaceResultCardUI[] = rawPlaces
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .map((p, idx) => {
      const coords =
        p.coordinates && typeof p.coordinates === 'object'
          ? (p.coordinates as Record<string, unknown>)
          : p.location && typeof p.location === 'object'
            ? (p.location as Record<string, unknown>)
            : {};
      const pLat =
        typeof coords.latitude === 'number'
          ? coords.latitude
          : typeof coords.lat === 'number'
            ? coords.lat
            : lat;
      const pLng =
        typeof coords.longitude === 'number'
          ? coords.longitude
          : typeof coords.lng === 'number'
            ? coords.lng
            : lng;
      const addressStr =
        typeof p.formattedAddress === 'string'
          ? p.formattedAddress
          : typeof p.address === 'string'
            ? p.address
            : '';
      const distLabel =
        typeof p.distanceLabel === 'string'
          ? p.distanceLabel
          : typeof p.distanceText === 'string'
            ? p.distanceText
            : undefined;
      const resolvedSource: PlaceResultCardUI['source'] =
        p.source === 'google_maps' || p.sourceProvider === 'google_maps'
          ? 'google_maps'
          : p.source === 'verified_geodata'
            ? 'verified_geodata'
            : 'openstreetmap';
      const allowCommercialRatings = resolvedSource === 'google_maps';

      return {
        id: typeof p.id === 'string' ? p.id : `place-${idx + 1}`,
        markerNumber: typeof p.markerNumber === 'number' ? p.markerNumber : idx + 1,
        name: typeof p.name === 'string' ? p.name : `Place ${idx + 1}`,
        category: typeof p.category === 'string' ? p.category : 'Place',
        formattedAddress: addressStr,
        coordinates: { latitude: pLat, longitude: pLng },
        ...(allowCommercialRatings && typeof p.rating === 'number' ? { rating: p.rating } : {}),
        ...(allowCommercialRatings && typeof p.userRatingCount === 'number'
          ? { userRatingCount: p.userRatingCount }
          : {}),
        ...(allowCommercialRatings && typeof p.openNow === 'boolean'
          ? { openNow: p.openNow }
          : {}),
        ...(allowCommercialRatings && typeof p.priceLevel === 'string'
          ? { priceLevel: p.priceLevel }
          : {}),
        ...(typeof p.phoneNumber === 'string'
          ? { phoneNumber: p.phoneNumber }
          : typeof p.phone === 'string'
            ? { phoneNumber: p.phone }
            : {}),
        ...(typeof p.websiteUri === 'string'
          ? { websiteUri: p.websiteUri }
          : typeof p.website === 'string'
            ? { websiteUri: p.website }
            : {}),
        ...(typeof p.distanceKm === 'number' ? { distanceKm: p.distanceKm } : {}),
        ...(distLabel ? { distanceLabel: distLabel } : {}),
        googleMapsUrl:
          typeof p.googleMapsUrl === 'string'
            ? p.googleMapsUrl
            : typeof p.externalMapsUrl === 'string'
              ? p.externalMapsUrl
              : `https://www.google.com/maps/search/?api=1&query=${pLat},${pLng}`,
        directionsUrl:
          typeof p.directionsUrl === 'string'
            ? p.directionsUrl
            : `https://www.google.com/maps/dir/?api=1&destination=${pLat},${pLng}`,
        source: resolvedSource,
        ...(typeof p.summary === 'string' ? { summary: p.summary } : {}),
      };
    });

  let route: RouteSummaryResultUI | undefined;
  if (obj.route && typeof obj.route === 'object') {
    const r = obj.route as Record<string, unknown>;
    const oCoords =
      r.originCoordinates && typeof r.originCoordinates === 'object'
        ? (r.originCoordinates as Record<string, unknown>)
        : {};
    const dCoords =
      r.destinationCoordinates && typeof r.destinationCoordinates === 'object'
        ? (r.destinationCoordinates as Record<string, unknown>)
        : {};
    const oLat =
      typeof oCoords.latitude === 'number'
        ? oCoords.latitude
        : typeof oCoords.lat === 'number'
          ? oCoords.lat
          : NaN;
    const oLng =
      typeof oCoords.longitude === 'number'
        ? oCoords.longitude
        : typeof oCoords.lng === 'number'
          ? oCoords.lng
          : NaN;
    const dLat =
      typeof dCoords.latitude === 'number'
        ? dCoords.latitude
        : typeof dCoords.lat === 'number'
          ? dCoords.lat
          : NaN;
    const dLng =
      typeof dCoords.longitude === 'number'
        ? dCoords.longitude
        : typeof dCoords.lng === 'number'
          ? dCoords.lng
          : NaN;
    if (
      Number.isFinite(oLat) &&
      Number.isFinite(oLng) &&
      Number.isFinite(dLat) &&
      Number.isFinite(dLng)
    ) {
      const rawProv = r.provenance;
      const isEst =
        typeof r.isEstimate === 'boolean'
          ? r.isEstimate
          : typeof r.isEstimatedGeodesic === 'boolean'
            ? r.isEstimatedGeodesic
            : rawProv !== 'verified_provider_route';

      const provenance: RouteSummaryResultUI['provenance'] =
        rawProv === 'verified_provider_route' ||
        rawProv === 'estimated_geodesic' ||
        rawProv === 'external_navigation_handoff'
          ? rawProv
          : isEst
            ? 'estimated_geodesic'
            : 'verified_provider_route';

      const rawGeom = Array.isArray(r.geometryCoordinates) ? r.geometryCoordinates : [];
      const geometryCoordinates =
        provenance === 'verified_provider_route'
          ? rawGeom
              .map((pt) => {
                if (!pt || typeof pt !== 'object') return null;
                const rec = pt as Record<string, unknown>;
                const gLat =
                  typeof rec.latitude === 'number'
                    ? rec.latitude
                    : typeof rec.lat === 'number'
                      ? rec.lat
                      : NaN;
                const gLng =
                  typeof rec.longitude === 'number'
                    ? rec.longitude
                    : typeof rec.lng === 'number'
                      ? rec.lng
                      : NaN;
                return Number.isFinite(gLat) && Number.isFinite(gLng)
                  ? { latitude: gLat, longitude: gLng }
                  : null;
              })
              .filter(
                (pt): pt is { latitude: number; longitude: number } => pt !== null,
              )
          : undefined;

      const resolvedRouteSource: RouteSummaryResultUI['source'] =
        r.source === 'google_maps' || r.sourceProvider === 'google_maps'
          ? 'google_maps'
          : r.source === 'openstreetmap_osrm' ||
              r.sourceProvider === 'open_source_routing'
            ? 'openstreetmap_osrm'
            : 'geodesic_estimate';

      route = {
        originLabel:
          typeof r.originLabel === 'string'
            ? r.originLabel
            : typeof r.originName === 'string'
              ? r.originName
              : 'Origin',
        destinationLabel:
          typeof r.destinationLabel === 'string'
            ? r.destinationLabel
            : typeof r.destinationName === 'string'
              ? r.destinationName
              : 'Destination',
        originCoordinates: { latitude: oLat, longitude: oLng },
        destinationCoordinates: { latitude: dLat, longitude: dLng },
        distanceKm: typeof r.distanceKm === 'number' ? r.distanceKm : 0,
        distanceLabel:
          typeof r.distanceLabel === 'string'
            ? r.distanceLabel
            : typeof r.distanceText === 'string'
              ? r.distanceText
              : '',
        durationMinutes:
          typeof r.durationMinutes === 'number' && Number.isFinite(r.durationMinutes)
            ? r.durationMinutes
            : null,
        durationLabel:
          typeof r.durationLabel === 'string'
            ? r.durationLabel
            : typeof r.durationText === 'string'
              ? r.durationText
              : '',
        travelMode:
          r.travelMode === 'walking' || r.travelMode === 'bicycling' || r.travelMode === 'transit'
            ? r.travelMode
            : 'driving',
        googleMapsDirectionsUrl:
          typeof r.googleMapsDirectionsUrl === 'string'
            ? r.googleMapsDirectionsUrl
            : `https://www.google.com/maps/dir/?api=1&origin=${oLat},${oLng}&destination=${dLat},${dLng}`,
        source: resolvedRouteSource,
        provenance,
        travelModeSupported:
          typeof r.travelModeSupported === 'boolean'
            ? r.travelModeSupported
            : provenance === 'verified_provider_route',
        isEstimate: isEst,
        ...(geometryCoordinates && geometryCoordinates.length >= 2
          ? { geometryCoordinates }
          : {}),
        ...(Array.isArray(r.stepsSummary)
          ? { stepsSummary: r.stepsSummary.filter((s): s is string => typeof s === 'string') }
          : Array.isArray(r.steps)
            ? {
                stepsSummary: (r.steps as Array<Record<string, unknown>>)
                  .map((s) => (typeof s?.instruction === 'string' ? s.instruction : ''))
                  .filter(Boolean),
              }
            : {}),
        ...(typeof r.notice === 'string' ? { notice: r.notice } : {}),
      };
    }
  }

  return {
    intent:
      obj.intent === 'nearby_search' ||
      obj.intent === 'route_directions' ||
      obj.intent === 'area_exploration'
        ? obj.intent
        : obj.kind === 'route' || obj.kind === 'places_and_route'
          ? 'route_directions'
          : 'place_search',
    query: typeof obj.query === 'string' ? obj.query : '',
    ...(typeof obj.locationLabel === 'string'
      ? { locationLabel: obj.locationLabel }
      : typeof obj.title === 'string'
        ? { locationLabel: obj.title }
        : {}),
    center: { latitude: lat, longitude: lng },
    zoom: typeof obj.zoom === 'number' ? obj.zoom : 13,
    provider:
      obj.provider === 'google_maps'
        ? 'google_maps'
        : obj.provider === 'open_source_routing'
          ? 'open_source_routing'
          : 'openstreetmap',
    attribution:
      typeof obj.attribution === 'string' ? obj.attribution : '© OpenStreetMap contributors',
    places,
    ...(route ? { route } : {}),
    externalGoogleMapsUrl:
      typeof obj.externalGoogleMapsUrl === 'string'
        ? obj.externalGoogleMapsUrl
        : typeof obj.googleMapsExploreUrl === 'string'
          ? obj.googleMapsExploreUrl
          : typeof obj.externalMapsUrl === 'string'
            ? obj.externalMapsUrl
            : `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
    ...(typeof obj.requiresUserLocationPrompt === 'boolean'
      ? { requiresUserLocationPrompt: obj.requiresUserLocationPrompt }
      : typeof obj.requiresLocationPermission === 'boolean'
        ? { requiresUserLocationPrompt: obj.requiresLocationPermission }
        : {}),
    ...(typeof obj.note === 'string'
      ? { note: obj.note }
      : typeof obj.limitationsNotice === 'string'
        ? { note: obj.limitationsNotice }
        : {}),
  };
}

export function createInitialDebateStreamState(params: {
  mode: 'normal' | 'fast' | 'debate';
  initialLabel: string;
}): DebateStreamReducerState {
  const isDebate = params.mode === 'debate';
  return {
    liveStage: isDebate ? 'Round 1 · Opening positions in Council Chat…' : 'Thinking…',
    thinkingLabel: params.initialLabel,
    thinkingSteps: [],
    activeReasoningIds: isDebate ? ['logic', 'challenger', 'verifier'] : ['fast'],
    activeTurns: isDebate
      ? [
          { turnId: 'r1-logic', id: 'logic', role: 'Proposer · Logic Checker', round: 1 },
          {
            turnId: 'r1-challenger',
            id: 'challenger',
            role: 'Challenger · Critical Skeptic',
            round: 1,
          },
          {
            turnId: 'r1-verifier',
            id: 'verifier',
            role: 'Analyst · Fact & Code Verifier',
            round: 1,
          },
        ]
      : [],
    citations: [],
    usedMemories: [],
    accumulatedText: '',
    mediaType: 'none',
    fallbackUsed: false,
  };
}

export function applyDebateSseEvent(
  prev: DebateStreamReducerState,
  eventName: string,
  parsed: Record<string, unknown>,
  options?: {
    mode?: 'normal' | 'fast' | 'debate';
    shouldStreamAutoVoice?: boolean;
    shouldIncludeDebateStepsInVoice?: boolean;
  },
): { nextState: DebateStreamReducerState; effects: DebateSseSideEffects } {
  const effects: DebateSseSideEffects = {};
  const mode = options?.mode ?? 'debate';

  if (eventName === 'model_start') {
    const role = typeof parsed.role === 'string' ? parsed.role : '';
    const id = parseCouncilMemberId(parsed.id, role);
    const round = parseRound(parsed.round);
    const modelName = typeof parsed.model === 'string' ? parsed.model : undefined;
    const replyTo = typeof parsed.replyTo === 'string' ? parsed.replyTo : undefined;
    const turnId =
      typeof parsed.turnId === 'string' && parsed.turnId.trim()
        ? parsed.turnId.trim()
        : id
          ? id === 'judge'
            ? 'judge-verdict'
            : `r${round ?? 1}-${id}`
          : undefined;

    if (!id) {
      return { nextState: prev, effects };
    }

    const nextReasoning = prev.activeReasoningIds.includes(id)
      ? prev.activeReasoningIds
      : [...prev.activeReasoningIds, id];

    const nextTurns =
      turnId && !prev.activeTurns.some((t) => t.turnId === turnId)
        ? [
            ...prev.activeTurns,
            {
              turnId,
              id,
              role,
              round,
              replyTo,
              ...(modelName ? { model: modelName } : {}),
            },
          ]
        : prev.activeTurns.map((t) =>
            turnId && t.turnId === turnId
              ? {
                  ...t,
                  role: role || t.role,
                  round: round ?? t.round,
                  replyTo: replyTo ?? t.replyTo,
                  model: modelName || t.model,
                }
              : t,
          );

    return {
      nextState: {
        ...prev,
        activeReasoningIds: nextReasoning,
        activeTurns: nextTurns,
      },
      effects,
    };
  }

  if (eventName === 'model_delta') {
    const role = typeof parsed.role === 'string' ? parsed.role : '';
    const id = parseCouncilMemberId(parsed.id, role);
    const round = parseRound(parsed.round);
    const turnId =
      typeof parsed.turnId === 'string' && parsed.turnId.trim()
        ? parsed.turnId.trim()
        : id
          ? id === 'judge'
            ? 'judge-verdict'
            : `r${round ?? 1}-${id}`
          : undefined;
    const deltaChunk = typeof parsed.text === 'string' ? parsed.text : '';
    const modelName = typeof parsed.model === 'string' ? parsed.model : undefined;
    const fallbackUsed = parsed.fallbackUsed === true;
    const replyTo = typeof parsed.replyTo === 'string' ? parsed.replyTo : undefined;

    if (!id || !turnId) {
      return { nextState: prev, effects };
    }

    const nextReasoning = prev.activeReasoningIds.includes(id)
      ? prev.activeReasoningIds
      : [...prev.activeReasoningIds, id];

    const exists = prev.activeTurns.some((t) => t.turnId === turnId);
    const nextTurns = exists
      ? prev.activeTurns.map((t) =>
          t.turnId === turnId
            ? {
                ...t,
                role: role || t.role,
                round: round ?? t.round,
                replyTo: replyTo ?? t.replyTo,
                draftText: `${t.draftText || ''}${deltaChunk}`,
                model: modelName || t.model,
                fallbackUsed: fallbackUsed ? true : t.fallbackUsed,
              }
            : t,
        )
      : [
          ...prev.activeTurns,
          {
            turnId,
            id,
            role,
            round,
            replyTo,
            draftText: deltaChunk,
            model: modelName,
            fallbackUsed,
          },
        ];

    return {
      nextState: {
        ...prev,
        activeReasoningIds: nextReasoning,
        activeTurns: nextTurns,
      },
      effects,
    };
  }

  if (eventName === 'model_reset') {
    const turnId = typeof parsed.turnId === 'string' ? parsed.turnId : undefined;
    const modelName = typeof parsed.model === 'string' ? parsed.model : undefined;
    if (!turnId) {
      return { nextState: prev, effects };
    }
    return {
      nextState: {
        ...prev,
        activeTurns: prev.activeTurns.map((t) =>
          t.turnId === turnId
            ? {
                ...t,
                draftText: '',
                ...(modelName ? { model: modelName } : {}),
                ...(parsed.fallbackUsed === true ? { fallbackUsed: true } : {}),
              }
            : t,
        ),
      },
      effects,
    };
  }

  if (eventName === 'model_done') {
    const step = normalizeModelDoneStep(parsed);
    const nextStage = typeof parsed.stage === 'string' ? parsed.stage : undefined;
    if (!step) {
      return { nextState: prev, effects };
    }

    const targetKey = stepTurnKey(step);
    const nextSteps = [
      ...prev.thinkingSteps.filter((s) => stepTurnKey(s) !== targetKey),
      step,
    ];

    if (options?.shouldIncludeDebateStepsInVoice && step.summary && step.id !== 'judge') {
      const memberId = step.id || inferMemberId(step.role);
      if (memberId !== 'judge') {
        effects.enqueueCouncilStep = {
          speakerId: memberId,
          role: step.role,
          round: step.round,
          replyTo: step.replyTo,
          turnId: step.turnId || targetKey,
          summary: step.summary,
        };
      }
    }

    const nextTurns = prev.activeTurns.filter(
      (t) => t.turnId !== (step.turnId || targetKey),
    );
    const stillActiveIds = Array.from(new Set(nextTurns.map((t) => t.id)));
    const nextActiveReasoning =
      stillActiveIds.length > 0
        ? stillActiveIds
        : step.id === 'judge' && mode === 'debate'
          ? (['judge'] as CouncilMemberId[])
          : stillActiveIds;

    return {
      nextState: {
        ...prev,
        liveStage: nextStage || prev.liveStage,
        thinkingSteps: nextSteps,
        activeTurns: nextTurns,
        activeReasoningIds: nextActiveReasoning,
        fallbackUsed: prev.fallbackUsed || step.fallbackUsed === true,
      },
      effects,
    };
  }

  if (eventName === 'citations') {
    const incoming = Array.isArray(parsed.citations)
      ? (parsed.citations as GroundedCitation[])
      : [];
    if (incoming.length > 0) {
      return {
        nextState: {
          ...prev,
          citations: incoming,
        },
        effects,
      };
    }
    return { nextState: prev, effects };
  }

  if (eventName === 'capability_badges') {
    const badges = normalizeCapabilityBadges(parsed.badges ?? parsed.capabilityBadges);
    if (!badges) return { nextState: prev, effects };
    return {
      nextState: {
        ...prev,
        capabilityBadges: badges,
      },
      effects,
    };
  }

  if (eventName === 'task_plan_created') {
    const plan = normalizeTaskPlan(parsed.taskPlan ?? parsed);
    if (!plan) return { nextState: prev, effects };
    return {
      nextState: {
        ...prev,
        taskPlan: plan,
        capabilityBadges: plan.capabilityBadges ?? prev.capabilityBadges,
      },
      effects,
    };
  }

  if (eventName === 'step_status_update') {
    if (!prev.taskPlan) return { nextState: prev, effects };
    const stepId = typeof parsed.stepId === 'string' ? parsed.stepId : '';
    if (!stepId) return { nextState: prev, effects };
    const updatedStep = normalizeTaskStep({
      ...(prev.taskPlan.steps.find((s) => s.id === stepId) || { id: stepId }),
      ...parsed,
      id: stepId,
    });
    if (!updatedStep) return { nextState: prev, effects };
    const nextPlanStatus: TaskPlanUI['status'] =
      parsed.planStatus === 'planning' ||
      parsed.planStatus === 'running' ||
      parsed.planStatus === 'waiting_approval' ||
      parsed.planStatus === 'paused' ||
      parsed.planStatus === 'completed' ||
      parsed.planStatus === 'failed' ||
      parsed.planStatus === 'cancelled'
        ? parsed.planStatus
        : prev.taskPlan.status;
    return {
      nextState: {
        ...prev,
        taskPlan: {
          ...prev.taskPlan,
          status: nextPlanStatus,
          ...(typeof parsed.planVersion === 'number'
            ? { planVersion: parsed.planVersion }
            : {}),
          steps: prev.taskPlan.steps.map((s) => (s.id === stepId ? updatedStep : s)),
        },
      },
      effects,
    };
  }

  if (eventName === 'approval_required') {
    if (!prev.taskPlan) return { nextState: prev, effects };
    const stepId = typeof parsed.stepId === 'string' ? parsed.stepId : '';
    if (!stepId) return { nextState: prev, effects };
    return {
      nextState: {
        ...prev,
        taskPlan: {
          ...prev.taskPlan,
          status: 'waiting_approval',
          ...(typeof parsed.planVersion === 'number'
            ? { planVersion: parsed.planVersion }
            : {}),
          steps: prev.taskPlan.steps.map((s) =>
            s.id === stepId
              ? {
                  ...s,
                  status: 'waiting_approval',
                  ...(typeof parsed.actionType === 'string'
                    ? { actionType: parsed.actionType }
                    : {}),
                  ...(parsed.params &&
                  typeof parsed.params === 'object' &&
                  !Array.isArray(parsed.params)
                    ? { params: parsed.params as Record<string, unknown> }
                    : {}),
                  ...(typeof parsed.approvalToken === 'string'
                    ? { approvalToken: parsed.approvalToken }
                    : {}),
                  ...(typeof parsed.expiresAt === 'number'
                    ? { approvalExpiresAt: parsed.expiresAt }
                    : {}),
                }
              : s,
          ),
        },
      },
      effects,
    };
  }

  if (eventName === 'task_completed') {
    const incomingPlan = normalizeTaskPlan(parsed.taskPlan);
    const incomingReport = normalizeCompletionReport(parsed.completionReport);
    if (incomingPlan) {
      return {
        nextState: {
          ...prev,
          taskPlan: {
            ...incomingPlan,
            ...(incomingReport ? { completionReport: incomingReport } : {}),
          },
        },
        effects,
      };
    }
    if (prev.taskPlan && incomingReport) {
      return {
        nextState: {
          ...prev,
          taskPlan: {
            ...prev.taskPlan,
            status: incomingReport.status,
            completionReport: incomingReport,
          },
        },
        effects,
      };
    }
    return { nextState: prev, effects };
  }

  if (eventName === 'reset') {
    effects.resetReveal = true;
    effects.initVoiceSession = true;
    return {
      nextState: {
        ...prev,
        accumulatedText: '',
        ...(mode !== 'debate'
          ? {
              citations: [],
              groundingUsed: undefined,
              groundingUnavailable: undefined,
              groundingNotice: undefined,
              researchReport: undefined,
            }
          : {}),
      },
      effects,
    };
  }

  if (eventName === 'status') {
    const stage = typeof parsed.stage === 'string' ? parsed.stage : '';
    const label =
      typeof parsed.label === 'string' ? parsed.label : prev.thinkingLabel;
    return {
      nextState: {
        ...prev,
        thinkingLabel: label,
        liveStage: stage,
      },
      effects,
    };
  }

  if (eventName === 'grounding_status') {
    const parsedReport = normalizeResearchReport(parsed.researchReport);
    const status = parseResearchStatus(parsed.status) ?? parsedReport?.status;
    const notice =
      typeof parsed.notice === 'string' && parsed.notice.trim()
        ? parsed.notice.trim()
        : typeof parsed.groundingNotice === 'string' && parsed.groundingNotice.trim()
          ? parsed.groundingNotice.trim()
          : prev.groundingNotice;
    const fallbackReport: ResearchGroundingReport | undefined =
      parsedReport ??
      (status
        ? {
            status,
            searchExecuted: parsed.searchExecuted === true,
            searchQueries: [],
            verifiedSourceCount:
              typeof parsed.verifiedSourceCount === 'number' ? parsed.verifiedSourceCount : 0,
            duplicateSourcesFiltered: 0,
            unsafeSourcesRejected: 0,
            supportedClaimCount: 0,
            unverifiedUrlsInText: [],
            retrievedEvidenceDomains: [],
            attachedUrlSources: [],
          }
        : prev.researchReport);

    return {
      nextState: {
        ...prev,
        groundingRequested:
          typeof parsed.requested === 'boolean'
            ? parsed.requested
            : typeof parsed.groundingRequested === 'boolean'
              ? parsed.groundingRequested
              : prev.groundingRequested,
        groundingUsed:
          typeof parsed.used === 'boolean'
            ? parsed.used
            : typeof parsed.groundingUsed === 'boolean'
              ? parsed.groundingUsed
              : prev.groundingUsed,
        groundingUnavailable:
          typeof parsed.unavailable === 'boolean'
            ? parsed.unavailable
            : typeof parsed.groundingUnavailable === 'boolean'
              ? parsed.groundingUnavailable
              : prev.groundingUnavailable,
        judgeGroundingUnavailable:
          typeof parsed.judgeGroundingUnavailable === 'boolean'
            ? parsed.judgeGroundingUnavailable
            : prev.judgeGroundingUnavailable,
        groundingNotice: notice,
        researchReport: fallbackReport,
      },
      effects,
    };
  }

  if (eventName === 'map_payload') {
    const incomingMap = normalizeMapPayload(parsed.mapPayload ?? parsed);
    if (!incomingMap) return { nextState: prev, effects };
    return {
      nextState: {
        ...prev,
        mapPayload: incomingMap,
      },
      effects,
    };
  }

  if (eventName === 'trace') {
    const steps = extractTraceSteps(parsed);
    const label =
      typeof parsed.thinkingLabel === 'string'
        ? parsed.thinkingLabel
        : prev.thinkingLabel;
    const memories = Array.isArray(parsed.usedMemories)
      ? parsed.usedMemories.filter((m): m is string => typeof m === 'string')
      : prev.usedMemories;
    const nextResearchReport =
      normalizeResearchReport(parsed.researchReport) ?? prev.researchReport;
    const nextAttachmentReport =
      normalizeAttachmentReport(parsed.attachmentReport) ?? prev.attachmentReport;
    const nextGroundingNotice =
      typeof parsed.groundingNotice === 'string' && parsed.groundingNotice.trim()
        ? parsed.groundingNotice.trim()
        : prev.groundingNotice;
    const nextCapabilityBadges =
      normalizeCapabilityBadges(parsed.capabilityBadges) ?? prev.capabilityBadges;
    const nextTaskPlan = normalizeTaskPlan(parsed.taskPlan) ?? prev.taskPlan;
    const nextMapPayload = normalizeMapPayload(parsed.mapPayload) ?? prev.mapPayload;

    return {
      nextState: {
        ...prev,
        thinkingLabel: label,
        thinkingSteps: steps,
        usedMemories: memories,
        activeReasoningIds: [],
        activeTurns: [],
        groundingRequested:
          typeof parsed.groundingRequested === 'boolean'
            ? parsed.groundingRequested
            : prev.groundingRequested,
        groundingUsed:
          typeof parsed.groundingUsed === 'boolean'
            ? parsed.groundingUsed
            : prev.groundingUsed,
        groundingUnavailable:
          typeof parsed.groundingUnavailable === 'boolean'
            ? parsed.groundingUnavailable
            : prev.groundingUnavailable,
        judgeGroundingUnavailable:
          typeof parsed.judgeGroundingUnavailable === 'boolean'
            ? parsed.judgeGroundingUnavailable
            : prev.judgeGroundingUnavailable,
        groundingNotice: nextGroundingNotice,
        researchReport: nextResearchReport,
        attachmentReport: nextAttachmentReport,
        capabilityBadges: nextCapabilityBadges,
        taskPlan: nextTaskPlan,
        mapPayload: nextMapPayload,
      },
      effects,
    };
  }

  if (eventName === 'delta') {
    const piece = typeof parsed.text === 'string' ? parsed.text : '';
    if (!piece) {
      return { nextState: prev, effects };
    }
    const nextAccumulated = prev.accumulatedText + piece;
    effects.deltaPiece = piece;
    if (options?.shouldStreamAutoVoice) {
      effects.streamVoiceCumulativeText = nextAccumulated;
    }
    if (prev.accumulatedText.length === 0 && mode !== 'debate') {
      effects.firstTokenStage = 'Drafting…';
    }
    return {
      nextState: {
        ...prev,
        accumulatedText: nextAccumulated,
        ...(prev.accumulatedText.length === 0 && mode !== 'debate'
          ? { liveStage: 'Drafting…' }
          : {}),
      },
      effects,
    };
  }

  if (eventName === 'done') {
    const nextAccumulated =
      typeof parsed.fullText === 'string' && parsed.fullText
        ? parsed.fullText
        : prev.accumulatedText;

    if (typeof parsed.fullText === 'string' && parsed.fullText) {
      effects.doneFullText = parsed.fullText;
    }
    if (options?.shouldStreamAutoVoice && nextAccumulated.trim()) {
      effects.finishVoiceWithText = nextAccumulated;
    }

    const nextSteps = Array.isArray(parsed.thinkingSteps)
      ? (parsed.thinkingSteps as ThinkingStep[])
      : prev.thinkingSteps;
    const nextLabel =
      typeof parsed.thinkingLabel === 'string'
        ? parsed.thinkingLabel
        : prev.thinkingLabel;
    const nextMemories = Array.isArray(parsed.usedMemories)
      ? parsed.usedMemories.filter((m): m is string => typeof m === 'string')
      : prev.usedMemories;
    const nextCitations = Array.isArray(parsed.citations)
      ? (parsed.citations as GroundedCitation[])
      : prev.citations;

    let nextMediaType = prev.mediaType;
    let nextMediaPayload = prev.mediaPayload;
    let nextMediaBadge = prev.mediaBadge;
    if (
      parsed.mediaType === 'canvas' &&
      typeof parsed.mediaPayload === 'string' &&
      parsed.mediaPayload.trim()
    ) {
      nextMediaType = 'canvas';
      nextMediaPayload = parsed.mediaPayload;
      nextMediaBadge =
        typeof parsed.mediaBadge === 'string'
          ? parsed.mediaBadge
          : 'Interactive Live Canvas';
    }

    const nextResearchReport =
      normalizeResearchReport(parsed.researchReport) ?? prev.researchReport;
    const nextAttachmentReport =
      normalizeAttachmentReport(parsed.attachmentReport) ?? prev.attachmentReport;
    const nextGroundingNotice =
      typeof parsed.groundingNotice === 'string' && parsed.groundingNotice.trim()
        ? parsed.groundingNotice.trim()
        : prev.groundingNotice;
    const nextCapabilityBadges =
      normalizeCapabilityBadges(parsed.capabilityBadges) ?? prev.capabilityBadges;
    const nextTaskPlan = normalizeTaskPlan(parsed.taskPlan) ?? prev.taskPlan;
    const nextMapPayload = normalizeMapPayload(parsed.mapPayload) ?? prev.mapPayload;

    return {
      nextState: {
        ...prev,
        accumulatedText: nextAccumulated,
        thinkingSteps: nextSteps,
        thinkingLabel: nextLabel,
        usedMemories: nextMemories,
        citations: nextCitations,
        mediaType: nextMediaType,
        mediaPayload: nextMediaPayload,
        mediaBadge: nextMediaBadge,
        fallbackUsed: prev.fallbackUsed || parsed.fallbackUsed === true,
        groundingRequested:
          typeof parsed.groundingRequested === 'boolean'
            ? parsed.groundingRequested
            : prev.groundingRequested,
        groundingUsed:
          typeof parsed.groundingUsed === 'boolean'
            ? parsed.groundingUsed
            : prev.groundingUsed,
        groundingUnavailable:
          typeof parsed.groundingUnavailable === 'boolean'
            ? parsed.groundingUnavailable
            : prev.groundingUnavailable,
        judgeGroundingUnavailable:
          typeof parsed.judgeGroundingUnavailable === 'boolean'
            ? parsed.judgeGroundingUnavailable
            : prev.judgeGroundingUnavailable,
        groundingNotice: nextGroundingNotice,
        researchReport: nextResearchReport,
        attachmentReport: nextAttachmentReport,
        capabilityBadges: nextCapabilityBadges,
        taskPlan: nextTaskPlan,
        mapPayload: nextMapPayload,
      },
      effects,
    };
  }

  if (eventName === 'error') {
    effects.errorMessage =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : 'The AI council hit temporary congestion across providers. Click retry to run again.';
    if (typeof parsed.code === 'string' && parsed.code.trim()) {
      effects.errorCode = parsed.code.trim();
    }
    if (parsed.canRetryWithoutWebSearch === true) {
      effects.canRetryWithoutWebSearch = true;
    }
    return { nextState: prev, effects };
  }

  return { nextState: prev, effects };
}

/**
 * Pure monotonic merge helper for thread task-plan hydration.
 * - Preserves live SSE updates whenever an in-memory plan for the same taskId
 *   has a higher planVersion or newer updatedAt timestamp than the hydrated snapshot.
 * - Scopes retained plans to targetThreadId so switching threads never leaks stale state.
 */
export function mergeHydratedTaskPlans(
  current: Record<string, TaskPlanUI>,
  incoming: TaskPlanUI[],
  targetThreadId: string,
): Record<string, TaskPlanUI> {
  const next: Record<string, TaskPlanUI> = {};

  for (const [taskId, existing] of Object.entries(current)) {
    if (!existing.threadId || existing.threadId === targetThreadId) {
      next[taskId] = existing;
    }
  }

  for (const plan of incoming) {
    if (plan.threadId && plan.threadId !== targetThreadId) {
      continue;
    }
    const existing = next[plan.taskId];
    if (!existing) {
      next[plan.taskId] = plan;
      continue;
    }
    const existingVer = existing.planVersion ?? 0;
    const incomingVer = plan.planVersion ?? 0;
    const existingUpdated = existing.updatedAt ?? 0;
    const incomingUpdated = plan.updatedAt ?? 0;
    if (
      incomingVer > existingVer ||
      (incomingVer === existingVer && incomingUpdated >= existingUpdated)
    ) {
      next[plan.taskId] = plan;
    }
  }

  return next;
}

/**
 * Fetches persisted caller-scoped task plans for a given thread via GET /api/tasks?threadId=...
 */
export async function fetchThreadTaskPlans(params: {
  threadId: string;
  headers: Record<string, string>;
  baseUrl?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<TaskPlanUI[]> {
  const cleanThreadId = params.threadId.trim();
  if (!cleanThreadId) return [];

  const fetchFn = params.fetchImpl ?? fetch;
  const prefix = params.baseUrl ? params.baseUrl.replace(/\/+$/, '') : '';
  const res = await fetchFn(
    `${prefix}/api/tasks?threadId=${encodeURIComponent(cleanThreadId)}`,
    {
      method: 'GET',
      headers: { ...params.headers },
      signal: params.signal,
    },
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message =
      typeof data.error === 'string'
        ? data.error
        : `Task plan sync failed (HTTP ${res.status}).`;
    const code = typeof data.code === 'string' ? ` [${data.code}]` : '';
    throw new Error(`${message}${code}`);
  }
  const rawList = Array.isArray(data.plans)
    ? data.plans
    : Array.isArray(data.tasks)
      ? data.tasks
      : [];

  const normalized: TaskPlanUI[] = [];
  for (const item of rawList) {
    const plan = normalizeTaskPlan(item);
    if (plan) {
      normalized.push(plan);
    }
  }
  return normalized;
}

