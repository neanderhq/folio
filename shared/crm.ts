export const STAGES = ['Lead', 'Qualified', 'Discovery', 'Proposal', 'Negotiation', 'Won', 'Lost'] as const;
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR'] as const;

export const MAX_BATCH_DEALS = 20;
export type DealStage = typeof STAGES[number];
export type BatchStageResult = {
  id: number;
  name?: string;
  fromStage?: string;
} & (
  { status: 'eligible' | 'moved' } |
  { status: 'skipped' | 'blocked'; message: string }
);
export type BatchStageReceipt = {
  batchId: string;
  stage: DealStage;
  results: BatchStageResult[];
};
