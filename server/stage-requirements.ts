import { and, eq, isNull } from 'drizzle-orm';
import { dealFields, hasDealValue } from '../shared/stage-requirements';
import type { getDb } from './db';
import { customFields, customValues, dealStageRequirements } from './schema';

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

import { requireWorkspaceStage } from './pipelines';

export class StageRequirementsError extends Error {
  constructor(stage: string, public fields: string[]) {
    super(`Required for ${stage}: ${fields.join(', ')}.`);
  }
}

export function activeDealFields(workspaceId: string) {
  return and(eq(customFields.workspaceId, workspaceId), eq(customFields.objectType, 'deal'), isNull(customFields.archivedAt));
}

export async function checkStageRequirements(tx: Tx, workspaceId: string, dealId: number, stage: string, deal: Record<string, unknown>) {
  const [rule] = await tx.select().from(dealStageRequirements)
    .where(and(eq(dealStageRequirements.workspaceId, workspaceId), eq(dealStageRequirements.stage, stage)));
  if (!rule?.fieldKeys.length) return;
  const required = new Set(rule.fieldKeys);
  const missing: string[] = Object.entries(dealFields)
    .filter(([key]) => required.has(key) && !hasDealValue(deal[key])).map(([, label]) => label);
  const fields = await tx.select({ id: customFields.id, name: customFields.name, value: customValues.value })
    .from(customFields).leftJoin(customValues, and(eq(customValues.workspaceId, workspaceId),
      eq(customValues.fieldId, customFields.id), eq(customValues.recordId, dealId)))
    .where(activeDealFields(workspaceId));
  for (const field of fields) if (required.has(field.id) && !hasDealValue(field.value)) missing.push(field.name);
  if (missing.length) throw new StageRequirementsError((await requireWorkspaceStage(tx, workspaceId, stage)).name, missing);
}
