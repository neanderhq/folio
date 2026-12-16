import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { DEFAULT_PIPELINE, DEFAULT_PIPELINE_ID, MAX_PIPELINES, MAX_PIPELINE_STAGES, type Pipeline, type PipelineStage } from '../shared/pipelines';
import { RECORD_RESTORE_WINDOW_MS } from '../shared/crm';
import { AccessError, requireCurrentAdmin, type workspaceAccess } from './auth';
import { getDb } from './db';
import { followupLock } from './followups';
import { crmLists, crmListViews, dealPipelines, deals, followupRules } from './schema';

type Reader = Pick<ReturnType<typeof getDb>, 'select'>;

export async function workspacePipelines(db: Reader, workspaceId: string): Promise<Pipeline[]> {
  const rows = await db.select().from(dealPipelines).where(eq(dealPipelines.workspaceId, workspaceId))
    .orderBy(dealPipelines.name, dealPipelines.id);
  const standard = rows.find(row => row.id === DEFAULT_PIPELINE_ID) ?? DEFAULT_PIPELINE;
  return [standard, ...rows.filter(row => row.id !== DEFAULT_PIPELINE_ID)];
}

export async function findPipeline(db: Reader, workspaceId: string, value: unknown) {
  const id = value === undefined ? DEFAULT_PIPELINE_ID : value;
  if (typeof id !== 'string' || id.length > 36) throw new AccessError('Choose a pipeline in this workspace.', 400);
  const [pipeline] = await db.select().from(dealPipelines)
    .where(and(eq(dealPipelines.workspaceId, workspaceId), eq(dealPipelines.id, id)));
  if (pipeline) return pipeline;
  if (id === DEFAULT_PIPELINE_ID) return DEFAULT_PIPELINE;
  throw new AccessError('Choose a pipeline in this workspace.', 400);
}

export function selectPipelineStage(pipeline: Pipeline, value: unknown) {
  const stage = pipeline.stages.find(item => item.id === value);
  if (!stage) throw new AccessError('Choose a stage in this deal’s pipeline.', 400);
  return stage;
}

export async function requireWorkspaceStage(db: Reader, workspaceId: string, id: unknown) {
  const stages = (await workspacePipelines(db, workspaceId)).flatMap(pipeline => pipeline.stages);
  const selected = stages.find(stage => stage.id === id);
  if (!selected) throw new AccessError('Choose an active pipeline stage in this workspace.', 400);
  return selected;
}

export function eventStageLabel(pipeline: Pipeline, stage: PipelineStage) {
  return pipeline.id === DEFAULT_PIPELINE_ID && pipeline.name === DEFAULT_PIPELINE.name
    ? stage.name : `${pipeline.name} · ${stage.name}`;
}

function nameOf(value: unknown, label: string, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    throw new AccessError(`${label} must be 1–${limit} characters.`, 400);
  }
  return value.trim();
}

function configureStages(raw: unknown, current: Pipeline | undefined): PipelineStage[] {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > MAX_PIPELINE_STAGES) {
    throw new AccessError(`Choose 3–${MAX_PIPELINE_STAGES} stages per pipeline.`, 400);
  }
  const stages = raw.map((value: unknown): PipelineStage => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AccessError('Choose valid stages.', 400);
    const { id, name, outcome } = value as Record<string, unknown>;
    const label = nameOf(name, 'Stage name', 60);
    if (id !== undefined) {
      const existing = current?.stages.find(stage => stage.id === id);
      if (!existing) throw new AccessError('Choose stages from this pipeline.', 400);
      return { ...existing, name: label };
    }
    if (outcome !== 'open' && outcome !== 'won' && outcome !== 'lost') throw new AccessError('Choose a stage outcome.', 400);
    const prefix = { open: 's', won: 'w', lost: 'l' }[outcome];
    return { id: `${prefix}_${randomBytes(8).toString('hex')}`, name: label, outcome };
  });
  if (new Set(stages.map(stage => stage.id)).size !== stages.length ||
      new Set(stages.map(stage => stage.name.toLowerCase())).size !== stages.length) {
    throw new AccessError('Stage names must be distinct in this pipeline.', 400);
  }
  if (stages.filter(stage => stage.outcome === 'won').length !== 1 ||
      stages.filter(stage => stage.outcome === 'lost').length !== 1 ||
      stages[0].outcome !== 'open') {
    throw new AccessError('Start with an open stage and include one Won and one Lost stage.', 400);
  }
  return stages;
}

