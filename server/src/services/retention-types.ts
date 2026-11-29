import type { ScenePlan } from './scene-plan.js';

export interface RetentionHook {
  openingLine: string;
  openingVisual: string;
  curiosity: string;
  payoff: string;
  reason: string;
}
export interface VisualStoryBeat {
  discovery: string;
  visual: string;
}

export interface VisualStoryPlan {
  approach: 'action-and-reaction' | 'choice-and-consequence' | 'change-of-scale' | 'visual-comparison' | 'object-match-cut' | 'demonstration';
  firstAnswer: VisualStoryBeat;
  turns: VisualStoryBeat[];
  payoff: VisualStoryBeat;
}

export interface RetentionPlan {
  version: 1;
  topic: string;
  createdAt: string;
  structure: string;
  hooks: RetentionHook[];
  selectedHookIndex: number;
  viewerPromise: string;
  titles: string[];
  thumbnailConcept: string;
  description: string;
  tags: string[];
  musicMood: 'calm' | 'cinematic' | 'epic' | 'upbeat' | 'none';
  memoryEvidence: string;
  openingTarget?: 'first-ten-seconds';
  targetDuration?: number;
  visualStory?: VisualStoryPlan;
  storyMap?: import('./editorial/documentary-topic-vetter.js').FiveActRetentionStoryMap;
  vettedScorecard?: import('./editorial/documentary-topic-vetter.js').RetentionScorecard;
}
export interface RetentionEdit {
  sourceHash: string;
  plan: ScenePlan;
  notes: string[];
  sceneDirections: { sceneId: string; purpose: string; motion: 'hold' | 'slow-zoom-in' | 'drift-left' | 'drift-right' | 'push-in' | 'pull-out' | 'pan-left' | 'pan-right' | 'rise' | 'drift-in' | 'drift-out'; transition: 'cut' | 'dissolve'; storyBeat?: 'first-answer' | 'story-turn' | 'payoff' }[];
  editedAt: string;
  auditReport?: import('./editorial/professional-script-doctor.js').ScriptDoctorAuditReport;
  scriptDoctorSummary?: {
    iterationsCount: number;
    initialScore: number;
    finalScore: number;
    scoreProgression: { pass: number; score: number }[];
    editorialNotes: string[];
  };
}
export interface RetentionReview {
  status: 'passed' | 'blocked';
  reviewedAt: string;
  videoFilename: string;
  renderHash: string;
  productionHash: string;
  duration: number;
  openingTitle?: string;
  sampleTimes: number[];
  findings: { severity: 'blocker' | 'note'; category: string; detail: string }[];
  summary: string;
}
export interface ProductionMemory {
  hook: string;
  structure: string;
  title: string;
  duration: number;
  musicMood: string;
  visualApproach?: VisualStoryPlan['approach'];
  scenes: { sceneId: string; start: number; end: number; purpose: string }[];
}
export interface RetentionPerformance {
  status: 'ready' | 'insufficient_data';
  fetchedAt: string;
  startDate: string;
  endDate: string;
  views: number;
  engagedViews?: number;
  shares?: number;
  averageViewDuration: number;
  averageViewPercentage: number;
  curve: { elapsed: number; watchRatio: number; relativePerformance?: number }[];
  dips: { elapsed: number; drop: number; sceneId?: string; purpose?: string }[];
}
