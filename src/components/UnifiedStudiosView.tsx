import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  Code2,
  Compass,
  Copy,
   ExternalLink,
  FileText,
  Filter,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  MapPin,
  MessageSquare,
  Palette,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Terminal,
  TrendingUp,
  Workflow,
} from 'lucide-react';
import type {
  CapabilityBadgeUI,
  MapPayloadUI,
  TaskPlanUI,
  WorkspaceDocumentItem,
} from '../types/ultron';
import { TaskExecutionPanel } from './TaskExecutionPanel';

const InteractiveMapCard = lazy(() =>
  import('./InteractiveMapCard').then((m) => ({ default: m.InteractiveMapCard })),
);

import {
  ULTRON_COMMAND_SECTIONS,
  type UltronCommandSection,
} from '../lib/commandSections';

export { ULTRON_COMMAND_SECTIONS, type UltronCommandSection };

interface DiscoveryToolItem {
  tool: {
    id: string;
    name: string;
    category: string;
    secondaryCategories: string[];
    summary: string;
    supportedTasks: string[];
    pricingModel: string;
    pricingDetails: string;
    freeTierAvailable: boolean;
    isOpenSource: boolean;
    license: string;
    officialUrl: string;
    repositoryUrl?: string;
    githubOwnerRepo?: string;
    supportedPlatforms: string[];
    strengths: string[];
    knownLimitations: string[];
    lastVerifiedDate: string;
    sourceReferences: string[];
  };
  suitabilityScore: number;
  suitabilityExplanation: string;
  matchedCriteria: string[];
  recommendedFreeAlternatives: Array<{
    id: string;
    name: string;
    license: string;
    officialUrl: string;
    pricingDetails: string;
  }>;
  communityRanking: {
    toolId: string;
    voteCount: number;
    reviewCount: number;
    unranked: boolean;
    communityTier: string;
    averageScore: number | null;
    averageReviewRating: number | null;
    tierBreakdown: Record<string, number>;
    reviews: Array<{
      reviewId: string;
      rating: number;
      pros: string;
      cons: string;
      useCase: string;
      body: string;
      moderationStatus: string;
      createdAt: number;
    }>;
  };
}

interface GitHubRepoInfo {
  ownerRepo: string;
  htmlUrl: string;
  description: string;
  stars: number | null;
  forks: number | null;
  openIssues: number | null;
  licenseSpdx: string;
  lastPushedAt: string | null;
  archived: boolean;
  source: string;
  qualityDisclaimer: string;
}

interface BrandProfileData {
  brandName: string;
  sourceUrl?: string;
  extractionMethod: string;
  title: string;
  description: string;
  extractedColorsHex: string[];
  inferredTone: string;
  targetAudience: string;
  messagingPillars: string[];
  retrievedAt: string;
}

interface MarketingCampaignData {
  campaignId: string;
  brandName: string;
  campaignGoal: string;
  assets: Array<{
    format: string;
    title: string;
    headline: string;
    body: string;
    callToAction: string;
    channels: string[];
    characterCount: number;
  }>;
}

interface VisualBoardData {
  boardId: string;
  title: string;
  creativeDirection: string;
  aspectRatio: string;
  stylePreset: string;
  colorPalette: Array<{ hex: string; name: string; usageRole: string }>;
  typographyPairing: {
    headingFont: string;
    bodyFont: string;
    monospaceFont: string;
    rationale: string;
  };
  compositionGrid: string[];
  structuredImagePrompts: Array<{
    targetUse: string;
    promptText: string;
    negativePromptHints: string;
    processingMode: string;
  }>;
}

interface DevProjectData {
  projectId: string;
  title: string;
  projectType: string;
  targetStack: string;
  architectureSummary: string;
  componentBreakdown: string[];
  securityChecklist: string[];
  accessibilityNotes: string[];
  revisions: Array<{
    revisionNumber: number;
    createdAt: number;
    summary: string;
    html: string;
    css: string;
    javascript: string;
    combinedSandboxHtml: string;
    diffSummary: {
      addedLines: number;
      removedLines: number;
      changedSummary: string;
    };
  }>;
}

interface AutomationWorkflowData {
  workflowId: string;
  taskId: string;
  threadId: string;
  name: string;
  description: string;
  trigger: {
    type: string;
    scheduleExpression?: string;
    canExecuteImmediatelyOnDemand: boolean;
    backgroundExecutionStatus: string;
    honestExecutionNotice: string;
  };
  steps: Array<{
    stepId: string;
    title: string;
    description: string;
    actionType: string;
    riskLevel: string;
    requiresApproval: boolean;
    status: string;
    dependsOn: string[];
  }>;
  requiredPermissions: string[];
  riskClassification: string;
  executionStatus: string;
  auditHistory: Array<{
    timestamp: number;
    event: string;
    stepId?: string;
    details: string;
  }>;
  taskPlan: TaskPlanUI;
}

interface UnifiedStudiosViewProps {
  activeSection: Exclude<UltronCommandSection, 'workspace'>;
  onSelectSection: (section: UltronCommandSection) => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
  activeThreadId: string | null;
  onSendPromptToWorkspace: (prompt: string) => void;
  onPublishDocumentToWorkspace: (doc: WorkspaceDocumentItem) => void;
  taskPlansById: Record<string, TaskPlanUI>;
  onApproveTaskStep: (
    taskId: string,
    stepId: string,
    actionType: string,
    params: Record<string, unknown>,
    token: string,
  ) => Promise<void>;
  onRequestFreshTaskApproval: (
    taskId: string,
    stepId: string,
    actionType: string,
    params: Record<string, unknown>,
  ) => Promise<void>;
  onReconcileTaskStep: (
    taskId: string,
    stepId: string,
    outcome: 'success' | 'failed',
    details?: string,
    evidence?: { executionReceipt?: string },
  ) => Promise<void>;
  onCancelTask: (taskId: string) => void | Promise<void>;
  onPauseTask: (taskId: string) => Promise<void>;
  onResumeTask: (taskId: string) => Promise<void>;
  onModifyTaskStep: (
    taskId: string,
    stepId: string,
    updates: {
      title?: string;
      description?: string;
      actionType?: string;
      params?: Record<string, unknown>;
      dependsOn?: string[];
    },
  ) => Promise<void>;
  onSignInGoogle?: () => void;
}