export async function savePipeline(access: Awaited<ReturnType<typeof workspaceAccess>>, body: Record<string, unknown>) {
  const { workspaceId } = access;
  const name = nameOf(body.name, 'Pipeline name', 80);
  return getDb().transaction(async tx => {
    await tx.execute(followupLock(workspaceId));
    await requireCurrentAdmin(tx, access, 'Only current Admins can manage pipelines.');
    const current = body.id === undefined ? undefined : await findPipeline(tx, workspaceId, body.id);
    if (current && body.version !== current.version) throw new AccessError('This pipeline changed. Reload it before saving.', 409);
    const pipelines = await workspacePipelines(tx, workspaceId);
    if (!current && pipelines.length >= MAX_PIPELINES) throw new AccessError(`This workspace can have up to ${MAX_PIPELINES} pipelines.`, 409);
    if (pipelines.some(pipeline => pipeline.id !== current?.id && pipeline.name.toLowerCase() === name.toLowerCase())) {
      throw new AccessError('That pipeline name is already in use.', 409);
    }
    const stages = configureStages(body.stages, current);
    const removed = current?.stages.filter(stage => !stages.some(next => next.id === stage.id)).map(stage => stage.id) ?? [];
    if (current && removed.length) {
      if (current.id === DEFAULT_PIPELINE_ID && DEFAULT_PIPELINE.stages.some(stage => removed.includes(stage.id))) {
        throw new AccessError('Keep the original stages in the default pipeline.', 409);
      }
      const [used] = await tx.select({ id: deals.id }).from(deals)
        .where(and(eq(deals.workspaceId, workspaceId), eq(deals.pipelineId, current.id), inArray(deals.stage, removed),
          isNull(deals.mergedIntoId), or(isNull(deals.deletedAt), gte(deals.deletedAt, new Date(Date.now() - RECORD_RESTORE_WINDOW_MS))))).limit(1);
      if (used) throw new AccessError('Move every deal using this stage to a remaining stage first. Restore any deal in Trash before moving it.', 409);
      const [rule] = await tx.select({ id: followupRules.id }).from(followupRules)
        .where(and(eq(followupRules.workspaceId, workspaceId), inArray(followupRules.stage, removed))).limit(1);
      if (rule) throw new AccessError('Move the stage’s follow-up rules to a remaining stage first.', 409);
      const conditions = removed.flatMap(id => ['eq', 'neq'].map(operator => sql`${crmListViews.config} @> ${JSON.stringify({ filters: [{ field: 'canonicalStage', operator, value: id }] })}::jsonb`));
      const [view] = await tx.select({ id: crmListViews.id }).from(crmListViews)
        .innerJoin(crmLists, eq(crmListViews.listId, crmLists.id))
        .where(and(eq(crmLists.workspaceId, workspaceId), or(...conditions))).limit(1);
      if (view) throw new AccessError('Update saved deal-list filters that use this stage before removing it.', 409);
    }
    const values = { name, stages, version: (current?.version ?? 0) + 1 };
    const id = current?.id ?? randomUUID();
    await tx.insert(dealPipelines).values({ workspaceId, id, ...values })
      .onConflictDoUpdate({ target: [dealPipelines.workspaceId, dealPipelines.id], set: values });
    return { id, ...values };
  });
}
