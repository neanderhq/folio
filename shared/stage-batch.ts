import type { STAGES } from './crm';

export const MAX_STAGE_BATCH = 20;
export type BatchStage = typeof STAGES[number];
export type StageBatchRecord = { id: number; version: number; lostReason?: string };
export type StageBatchResult = {
  id: number;
  name?: string;
  status: 'ready' | 'blocked' | 'skipped' | 'moved';
  message: string;
};
export type StageBatchReceipt = { batchId: string; stage: BatchStage; results: StageBatchResult[] };
