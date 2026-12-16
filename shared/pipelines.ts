import { STAGES } from './crm';

export const DEFAULT_PIPELINE_ID = 'default';
export const MAX_PIPELINES = 8;
export const MAX_PIPELINE_STAGES = 12;
export type StageOutcome = 'open' | 'won' | 'lost';
export type PipelineStage = { id: string; name: string; outcome: StageOutcome };
export type Pipeline = { id: string; name: string; version: number; stages: PipelineStage[] };

export function stageOutcome(id: string): StageOutcome {
  if (id === 'Won' || id.startsWith('w_')) return 'won';
  if (id === 'Lost' || id.startsWith('l_')) return 'lost';
  return 'open';
}

export function validStageKey(value: unknown): value is string {
  return typeof value === 'string' && (STAGES.some(stage => stage === value) || /^[swl]_[a-f0-9]{16}$/.test(value));
}

export const DEFAULT_PIPELINE: Pipeline = {
  id: DEFAULT_PIPELINE_ID,
  name: 'Default pipeline',
  version: 0,
  stages: STAGES.map(id => ({ id, name: id, outcome: stageOutcome(id) })),
};

export function stageName(pipelines: Pipeline[], id: string) {
  return pipelines.flatMap(pipeline => pipeline.stages).find(stage => stage.id === id)?.name ?? id;
}