export function UnifiedStudiosView({
  activeSection,
  onSelectSection,
  getAuthHeaders,
  activeThreadId,
  onSendPromptToWorkspace,
  onPublishDocumentToWorkspace,
  taskPlansById,
  onApproveTaskStep,
  onRequestFreshTaskApproval,
  onReconcileTaskStep,
  onCancelTask,
  onPauseTask,
  onResumeTask,
  onModifyTaskStep,
  onSignInGoogle,
}: UnifiedStudiosViewProps) {
  const [studioNotice, setStudioNotice] = useState<string>('');
  const [studioError, setStudioError] = useState<string>('');

  // --- 1. AI DISCOVERY STUDIO STATE ---
  const [discoveryQuery, setDiscoveryQuery] = useState('');
  const [discoveryCategory, setDiscoveryCategory] = useState('');
  const [discoveryPricing, setDiscoveryPricing] = useState<
    'all' | 'free_only' | 'open_source_only' | 'freemium_or_free'
  >('all');
  const [discoveryCategories, setDiscoveryCategories] = useState<string[]>([]);
  const [discoveryResults, setDiscoveryResults] = useState<DiscoveryToolItem[]>([]);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null);
  const [githubLookupInput, setGithubLookupInput] = useState('ollama/ollama');
  const [githubRepoInfo, setGithubRepoInfo] = useState<GitHubRepoInfo | null>(null);
  const [githubLoading, setGithubLoading] = useState(false);
  const [reviewBodyInput, setReviewBodyInput] = useState('');
  const [reviewProsInput, setReviewProsInput] = useState('');
  const [reviewConsInput, setReviewConsInput] = useState('');
  const [reviewRatingInput, setReviewRatingInput] = useState(5);

  // --- 2. CREATIVE STUDIO STATE ---
  const [creativeSubTab, setCreativeSubTab] = useState<'marketing' | 'visual'>('marketing');
  const [brandNameInput, setBrandNameInput] = useState('Ultron Open Suite');
  const [brandUrlInput, setBrandUrlInput] = useState('');
  const [userApprovedBrandUrlFetch, setUserApprovedBrandUrlFetch] = useState(false);
  const [brandManualNotesInput, setBrandManualNotesInput] = useState(
    'Open-source-first AI operating environment with verified multi-model reasoning, transparent provenance, and zero vendor lock-in. Brand palette: #0F172A, #38BDF8, #10B981.',
  );
  const [brandAudienceInput, setBrandAudienceInput] = useState(
    'Software engineers, researchers, and technical teams',
  );
  const [extractedBrand, setExtractedBrand] = useState<BrandProfileData | null>(null);
  const [campaignGoalInput, setCampaignGoalInput] = useState(
    'Launch V1 Unified Command Centre and drive technical adoption',
  );
  const [productOfferInput, setProductOfferInput] = useState(
    'Free-to-build multimodal AI assistant with 5-agent Council Debate and integrated studios',
  );
  const [generatedCampaign, setGeneratedCampaign] = useState<MarketingCampaignData | null>(null);
  const [creativeLoading, setCreativeLoading] = useState(false);
  const [visualTitleInput, setVisualTitleInput] = useState('Editorial Command Interface');
  const [visualDirectionInput, setVisualDirectionInput] = useState(
    'High-contrast architectural slate interface with crisp 1px borders, tabular monospace telemetry, and directional studio lighting',
  );
  const [visualBoard, setVisualBoard] = useState<VisualBoardData | null>(null);

  // --- 3. DEVELOPMENT & REVERSE ENGINEERING STUDIO STATE ---
  const [devSubMode, setDevSubMode] = useState<
    | 'reverse_engineering'
    | 'e2e_demo'
    | 'product_intelligence'
    | 'capability_selection'
    | 'continuous_improvement'
    | 'capability_honesty'
    | 'app_sandbox'
  >('reverse_engineering');
  const [devTitleInput, setDevTitleInput] = useState('Latency & SLA Monitor Console');
  const [devPromptInput, setDevPromptInput] = useState(
    'Build a responsive dark-slate operations dashboard with interactive state transitions, tabular telemetry counters, and accessible status alerts.',
  );
  const [devProjectType, setDevProjectType] = useState('SaaS Operations Console');
  const [devTargetStack, setDevTargetStack] = useState('HTML5 + CSS Grid + Vanilla JS');
  const [devProjects, setDevProjects] = useState<DevProjectData[]>([]);
  const [activeDevProject, setActiveDevProject] = useState<DevProjectData | null>(null);
  const [activeRevisionIdx, setActiveRevisionIdx] = useState<number>(0);
  const [devCodeTab, setDevCodeTab] = useState<'preview' | 'html' | 'css' | 'js' | 'spec'>('preview');
  const [devLoading, setDevLoading] = useState(false);

  // Reverse Engineering & Autonomous Engineering State
  const [engLoading, setEngLoading] = useState(false);
  const [reMaterialType, setReMaterialType] = useState<string>('source_repository');
  const [reSourceInputMode, setReSourceInputMode] = useState<
    'github_url' | 'zip_upload' | 'pasted_code' | 'permitted_sample'
  >('github_url');
  const [reTargetName, setReTargetName] = useState<string>('');
  const [reAuthConfirmed, setReAuthConfirmed] = useState<boolean>(false);
  const [reGithubUrlInput, setReGithubUrlInput] = useState<string>('');
  const [reGithubRefInput, setReGithubRefInput] = useState<string>('');
  const [reZipBase64Input, setReZipBase64Input] = useState<string>('');
  const [reZipFileNameInput, setReZipFileNameInput] = useState<string>('');
  const [reRawSpecInput, setReRawSpecInput] = useState<string>('');
  const [rePublicUrlInput, setRePublicUrlInput] = useState<string>('');
  const [reReport, setReReport] = useState<{
    analysisId: string;
    targetName: string;
    materialType: string;
    sourceManifest?: {
      manifestHash: string;
      sourceKind: string;
      ingestionCompleteness: 'complete' | 'partial';
      githubProvenance?: {
        repositoryUrl: string;
        owner: string;
        repo: string;
        branch: string;
        resolvedCommitSha: string;
      };
      archiveProvenance?: {
        archiveName: string;
        compressedSizeBytes: number;
        extractedSizeBytes: number;
        totalEntriesInspected: number;
      };
      omittedOrExcludedFiles: Array<{ path: string; category: string; reason: string }>;
    };
    staticVerification?: {
      syntaxParsing: { status: string; filesParsed: number; syntaxErrorCount: number };
      astStructuralAnalysis: {
        functionsCount: number;
        classesCount: number;
        interfacesCount: number;
      };
      localImportExportResolution: { status: string; checkedEdges: number };
      externalDependencyResolution: {
        status: string;
        unresolvedExternalPackages: string[];
        limitationNote?: string;
      };
      typeScriptTypeChecking: {
        status: string;
        hasTsConfigInSnapshot: boolean;
        honestyDisclosure: string;
      };
    };
    fileStructure: Array<{ path: string; sizeBytes: number; lineCount: number; language: string }>;
    technologyStack: Array<{ name: string; category: string; confidence: string }>;
    componentStructures: Array<{
      name: string;
      role: string;
      filePath: string;
      loc: number;
      exports: string[];
    }>;
    dependencyGraph: {
      asciiArchitectureDiagram: string;
      packageDependencies: Array<{
        packageName: string;
        versionSpec: string;
        scope: string;
        licenseAssessment: string;
      }>;
    };
    apiContracts: Array<{
      method: string;
      path: string;
      sourceFile: string;
      authRequirement: string;
    }>;
    dataModels: Array<{
      entityName: string;
      kind: string;
      sourceFile: string;
      fields: string[];
    }>;
    securityWeaknesses: Array<{
      findingId: string;
      severity: string;
      title: string;
      filePath: string;
      verifiedObservation: string;
      recommendedFix: string;
    }>;
    bugsAndImprovementOpportunities: Array<{
      findingId: string;
      severity: string;
      title: string;
      filePath: string;
      verifiedObservation: string;
      recommendedFix: string;
    }>;
    epistemicSeparation: {
      verifiedObservations: string[];
      inferredHypotheses: string[];
      unknownImplementationDetails: string[];
      honestyBoundaryStatement: string;
    };
    orchestratorRoutingTrace: {
      engineeringModelLabel: string;
      allowedModels: string[];
    };
  } | null>(null);

  const [e2eDemoReport, setE2eDemoReport] = useState<{
    workflowRunId: string;
    engineeringModel: string;
    sampleRepository: { repoId: string; name: string; license: string };
    stepsCompleted: Array<{
      stepNumber: number;
      title: string;
      exactFilesInvolved: string[];
      commandOrOperation: string;
      verifiedEvidence: string;
    }>;
    isolatedWorkspace: {
      workspaceId: string;
      sourceManifestHash?: string;
      baseSnapshotHash?: string;
      currentSnapshotHash?: string;
      isolationBoundary: {
        virtualRoot: string;
        productionAccessAllowed: boolean;
        supportedCommands: string[];
      };
      proposedPatches: Array<{
        patchId: string;
        targetFilePath: string;
        summary: string;
        unifiedDiff: string;
        diffHash?: string;
        humanApprovalStatus: string;
      }>;
      generatedTests: Array<{
        testId: string;
        filePath: string;
        description: string;
        content: string;
        assertionsCount: number;
      }>;
      commandAuditLog: Array<{
        commandId: string;
        command: string;
        exitCode: number;
        summary: string;
      }>;
    };
    reimplementationPackage: {
      reimplementationId: string;
      ipAndLicenseComplianceNotice: string;
      deliverables: {
        technicalAnalysisReport: string;
        functionalSpecification: {
          scope: string;
          invariants: string[];
        };
        verificationReport: {
          prePatchTestRun: {
            passedTests: number;
            failedTests: number;
            totalTests: number;
            stdoutLog: string;
          };
          postPatchTestRun: {
            passedTests: number;
            failedTests: number;
            totalTests: number;
            allPassed: boolean;
            stdoutLog: string;
          };
          limitationsRecorded: string[];
        };
      };
    };
    recordedLimitations: string[];
  } | null>(null);

  const [productMatrixReport, setProductMatrixReport] = useState<{
    comparisonId: string;
    observationDateIso: string;
    comparedProductIds: string[];
    sources: Array<{
      productId: string;
      productName: string;
      officialUrl: string;
      lastVerifiedDate: string;
    }>;
    featureMatrix: Array<{
      criterion: string;
      category: string;
      ultronObservation: string;
      comparedProducts: Record<string, string>;
      evidenceBasis: string;
    }>;
    originalImprovementRecommendationsForUltron: Array<{
      recommendationId: string;
      inspiredByProduct: string;
      observedStrength: string;
      originalUltronEnhancement: string;
      targetModule: string;
    }>;
    antiFabricationAttestation: string;
  } | null>(null);

  const [capabilityObjectiveInput, setCapabilityObjectiveInput] = useState<string>(
    'Audit a TypeScript microservice repository for HMAC timing vulnerabilities, generate an isolated patch, and run static verification checks.',
  );
  const [capabilitySelectionResult, setCapabilitySelectionResult] = useState<{
    selectionId: string;
    userObjective: string;
    requiredCapabilities: Array<{
      capability: string;
      operationalStatus: string;
      executableInV1: boolean;
    }>;
    approvedToolsAndSkillsMatched: Array<{
      id: string;
      name: string;
      kind: string;
      trustLevel: string;
      permissionsRequired: string[];
      provenanceUrl: string;
    }>;
    missingCapabilities: string[];
    feasibleSolutionProposal: string;
    permissionRequestGate: {
      requiresUserApproval: boolean;
      permissionsRequested: string[];
      autoInstallBlockedGuarantee: string;
    };
    verificationSummary: string;
  } | null>(null);

  const [ciFocusArea, setCiFocusArea] = useState<
    'isolated_patch_verification' | 'security_and_validation' | 'context_budget_and_routing'
  >('isolated_patch_verification');
  const [ciProposal, setCiProposal] = useState<{
    proposalId: string;
    workspaceId?: string;
    title: string;
    targetComponent: string;
    currentStage: string;
    stageHistory: Array<{ stage: string; completedAt: number; evidence: string }>;
    identifiedLimitations: string[];
    improvementDesign: string;
    isolatedImplementationDiff: string;
    diffHash?: string;
    baseSnapshotHash?: string;
    targetSnapshotHash?: string;
    testResultsSummary: { command: string; passed: boolean; details: string };
    securityReviewReport: {
      passed: boolean;
      reviewer: string;
      checksPerformed: string[];
    };
    humanApprovalRecord: {
      status: string;
      approvalToken?: string;
      binding?: {
        workspaceId: string;
        proposalId: string;
        baseSnapshotHash: string;
        diffHash: string;
        targetSnapshotHash: string;
        expiresAt: number;
      };
    };
    rollbackInformation: {
      canRollback: boolean;
      previousSnapshotHash: string;
      postIntegrationSnapshotHash?: string;
      restoredSnapshotHash?: string;
      rollbackInstructions: string;
    };
    knownLimitations: string[];
  } | null>(null);

  const [capabilityHonestyData, setCapabilityHonestyData] = useState<{
    engineeringModel: string;
    classificationsSupported: string[];
    v1ApprovedModels: Array<{ providerId: string; modelId: string; role: string }>;
    storageHealth?: {
      status: string;
      survivesProcessRestart: boolean;
      survivesRedeployment: boolean;
      warning?: string;
    };
    executionProvider?: {
      providerId: string;
      operationalStatus: string;
      sandboxEnvironment: string;
      explanation: string;
    };
    quotaUsage?: {
      activeWorkspacesCount: number;
      totalFilesCount: number;
      totalStorageBytes: number;
      limits: {
        maxWorkspacesPerCaller: number;
        maxFilesPerWorkspace: number;
        maxStorageBytesPerCaller: number;
      };
    };
    auditTrail?: Array<{
      auditId: string;
      timestamp: number;
      eventType: string;
      resourceId: string;
      outcome: string;
      details: string;
    }>;
    capabilities: Array<{
      id: string;
      name: string;
      category: string;
      status: string;
      v1Implemented: boolean;
      requiresHumanApproval: boolean;
      description: string;
      verificationEvidence: string;
      knownLimitations: string[];
    }>;
  } | null>(null);

  // --- 4. AUTOMATION STUDIO STATE ---
  const [automationPromptInput, setAutomationPromptInput] = useState(
    'Every Monday, research the latest developments in open-source AI models, inspect https://ollama.com for updates, and generate an executive comparison report.',
  );
  const [activeWorkflow, setActiveWorkflow] = useState<AutomationWorkflowData | null>(null);
  const [automationLoading, setAutomationLoading] = useState(false);

  // --- 5. LEARNING STUDIO STATE ---
  const [learningSubTab, setLearningSubTab] = useState<
    'palace' | 'flashcards' | 'skills' | 'wellness'
  >('palace');
  const [palaceTopicInput, setPalaceTopicInput] = useState('Distributed Consensus & Raft Protocol');
  const [palaceConceptsInput, setPalaceConceptsInput] = useState(
    'Leader Election via randomized heartbeat timeouts\nLog Replication with quorum append entries\nSafety Invariant: committed entries never overwritten\nSplit-Vote Recovery in network partitions',
  );
  const [memoryPalaces, setMemoryPalaces] = useState<
    Array<{
      palaceId: string;
      title: string;
      topic: string;
      loci: Array<{
        locusId: string;
        locationLabel: string;
        targetConcept: string;
        sensoryAssociation: string;
        recallCue: string;
      }>;
      lastScorePct: number | null;
      attemptsCount: number;
    }>
  >([]);
  const [activePalaceId, setActivePalaceId] = useState<string | null>(null);
  const [palaceRecallMode, setPalaceRecallMode] = useState(false);
  const [palaceAnswers, setPalaceAnswers] = useState<Record<string, string>>({});
  const [palaceEvaluationResult, setPalaceEvaluationResult] = useState<{
    scorePct: number;
    correctCount: number;
    totalLoci: number;
  } | null>(null);

  const [flashcards, setFlashcards] = useState<
    Array<{
      cardId: string;
      deckTopic: string;
      frontPrompt: string;
      backAnswer: string;
      easinessFactor: number;
      intervalDays: number;
      repetitions: number;
      nextDueAt: number;
    }>
  >([]);
  const [cardTopicInput, setCardTopicInput] = useState('Systems Architecture');
  const [cardFrontInput, setCardFrontInput] = useState(
    'What is the CAP Theorem trade-off during a network partition (P)?',
  );
  const [cardBackInput, setCardBackInput] = useState(
    'A distributed data store must choose between Consistency (CP: reject/wait on stale reads) and Availability (AP: serve potentially stale reads).',
  );
  const [revealedCardIds, setRevealedCardIds] = useState<Record<string, boolean>>({});

  const [skillNameInput, setSkillNameInput] = useState('TypeScript Systems & Security Engineering');
  const [skillHoursInput, setSkillHoursInput] = useState(6);
  const [skillGoalInput, setSkillGoalInput] = useState(
    'Design and audit production APIs with zero-trust input validation and deterministic testing',
  );
  const [skillChallenges, setSkillChallenges] = useState<
    Array<{
      challengeId: string;
      skillName: string;
      approximatePracticeHoursRange: string;
      honestPracticeDisclaimer: string;
      learningObjectives: string[];
      exerciseSequence: Array<{
        phase: number;
        title: string;
        practiceTask: string;
        approximateHours: string;
        deliverable: string;
      }>;
      progressMilestones: string[];
    }>
  >([]);

  const [habits, setHabits] = useState<
    Array<{
      habitId: string;
      name: string;
      category: string;
      currentStreakDays: number;
      longestStreakDays: number;
      completedDatesIso: string[];
    }>
  >([]);
  const [newHabitName, setNewHabitName] = useState('30-Minute Deliberate Recall & Flashcard Review');
  const [breathingActive, setBreathingActive] = useState(false);
  const [breathingPhaseIdx, setBreathingPhaseIdx] = useState(0);
  const [breathingSecondsLeft, setBreathingSecondsLeft] = useState(4);
  const [learningLoading, setLearningLoading] = useState(false);

  // --- 6. TRADING & FINANCIAL RESEARCH STUDIO STATE ---
  const [tradingOverview, setTradingOverview] = useState<{
    openSourceEnginesAudit: Array<{
      id: string;
      name: string;
      language: string;
      licenseSpdx: string;
      copyleftOrCommercialRestrictions: string;
      embeddedInUltron: boolean;
      architectureSummary: string;
      supportedCapabilities: string[];
      officialRepository: string;
    }>;
    datasets: Array<{
      symbol: string;
      name: string;
      timeframe: string;
      datasetSource: string;
      periodStart: string;
      periodEnd: string;
      candleCount: number;
      latestClose: number | null;
    }>;
    paperAccount: {
      simulationBanner: string;
      cashBalanceUsd: number;
      totalRealizedPnlUsd: number;
      totalFeesPaidUsd: number;
      positions: Record<
        string,
        {
          symbol: string;
          quantity: number;
          averageEntryPrice: number;
          lastMarkedPrice: number;
          unrealizedPnlUsd: number;
        }
      >;
      transactions: Array<{
        transactionId: string;
        timestamp: number;
        symbol: string;
        side: string;
        quantity: number;
        executedPriceWithSlippage: number;
        feePaidUsd: number;
        realizedPnlUsd: number;
      }>;
    };
  } | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState('BTC-USD-HIST');
  const [indicatorAnalysis, setIndicatorAnalysis] = useState<{
    symbol: string;
    liveDataStatus: string;
    datasetSource: string;
    provenanceNotice: string;
    candleCount: number;
    latestCandle: { timestamp: string; close: number; high: number; low: number } | null;
    indicators: {
      sma10: number | null;
      sma20: number | null;
      ema12: number | null;
      ema26: number | null;
      macdLine: number | null;
      rsi14: number | null;
      bollingerUpper20: number | null;
      bollingerLower20: number | null;
    } | null;
    riskMetrics: {
      cumulativeReturnPct: number;
      annualizedVolatilityPct: number;
      sharpeRatio: number;
      maxDrawdownPct: number;
    } | null;
  } | null>(null);
  const [backtestStrategy, setBacktestStrategy] = useState<'sma_crossover' | 'rsi_mean_reversion'>(
    'sma_crossover',
  );
  const [backtestFeeBps, setBacktestFeeBps] = useState(10);
  const [backtestSlippageBps, setBacktestSlippageBps] = useState(5);
  const [backtestResult, setBacktestResult] = useState<{
    simulationTag: string;
    symbol: string;
    strategyType: string;
    initialCapitalUsd: number;
    finalEquityUsd: number;
    totalReturnPct: number;
    benchmarkBuyHoldReturnPct: number;
    maxDrawdownPct: number;
    sharpeRatio: number;
    totalTrades: number;
    winRatePct: number;
    totalFeesPaidUsd: number;
    riskDisclaimer: string;
    trades: Array<{
      entryDate: string;
      exitDate: string;
      entryPrice: number;
      exitPrice: number;
      netPnlUsd: number;
      returnPct: number;
    }>;
  } | null>(null);
  const [orderSide, setOrderSide] = useState<'buy' | 'sell'>('buy');
  const [orderQty, setOrderQty] = useState('0.25');
  const [tradingLoading, setTradingLoading] = useState(false);

  // --- 7. WORLD INTELLIGENCE & MAPS STATE ---
  const [worldSearchQuery, setWorldSearchQuery] = useState('Top science museums and libraries in Tokyo');
  const [worldRouteOrigin, setWorldRouteOrigin] = useState('Tokyo Station');
  const [worldRouteDestination, setWorldRouteDestination] = useState('Shibuya Crossing, Tokyo');
  const [worldTravelMode, setWorldTravelMode] = useState<'driving' | 'walking' | 'bicycling'>(
    'driving',
  );
  const [worldMapPayload, setWorldMapPayload] = useState<MapPayloadUI | null>(null);
  const [worldLoading, setWorldLoading] = useState(false);

  // Helper for authenticated JSON fetch
  const studioFetchJson = useCallback(
    async <T,>(url: string, options: RequestInit = {}): Promise<T> => {
      const authHeaders = await getAuthHeaders();
      const res = await fetch(url, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
          ...(options.headers || {}),
        },
      });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (res.status === 401) {
        throw new Error('Sign in with Google to use this Studio feature.');
      }
      if (!res.ok) {
        throw new Error(data.error || `Request failed with status ${res.status}`);
      }
      return data;
    },
    [getAuthHeaders],
  );

  // Load AI Tools Discovery on mount or filter change
  const loadDiscoveryTools = useCallback(async () => {
    setDiscoveryLoading(true);
    setStudioError('');
    try {
      const params = new URLSearchParams();
      if (discoveryQuery.trim()) params.set('query', discoveryQuery.trim());
      if (discoveryCategory) params.set('category', discoveryCategory);
      if (discoveryPricing !== 'all') params.set('pricingFilter', discoveryPricing);
      const data = await studioFetchJson<{
        categoriesAvailable: string[];
        results: DiscoveryToolItem[];
      }>(`/api/studios/discovery/tools?${params.toString()}`);
      setDiscoveryCategories(data.categoriesAvailable || []);
      setDiscoveryResults(data.results || []);
      if (data.results.length > 0 && !selectedToolId) {
        setSelectedToolId(data.results[0].tool.id);
      }
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Unable to load AI Tools catalogue.');
    } finally {
      setDiscoveryLoading(false);
    }
  }, [discoveryCategory, discoveryPricing, discoveryQuery, selectedToolId, studioFetchJson]);

  useEffect(() => {
    if (activeSection === 'discovery') {
      void loadDiscoveryTools();
    }
  }, [activeSection, loadDiscoveryTools]);

  // Load Development Studio projects & Engineering Intelligence capabilities
  const loadDevProjects = useCallback(async () => {
    try {
      const [projData, capData] = await Promise.all([
        studioFetchJson<{ projects: DevProjectData[] }>('/api/studios/creative/projects'),
        studioFetchJson<NonNullable<typeof capabilityHonestyData>>(
          '/api/studios/engineering/capabilities',
        ),
      ]);
      setDevProjects(projData.projects || []);
      if (projData.projects?.length > 0 && !activeDevProject) {
        const latest = projData.projects[0];
        setActiveDevProject(latest);
        setActiveRevisionIdx(Math.max(0, latest.revisions.length - 1));
      }
      setCapabilityHonestyData(capData);
    } catch {
      // ignore initial empty load
    }
  }, [activeDevProject, studioFetchJson]);

  const handleRunE2eSampleDemo = useCallback(async () => {
    setEngLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ workflowReport: NonNullable<typeof e2eDemoReport> }>(
        '/api/studios/engineering/e2e-demo',
        {
          method: 'POST',
          body: JSON.stringify({ sampleRepoId: 'sample-order-ledger-service' }),
        },
      );
      setE2eDemoReport(data.workflowReport);
      void loadDevProjects();
      setStudioNotice(
        `Completed 10-step Sample Repository Demonstration (${data.workflowReport.reimplementationPackage.deliverables.verificationReport.postPatchTestRun.passedTests}/${data.workflowReport.reimplementationPackage.deliverables.verificationReport.postPatchTestRun.totalTests} post-patch static AST & contract checks passed).`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'E2E engineering workflow failed.');
    } finally {
      setEngLoading(false);
    }
  }, [loadDevProjects, studioFetchJson]);

  useEffect(() => {
    if (activeSection === 'development') {
      void loadDevProjects();
    }
  }, [activeSection, loadDevProjects]);

  // Load Learning Studio snapshot
  const loadLearningSnapshot = useCallback(async () => {
    setLearningLoading(true);
    try {
      const data = await studioFetchJson<{
        memoryPalaces: typeof memoryPalaces;
        flashcards: typeof flashcards;
        skillChallenges: typeof skillChallenges;
        habits: typeof habits;
      }>('/api/studios/learning/snapshot');
      setMemoryPalaces(data.memoryPalaces || []);
      if (data.memoryPalaces?.length > 0 && !activePalaceId) {
        setActivePalaceId(data.memoryPalaces[0].palaceId);
      }
      setFlashcards(data.flashcards || []);
      setSkillChallenges(data.skillChallenges || []);
      setHabits(data.habits || []);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Unable to load Learning Studio state.');
    } finally {
      setLearningLoading(false);
    }
  }, [activePalaceId, studioFetchJson]);

  useEffect(() => {
    if (activeSection === 'learning') {
      void loadLearningSnapshot();
    }
  }, [activeSection, loadLearningSnapshot]);

  // Box Breathing 4-4-4-4 Timer Effect
  useEffect(() => {
    if (!breathingActive) return;
    const timer = window.setInterval(() => {
      setBreathingSecondsLeft((prev) => {
        if (prev > 1) return prev - 1;
        setBreathingPhaseIdx((pIdx) => (pIdx + 1) % 4);
        return 4;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [breathingActive]);

  // Load Trading Studio overview & indicators
  const loadTradingStudio = useCallback(
    async (symbolToInspect = selectedSymbol) => {
      setTradingLoading(true);
      setStudioError('');
      try {
        const [overviewData, indicatorData] = await Promise.all([
          studioFetchJson<NonNullable<typeof tradingOverview>>('/api/studios/trading/overview'),
          studioFetchJson<{ analysis: NonNullable<typeof indicatorAnalysis> }>(
            '/api/studios/trading/indicators',
            {
              method: 'POST',
              body: JSON.stringify({ symbol: symbolToInspect }),
            },
          ),
        ]);
        setTradingOverview(overviewData);
        setIndicatorAnalysis(indicatorData.analysis);
      } catch (err) {
        setStudioError(err instanceof Error ? err.message : 'Unable to load Trading Studio.');
      } finally {
        setTradingLoading(false);
      }
    },
    [selectedSymbol, studioFetchJson],
  );

  useEffect(() => {
    if (activeSection === 'trading') {
      void loadTradingStudio(selectedSymbol);
    }
  }, [activeSection, loadTradingStudio, selectedSymbol]);

  // Handlers: Discovery Studio
  const handleVoteTier = async (toolId: string, tier: string) => {
    setStudioError('');
    try {
      await studioFetchJson(`/api/studios/discovery/tools/${encodeURIComponent(toolId)}/vote`, {
        method: 'POST',
        body: JSON.stringify({ tier }),
      });
      setStudioNotice(`Recorded your community Tier ${tier} vote for ${toolId}.`);
      await loadDiscoveryTools();
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to submit vote.');
    }
  };

  const handleSubmitToolReview = async (toolId: string) => {
    setStudioError('');
    try {
      const outcome = await studioFetchJson<{
        review: { moderationStatus: string };
      }>(`/api/studios/discovery/tools/${encodeURIComponent(toolId)}/review`, {
        method: 'POST',
        body: JSON.stringify({
          rating: reviewRatingInput,
          pros: reviewProsInput,
          cons: reviewConsInput,
          body: reviewBodyInput,
        }),
      });
      setReviewBodyInput('');
      setReviewProsInput('');
      setReviewConsInput('');
      setStudioNotice(
        outcome.review.moderationStatus === 'approved'
          ? 'Review verified and published.'
          : 'Review submitted and flagged for moderation check.',
      );
      await loadDiscoveryTools();
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to submit review.');
    }
  };

  const handleInspectGitHubRepo = async (repoToInspect = githubLookupInput) => {
    setGithubLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ intelligence: GitHubRepoInfo }>(
        `/api/studios/discovery/github?repo=${encodeURIComponent(repoToInspect.trim())}`,
      );
      setGithubRepoInfo(data.intelligence);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Unable to inspect GitHub repository.');
    } finally {
      setGithubLoading(false);
    }
  };

  // Handlers: Creative Studio
  const handleExtractBrandProfile = async () => {
    setCreativeLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ brandProfile: BrandProfileData }>(
        '/api/studios/creative/brand-profile',
        {
          method: 'POST',
          body: JSON.stringify({
            brandName: brandNameInput,
            url: brandUrlInput.trim() || undefined,
            userApprovedExternalFetch: userApprovedBrandUrlFetch,
            manualBrandNotes: brandManualNotesInput,
            targetAudienceHint: brandAudienceInput,
          }),
        },
      );
      setExtractedBrand(data.brandProfile);
      setStudioNotice(`Extracted brand profile for "${data.brandProfile.brandName}".`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Brand extraction failed.');
    } finally {
      setCreativeLoading(false);
    }
  };

  const handleGenerateCampaign = async () => {
    if (!extractedBrand) return;
    setCreativeLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ campaign: MarketingCampaignData }>(
        '/api/studios/creative/marketing-campaign',
        {
          method: 'POST',
          body: JSON.stringify({
            brandProfile: extractedBrand,
            campaignGoal: campaignGoalInput,
            productOffer: productOfferInput,
          }),
        },
      );
      setGeneratedCampaign(data.campaign);
      setStudioNotice(`Generated ${data.campaign.assets.length} multi-format marketing assets.`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Campaign generation failed.');
    } finally {
      setCreativeLoading(false);
    }
  };

  const handleGenerateVisualBoard = async () => {
    setCreativeLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ board: VisualBoardData }>(
        '/api/studios/creative/visual-board',
        {
          method: 'POST',
          body: JSON.stringify({
            title: visualTitleInput,
            creativeDirection: visualDirectionInput,
            aspectRatio: '16:9',
            stylePreset: 'cinematic',
          }),
        },
      );
      setVisualBoard(data.board);
      setStudioNotice(`Created visual direction board "${data.board.title}".`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Visual board generation failed.');
    } finally {
      setCreativeLoading(false);
    }
  };

  // Handlers: Development Studio
  const handleGenerateDevProject = async (isRevisionOnActive = false) => {
    setDevLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ project: DevProjectData }>(
        '/api/studios/creative/projects',
        {
          method: 'POST',
          body: JSON.stringify({
            projectId: isRevisionOnActive && activeDevProject ? activeDevProject.projectId : undefined,
            title: devTitleInput,
            prompt: devPromptInput,
            projectType: devProjectType,
            targetStack: devTargetStack,
          }),
        },
      );
      setActiveDevProject(data.project);
      setActiveRevisionIdx(Math.max(0, data.project.revisions.length - 1));
      await loadDevProjects();
      setStudioNotice(
        `Saved Revision #${data.project.revisions.length} for "${data.project.title}".`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Development Studio generation failed.');
    } finally {
      setDevLoading(false);
    }
  };

  const handleZipFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setReZipFileNameInput(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const resultStr = typeof reader.result === 'string' ? reader.result : '';
      const base64Part = resultStr.includes(',') ? resultStr.split(',')[1] : resultStr;
      setReZipBase64Input(base64Part || '');
    };
    reader.readAsDataURL(file);
  };

  // Handlers: Reverse Engineering & Autonomous Engineering Intelligence
  const handleRunReverseEngineering = async () => {
    setEngLoading(true);
    setStudioError('');
    try {
      const payload: Record<string, unknown> = {
        targetName: reTargetName.trim() || undefined,
        materialType: reMaterialType,
        authorizationConfirmed: reAuthConfirmed,
      };

      if (reMaterialType === 'public_website') {
        payload.publicWebsiteUrl = rePublicUrlInput.trim() || undefined;
      } else if (reMaterialType === 'source_repository') {
        if (reSourceInputMode === 'github_url') {
          payload.githubRepoUrl = reGithubUrlInput.trim() || undefined;
          payload.branchOrCommitRef = reGithubRefInput.trim() || undefined;
        } else if (reSourceInputMode === 'zip_upload') {
          payload.materialType = 'project_archive';
          payload.zipArchiveBase64 = reZipBase64Input || undefined;
          payload.zipArchiveName = reZipFileNameInput || undefined;
        } else if (reSourceInputMode === 'permitted_sample') {
          payload.sampleRepoId = 'sample-order-ledger-service';
        } else {
          payload.rawSpecificationText = reRawSpecInput.trim() || undefined;
        }
      } else {
        payload.rawSpecificationText = reRawSpecInput.trim() || undefined;
      }

      const data = await studioFetchJson<{ report: NonNullable<typeof reReport> }>(
        '/api/studios/engineering/reverse-engineer',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setReReport(data.report);
      void loadDevProjects();
      setStudioNotice(
        `Completed Reverse Engineering analysis "${data.report.targetName}" (Manifest ${data.report.sourceManifest?.manifestHash.slice(0, 12) || 'verified'}, Completeness: ${data.report.sourceManifest?.ingestionCompleteness || 'complete'}).`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Reverse engineering analysis failed.');
    } finally {
      setEngLoading(false);
    }
  };

  const handleReviewIsolatedPatch = async (
    workspaceId: string,
    patchId: string,
    decision: 'approved' | 'rejected',
  ) => {
    setStudioError('');
    try {
      const data = await studioFetchJson<{
        workspace: NonNullable<typeof e2eDemoReport>['isolatedWorkspace'];
      }>(
        `/api/studios/engineering/workspaces/${encodeURIComponent(workspaceId)}/patches/${encodeURIComponent(patchId)}/review`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        },
      );
      if (e2eDemoReport && e2eDemoReport.isolatedWorkspace.workspaceId === workspaceId) {
        setE2eDemoReport({
          ...e2eDemoReport,
          isolatedWorkspace: data.workspace,
        });
      }
      setStudioNotice(`Marked isolated patch ${patchId} as ${decision}.`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to review isolated patch.');
    }
  };

  const handleGenerateProductComparison = async () => {
    setEngLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ matrix: NonNullable<typeof productMatrixReport> }>(
        '/api/studios/engineering/product-intelligence',
        {
          method: 'POST',
          body: JSON.stringify({
            productIds: ['ollama', 'open-webui', 'continue-dev', 'aider', 'cursor-editor'],
          }),
        },
      );
      setProductMatrixReport(data.matrix);
      setStudioNotice(
        `Generated evidence-based Product Intelligence matrix observed on ${data.matrix.observationDateIso}.`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Product intelligence comparison failed.');
    } finally {
      setEngLoading(false);
    }
  };

  const handleRunCapabilitySelection = async () => {
    setEngLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ selection: NonNullable<typeof capabilitySelectionResult> }>(
        '/api/studios/engineering/capability-selection',
        {
          method: 'POST',
          body: JSON.stringify({
            threadId: activeThreadId || 'engineering_capability_thread',
            objective: capabilityObjectiveInput,
            executePermittedSafeSteps: true,
          }),
        },
      );
      setCapabilitySelectionResult(data.selection);
      setStudioNotice(
        `Completed controlled tool discovery & dynamic capability selection (${data.selection.approvedToolsAndSkillsMatched.length} verified tools/skills matched).`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Dynamic capability selection failed.');
    } finally {
      setEngLoading(false);
    }
  };

  const handleRunContinuousImprovementAudit = async () => {
    setEngLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ proposal: NonNullable<typeof ciProposal> }>(
        '/api/studios/engineering/improvement/audit',
        {
          method: 'POST',
          body: JSON.stringify({ focusArea: ciFocusArea }),
        },
      );
      setCiProposal(data.proposal);
      setStudioNotice(
        `Continuous Improvement Audit completed through stage ${data.proposal.currentStage}. Awaiting human approval before integration.`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Continuous improvement audit failed.');
    } finally {
      setEngLoading(false);
    }
  };

  const handleApproveOrRollbackCiProposal = async (action: 'approve' | 'reject' | 'rollback') => {
    if (!ciProposal) return;
    setEngLoading(true);
    setStudioError('');
    try {
      if (action === 'rollback') {
        const data = await studioFetchJson<{ proposal: NonNullable<typeof ciProposal> }>(
          `/api/studios/engineering/improvement/${encodeURIComponent(ciProposal.proposalId)}/rollback`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        setCiProposal(data.proposal);
        setStudioNotice(
          `Rolled back proposal ${data.proposal.proposalId} to snapshot ${data.proposal.rollbackInformation.previousSnapshotHash}.`,
        );
      } else {
        const data = await studioFetchJson<{ proposal: NonNullable<typeof ciProposal> }>(
          `/api/studios/engineering/improvement/${encodeURIComponent(ciProposal.proposalId)}/approve`,
          {
            method: 'POST',
            body: JSON.stringify({
              decision: action,
              approvalToken:
                action === 'approve' ? ciProposal.humanApprovalRecord.approvalToken : undefined,
              reviewerNotes: 'Human operator reviewed isolated diff and security report.',
            }),
          },
        );
        setCiProposal(data.proposal);
        setStudioNotice(
          action === 'approve'
            ? `Human approval verified. Proposal ${data.proposal.proposalId} transitioned to stage ${data.proposal.currentStage}.`
            : `Proposal ${data.proposal.proposalId} rejected by human reviewer.`,
        );
      }
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Continuous improvement action failed.');
    } finally {
      setEngLoading(false);
    }
  };

  // Handlers: Automation Studio
  const handleCompileAutomationWorkflow = async () => {
    setAutomationLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ workflow: AutomationWorkflowData }>(
        '/api/studios/automation/compile',
        {
          method: 'POST',
          body: JSON.stringify({
            threadId: activeThreadId || 'automation_studio_thread',
            prompt: automationPromptInput,
            autoExecuteSafeSteps: true,
          }),
        },
      );
      setActiveWorkflow(data.workflow);
      setStudioNotice(
        `Compiled workflow "${data.workflow.name}" (${data.workflow.steps.length} DAG steps).`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Workflow compilation failed.');
    } finally {
      setAutomationLoading(false);
    }
  };

  // Handlers: Learning Studio
  const handleCreateMemoryPalace = async () => {
    setLearningLoading(true);
    setStudioError('');
    try {
      const concepts = palaceConceptsInput
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const data = await studioFetchJson<{
        palace: (typeof memoryPalaces)[number];
      }>('/api/studios/learning/memory-palace', {
        method: 'POST',
        body: JSON.stringify({
          topic: palaceTopicInput,
          concepts,
        }),
      });
      setActivePalaceId(data.palace.palaceId);
      setPalaceRecallMode(false);
      setPalaceEvaluationResult(null);
      await loadLearningSnapshot();
      setStudioNotice(`Created Memory Palace "${data.palace.title}" with ${data.palace.loci.length} spatial loci.`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to create Memory Palace.');
    } finally {
      setLearningLoading(false);
    }
  };

  const handleEvaluateMemoryRecall = async (palaceId: string) => {
    setLearningLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{
        scorePct: number;
        correctCount: number;
        totalLoci: number;
      }>(`/api/studios/learning/memory-palace/${encodeURIComponent(palaceId)}/evaluate`, {
        method: 'POST',
        body: JSON.stringify({
          answersByLocusId: palaceAnswers,
        }),
      });
      setPalaceEvaluationResult({
        scorePct: data.scorePct,
        correctCount: data.correctCount,
        totalLoci: data.totalLoci,
      });
      await loadLearningSnapshot();
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to evaluate recall.');
    } finally {
      setLearningLoading(false);
    }
  };

  const handleCreateFlashcard = async () => {
    setLearningLoading(true);
    setStudioError('');
    try {
      await studioFetchJson('/api/studios/learning/flashcards', {
        method: 'POST',
        body: JSON.stringify({
          deckTopic: cardTopicInput,
          frontPrompt: cardFrontInput,
          backAnswer: cardBackInput,
        }),
      });
      setCardFrontInput('');
      setCardBackInput('');
      await loadLearningSnapshot();
      setStudioNotice('Added flashcard to SM-2 Spaced Repetition deck.');
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to create flashcard.');
    } finally {
      setLearningLoading(false);
    }
  };

  const handleReviewFlashcard = async (cardId: string, quality: number) => {
    setStudioError('');
    try {
      await studioFetchJson(
        `/api/studios/learning/flashcards/${encodeURIComponent(cardId)}/review`,
        {
          method: 'POST',
          body: JSON.stringify({ quality }),
        },
      );
      await loadLearningSnapshot();
      setStudioNotice(`Updated SM-2 schedule (recall quality ${quality}/5).`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to record flashcard review.');
    }
  };

  const handleCreateSkillChallenge = async () => {
    setLearningLoading(true);
    setStudioError('');
    try {
      await studioFetchJson('/api/studios/learning/skill-challenge', {
        method: 'POST',
        body: JSON.stringify({
          skillName: skillNameInput,
          weeklyHoursAvailable: skillHoursInput,
          learningGoal: skillGoalInput,
        }),
      });
      await loadLearningSnapshot();
      setStudioNotice(`Generated structured skill roadmap for "${skillNameInput}".`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to generate skill challenge.');
    } finally {
      setLearningLoading(false);
    }
  };

  const handleCheckInHabit = async (name: string, habitId?: string) => {
    setStudioError('');
    try {
      await studioFetchJson('/api/studios/learning/habits/checkin', {
        method: 'POST',
        body: JSON.stringify({
          habitId,
          name,
          category: 'learning',
        }),
      });
      await loadLearningSnapshot();
      setStudioNotice(`Logged daily practice check-in for "${name}".`);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to check in habit.');
    }
  };

  // Handlers: Trading Studio
  const handleRunBacktest = async () => {
    setTradingLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ backtest: NonNullable<typeof backtestResult> }>(
        '/api/studios/trading/backtest',
        {
          method: 'POST',
          body: JSON.stringify({
            symbol: selectedSymbol,
            strategyType: backtestStrategy,
            feeBps: backtestFeeBps,
            slippageBps: backtestSlippageBps,
            initialCapitalUsd: 100_000,
          }),
        },
      );
      setBacktestResult(data.backtest);
      setStudioNotice(
        `Completed historical backtest on ${selectedSymbol} (${data.backtest.totalTrades} simulated trades).`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Backtest simulation failed.');
    } finally {
      setTradingLoading(false);
    }
  };

  const handleSubmitPaperOrder = async () => {
    setTradingLoading(true);
    setStudioError('');
    try {
      await studioFetchJson('/api/studios/trading/paper/order', {
        method: 'POST',
        body: JSON.stringify({
          symbol: selectedSymbol,
          side: orderSide,
          quantity: Number(orderQty),
          feeBps: backtestFeeBps,
          slippageBps: backtestSlippageBps,
        }),
      });
      await loadTradingStudio(selectedSymbol);
      setStudioNotice(
        `[PAPER TRADING SIMULATION] Executed virtual ${orderSide.toUpperCase()} ${orderQty} ${selectedSymbol}.`,
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Paper order rejected.');
    } finally {
      setTradingLoading(false);
    }
  };

  const handleResetPaperAccount = async () => {
    setTradingLoading(true);
    setStudioError('');
    try {
      await studioFetchJson('/api/studios/trading/paper/reset', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadTradingStudio(selectedSymbol);
      setStudioNotice('Reset virtual Paper Trading account to $100,000.00 initial simulation balance.');
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to reset paper account.');
    } finally {
      setTradingLoading(false);
    }
  };

  // Handlers: World Intelligence & Maps
  const handleWorldPlaceSearch = async () => {
    setWorldLoading(true);
    setStudioError('');
    try {
      const data = await studioFetchJson<{ mapPayload: MapPayloadUI }>('/api/maps/search', {
        method: 'POST',
        body: JSON.stringify({ query: worldSearchQuery }),
      });
      setWorldMapPayload(data.mapPayload);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Place discovery search failed.');
    } finally {
      setWorldLoading(false);
    }
  };

  const handleWorldRouteCalculate = async () => {
    setWorldLoading(true);
    setStudioError('');
    try {
      const prompt = `Route from ${worldRouteOrigin} to ${worldRouteDestination} by ${worldTravelMode}`;
      const data = await studioFetchJson<{ mapPayload: MapPayloadUI }>('/api/maps/search', {
        method: 'POST',
        body: JSON.stringify({ query: prompt }),
      });
      setWorldMapPayload(data.mapPayload);
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Route calculation failed.');
    } finally {
      setWorldLoading(false);
    }
  };

  const selectedDiscoveryItem =
    discoveryResults.find((r) => r.tool.id === selectedToolId) || discoveryResults[0] || null;
  const activeDevRevision =
    activeDevProject?.revisions[activeRevisionIdx] ||
    activeDevProject?.revisions[activeDevProject.revisions.length - 1] ||
    null;
  const activePalace =
    memoryPalaces.find((p) => p.palaceId === activePalaceId) || memoryPalaces[0] || null;
  const currentMeta = ULTRON_COMMAND_SECTIONS.find((s) => s.id === activeSection);

  return (
    <div className="w-full max-w-[1160px] mx-auto px-4 sm:px-6 py-5 space-y-5">
      {/* Unified Command Centre Top Studio Switcher */}
      <header
        className="rounded-xl border p-4 flex flex-col gap-3"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span
                className="text-[11px] font-mono uppercase tracking-wider"
                style={{ color: 'var(--accent-primary)' }}
              >
                ULTRON UNIFIED COMMAND CENTRE
              </span>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                /
              </span>
              <span
                className="text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                {currentMeta?.label}
              </span>
            </div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {currentMeta?.description}
            </p>
          </div>

          <button
            type="button"
            onClick={() => onSelectSection('workspace')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent-primary)',
            }}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Return to AI Workspace Chat</span>
          </button>
        </div>

        {/* Studio Navigation Tabs */}
        <nav
          aria-label="ULTRON Command Studios"
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          {ULTRON_COMMAND_SECTIONS.map((sec) => {
            const isActive = sec.id === activeSection;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => onSelectSection(sec.id)}
                className="px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                style={{
                  backgroundColor: isActive ? 'var(--cta-bg)' : 'var(--bg-input)',
                  borderColor: isActive ? 'transparent' : 'var(--border-subtle)',
                  color: isActive ? 'var(--cta-text)' : 'var(--text-secondary)',
                }}
              >
                {sec.shortLabel}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Status & Error Notices */}
      {studioError && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 text-xs text-rose-400 flex items-center justify-between gap-3"
        >
          <span>{studioError}</span>
          <div className="flex items-center gap-3 shrink-0">
            {onSignInGoogle && studioError.toLowerCase().includes('sign in') && (
              <button
                type="button"
                onClick={onSignInGoogle}
                className="px-2.5 py-1 rounded-md bg-[#E6E9EF] text-[#0B0D10] font-semibold hover:bg-white cursor-pointer"
              >
                Sign in with Google
              </button>
            )}
            <button
              type="button"
              onClick={() => setStudioError('')}
              className="font-semibold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {studioNotice && (
        <div
          role="status"
          className="px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--accent-border)',
            color: 'var(--text-primary)',
          }}
        >
          <span>{studioNotice}</span>
          <button
            type="button"
            onClick={() => setStudioNotice('')}
            className="font-semibold cursor-pointer"
            style={{ color: 'var(--accent-primary)' }}
          >
            OK
          </button>
        </div>
      )}

      {/* ====================================================================
          SECTION 1: AI TOOLS DISCOVERY STUDIO
         ==================================================================== */}
      {activeSection === 'discovery' && (
        <div className="space-y-5">
          {/* Search & Multi-Criteria Filter Bar */}
          <section
            className="rounded-xl border p-4 space-y-3"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-5 relative">
                <Search
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type="text"
                  value={discoveryQuery}
                  onChange={(e) => setDiscoveryQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadDiscoveryTools();
                  }}
                  placeholder="Describe your task (e.g., local coding, offline transcription, backtesting)…"
                  className="w-full pl-9 pr-3 py-2 rounded-lg border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="md:col-span-3">
                <select
                  aria-label="Filter by AI tool category"
                  value={discoveryCategory}
                  onChange={(e) => setDiscoveryCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="">All 17 Categories</option>
                  {discoveryCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat.replace(/_/g, ' ').toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3">
                <select
                  aria-label="Filter by pricing and open-source license"
                  value={discoveryPricing}
                  onChange={(e) =>
                    setDiscoveryPricing(
                      e.target.value as
                        | 'all'
                        | 'free_only'
                        | 'open_source_only'
                        | 'freemium_or_free',
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="all">All Pricing Models</option>
                  <option value="free_only">100% Free & Open-Source Only</option>
                  <option value="open_source_only">Open-Source Licensed</option>
                  <option value="freemium_or_free">Free Tier Available</option>
                </select>
              </div>

              <div className="md:col-span-1 flex">
                <button
                  type="button"
                  onClick={() => void loadDiscoveryTools()}
                  className="w-full px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  Filter
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span>
                Showing <strong className="font-mono tabular-nums">{discoveryResults.length}</strong> verified tools across 17 categories. Unverified pricing is explicitly labeled.
              </span>
              <span>
                Community Tier Rankings: S=5.0 · A=4.0 · B=3.0 · C=2.0 · D=1.0 (0 votes = UNRANKED)
              </span>
            </div>
          </section>

          {/* Master-Detail Split Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left Directory Table / List */}
            <div className="lg:col-span-7 space-y-2.5">
              {discoveryLoading ? (
                <div className="p-8 rounded-xl border text-center text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
                  <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
                  Loading verified AI tools directory…
                </div>
              ) : (
                discoveryResults.map((item) => {
                  const isSelected = selectedDiscoveryItem?.tool.id === item.tool.id;
                  return (
                    <div
                      key={item.tool.id}
                      onClick={() => setSelectedToolId(item.tool.id)}
                      className="rounded-xl border p-4 transition-colors cursor-pointer space-y-2"
                      style={{
                        backgroundColor: isSelected ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                        borderColor: isSelected ? 'var(--accent-border)' : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                              {item.tool.name}
                            </h3>
                            <span
                              className="px-1.5 py-0.5 rounded-md border text-[10px] font-mono uppercase"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              {item.tool.category.replace(/_/g, ' ')}
                            </span>
                            <span
                              className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold"
                              style={{
                                backgroundColor: item.tool.isOpenSource
                                  ? 'rgba(16, 185, 129, 0.14)'
                                  : 'rgba(245, 158, 11, 0.14)',
                                color: item.tool.isOpenSource ? '#10B981' : '#F59E0B',
                              }}
                            >
                              {item.tool.isOpenSource
                                ? `OPEN SOURCE · ${item.tool.license}`
                                : item.tool.pricingModel.toUpperCase()}
                            </span>
                          </div>
                          <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            {item.tool.summary}
                          </p>
                        </div>

                        <div className="text-right shrink-0 font-mono">
                          <div className="text-xs font-bold tabular-nums" style={{ color: 'var(--accent-primary)' }}>
                            Tier: {item.communityRanking.communityTier}
                          </div>
                          <div className="text-[10px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                            {item.communityRanking.voteCount} votes · Fit {item.suitabilityScore}%
                          </div>
                        </div>
                      </div>

                      <div
                        className="text-[11px] pt-2 border-t flex flex-wrap items-center justify-between gap-2"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        <span>Why suitable: {item.suitabilityExplanation}</span>
                        <span className="font-mono">Verified {item.tool.lastVerifiedDate}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Right Inspector: Provenance, Free Alternatives, Tier Voting, Reviews & GitHub Repo Intelligence */}
            <div className="lg:col-span-5 space-y-4">
              {selectedDiscoveryItem && (
                <section
                  className="rounded-xl border p-4 space-y-4"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div>
                      <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
                        {selectedDiscoveryItem.tool.name}
                      </h3>
                      <p className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                        License: {selectedDiscoveryItem.tool.license} · Pricing: {selectedDiscoveryItem.tool.pricingDetails}
                      </p>
                    </div>
                    <a
                      href={selectedDiscoveryItem.tool.officialUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-medium"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      <span>Official Site</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {/* Strengths & Known Limitations */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>
                        Verified Strengths
                      </div>
                      <ul className="space-y-1 list-disc list-inside" style={{ color: 'var(--text-secondary)' }}>
                        {selectedDiscoveryItem.tool.strengths.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>
                        Known Limitations
                      </div>
                      <ul className="space-y-1 list-disc list-inside" style={{ color: 'var(--text-secondary)' }}>
                        {selectedDiscoveryItem.tool.knownLimitations.map((l, i) => (
                          <li key={i}>{l}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {/* Free & Open-Source Alternatives */}
                  {selectedDiscoveryItem.recommendedFreeAlternatives.length > 0 && (
                    <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Verified Free & Open-Source Alternatives
                      </div>
                      <div className="space-y-1">
                        {selectedDiscoveryItem.recommendedFreeAlternatives.map((alt) => (
                          <div
                            key={alt.id}
                            className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-md border"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div>
                              <span className="font-semibold">{alt.name}</span>{' '}
                              <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                ({alt.license})
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSelectedToolId(alt.id)}
                              className="text-[11px] font-semibold cursor-pointer"
                              style={{ color: 'var(--accent-primary)' }}
                            >
                              Inspect Alternative →
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Caller-Scoped Community Tier Voting (S / A / B / C / D) */}
                  <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Cast Community Tier Vote (1 vote per caller)
                      </span>
                      <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        Avg Score: {selectedDiscoveryItem.communityRanking.averageScore ?? 'N/A'}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {(['S', 'A', 'B', 'C', 'D'] as const).map((tier) => (
                        <button
                          key={tier}
                          type="button"
                          onClick={() => void handleVoteTier(selectedDiscoveryItem.tool.id, tier)}
                          className="py-1.5 rounded-md border font-mono text-xs font-bold transition-colors cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {tier} ({selectedDiscoveryItem.communityRanking.tierBreakdown[tier] ?? 0})
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Submit Moderated User Review */}
                  <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      Submit Verified User Review ({selectedDiscoveryItem.communityRanking.reviewCount} published)
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={reviewProsInput}
                        onChange={(e) => setReviewProsInput(e.target.value)}
                        placeholder="Primary strength / pro…"
                        className="px-2.5 py-1.5 rounded-md border text-xs"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <input
                        type="text"
                        value={reviewConsInput}
                        onChange={(e) => setReviewConsInput(e.target.value)}
                        placeholder="Limitation / con…"
                        className="px-2.5 py-1.5 rounded-md border text-xs"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={reviewBodyInput}
                      onChange={(e) => setReviewBodyInput(e.target.value)}
                      placeholder="Write your real technical review (min 10 characters; HTML and spam links are filtered)…"
                      className="w-full px-2.5 py-1.5 rounded-md border text-xs"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                        <span>Rating:</span>
                        <select
                          value={reviewRatingInput}
                          onChange={(e) => setReviewRatingInput(Number(e.target.value))}
                          className="px-2 py-1 rounded border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {[5, 4, 3, 2, 1].map((n) => (
                            <option key={n} value={n}>
                              {n} / 5
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleSubmitToolReview(selectedDiscoveryItem.tool.id)}
                        className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        Post Review
                      </button>
                    </div>

                    {selectedDiscoveryItem.communityRanking.reviews.length > 0 && (
                      <div className="space-y-1.5 pt-2">
                        {selectedDiscoveryItem.communityRanking.reviews.map((rev) => (
                          <div
                            key={rev.reviewId}
                            className="p-2.5 rounded-md border text-xs space-y-1"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div className="flex items-center justify-between font-mono text-[11px]">
                              <span>Rating: {rev.rating}/5</span>
                              <span>Pros: {rev.pros}</span>
                            </div>
                            <p style={{ color: 'var(--text-secondary)' }}>{rev.body}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Send comparison prompt to AI Workspace */}
                  <div className="pt-2 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    {selectedDiscoveryItem.tool.githubOwnerRepo && (
                      <button
                        type="button"
                        onClick={() => {
                          const repo = selectedDiscoveryItem.tool.githubOwnerRepo!;
                          setGithubLookupInput(repo);
                          void handleInspectGitHubRepo(repo);
                        }}
                        className="px-2.5 py-1.5 rounded-md border text-xs font-medium cursor-pointer"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        Inspect GitHub Repo
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        onSendPromptToWorkspace(
                          `Compare ${selectedDiscoveryItem.tool.name} (${selectedDiscoveryItem.tool.license}) against its free/open-source alternatives for ${selectedDiscoveryItem.tool.supportedTasks.join(', ')}.`,
                        )
                      }
                      className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ml-auto"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      Ask ULTRON Council to Compare →
                    </button>
                  </div>
                </section>
              )}

              {/* GitHub Repository Intelligence Card */}
              <section
                className="rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                  <GitBranch className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                  <span>Official GitHub Repository Intelligence (Cached REST Lookup)</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={githubLookupInput}
                    onChange={(e) => setGithubLookupInput(e.target.value)}
                    placeholder="owner/repo (e.g. ollama/ollama)"
                    className="flex-1 px-2.5 py-1.5 rounded-md border text-xs font-mono"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    disabled={githubLoading}
                    onClick={() => void handleInspectGitHubRepo(githubLookupInput)}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    {githubLoading ? 'Checking…' : 'Inspect'}
                  </button>
                </div>

                {githubRepoInfo && (
                  <div
                    className="p-3 rounded-lg border text-xs space-y-2"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <a
                        href={githubRepoInfo.htmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono font-bold underline"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        {githubRepoInfo.ownerRepo}
                      </a>
                      <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        License: {githubRepoInfo.licenseSpdx}
                      </span>
                    </div>
                    <p style={{ color: 'var(--text-secondary)' }}>{githubRepoInfo.description}</p>
                    <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums pt-1">
                      <div>Stars: {githubRepoInfo.stars ?? 'Snapshot'}</div>
                      <div>Forks: {githubRepoInfo.forks ?? 'Snapshot'}</div>
                      <div>Issues: {githubRepoInfo.openIssues ?? 'Snapshot'}</div>
                    </div>
                    <p className="text-[10.5px] italic" style={{ color: 'var(--text-muted)' }}>
                      {githubRepoInfo.qualityDisclaimer}
                    </p>
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          SECTION 2: CREATIVE STUDIO (MARKETING & VISUAL STUDIOS)
         ==================================================================== */}
      {activeSection === 'creative' && (
        <div className="space-y-5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCreativeSubTab('marketing')}
              className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor:
                  creativeSubTab === 'marketing' ? 'var(--cta-bg)' : 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color:
                  creativeSubTab === 'marketing' ? 'var(--cta-text)' : 'var(--text-secondary)',
              }}
            >
              6.1 Marketing Studio (Brand Extraction & 7-Format Campaigns)
            </button>
            <button
              type="button"
              onClick={() => setCreativeSubTab('visual')}
              className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor:
                  creativeSubTab === 'visual' ? 'var(--cta-bg)' : 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: creativeSubTab === 'visual' ? 'var(--cta-text)' : 'var(--text-secondary)',
              }}
            >
              6.3 Visual Studio (Moodboards & Structured Image Prompts)
            </button>
          </div>

          {creativeSubTab === 'marketing' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Brand Profile Extractor with Explicit External URL Approval Gate */}
              <section
                className="lg:col-span-5 rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                  Step 1: Brand Profile Extraction
                </h3>
                <div className="space-y-2 text-xs">
                  <label className="block font-medium">Brand Name</label>
                  <input
                    type="text"
                    value={brandNameInput}
                    onChange={(e) => setBrandNameInput(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />

                  <label className="block font-medium pt-1">
                    Optional Public Website URL (Requires Explicit User Approval)
                  </label>
                  <input
                    type="url"
                    value={brandUrlInput}
                    onChange={(e) => setBrandUrlInput(e.target.value)}
                    placeholder="https://example.com (leave blank for manual brief)"
                    className="w-full px-3 py-1.5 rounded-md border font-mono"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />

                  {brandUrlInput.trim().length > 0 && (
                    <label
                      className="flex items-start gap-2 p-2.5 rounded-md border text-[11px] cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--accent-border)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={userApprovedBrandUrlFetch}
                        onChange={(e) => setUserApprovedBrandUrlFetch(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        <strong>Explicit User Approval:</strong> I authorize ULTRON to perform a one-time SSRF-guarded public HTTP GET to inspect the URL above for brand title, colors, and messaging.
                      </span>
                    </label>
                  )}

                  <label className="block font-medium pt-1">Brand Brief & Color Hex Notes</label>
                  <textarea
                    rows={3}
                    value={brandManualNotesInput}
                    onChange={(e) => setBrandManualNotesInput(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />

                  <label className="block font-medium pt-1">Target Audience</label>
                  <input
                    type="text"
                    value={brandAudienceInput}
                    onChange={(e) => setBrandAudienceInput(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />

                  <button
                    type="button"
                    disabled={creativeLoading}
                    onClick={() => void handleExtractBrandProfile()}
                    className="w-full py-2 rounded-lg text-xs font-semibold cursor-pointer mt-2"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    {creativeLoading ? 'Extracting Brand Profile…' : 'Extract Brand Profile'}
                  </button>
                </div>

                {extractedBrand && (
                  <div
                    className="p-3 rounded-lg border text-xs space-y-2 mt-3"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="font-bold">{extractedBrand.brandName}</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      Tone: {extractedBrand.inferredTone}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {extractedBrand.extractedColorsHex.map((hex) => (
                        <span
                          key={hex}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono text-[10.5px]"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-sm inline-block"
                            style={{ backgroundColor: hex }}
                          />
                          {hex}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {/* Multi-Format Marketing Asset Generator */}
              <section
                className="lg:col-span-7 rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                  Step 2: Generate 7-Format Marketing Campaign
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-medium mb-1">Campaign Goal</label>
                    <input
                      type="text"
                      value={campaignGoalInput}
                      onChange={(e) => setCampaignGoalInput(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-md border"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Core Offer / Value Proposition</label>
                    <input
                      type="text"
                      value={productOfferInput}
                      onChange={(e) => setProductOfferInput(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-md border"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!extractedBrand || creativeLoading}
                    onClick={() => void handleGenerateCampaign()}
                    className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    Generate All 7 Campaign Formats
                  </button>

                  {generatedCampaign && (
                    <button
                      type="button"
                      onClick={() =>
                        onPublishDocumentToWorkspace({
                          id: `campaign_${generatedCampaign.campaignId}`,
                          title: `${generatedCampaign.brandName} Marketing Campaign`,
                          kind: 'report',
                          content: generatedCampaign.assets
                            .map((a) => `## ${a.title}\n\n**${a.headline}**\n\n${a.body}\n\n**CTA:** ${a.callToAction}`)
                            .join('\n\n---\n\n'),
                          updatedAt: Date.now(),
                        })
                      }
                      className="px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer"
                      style={{
                        borderColor: 'var(--accent-border)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      Export Campaign to Workspace Document →
                    </button>
                  )}
                </div>

                {generatedCampaign && (
                  <div className="space-y-3 pt-2 max-h-[540px] overflow-y-auto pr-1">
                    {generatedCampaign.assets.map((asset) => (
                      <div
                        key={asset.format}
                        className="p-3.5 rounded-lg border space-y-2 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold" style={{ color: 'var(--text-primary)' }}>
                            {asset.title}
                          </span>
                          <span className="font-mono text-[10.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                            {asset.format} · {asset.characterCount} chars
                          </span>
                        </div>
                        <pre
                          className="whitespace-pre-wrap font-sans text-xs leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {asset.body}
                        </pre>
                        <div className="text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                          CTA: {asset.callToAction}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* 6.3 Visual Studio */
            <section
              className="rounded-xl border p-4 space-y-4"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
                <div className="md:col-span-4">
                  <label className="block font-medium mb-1">Project / Moodboard Title</label>
                  <input
                    type="text"
                    value={visualTitleInput}
                    onChange={(e) => setVisualTitleInput(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <div className="md:col-span-6">
                  <label className="block font-medium mb-1">Creative & Visual Direction</label>
                  <input
                    type="text"
                    value={visualDirectionInput}
                    onChange={(e) => setVisualDirectionInput(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <div className="md:col-span-2 flex items-end">
                  <button
                    type="button"
                    onClick={() => void handleGenerateVisualBoard()}
                    className="w-full py-2 rounded-lg text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    Build Board
                  </button>
                </div>
              </div>

              {visualBoard && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 text-xs">
                  <div
                    className="p-3.5 rounded-lg border space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="font-bold">Color System & Typography Pairing</div>
                    <div className="grid grid-cols-2 gap-2">
                      {visualBoard.colorPalette.map((sw) => (
                        <div
                          key={sw.hex}
                          className="p-2 rounded border flex items-center gap-2"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <span
                            className="w-5 h-5 rounded shrink-0 border"
                            style={{ backgroundColor: sw.hex, borderColor: 'var(--border-subtle)' }}
                          />
                          <div>
                            <div className="font-mono font-bold text-[11px]">{sw.hex}</div>
                            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              {sw.name}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="pt-2 space-y-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                      <div>Heading: {visualBoard.typographyPairing.headingFont}</div>
                      <div>Body: {visualBoard.typographyPairing.bodyFont}</div>
                      <div>Monospace: {visualBoard.typographyPairing.monospaceFont}</div>
                    </div>
                  </div>

                  <div
                    className="p-3.5 rounded-lg border space-y-2.5"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="font-bold">Structured Image Prompts (Local vs. External Provenance)</div>
                    {visualBoard.structuredImagePrompts.map((p, idx) => (
                      <div
                        key={idx}
                        className="p-2.5 rounded border space-y-1"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold">{p.targetUse}</span>
                          <span className="font-mono text-[10px]" style={{ color: 'var(--accent-primary)' }}>
                            {p.processingMode}
                          </span>
                        </div>
                        <p className="font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {p.promptText}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* ====================================================================
          SECTION 3: DEVELOPMENT, REVERSE ENGINEERING & AUTONOMOUS ENGINEERING STUDIO
         ==================================================================== */}
      {activeSection === 'development' && (
        <div className="space-y-5">
          {/* Sub-Navigation Bar for Engineering Intelligence Capabilities */}
          <div
            className="rounded-xl border p-3 space-y-2.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'reverse_engineering', label: '1. Reverse Engineering & Ingestion' },
                    { id: 'e2e_demo', label: '2. Sample Repo Workflow (Manual)' },
                    { id: 'product_intelligence', label: '3. Product & Competitor Matrix' },
                    { id: 'capability_selection', label: '4. Controlled Tool & Capability Selector' },
                    { id: 'continuous_improvement', label: '5. Continuous Improvement Engine' },
                    { id: 'capability_honesty', label: '6. Capability Honesty & Audit Trail' },
                    { id: 'app_sandbox', label: '7. Sandboxed App Builder' },
                  ] as const
                ).map((tab) => {
                  const active = devSubMode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setDevSubMode(tab.id)}
                      className="px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      style={{
                        backgroundColor: active ? 'var(--cta-bg)' : 'var(--bg-input)',
                        borderColor: active ? 'transparent' : 'var(--border-subtle)',
                        color: active ? 'var(--cta-text)' : 'var(--text-secondary)',
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
              <span
                className="font-mono text-[11px] whitespace-nowrap"
                style={{ color: 'var(--accent-primary)' }}
              >
                Engineering Model: Gemini 4 Argon · V1 4-Model Allowlist Enforced
              </span>
            </div>

            {capabilityHonestyData && (
              <div
                className="pt-2 border-t flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span>
                    Storage:{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>
                      {capabilityHonestyData.storageHealth?.status || 'degraded_ephemeral_local_disk'}
                    </strong>
                  </span>
                  <span>
                    Untrusted Runtime Exec:{' '}
                    <strong style={{ color: 'var(--accent-primary)' }}>
                      {capabilityHonestyData.executionProvider?.operationalStatus || 'Unavailable'} (
                      {capabilityHonestyData.executionProvider?.sandboxEnvironment || 'none_in_process_blocked'})
                    </strong>
                  </span>
                </div>
                {capabilityHonestyData.quotaUsage && (
                  <div className="flex flex-wrap items-center gap-3">
                    <span>
                      Workspaces: {capabilityHonestyData.quotaUsage.activeWorkspacesCount}/
                      {capabilityHonestyData.quotaUsage.limits.maxWorkspacesPerCaller}
                    </span>
                    <span>
                      Storage Used: {(capabilityHonestyData.quotaUsage.totalStorageBytes / 1024).toFixed(1)} KB /{' '}
                      {(capabilityHonestyData.quotaUsage.limits.maxStorageBytesPerCaller / (1024 * 1024)).toFixed(0)} MB
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3.1 END-TO-END SAMPLE REPOSITORY DEMONSTRATION (MANUAL SAMPLE WORKFLOW) */}
          {devSubMode === 'e2e_demo' && (
            <div className="space-y-4 text-xs">
              <section
                className="rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                      End-to-End Sample Repository Verification (10-Step Isolated Workflow)
                    </h3>
                    <p style={{ color: 'var(--text-muted)' }}>
                      Manually runs the 10-step autonomous engineering pipeline on the permitted MIT sample repository (`open-ledger-mini`), creating an isolated workspace clone, identifying floating-point cent drift and HMAC timing defects, generating unified diffs, and performing non-executing 5-stage static AST & contract verification.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={engLoading}
                      onClick={() => void handleRunE2eSampleDemo()}
                      className="px-4 py-2 rounded-lg font-semibold cursor-pointer whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--cta-bg)',
                        color: 'var(--cta-text)',
                      }}
                    >
                      {engLoading ? 'Running 10-Step Pipeline…' : 'Run 10-Step Sample Verification'}
                    </button>
                    {e2eDemoReport && (
                      <button
                        type="button"
                        onClick={() =>
                          onPublishDocumentToWorkspace({
                            id: `e2e_report_${e2eDemoReport.workflowRunId}`,
                            title: `E2E Engineering Report — ${e2eDemoReport.sampleRepository.name}`,
                            kind: 'report',
                            content: [
                              `# End-to-End Engineering Verification Report`,
                              `- **Engineering Model**: ${e2eDemoReport.engineeringModel}`,
                              `- **Repository**: ${e2eDemoReport.sampleRepository.name} (${e2eDemoReport.sampleRepository.license})`,
                              `- **Isolated Workspace**: \`${e2eDemoReport.isolatedWorkspace.isolationBoundary.virtualRoot}\` (Production Access: \`false\`)`,
                              ``,
                              `## 10 Executed Verification Steps`,
                              ...e2eDemoReport.stepsCompleted.map(
                                (s) =>
                                  `${s.stepNumber}. **${s.title}** — \`${s.commandOrOperation}\`\n   - Evidence: ${s.verifiedEvidence}\n   - Files: ${s.exactFilesInvolved.join(', ')}`,
                              ),
                              ``,
                              `## Isolated Proposed Patches`,
                              ...e2eDemoReport.isolatedWorkspace.proposedPatches.map(
                                (p) => `### ${p.targetFilePath}\n\`\`\`diff\n${p.unifiedDiff}\n\`\`\``,
                              ),
                              ``,
                              `## Post-Patch Static & Contract Verification Output`,
                              `\`\`\`\n${e2eDemoReport.reimplementationPackage.deliverables.verificationReport.postPatchTestRun.stdoutLog}\n\`\`\``,
                            ].join('\n'),
                            updatedAt: Date.now(),
                          })
                        }
                        className="px-3 py-2 rounded-lg border font-semibold cursor-pointer whitespace-nowrap"
                        style={{
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        Export Report to Workspace →
                      </button>
                    )}
                  </div>
                </div>

                {!e2eDemoReport ? (
                  <div
                    className="p-4 rounded-lg border font-mono text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    No sample workflow has been auto-triggered. Click &ldquo;Run 10-Step Sample Verification&rdquo; above to inspect the permitted sample repository in an isolated workspace, or use Tab 1 (&ldquo;Reverse Engineering & Ingestion&rdquo;) to ingest a real public GitHub repository, ZIP archive, or pasted codebase.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2">
                    {/* Left: 10 Steps Checklist & Command Audit Log */}
                    <div className="lg:col-span-6 space-y-3">
                      <div className="font-bold">10-Step Verification Evidence Ledger</div>
                      <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                        {e2eDemoReport.stepsCompleted.map((step) => (
                          <div
                            key={step.stepNumber}
                            className="p-2.5 rounded-lg border space-y-1"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                                {step.stepNumber}. {step.title}
                              </span>
                              <span className="font-mono text-[10.5px] text-emerald-500">
                                VERIFIED
                              </span>
                            </div>
                            <div className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                              Operation: {step.commandOrOperation}
                            </div>
                            <div style={{ color: 'var(--text-secondary)' }}>{step.verifiedEvidence}</div>
                            <div className="font-mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                              Files: {step.exactFilesInvolved.join(' · ')}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Right: Isolated Patches & Non-Executing Static AST Verification Output */}
                    <div className="lg:col-span-6 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="font-bold">
                          Isolated Workspace Patches ({e2eDemoReport.isolatedWorkspace.isolationBoundary.virtualRoot})
                        </span>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Production Access: Blocked
                        </span>
                      </div>

                      <div className="space-y-2.5 max-h-[260px] overflow-y-auto pr-1">
                        {e2eDemoReport.isolatedWorkspace.proposedPatches.map((patch) => (
                          <div
                            key={patch.patchId}
                            className="p-3 rounded-lg border space-y-2"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-bold">{patch.targetFilePath}</span>
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                  Status: {patch.humanApprovalStatus}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleReviewIsolatedPatch(
                                      e2eDemoReport.isolatedWorkspace.workspaceId,
                                      patch.patchId,
                                      'approved',
                                    )
                                  }
                                  className="px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer"
                                  style={{
                                    borderColor: 'var(--accent-border)',
                                    color: 'var(--accent-primary)',
                                  }}
                                >
                                  Approve Patch
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleReviewIsolatedPatch(
                                      e2eDemoReport.isolatedWorkspace.workspaceId,
                                      patch.patchId,
                                      'rejected',
                                    )
                                  }
                                  className="px-2 py-0.5 rounded border text-[11px] cursor-pointer"
                                  style={{
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  Reject
                                </button>
                              </div>
                            </div>
                            <p style={{ color: 'var(--text-secondary)' }}>{patch.summary}</p>
                            <pre
                              className="p-2 rounded border font-mono text-[10.5px] overflow-x-auto max-h-[120px]"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              {patch.unifiedDiff}
                            </pre>
                          </div>
                        ))}
                      </div>

                      {/* Non-Executing Static AST & Contract Invariant Comparison */}
                      <div
                        className="p-3 rounded-lg border space-y-2"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between font-mono tabular-nums">
                          <span>
                            Pre-Patch Static Invariants:{' '}
                            <strong>
                              {
                                e2eDemoReport.reimplementationPackage.deliverables.verificationReport
                                  .prePatchTestRun.passedTests
                              }
                              /
                              {
                                e2eDemoReport.reimplementationPackage.deliverables.verificationReport
                                  .prePatchTestRun.totalTests
                              }{' '}
                              satisfied
                            </strong>
                          </span>
                          <span className="text-emerald-500 font-bold">
                            Post-Patch Static Invariants:{' '}
                            {
                              e2eDemoReport.reimplementationPackage.deliverables.verificationReport
                                .postPatchTestRun.passedTests
                            }
                            /
                            {
                              e2eDemoReport.reimplementationPackage.deliverables.verificationReport
                                .postPatchTestRun.totalTests
                            }{' '}
                            SATISFIED (Non-Executing AST)
                          </span>
                        </div>
                        <pre
                          className="p-2 rounded border font-mono text-[10.5px] overflow-x-auto max-h-[120px]"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          {
                            e2eDemoReport.reimplementationPackage.deliverables.verificationReport
                              .postPatchTestRun.stdoutLog
                          }
                        </pre>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 3.2 REVERSE ENGINEERING ANALYZER (BOUNDED INGESTION, 5-STAGE STATIC VERIFICATION & EPISTEMIC SEPARATION) */}
          {devSubMode === 'reverse_engineering' && (
            <div className="space-y-4 text-xs">
              <section
                className="rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">
                      Authorized Technical Material & Bounded Project Ingestion Analyzer
                    </h3>
                    <p style={{ color: 'var(--text-muted)' }}>
                      Ingests public GitHub repositories (pinned to immutable 40-char commit SHA), hardened ZIP archives (metadata-first central-directory validation), pasted source/specs, or authorized public website surfaces. Never silently falls back to the sample repository.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div className="md:col-span-4">
                    <label className="block font-medium mb-1">Material Type</label>
                    <select
                      value={reMaterialType}
                      onChange={(e) => setReMaterialType(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md border"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="source_repository">Source-Code Repository (GitHub / ZIP / Paste / Sample)</option>
                      <option value="database_schema">Database Schema (SQL DDL)</option>
                      <option value="api_documentation">API Documentation (OpenAPI / REST)</option>
                      <option value="system_specification">System Specification / Architecture Doc</option>
                      <option value="public_website">Authorized Public Website Surface</option>
                    </select>
                  </div>
                  <div className="md:col-span-5">
                    <label className="block font-medium mb-1">Target System / Repository Name</label>
                    <input
                      type="text"
                      value={reTargetName}
                      onChange={(e) => setReTargetName(e.target.value)}
                      placeholder="e.g. open-ledger-service"
                      className="w-full px-2.5 py-1.5 rounded-md border"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <div className="md:col-span-3 flex items-end">
                    <button
                      type="button"
                      disabled={engLoading}
                      onClick={() => void handleRunReverseEngineering()}
                      className="w-full py-2 rounded-lg font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--cta-bg)',
                        color: 'var(--cta-text)',
                      }}
                    >
                      {engLoading ? 'Ingesting & Analyzing…' : 'Ingest & Run Reverse Engineering'}
                    </button>
                  </div>
                </div>

                {reMaterialType === 'source_repository' && (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold mr-1">Ingestion Source:</span>
                      {(
                        [
                          { id: 'github_url', label: 'Public GitHub Repository URL' },
                          { id: 'zip_upload', label: 'Project ZIP Archive (Metadata-Hardened)' },
                          { id: 'pasted_code', label: 'Pasted Multi-File Source Code' },
                          { id: 'permitted_sample', label: 'Permitted MIT Sample Repo (Explicit)' },
                        ] as const
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setReSourceInputMode(mode.id)}
                          className="px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor:
                              reSourceInputMode === mode.id ? 'var(--cta-bg)' : 'var(--bg-input)',
                            borderColor:
                              reSourceInputMode === mode.id ? 'transparent' : 'var(--border-subtle)',
                            color:
                              reSourceInputMode === mode.id
                                ? 'var(--cta-text)'
                                : 'var(--text-secondary)',
                          }}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>

                    {reSourceInputMode === 'github_url' && (
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                        <div className="md:col-span-8">
                          <label className="block font-medium mb-1">
                            Public GitHub Repository URL (Max 400 files, 15 MB total, 512 KB/file)
                          </label>
                          <input
                            type="url"
                            value={reGithubUrlInput}
                            onChange={(e) => setReGithubUrlInput(e.target.value)}
                            placeholder="https://github.com/owner/repository"
                            className="w-full px-3 py-1.5 rounded-md border font-mono text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </div>
                        <div className="md:col-span-4">
                          <label className="block font-medium mb-1">
                            Optional Branch or Commit SHA Ref
                          </label>
                          <input
                            type="text"
                            value={reGithubRefInput}
                            onChange={(e) => setReGithubRefInput(e.target.value)}
                            placeholder="main or 40-char commit SHA"
                            className="w-full px-3 py-1.5 rounded-md border font-mono text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-input)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {reSourceInputMode === 'zip_upload' && (
                      <div
                        className="p-3 rounded-lg border space-y-2"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <label className="block font-medium">
                          Select Project ZIP Archive (Max 10 MB compressed, 25 MB uncompressed, 400 entries, ≤20x expansion ratio)
                        </label>
                        <input
                          type="file"
                          accept=".zip,application/zip"
                          onChange={(e) => void handleZipFileSelect(e)}
                          className="block w-full text-xs cursor-pointer"
                        />
                        {reZipFileNameInput && (
                          <div className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                            Staged Archive: {reZipFileNameInput} ({Math.round((reZipBase64Input.length * 3) / 4 / 1024)} KB)
                          </div>
                        )}
                      </div>
                    )}

                    {reSourceInputMode === 'pasted_code' && (
                      <div>
                        <label className="block font-medium mb-1">
                          Pasted Source Code (Supports multi-file `// === FILE: path/to/file.ts ===` markers)
                        </label>
                        <textarea
                          rows={4}
                          value={reRawSpecInput}
                          onChange={(e) => setReRawSpecInput(e.target.value)}
                          placeholder="// === FILE: src/index.ts ===&#10;export function computeTotal(items: number[]) { return items.reduce((a, b) => a + b, 0); }"
                          className="w-full px-3 py-1.5 rounded-md border font-mono text-[11px]"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                    )}

                    {reSourceInputMode === 'permitted_sample' && (
                      <div
                        className="p-2.5 rounded-md border font-mono text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Explicitly selected Permitted MIT Sample Repository (`open-ledger-mini`, 4 files).
                      </div>
                    )}
                  </div>
                )}

                {reMaterialType === 'public_website' && (
                  <div>
                    <label className="block font-medium mb-1">
                      Authorized Public Website URL (SSRF-hardened; loopback & RFC1918 private IPs blocked)
                    </label>
                    <input
                      type="url"
                      value={rePublicUrlInput}
                      onChange={(e) => setRePublicUrlInput(e.target.value)}
                      placeholder="https://example.com"
                      className="w-full px-3 py-1.5 rounded-md border"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                )}

                {reMaterialType !== 'source_repository' && reMaterialType !== 'public_website' && (
                  <div>
                    <label className="block font-medium mb-1">
                      Authorized SQL Schema / OpenAPI Specification / Architecture Document Content (Required)
                    </label>
                    <textarea
                      rows={4}
                      value={reRawSpecInput}
                      onChange={(e) => setReRawSpecInput(e.target.value)}
                      placeholder="Paste authorized SQL CREATE TABLE statements, OpenAPI YAML/JSON, or system specification…"
                      className="w-full px-3 py-1.5 rounded-md border font-mono text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                )}

                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reAuthConfirmed}
                    onChange={(e) => setReAuthConfirmed(e.target.checked)}
                  />
                  <span style={{ color: 'var(--text-secondary)' }}>
                    I confirm this technical material is owned or explicitly authorized for analysis (respecting licenses, IP, and security boundaries).
                  </span>
                </label>

                {reReport && (
                  <div className="space-y-4 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    {/* Source Manifest & Ingestion Completeness Ledger */}
                    {reReport.sourceManifest && (
                      <div
                        className="p-3 rounded-lg border space-y-2"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-bold">
                            Ingested Source Manifest (SHA-256:{' '}
                            <span className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                              {reReport.sourceManifest.manifestHash.slice(0, 16)}…
                            </span>
                            )
                          </div>
                          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
                            <span>
                              Kind: <strong>{reReport.sourceManifest.sourceKind}</strong>
                            </span>
                            {reReport.sourceManifest.githubProvenance?.resolvedCommitSha && (
                              <span>
                                Commit SHA:{' '}
                                <strong>
                                  {reReport.sourceManifest.githubProvenance.resolvedCommitSha.slice(0, 12)}
                                </strong>
                              </span>
                            )}
                            <span>
                              Files: <strong>{reReport.fileStructure.length}</strong>
                            </span>
                            <span
                              className={
                                reReport.sourceManifest.ingestionCompleteness === 'complete'
                                  ? 'text-emerald-500 font-bold'
                                  : 'text-amber-500 font-bold'
                              }
                            >
                              Completeness: {reReport.sourceManifest.ingestionCompleteness.toUpperCase()}
                            </span>
                          </div>
                        </div>

                        {reReport.sourceManifest.omittedOrExcludedFiles &&
                          reReport.sourceManifest.omittedOrExcludedFiles.length > 0 && (
                            <div className="space-y-1 pt-1">
                              <div className="font-semibold text-amber-500">
                                Omitted / Unsupported / Excluded Files ({reReport.sourceManifest.omittedOrExcludedFiles.length}):
                              </div>
                              <div className="max-h-[110px] overflow-y-auto font-mono text-[10.5px] space-y-0.5">
                                {reReport.sourceManifest.omittedOrExcludedFiles.map((om, idx) => (
                                  <div key={idx} style={{ color: 'var(--text-muted)' }}>
                                    • {om.path} — [{om.category}] {om.reason}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                      </div>
                    )}

                    {/* Granular 5-Stage Static Verification Breakdown */}
                    {reReport.staticVerification && (
                      <div
                        className="p-3 rounded-lg border space-y-2"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold">Granular 5-Stage Static Verification (TypeScript Compiler AST)</span>
                          <span className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                            Runtime Execution: {capabilityHonestyData?.executionProvider?.operationalStatus || 'Unavailable'}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-5 gap-2 font-mono text-[11px]">
                          <div className="p-2 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                            <div className="font-bold">1. Syntax Parsing</div>
                            <div>Status: {reReport.staticVerification.syntaxParsing.status}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              Parsed: {reReport.staticVerification.syntaxParsing.filesParsed} files (
                              {reReport.staticVerification.syntaxParsing.syntaxErrorCount} errors)
                            </div>
                          </div>
                          <div className="p-2 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                            <div className="font-bold">2. AST Structure</div>
                            <div>Status: completed</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              Funcs: {reReport.staticVerification.astStructuralAnalysis.functionsCount} ·
                              Classes: {reReport.staticVerification.astStructuralAnalysis.classesCount}
                            </div>
                          </div>
                          <div className="p-2 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                            <div className="font-bold">3. Local Graph</div>
                            <div>Status: {reReport.staticVerification.localImportExportResolution.status}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              Checked Edges: {reReport.staticVerification.localImportExportResolution.checkedEdges}
                            </div>
                          </div>
                          <div className="p-2 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                            <div className="font-bold">4. External Deps</div>
                            <div>Status: {reReport.staticVerification.externalDependencyResolution.status}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              Unbundled: {reReport.staticVerification.externalDependencyResolution.unresolvedExternalPackages.length}
                            </div>
                          </div>
                          <div className="p-2 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                            <div className="font-bold">5. Type Checking</div>
                            <div>Status: {reReport.staticVerification.typeScriptTypeChecking.status}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              tsconfig: {reReport.staticVerification.typeScriptTypeChecking.hasTsConfigInSnapshot ? 'present' : 'absent'}
                            </div>
                          </div>
                        </div>
                        <div className="font-mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          Honesty Disclosure: {reReport.staticVerification.typeScriptTypeChecking.honestyDisclosure}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                      <div className="lg:col-span-6 space-y-3">
                        <div className="font-bold">Architecture Diagram & Component Mapping</div>
                        <pre
                          className="p-3 rounded-lg border font-mono text-[11px] overflow-x-auto"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          {reReport.dependencyGraph.asciiArchitectureDiagram}
                        </pre>
                        <div className="space-y-1.5">
                          <div className="font-bold">Security Weaknesses & Improvement Findings</div>
                          {[...reReport.securityWeaknesses, ...reReport.bugsAndImprovementOpportunities].map(
                            (f) => (
                              <div
                                key={f.findingId}
                                className="p-2.5 rounded-lg border space-y-1"
                                style={{
                                  backgroundColor: 'var(--bg-input)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold">{f.title}</span>
                                  <span className="font-mono text-[10.5px] uppercase text-amber-500">
                                    {f.severity} · {f.filePath}
                                  </span>
                                </div>
                                <p style={{ color: 'var(--text-secondary)' }}>{f.verifiedObservation}</p>
                                <p className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                                  Fix: {f.recommendedFix}
                                </p>
                              </div>
                            ),
                          )}
                        </div>
                      </div>

                      <div className="lg:col-span-6 space-y-3">
                        <div className="font-bold">Epistemic Separation (Verified vs. Inferred vs. Unknown)</div>
                        <div
                          className="p-3 rounded-lg border space-y-2"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="font-semibold text-emerald-500">1. Verified Observations</div>
                          <ul className="list-disc list-inside space-y-1" style={{ color: 'var(--text-secondary)' }}>
                            {reReport.epistemicSeparation.verifiedObservations.map((v, i) => (
                              <li key={i}>{v}</li>
                            ))}
                          </ul>
                          <div className="font-semibold text-amber-500 pt-1">2. Inferred Architectural Hypotheses</div>
                          <ul className="list-disc list-inside space-y-1" style={{ color: 'var(--text-secondary)' }}>
                            {reReport.epistemicSeparation.inferredHypotheses.map((h, i) => (
                              <li key={i}>{h}</li>
                            ))}
                          </ul>
                          <div className="font-semibold text-sky-400 pt-1">
                            3. Unknown / Inaccessible Implementation Details (Never Fabricated)
                          </div>
                          <ul className="list-disc list-inside space-y-1" style={{ color: 'var(--text-secondary)' }}>
                            {reReport.epistemicSeparation.unknownImplementationDetails.map((u, i) => (
                              <li key={i}>{u}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 3.3 PRODUCT INTELLIGENCE & COMPETITOR ANALYSIS MATRIX */}
          {devSubMode === 'product_intelligence' && (
            <section
              className="rounded-xl border p-4 space-y-3 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold">
                    Product Intelligence & Evidence-Based Competitor Comparison Matrix
                  </h3>
                  <p style={{ color: 'var(--text-muted)' }}>
                    Compares observable functionality, usability, measurable performance, pricing provenance, accessibility, and limitations with explicit source citations and observation dates.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={engLoading}
                  onClick={() => void handleGenerateProductComparison()}
                  className="px-4 py-2 rounded-lg font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  {engLoading ? 'Generating Matrix…' : 'Generate Evidence-Based Feature Matrix'}
                </button>
              </div>

              {productMatrixReport && (
                <div className="space-y-3 pt-2">
                  <div className="flex flex-wrap items-center justify-between font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    <span>Observation Date: {productMatrixReport.observationDateIso}</span>
                    <span>{productMatrixReport.antiFabricationAttestation}</span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                          <th className="py-2 pr-3">Criterion</th>
                          <th className="py-2 pr-3">ULTRON Command Centre</th>
                          {productMatrixReport.sources.map((src) => (
                            <th key={src.productId} className="py-2 pr-3">
                              <div>{src.productName}</div>
                              <div className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                Verified: {src.lastVerifiedDate}
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {productMatrixReport.featureMatrix.map((row) => (
                          <tr
                            key={row.criterion}
                            className="border-b align-top"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <td className="py-2.5 pr-3 font-semibold">{row.criterion}</td>
                            <td className="py-2.5 pr-3" style={{ color: 'var(--accent-primary)' }}>
                              {row.ultronObservation}
                            </td>
                            {productMatrixReport.sources.map((src) => (
                              <td
                                key={src.productId}
                                className="py-2.5 pr-3"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {row.comparedProducts[src.productId] || '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 3.4 TOOL DISCOVERY & DYNAMIC CAPABILITY SELECTION */}
          {devSubMode === 'capability_selection' && (
            <section
              className="rounded-xl border p-4 space-y-3 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <h3 className="text-sm font-bold">
                Controlled Tool Discovery & Dynamic Capability Selection (9-Step Pipeline)
              </h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={capabilityObjectiveInput}
                  onChange={(e) => setCapabilityObjectiveInput(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  disabled={engLoading}
                  onClick={() => void handleRunCapabilitySelection()}
                  className="px-4 py-2 rounded-lg font-semibold cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  {engLoading ? 'Selecting…' : 'Resolve Capabilities & Plan'}
                </button>
              </div>

              {capabilitySelectionResult && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="font-bold">Required Capabilities & Operational Status</div>
                    {capabilitySelectionResult.requiredCapabilities.map((c) => (
                      <div key={c.capability} className="flex items-center justify-between font-mono text-[11px]">
                        <span>{c.capability}</span>
                        <span style={{ color: 'var(--accent-primary)' }}>{c.operationalStatus}</span>
                      </div>
                    ))}
                    <div className="pt-2 font-bold">Approved Registry Skills & Tools Matched</div>
                    {capabilitySelectionResult.approvedToolsAndSkillsMatched.map((t) => (
                      <div key={t.id} className="p-2 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="font-semibold">
                          {t.name} ({t.trustLevel})
                        </div>
                        <div className="font-mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          Permissions: {t.permissionsRequired.join(', ')} · Source: {t.provenanceUrl}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="font-bold">Feasible Solution & Permission Gate</div>
                    <p style={{ color: 'var(--text-secondary)' }}>
                      {capabilitySelectionResult.feasibleSolutionProposal}
                    </p>
                    <div className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                      {capabilitySelectionResult.permissionRequestGate.autoInstallBlockedGuarantee}
                    </div>
                    <div className="pt-1 font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {capabilitySelectionResult.verificationSummary}
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 3.5 CONTINUOUS IMPROVEMENT ENGINE (9-STAGE WORKFLOW WITH 7-TUPLE HUMAN APPROVAL GATE) */}
          {devSubMode === 'continuous_improvement' && (
            <section
              className="rounded-xl border p-4 space-y-3 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold">
                    Continuous Improvement Engine (OBSERVE → … → 7-TUPLE HUMAN APPROVAL → ISOLATED INTEGRATE)
                  </h3>
                  <p style={{ color: 'var(--text-muted)' }}>
                    Audits the isolated engineering workspace, generates diffs and tests, binds a single-use cryptographic approval token to the 7-tuple (caller, workspace, proposal, baseSnapshotHash, diffHash, targetSnapshotHash, expiry), and integrates/rolls back exclusively inside the isolated workspace.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={ciFocusArea}
                    onChange={(e) =>
                      setCiFocusArea(
                        e.target.value as
                          | 'isolated_patch_verification'
                          | 'security_and_validation'
                          | 'context_budget_and_routing',
                      )
                    }
                    className="px-2.5 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="isolated_patch_verification">Isolated Patch & Test Verification</option>
                    <option value="security_and_validation">Security & Constant-Time Receipts</option>
                    <option value="context_budget_and_routing">Context Token Budget & Routing</option>
                  </select>
                  <button
                    type="button"
                    disabled={engLoading}
                    onClick={() => void handleRunContinuousImprovementAudit()}
                    className="px-4 py-2 rounded-lg font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    Run Controlled Self-Audit
                  </button>
                </div>
              </div>

              {ciProposal && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2">
                  <div className="lg:col-span-6 space-y-2">
                    <div className="font-bold">
                      {ciProposal.title} (Stage: {ciProposal.currentStage})
                    </div>
                    <div className="space-y-1.5 max-h-[280px] overflow-y-auto">
                      {ciProposal.stageHistory.map((st, idx) => (
                        <div
                          key={idx}
                          className="p-2 rounded border flex items-start justify-between gap-2"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div>
                            <span className="font-mono font-bold text-[11px]">{st.stage}</span>
                            <p style={{ color: 'var(--text-secondary)' }}>{st.evidence}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="lg:col-span-6 space-y-2.5">
                    <div className="font-bold">Isolated Diff, 7-Tuple Cryptographic Binding & Rollback</div>
                    <pre
                      className="p-2.5 rounded border font-mono text-[10.5px] overflow-x-auto max-h-[180px]"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      {ciProposal.isolatedImplementationDiff}
                    </pre>
                    <div
                      className="p-2.5 rounded border font-mono text-[10.5px] space-y-1"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <div>
                        Isolated Workspace ID: <strong>{ciProposal.workspaceId || 'isolated_ws'}</strong> (Production Source Write: Blocked)
                      </div>
                      <div>
                        Base Snapshot SHA-256:{' '}
                        <strong>
                          {(
                            ciProposal.humanApprovalRecord.binding?.baseSnapshotHash ||
                            ciProposal.baseSnapshotHash ||
                            ciProposal.rollbackInformation.previousSnapshotHash
                          ).slice(0, 20)}
                          …
                        </strong>
                      </div>
                      {(ciProposal.humanApprovalRecord.binding?.diffHash || ciProposal.diffHash) && (
                        <div>
                          Exact Diff SHA-256:{' '}
                          <strong>
                            {(ciProposal.humanApprovalRecord.binding?.diffHash || ciProposal.diffHash || '').slice(
                              0,
                              20,
                            )}
                            …
                          </strong>
                        </div>
                      )}
                      {(ciProposal.humanApprovalRecord.binding?.targetSnapshotHash ||
                        ciProposal.targetSnapshotHash) && (
                        <div>
                          Target Snapshot SHA-256:{' '}
                          <strong>
                            {(
                              ciProposal.humanApprovalRecord.binding?.targetSnapshotHash ||
                              ciProposal.targetSnapshotHash ||
                              ''
                            ).slice(0, 20)}
                            …
                          </strong>
                        </div>
                      )}
                      <div>
                        Approval Status: <strong style={{ color: 'var(--accent-primary)' }}>{ciProposal.humanApprovalRecord.status}</strong>
                        {ciProposal.rollbackInformation.restoredSnapshotHash && (
                          <span className="text-emerald-500 ml-2">
                            · Rollback Verified (Restored SHA-256: {ciProposal.rollbackInformation.restoredSnapshotHash.slice(0, 12)}…)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={engLoading}
                        onClick={() => void handleApproveOrRollbackCiProposal('approve')}
                        className="px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
                        style={{
                          backgroundColor: 'var(--cta-bg)',
                          color: 'var(--cta-text)',
                        }}
                      >
                        Human Approve & Integrate (Isolated Workspace)
                      </button>
                      <button
                        type="button"
                        disabled={engLoading}
                        onClick={() => void handleApproveOrRollbackCiProposal('reject')}
                        className="px-3 py-1.5 rounded-lg border font-semibold cursor-pointer"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Reject Proposal
                      </button>
                      <button
                        type="button"
                        disabled={engLoading}
                        onClick={() => void handleApproveOrRollbackCiProposal('rollback')}
                        className="px-3 py-1.5 rounded-lg border font-semibold cursor-pointer"
                        style={{
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        Rollback Files to Base Snapshot
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 3.6 CAPABILITY HONESTY MATRIX & SECRET-FREE AUDIT TRAIL (SECTION 7 CLASSIFICATIONS) */}
          {devSubMode === 'capability_honesty' && capabilityHonestyData && (
            <section
              className="rounded-xl border p-4 space-y-4 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold">
                  ULTRON Capability Honesty Registry & Secret-Free Engineering Audit Trail
                </h3>
                <span className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                  Classifications: {capabilityHonestyData.classificationsSupported.join(' · ')}
                </span>
              </div>

              {capabilityHonestyData.storageHealth && (
                <div
                  className="p-3 rounded-lg border space-y-1 font-mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="font-bold">
                    Storage Adapter Classification: {capabilityHonestyData.storageHealth.status}
                  </div>
                  <div style={{ color: 'var(--text-secondary)' }}>
                    {capabilityHonestyData.storageHealth.warning ||
                      'Verified persistent volume attached; engineering state survives container restarts and redeployments.'}
                  </div>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                      <th className="py-2 pr-3">Capability</th>
                      <th className="py-2 pr-3">Operational Status</th>
                      <th className="py-2 pr-3">Verification Evidence</th>
                      <th className="py-2">Known Limitations</th>
                    </tr>
                  </thead>
                  <tbody>
                    {capabilityHonestyData.capabilities.map((cap) => (
                      <tr
                        key={cap.id}
                        className="border-b align-top"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <td className="py-2.5 pr-3 font-semibold">{cap.name}</td>
                        <td className="py-2.5 pr-3 font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                          {cap.status}
                        </td>
                        <td className="py-2.5 pr-3" style={{ color: 'var(--text-secondary)' }}>
                          {cap.verificationEvidence}
                        </td>
                        <td className="py-2.5" style={{ color: 'var(--text-muted)' }}>
                          {cap.knownLimitations.join('; ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {capabilityHonestyData.auditTrail && capabilityHonestyData.auditTrail.length > 0 && (
                <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="font-bold">
                    Append-Only Engineering Audit Trail (Secrets & Approval Tokens Scrubbed)
                  </div>
                  <div className="max-h-[200px] overflow-y-auto space-y-1 font-mono text-[10.5px]">
                    {capabilityHonestyData.auditTrail.slice(0, 25).map((entry) => (
                      <div
                        key={entry.auditId}
                        className="p-2 rounded border flex flex-wrap items-center justify-between gap-2"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div>
                          <span className="font-bold" style={{ color: 'var(--accent-primary)' }}>
                            [{entry.eventType}]
                          </span>{' '}
                          <span>{entry.details}</span>
                        </div>
                        <div style={{ color: 'var(--text-muted)' }}>
                          {entry.outcome.toUpperCase()} · {new Date(entry.timestamp).toISOString()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 3.7 CONVERSATIONAL SANDBOXED APPLICATION BUILDER */}
          {devSubMode === 'app_sandbox' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Builder & Revision History */}
          <section
            className="lg:col-span-5 rounded-xl border p-4 space-y-3"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Conversational Website & Application Builder
            </h3>
            <div className="space-y-2 text-xs">
              <label className="block font-medium">Project Title</label>
              <input
                type="text"
                value={devTitleInput}
                onChange={(e) => setDevTitleInput(e.target.value)}
                className="w-full px-3 py-1.5 rounded-md border"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium mb-1">Application Type</label>
                  <input
                    type="text"
                    value={devProjectType}
                    onChange={(e) => setDevProjectType(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Target Stack</label>
                  <input
                    type="text"
                    value={devTargetStack}
                    onChange={(e) => setDevTargetStack(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>

              <label className="block font-medium pt-1">Specification & UI Revision Prompt</label>
              <textarea
                rows={3}
                value={devPromptInput}
                onChange={(e) => setDevPromptInput(e.target.value)}
                className="w-full px-3 py-1.5 rounded-md border"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={devLoading}
                  onClick={() => void handleGenerateDevProject(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  {devLoading ? 'Building…' : 'Create New Project'}
                </button>
                {activeDevProject && (
                  <button
                    type="button"
                    disabled={devLoading}
                    onClick={() => void handleGenerateDevProject(true)}
                    className="px-3.5 py-2 rounded-lg border text-xs font-semibold cursor-pointer"
                    style={{
                      borderColor: 'var(--accent-border)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    Commit Revision #{activeDevProject.revisions.length + 1}
                  </button>
                )}
              </div>
            </div>

            {/* Version History & Revision Comparison */}
            {activeDevProject && (
              <div className="pt-3 border-t space-y-2 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold flex items-center justify-between">
                  <span>Revision History ({activeDevProject.revisions.length})</span>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {activeDevProject.projectId}
                  </span>
                </div>
                <div className="space-y-1.5 max-h-[210px] overflow-y-auto">
                  {activeDevProject.revisions.map((rev, idx) => {
                    const isSelected = idx === activeRevisionIdx;
                    return (
                      <button
                        key={rev.revisionNumber}
                        type="button"
                        onClick={() => setActiveRevisionIdx(idx)}
                        className="w-full text-left p-2.5 rounded-md border transition-colors cursor-pointer"
                        style={{
                          backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-input)',
                          borderColor: isSelected ? 'var(--accent-border)' : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="font-bold">Revision #{rev.revisionNumber}</span>
                          <span>{rev.diffSummary.changedSummary}</span>
                        </div>
                        <div className="truncate text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                          {rev.summary}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Right Sandboxed Preview & Code/Spec Inspector */}
          <section
            className="lg:col-span-7 rounded-xl border p-4 space-y-3"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'preview', label: 'Sandboxed Preview' },
                    { id: 'html', label: 'HTML' },
                    { id: 'css', label: 'CSS' },
                    { id: 'js', label: 'JS' },
                    { id: 'spec', label: 'Architecture & Security Spec' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDevCodeTab(t.id)}
                    className="px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: devCodeTab === t.id ? 'var(--cta-bg)' : 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: devCodeTab === t.id ? 'var(--cta-text)' : 'var(--text-secondary)',
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {activeDevProject && activeDevRevision && (
                <button
                  type="button"
                  onClick={() =>
                    onPublishDocumentToWorkspace({
                      id: `dev_${activeDevProject.projectId}_rev_${activeDevRevision.revisionNumber}`,
                      title: `${activeDevProject.title} (Rev #${activeDevRevision.revisionNumber})`,
                      kind: 'code_widget',
                      content: activeDevRevision.combinedSandboxHtml,
                      updatedAt: Date.now(),
                    })
                  }
                  className="px-2.5 py-1 rounded-md border text-xs font-semibold cursor-pointer"
                  style={{
                    borderColor: 'var(--accent-border)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  Open in Document Workspace →
                </button>
              )}
            </div>

            {!activeDevProject || !activeDevRevision ? (
              <div className="p-8 rounded-lg border text-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                Click &ldquo;Create New Project&rdquo; to generate a specification, frontend code bundle, and isolated sandbox preview.
              </div>
            ) : devCodeTab === 'preview' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  <span>Isolation: &lt;iframe sandbox=&quot;allow-scripts&quot;&gt; (no same-origin access)</span>
                  <span>No fake cloud deployment claimed · Local export ready</span>
                </div>
                <iframe
                  title={`Sandboxed preview for ${activeDevProject.title}`}
                  sandbox="allow-scripts"
                  srcDoc={activeDevRevision.combinedSandboxHtml}
                  className="w-full h-[360px] rounded-lg border bg-slate-950"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
              </div>
            ) : devCodeTab === 'spec' ? (
              <div className="p-3.5 rounded-lg border space-y-3 text-xs" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <div>
                  <div className="font-bold mb-1">Architecture Summary</div>
                  <p style={{ color: 'var(--text-secondary)' }}>{activeDevProject.architectureSummary}</p>
                </div>
                <div>
                  <div className="font-bold mb-1">Security & Sandbox Checklist</div>
                  <ul className="list-disc list-inside space-y-1" style={{ color: 'var(--text-secondary)' }}>
                    {activeDevProject.securityChecklist.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="font-bold mb-1">Accessibility Notes</div>
                  <ul className="list-disc list-inside space-y-1" style={{ color: 'var(--text-secondary)' }}>
                    {activeDevProject.accessibilityNotes.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <pre
                className="p-3.5 rounded-lg border font-mono text-xs overflow-x-auto max-h-[380px]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {devCodeTab === 'html'
                  ? activeDevRevision.html
                  : devCodeTab === 'css'
                    ? activeDevRevision.css
                    : activeDevRevision.javascript}
              </pre>
            )}
          </section>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SECTION 4: AUTOMATION STUDIO (UNIFIED INTELLIGENCEORCHESTRATOR DAG)
         ==================================================================== */}
      {activeSection === 'automation' && (
        <div className="space-y-5">
          <section
            className="rounded-xl border p-4 space-y-3"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                  Natural-Language Workflow Compiler (Backed by IntelligenceOrchestrator)
                </h3>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Compiles natural-language goals into an inspectable DAG with server-authoritative approval gates, checkpoints, and pause/resume/cancel controls.
                </p>
              </div>
              <span
                className="px-2 py-1 rounded-md border font-mono text-[11px]"
                style={{
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--accent-primary)',
                }}
              >
                Engine: Unified IntelligenceOrchestrator
              </span>
            </div>

            <textarea
              rows={2}
              value={automationPromptInput}
              onChange={(e) => setAutomationPromptInput(e.target.value)}
              placeholder="Describe the workflow you want to compile and execute…"
              className="w-full px-3 py-2 rounded-lg border text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={automationLoading}
                onClick={() => void handleCompileAutomationWorkflow()}
                className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--cta-bg)',
                  color: 'var(--cta-text)',
                }}
              >
                {automationLoading ? 'Compiling & Running Safe Steps…' : 'Compile & Execute Workflow'}
              </button>
              {[
                'Every Monday, research the latest developments in AI and create a summary',
                'Analyze these documents and create a structured security comparison report',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setAutomationPromptInput(preset)}
                  className="px-2.5 py-1.5 rounded-md border text-[11px] cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Example: &ldquo;{preset.slice(0, 48)}…&rdquo;
                </button>
              ))}
            </div>
          </section>

          {activeWorkflow && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Workflow Metadata, Trigger Disclosure & Audit Log */}
              <section
                className="lg:col-span-5 rounded-xl border p-4 space-y-3 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--border-subtle)' }}>
                  <span className="font-bold">{activeWorkflow.name}</span>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                    Risk: {activeWorkflow.riskClassification.toUpperCase()}
                  </span>
                </div>

                <div
                  className="p-2.5 rounded-md border space-y-1"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--accent-border)',
                  }}
                >
                  <div className="font-semibold">
                    Trigger Type: <span className="font-mono">{activeWorkflow.trigger.type}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {activeWorkflow.trigger.honestExecutionNotice}
                  </p>
                </div>

                <div>
                  <div className="font-semibold mb-1">Required Permissions</div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeWorkflow.requiredPermissions.map((perm) => (
                      <span
                        key={perm}
                        className="px-2 py-0.5 rounded border font-mono text-[10.5px]"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        {perm}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="font-semibold mb-1">Audit History</div>
                  <div className="space-y-1 font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {activeWorkflow.auditHistory.map((entry, idx) => (
                      <div key={idx} className="p-1.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <strong>{entry.event}:</strong> {entry.details}
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              {/* Live Interactive TaskExecutionPanel for Step Approvals, Pause, Resume, Cancel */}
              <section className="lg:col-span-7">
                <TaskExecutionPanel
                  plan={taskPlansById[activeWorkflow.taskId] ?? activeWorkflow.taskPlan}
                  onApproveStep={onApproveTaskStep}
                  onRequestFreshApproval={onRequestFreshTaskApproval}
                  onReconcile={onReconcileTaskStep}
                  onCancelTask={onCancelTask}
                  onPauseTask={onPauseTask}
                  onResumeTask={onResumeTask}
                  onModifyStep={onModifyTaskStep}
                />
              </section>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SECTION 5: LEARNING STUDIO (MEMORY PALACE, SM-2, SKILLS, WELLNESS)
         ==================================================================== */}
      {activeSection === 'learning' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'palace', label: '8.1 Memory Palace Trainer' },
                { id: 'flashcards', label: '8.2 SM-2 Spaced Repetition Deck' },
                { id: 'skills', label: '8.3 Skill Learning Roadmaps' },
                { id: 'wellness', label: '8.4 Habit Tracker & Box Breathing' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLearningSubTab(tab.id)}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor:
                    learningSubTab === tab.id ? 'var(--cta-bg)' : 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: learningSubTab === tab.id ? 'var(--cta-text)' : 'var(--text-secondary)',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {learningSubTab === 'palace' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <section
                className="lg:col-span-5 rounded-xl border p-4 space-y-3 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">Construct Spatial Memory Palace</h3>
                <label className="block font-medium">Topic</label>
                <input
                  type="text"
                  value={palaceTopicInput}
                  onChange={(e) => setPalaceTopicInput(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <label className="block font-medium">Key Concepts to Anchor (1 per line)</label>
                <textarea
                  rows={4}
                  value={palaceConceptsInput}
                  onChange={(e) => setPalaceConceptsInput(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  disabled={learningLoading}
                  onClick={() => void handleCreateMemoryPalace()}
                  className="w-full py-2 rounded-lg font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  Generate Spatial Loci & Associations
                </button>
              </section>

              <section
                className="lg:col-span-7 rounded-xl border p-4 space-y-3 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {!activePalace ? (
                  <div className="p-6 text-center" style={{ color: 'var(--text-muted)' }}>
                    Generate a Memory Palace on the left to practice spatial locus association and timed recall.
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div>
                        <h3 className="text-sm font-bold">{activePalace.title}</h3>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Attempts: {activePalace.attemptsCount} · Last Recall Score:{' '}
                          {activePalace.lastScorePct !== null ? `${activePalace.lastScorePct}%` : 'Not tested yet'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setPalaceRecallMode((prev) => !prev);
                          setPalaceEvaluationResult(null);
                        }}
                        className="px-3 py-1.5 rounded-md border font-semibold cursor-pointer"
                        style={{
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        {palaceRecallMode ? 'View Study Loci' : 'Start Recall Challenge'}
                      </button>
                    </div>

                    <div className="space-y-2.5">
                      {activePalace.loci.map((locus) => (
                        <div
                          key={locus.locusId}
                          className="p-3 rounded-lg border space-y-1.5"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="font-mono font-bold text-xs" style={{ color: 'var(--accent-primary)' }}>
                            {locus.locationLabel}
                          </div>
                          {!palaceRecallMode ? (
                            <>
                              <div className="font-semibold">{locus.targetConcept}</div>
                              <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                                {locus.sensoryAssociation}
                              </div>
                            </>
                          ) : (
                            <input
                              type="text"
                              value={palaceAnswers[locus.locusId] || ''}
                              onChange={(e) =>
                                setPalaceAnswers((prev) => ({
                                  ...prev,
                                  [locus.locusId]: e.target.value,
                                }))
                              }
                              placeholder={locus.recallCue}
                              className="w-full px-2.5 py-1.5 rounded border text-xs"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-primary)',
                              }}
                            />
                          )}
                        </div>
                      ))}
                    </div>

                    {palaceRecallMode && (
                      <div className="flex items-center justify-between pt-2">
                        <button
                          type="button"
                          onClick={() => void handleEvaluateMemoryRecall(activePalace.palaceId)}
                          className="px-4 py-2 rounded-lg font-semibold cursor-pointer"
                          style={{
                            backgroundColor: 'var(--cta-bg)',
                            color: 'var(--cta-text)',
                          }}
                        >
                          Grade Recall Accuracy
                        </button>
                        {palaceEvaluationResult && (
                          <span className="font-mono font-bold text-sm tabular-nums" style={{ color: 'var(--accent-primary)' }}>
                            Score: {palaceEvaluationResult.scorePct}% ({palaceEvaluationResult.correctCount}/
                            {palaceEvaluationResult.totalLoci} loci matched)
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </section>
            </div>
          )}

          {learningSubTab === 'flashcards' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
              <section
                className="lg:col-span-5 rounded-xl border p-4 space-y-2.5"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">Add SM-2 Spaced Repetition Flashcard</h3>
                <input
                  type="text"
                  value={cardTopicInput}
                  onChange={(e) => setCardTopicInput(e.target.value)}
                  placeholder="Deck topic…"
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <textarea
                  rows={2}
                  value={cardFrontInput}
                  onChange={(e) => setCardFrontInput(e.target.value)}
                  placeholder="Front question / prompt…"
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <textarea
                  rows={3}
                  value={cardBackInput}
                  onChange={(e) => setCardBackInput(e.target.value)}
                  placeholder="Back verified answer…"
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => void handleCreateFlashcard()}
                  className="w-full py-2 rounded-lg font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  Add Card to SM-2 Deck
                </button>
              </section>

              <section
                className="lg:col-span-7 rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">
                  Active Spaced Repetition Cards ({flashcards.length})
                </h3>
                {flashcards.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)' }}>
                    No flashcards added yet. Add a card on the left to start SM-2 interval scheduling.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {flashcards.map((card) => {
                      const revealed = Boolean(revealedCardIds[card.cardId]);
                      return (
                        <div
                          key={card.cardId}
                          className="p-3.5 rounded-lg border space-y-2"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            <span>{card.deckTopic}</span>
                            <span>
                              EF: {card.easinessFactor} · Interval: {card.intervalDays}d · Reps: {card.repetitions}
                            </span>
                          </div>
                          <div className="font-semibold text-sm">{card.frontPrompt}</div>
                          {revealed ? (
                            <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                              <p style={{ color: 'var(--text-secondary)' }}>{card.backAnswer}</p>
                              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                <span className="text-[11px] font-mono mr-1">Grade SM-2 Recall:</span>
                                {[
                                  { q: 1, label: '1 (Forgot)' },
                                  { q: 3, label: '3 (Hard)' },
                                  { q: 4, label: '4 (Good)' },
                                  { q: 5, label: '5 (Easy)' },
                                ].map((btn) => (
                                  <button
                                    key={btn.q}
                                    type="button"
                                    onClick={() => void handleReviewFlashcard(card.cardId, btn.q)}
                                    className="px-2.5 py-1 rounded border font-mono text-[11px] cursor-pointer"
                                    style={{
                                      backgroundColor: 'var(--bg-elevated)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  >
                                    {btn.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedCardIds((prev) => ({ ...prev, [card.cardId]: true }))
                              }
                              className="px-3 py-1 rounded border text-xs font-semibold cursor-pointer"
                              style={{
                                borderColor: 'var(--accent-border)',
                                color: 'var(--accent-primary)',
                              }}
                            >
                              Reveal Answer
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {learningSubTab === 'skills' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
              <section
                className="lg:col-span-5 rounded-xl border p-4 space-y-2.5"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">Deliberate Practice Skill Roadmap Generator</h3>
                <label className="block font-medium">Target Skill</label>
                <input
                  type="text"
                  value={skillNameInput}
                  onChange={(e) => setSkillNameInput(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <label className="block font-medium">Weekly Practice Hours Available</label>
                <input
                  type="number"
                  min={1}
                  max={40}
                  value={skillHoursInput}
                  onChange={(e) => setSkillHoursInput(Number(e.target.value))}
                  className="w-full px-3 py-1.5 rounded-md border font-mono"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <label className="block font-medium">Concrete Learning Goal</label>
                <textarea
                  rows={2}
                  value={skillGoalInput}
                  onChange={(e) => setSkillGoalInput(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => void handleCreateSkillChallenge()}
                  className="w-full py-2 rounded-lg font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  Generate Structured Skill Challenge
                </button>
              </section>

              <section
                className="lg:col-span-7 rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">Generated Skill Challenges</h3>
                {skillChallenges.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)' }}>
                    Generate a skill roadmap on the left to view phased exercises and realistic practice estimates.
                  </p>
                ) : (
                  skillChallenges.map((chal) => (
                    <div
                      key={chal.challengeId}
                      className="p-3.5 rounded-lg border space-y-2.5"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-sm">{chal.skillName}</span>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                          {chal.approximatePracticeHoursRange}
                        </span>
                      </div>
                      <p className="text-[11px] italic" style={{ color: 'var(--text-muted)' }}>
                        {chal.honestPracticeDisclaimer}
                      </p>
                      <div className="space-y-1.5">
                        {chal.exerciseSequence.map((ex) => (
                          <div
                            key={ex.phase}
                            className="p-2.5 rounded border"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="font-semibold">
                              Phase {ex.phase}: {ex.title} ({ex.approximateHours})
                            </div>
                            <p style={{ color: 'var(--text-secondary)' }}>{ex.practiceTask}</p>
                            <div className="font-mono text-[11px] mt-1" style={{ color: 'var(--accent-primary)' }}>
                              Deliverable: {ex.deliverable}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </section>
            </div>
          )}

          {learningSubTab === 'wellness' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
              {/* Interactive Box Breathing Utility */}
              <section
                className="lg:col-span-5 rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">Box Breathing (4-4-4-4 Focus Protocol)</h3>
                <div
                  className="p-5 rounded-xl border text-center space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--accent-border)',
                  }}
                >
                  <div className="font-mono text-2xl font-bold tabular-nums" style={{ color: 'var(--accent-primary)' }}>
                    {breathingSecondsLeft}s
                  </div>
                  <div className="text-sm font-semibold">
                    {
                      [
                        'Inhale slowly through nose',
                        'Hold breath calmly',
                        'Exhale steadily',
                        'Rest at baseline',
                      ][breathingPhaseIdx]
                    }
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setBreathingActive((prev) => !prev);
                      setBreathingPhaseIdx(0);
                      setBreathingSecondsLeft(4);
                    }}
                    className="px-4 py-1.5 rounded-lg font-semibold cursor-pointer mt-2"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    {breathingActive ? 'Stop Session' : 'Start 4-4-4-4 Timer'}
                  </button>
                </div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  General wellness and study-focus utility only. Not a medical device or clinical treatment advice.
                </p>
              </section>

              {/* Daily Practice & Habit Tracker */}
              <section
                className="lg:col-span-7 rounded-xl border p-4 space-y-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <h3 className="text-sm font-bold">Habit & Daily Practice Streak Tracker</h3>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newHabitName}
                    onChange={(e) => setNewHabitName(e.target.value)}
                    placeholder="Habit or daily practice goal…"
                    className="flex-1 px-3 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleCheckInHabit(newHabitName)}
                    className="px-3.5 py-1.5 rounded-md font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    Log Today&apos;s Check-In
                  </button>
                </div>

                <div className="space-y-2">
                  {habits.map((h) => (
                    <div
                      key={h.habitId}
                      className="p-3 rounded-lg border flex items-center justify-between gap-2"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div>
                        <div className="font-semibold">{h.name}</div>
                        <div className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Completed days: {h.completedDatesIso.length}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div className="font-bold" style={{ color: 'var(--accent-primary)' }}>
                          Streak: {h.currentStreakDays}d
                        </div>
                        <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          Best: {h.longestStreakDays}d
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SECTION 6: TRADING & FINANCIAL RESEARCH STUDIO (PAPER TRADING ONLY)
         ==================================================================== */}
      {activeSection === 'trading' && (
        <div className="space-y-5 text-xs">
          {/* Mandatory Non-Negotiable Simulation & Safety Banner */}
          <div
            className="p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-2"
            style={{
              backgroundColor: 'rgba(245, 158, 11, 0.1)',
              borderColor: 'rgba(245, 158, 11, 0.4)',
            }}
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="font-mono font-bold text-amber-300">
                [SIMULATION / PAPER TRADING ONLY — LIVE MONEY & BROKER KEYS STRICTLY DISABLED]
              </span>
            </div>
            <span style={{ color: 'var(--text-secondary)' }}>
              All indicators and backtests run deterministically on verified historical reference datasets.
            </span>
          </div>

          {/* Market Dataset Selector, Technical Indicators & Risk Metrics */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section
              className="lg:col-span-6 rounded-xl border p-4 space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">Historical Market Research & Technical Indicators</h3>
                <select
                  aria-label="Select historical reference dataset"
                  value={selectedSymbol}
                  onChange={(e) => setSelectedSymbol(e.target.value)}
                  className="px-2.5 py-1 rounded border font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {(tradingOverview?.datasets || []).map((d) => (
                    <option key={d.symbol} value={d.symbol}>
                      {d.symbol} ({d.candleCount} bars)
                    </option>
                  ))}
                </select>
              </div>

              {indicatorAnalysis && (
                <div className="space-y-3">
                  <div
                    className="p-2.5 rounded border text-[11px] font-mono"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <div>Source: {indicatorAnalysis.datasetSource}</div>
                    <div>{indicatorAnalysis.provenanceNotice}</div>
                  </div>

                  {indicatorAnalysis.indicators && indicatorAnalysis.riskMetrics && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums">
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Latest Close
                        </div>
                        <div className="font-bold text-sm">
                          ${indicatorAnalysis.latestCandle?.close.toLocaleString()}
                        </div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          SMA(10) / SMA(20)
                        </div>
                        <div className="font-bold">
                          {indicatorAnalysis.indicators.sma10} / {indicatorAnalysis.indicators.sma20}
                        </div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          RSI(14)
                        </div>
                        <div className="font-bold">{indicatorAnalysis.indicators.rsi14}</div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          MACD(12,26)
                        </div>
                        <div className="font-bold">{indicatorAnalysis.indicators.macdLine}</div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Period Return
                        </div>
                        <div className="font-bold">
                          {indicatorAnalysis.riskMetrics.cumulativeReturnPct}%
                        </div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Annualized Vol
                        </div>
                        <div className="font-bold">
                          {indicatorAnalysis.riskMetrics.annualizedVolatilityPct}%
                        </div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Sharpe Ratio
                        </div>
                        <div className="font-bold">{indicatorAnalysis.riskMetrics.sharpeRatio}</div>
                      </div>
                      <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Max Drawdown
                        </div>
                        <div className="font-bold text-rose-400">
                          -{indicatorAnalysis.riskMetrics.maxDrawdownPct}%
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Strategy Backtester */}
              <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-bold text-sm">Historical Strategy Backtester</div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] mb-1">Strategy</label>
                    <select
                      value={backtestStrategy}
                      onChange={(e) =>
                        setBacktestStrategy(
                          e.target.value as 'sma_crossover' | 'rsi_mean_reversion',
                        )
                      }
                      className="w-full px-2 py-1.5 rounded border"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="sma_crossover">SMA(5/12) Crossover</option>
                      <option value="rsi_mean_reversion">RSI(10) Mean Reversion</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] mb-1">Fee (bps)</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={backtestFeeBps}
                      onChange={(e) => setBacktestFeeBps(Number(e.target.value))}
                      className="w-full px-2 py-1.5 rounded border font-mono"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] mb-1">Slippage (bps)</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={backtestSlippageBps}
                      onChange={(e) => setBacktestSlippageBps(Number(e.target.value))}
                      className="w-full px-2 py-1.5 rounded border font-mono"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={tradingLoading}
                  onClick={() => void handleRunBacktest()}
                  className="w-full py-2 rounded-lg font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  Run Historical Backtest with Fee & Slippage Modeling
                </button>

                {backtestResult && (
                  <div
                    className="p-3 rounded-lg border space-y-2 font-mono text-[11px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between font-bold">
                      <span>Final Simulated Equity: ${backtestResult.finalEquityUsd.toLocaleString()}</span>
                      <span>Net Return: {backtestResult.totalReturnPct}%</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>Trades: {backtestResult.totalTrades}</div>
                      <div>Win Rate: {backtestResult.winRatePct}%</div>
                      <div>Fees Paid: ${backtestResult.totalFeesPaidUsd}</div>
                    </div>
                    <p className="font-sans text-[10.5px] italic" style={{ color: 'var(--text-muted)' }}>
                      {backtestResult.riskDisclaimer}
                    </p>
                  </div>
                )}
              </div>
            </section>

            {/* Virtual Paper Trading Desk */}
            <section
              className="lg:col-span-6 rounded-xl border p-4 space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">Paper Trading Simulator Desk</h3>
                <button
                  type="button"
                  onClick={() => void handleResetPaperAccount()}
                  className="px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  Reset Virtual $100k Balance
                </button>
              </div>

              {tradingOverview?.paperAccount && (
                <>
                  <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                    <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        Virtual Cash (USD)
                      </div>
                      <div className="font-bold text-sm">
                        ${tradingOverview.paperAccount.cashBalanceUsd.toLocaleString()}
                      </div>
                    </div>
                    <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        Realized PnL
                      </div>
                      <div className="font-bold text-sm">
                        ${tradingOverview.paperAccount.totalRealizedPnlUsd.toLocaleString()}
                      </div>
                    </div>
                    <div className="p-2.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        Simulated Fees Paid
                      </div>
                      <div className="font-bold text-sm">
                        ${tradingOverview.paperAccount.totalFeesPaidUsd.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {/* Simulated Order Form */}
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <select
                      value={orderSide}
                      onChange={(e) => setOrderSide(e.target.value as 'buy' | 'sell')}
                      className="px-2.5 py-1.5 rounded border font-mono"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="buy">VIRTUAL BUY</option>
                      <option value="sell">VIRTUAL SELL</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={orderQty}
                      onChange={(e) => setOrderQty(e.target.value)}
                      placeholder="Quantity"
                      className="px-2.5 py-1.5 rounded border font-mono"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <button
                      type="button"
                      disabled={tradingLoading}
                      onClick={() => void handleSubmitPaperOrder()}
                      className="py-1.5 rounded font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--cta-bg)',
                        color: 'var(--cta-text)',
                      }}
                    >
                      Submit Paper Order
                    </button>
                  </div>

                  {/* Open Simulated Positions */}
                  <div className="space-y-1.5 pt-2">
                    <div className="font-semibold">Simulated Open Positions</div>
                    {Object.values(tradingOverview.paperAccount.positions).length === 0 ? (
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        No open simulated positions.
                      </div>
                    ) : (
                      Object.values(tradingOverview.paperAccount.positions).map((pos) => (
                        <div
                          key={pos.symbol}
                          className="p-2.5 rounded border flex items-center justify-between font-mono text-[11px] tabular-nums"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <span>
                            <strong>{pos.symbol}</strong> · Qty: {pos.quantity}
                          </span>
                          <span>Avg Entry: ${pos.averageEntryPrice.toLocaleString()}</span>
                          <span>Unrealized PnL: ${pos.unrealizedPnlUsd.toLocaleString()}</span>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Simulated Transaction Ledger */}
                  {tradingOverview.paperAccount.transactions.length > 0 && (
                    <div className="space-y-1 pt-2">
                      <div className="font-semibold">Paper Transaction Ledger</div>
                      <div className="max-h-[140px] overflow-y-auto space-y-1 font-mono text-[11px] tabular-nums">
                        {tradingOverview.paperAccount.transactions
                          .slice()
                          .reverse()
                          .map((tx) => (
                            <div
                              key={tx.transactionId}
                              className="p-2 rounded border flex items-center justify-between"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              <span>
                                {tx.side.toUpperCase()} {tx.quantity} {tx.symbol} @ $
                                {tx.executedPriceWithSlippage}
                              </span>
                              <span>Fee: ${tx.feePaidUsd}</span>
                            </div>
                          ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>

          {/* Section 9.1: Open-Source Trading Engine Audit & Licensing Matrix */}
          {tradingOverview?.openSourceEnginesAudit && (
            <section
              className="rounded-xl border p-4 space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <h3 className="text-sm font-bold">
                Open-Source Trading Engine Audit & License Isolation Matrix
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                      <th className="py-2 pr-3">Engine</th>
                      <th className="py-2 pr-3">Language</th>
                      <th className="py-2 pr-3">License (SPDX)</th>
                      <th className="py-2 pr-3">Copyleft & Commercial Analysis</th>
                      <th className="py-2">Architecture Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tradingOverview.openSourceEnginesAudit.map((eng) => (
                      <tr
                        key={eng.id}
                        className="border-b align-top"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <td className="py-2.5 pr-3 font-semibold">{eng.name}</td>
                        <td className="py-2.5 pr-3 font-mono text-[11px]">{eng.language}</td>
                        <td className="py-2.5 pr-3 font-mono text-[11px]">{eng.licenseSpdx}</td>
                        <td className="py-2.5 pr-3" style={{ color: 'var(--text-secondary)' }}>
                          {eng.copyleftOrCommercialRestrictions}
                        </td>
                        <td className="py-2.5" style={{ color: 'var(--text-secondary)' }}>
                          {eng.architectureSummary}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* ====================================================================
          SECTION 7: WORLD INTELLIGENCE & MAPS
         ==================================================================== */}
      {activeSection === 'world' && (
        <div className="space-y-5 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section
              className="lg:col-span-6 rounded-xl border p-4 space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <h3 className="text-sm font-bold">Place Discovery & Spatial Intelligence</h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={worldSearchQuery}
                  onChange={(e) => setWorldSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleWorldPlaceSearch();
                  }}
                  placeholder="Search places, landmarks, or regional infrastructure…"
                  className="flex-1 px-3 py-2 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  disabled={worldLoading}
                  onClick={() => void handleWorldPlaceSearch()}
                  className="px-4 py-2 rounded-lg font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--cta-bg)',
                    color: 'var(--cta-text)',
                  }}
                >
                  {worldLoading ? 'Mapping…' : 'Search Places'}
                </button>
              </div>
            </section>

            <section
              className="lg:col-span-6 rounded-xl border p-4 space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <h3 className="text-sm font-bold">Route & Provenance Calculator</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={worldRouteOrigin}
                  onChange={(e) => setWorldRouteOrigin(e.target.value)}
                  placeholder="Origin…"
                  className="px-2.5 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="text"
                  value={worldRouteDestination}
                  onChange={(e) => setWorldRouteDestination(e.target.value)}
                  placeholder="Destination…"
                  className="px-2.5 py-1.5 rounded-md border"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <div className="flex gap-1.5">
                  <select
                    value={worldTravelMode}
                    onChange={(e) =>
                      setWorldTravelMode(
                        e.target.value as 'driving' | 'walking' | 'bicycling',
                      )
                    }
                    className="px-2 py-1.5 rounded-md border"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <option value="driving">Driving</option>
                    <option value="walking">Walking</option>
                    <option value="bicycling">Bicycling</option>
                  </select>
                  <button
                    type="button"
                    disabled={worldLoading}
                    onClick={() => void handleWorldRouteCalculate()}
                    className="px-3 py-1.5 rounded-md font-semibold cursor-pointer flex-1"
                    style={{
                      backgroundColor: 'var(--cta-bg)',
                      color: 'var(--cta-text)',
                    }}
                  >
                    Route
                  </button>
                </div>
              </div>
            </section>
          </div>

          {worldMapPayload ? (
            <Suspense fallback={null}>
              <InteractiveMapCard
                mapPayload={worldMapPayload}
                onAskFollowUp={(nextPrompt) => {
                  onSelectSection('workspace');
                  onSendPromptToWorkspace(nextPrompt);
                }}
              />
            </Suspense>
          ) : (
            <div
              className="p-8 rounded-xl border text-center"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              Search for places or calculate a route above to open the interactive map canvas with verified provider & geometry provenance.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
