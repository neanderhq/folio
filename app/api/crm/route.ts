import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { eq, and, desc, inArray, isNull, not, sql } from 'drizzle-orm';
import { getDb } from '../../../server/db';
import { companies, people, deals, dealStageEvents, notes, tasks, recordChanges, memberships, notifications, leadIntakes, users, stageBatchReceipts } from '../../../server/schema';
import { CURRENCIES, CRM_COLLECTION_LIMIT } from '../../../shared/crm';
import { stageOutcome, validStageKey } from '../../../shared/pipelines';
import { eventStageLabel, findPipeline, selectPipelineStage, workspacePipelines } from '../../../server/pipelines';
import { AccessError, sameOrigin, workspaceAccess } from '../../../server/auth';
import { CustomFieldError, customLock, saveCustomValues } from '../../../server/custom-fields';
import { followupLock as identityLock, planFollowups, runFollowups, writableAssignee } from '../../../server/followups';
import { routeIntake, territoryName } from '../../../server/intake-territories';
import { noteAuditOrigin, ordinaryNote } from '../../../server/note-csv';
import { activeTask, dealTeamScope, linkedDealScope, visibleToRole } from '../../../server/record-visibility';
import { checkCrmWriteBudget, CrmWriteBudgetError } from '../../../server/crm-write-budget';
import { readBodyText } from '../../../server/request-body';
import { checkStageRequirements, StageRequirementsError } from '../../../server/stage-requirements';
import { MAX_STAGE_BATCH, type StageBatchResult, type StageBatchReceipt } from '../../../shared/stage-batch';

export const dynamic = 'force-dynamic';
type Target = 'company' | 'person' | 'deal';
class InputError extends Error { constructor(message: string, public status = 400) { super(message); } }
const MAX_BODY_BYTES = 16 * 1024;
const id = (value: unknown) => { const n = Number(value); if (!Number.isSafeInteger(n) || n <= 0) throw new InputError('Choose a valid record.'); return n; };
const versionOf = (value: unknown) => { const n = Number(value); if (!Number.isSafeInteger(n) || n <= 0) throw new InputError('Send the record version before saving.'); return n; };
const assigneeOf = (value: unknown, invalid = 'Choose a workspace member.') => { if (value == null || value === '') return null; if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new InputError(invalid); return value.toLowerCase(); };
const domainOf = (value: unknown) => { const domain = optional(value, 'Domain', 253)?.toLowerCase() || null; if (domain && !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) throw new InputError('Enter a valid company domain.'); return domain; };
const emailOf = (value: unknown) => { const email = optional(value, 'Email', 254)?.toLowerCase() || null; if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.'); return email; };
const required = (value: unknown, label: string, max: number) => { if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new InputError(`${label} must be 1–${max} characters.`); return value.trim(); };
const optional = (value: unknown, label: string, max: number) => { if (value == null || value === '') return null; if (typeof value !== 'string' || value.trim().length > max) throw new InputError(`${label} must be at most ${max} characters.`); return value.trim() || null; };
const dueDateOf = (value: unknown) => { const dueDate=optional(value,'Due date',10); if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(`${dueDate}T00:00:00Z`)) || new Date(`${dueDate}T00:00:00Z`).toISOString().slice(0,10) !== dueDate)) throw new InputError('Choose a valid due date.'); return dueDate; };
const tableFor = (type: Target) => ({ company: companies, person: people, deal: deals })[type];
function stageKey(value: unknown) {
  if (!validStageKey(value)) throw new InputError('Choose a valid stage.');
  return value;
}
function currency(value: unknown): typeof CURRENCIES[number] { const found = CURRENCIES.find(item => item === value); if (!found) throw new InputError('Choose a supported currency.'); return found; }
function lostReason(value: unknown, selectedStage: string) { return stageOutcome(selectedStage) === 'lost' ? required(value, 'Lost reason', 500) : null; }
function targetType(value: unknown): Target { if (value !== 'company' && value !== 'person' && value !== 'deal') throw new InputError('Choose a company, person, or deal.'); return value; }
async function exists(type: Target, targetId: number, workspaceId: string) { const rows = await getDb().select({ id: tableFor(type).id }).from(tableFor(type)).where(and(eq(tableFor(type).id, targetId), eq(tableFor(type).workspaceId, workspaceId), isNull(tableFor(type).deletedAt))).limit(1); if (!rows.length) throw new InputError('The linked record was not found.', 404); }
async function bodyOf(request: Request, maxBytes = MAX_BODY_BYTES) {
  const text = await readBodyText(request, maxBytes, () => new InputError(`Form is too large (${maxBytes / 1024} KiB maximum).`, 413), { ignoreBOM: true });
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw new InputError('Provide a valid JSON form.'); }
}
type Transaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];
type DealRow = typeof deals.$inferSelect;
type Changes = Record<string, { from: string | number | null; to: string | number | null }>;
type Track = (key: string, from: string | number | null, to: string | number | null) => void;
function trackChanges(changes: Changes): Track {
  return (key, from, to) => { if (from !== to) changes[key] = { from, to }; };
}
async function currentDeal(tx: Transaction, workspaceId: string, recordId: number, actorId: string, lock: boolean) {
  const query = tx.select().from(deals)
    .where(and(eq(deals.id, recordId), eq(deals.workspaceId, workspaceId), isNull(deals.deletedAt), dealTeamScope(actorId, 'write'))).limit(1);
  const [current] = await (lock ? query.for('update') : query);
  if (!current) throw new InputError('The record was not found.', 404);
  return current;
}
function checkDealVersion(current: DealRow, expectedVersion: number) {
  if (current.version !== expectedVersion) throw new InputError('This record changed since you opened it. Your draft is still here; refresh before saving again.', 409);
}
async function dealValues(tx: Transaction, workspaceId: string, current: DealRow, b: Record<string, unknown>) {
  const name = 'name' in b ? required(b.name, 'Deal name', 120) : current.name;
  const companyId = 'companyId' in b ? id(b.companyId) : current.companyId;
  const personId = 'personId' in b ? id(b.personId) : current.personId;
  const pipeline = await findPipeline(tx, workspaceId, 'pipelineId' in b ? b.pipelineId : current.pipelineId);
  const nextStage = 'stage' in b ? b.stage : current.stage;
  const selectedStage = pipeline.id === current.pipelineId && nextStage === current.stage
    ? current.stage : selectPipelineStage(pipeline, nextStage).id;
  const owner = 'owner' in b ? required(b.owner, 'Owner', 80) : current.owner;
  const selectedCurrency = 'currency' in b ? currency(b.currency) : current.currency;
  const valueCents = 'valueCents' in b ? Number(b.valueCents) : current.valueCents;
  if (!Number.isSafeInteger(valueCents) || valueCents < 0 || valueCents > 2147483647) throw new InputError('Value must be a nonnegative whole number of currency minor units.');
  const [linkedCompany] = await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.id, companyId), eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt))).limit(1);
  const [linkedPerson] = await tx.select({ id: people.id, companyId: people.companyId }).from(people).where(and(eq(people.id, personId), eq(people.workspaceId, workspaceId), isNull(people.deletedAt))).limit(1);
  if (!linkedCompany || !linkedPerson) throw new InputError('The linked company or person was not found.', 404);
  if (linkedPerson.companyId !== companyId) throw new InputError('The person must belong to the selected company.');
  const reason = stageOutcome(selectedStage) === 'lost' ? lostReason('lostReason' in b ? b.lostReason : stageOutcome(current.stage) === 'lost' ? current.lostReason : undefined, selectedStage) : null;
  return { name, companyId, personId, pipelineId: pipeline.id, stage: selectedStage, owner, valueCents, currency: selectedCurrency, lostReason: reason };
}
async function saveDeal(tx: Transaction, workspaceId: string, actorId: string, current: DealRow, values: Awaited<ReturnType<typeof dealValues>>, customChanged = false) {
  const { id: recordId, version } = current;
  const { stage: selectedStage, lostReason: reason } = values;
  const changes: Changes = {};
  const track = trackChanges(changes);
  for (const key of Object.keys(values) as (keyof typeof values)[]) track(key, current[key], values[key]);
  const changed = Object.keys(changes).length > 0;
  if (!changed && !customChanged) return current;
  if (current.stage !== selectedStage) await checkStageRequirements(tx, workspaceId, recordId, selectedStage, values);
  const now = new Date();
  const wonClosedAt = stageOutcome(selectedStage) === 'won'
    ? stageOutcome(current.stage) === 'won' ? current.wonClosedAt : now
    : null;
  const [saved] = await tx.update(deals).set({ ...values, wonClosedAt, version: version + 1 })
    .where(and(eq(deals.id, recordId), eq(deals.workspaceId, workspaceId), eq(deals.version, version))).returning();
  if (current.stage !== selectedStage) {
    const oldPipeline = await findPipeline(tx, workspaceId, current.pipelineId);
    const newPipeline = values.pipelineId === current.pipelineId ? oldPipeline : await findPipeline(tx, workspaceId, values.pipelineId);
    const previous = oldPipeline.stages.find(stage => stage.id === current.stage);
    const fromLabel = previous ? eventStageLabel(oldPipeline, previous) : current.stage;
    const toLabel = eventStageLabel(newPipeline, selectPipelineStage(newPipeline, selectedStage));
    changes.stage = { from: fromLabel, to: toLabel };
    if (changes.pipelineId) changes.pipelineId = { from: oldPipeline.name, to: newPipeline.name };
    const [event] = await tx.insert(dealStageEvents).values({
      workspaceId, dealId: recordId, fromStage: current.stage, toStage: selectedStage,
      fromLabel, toLabel, changedAt: now, lostReason: reason,
    }).returning();
    await runFollowups(tx, workspaceId, actorId, recordId, selectedStage, event.id, now);
  }
  if (changed) await tx.insert(recordChanges).values({ workspaceId, actorId, recordType: 'deal', recordId, version: version + 1, changes });
  return saved;
}
async function capacity(tx: Transaction, type: Target | 'note' | 'task', workspaceId: string) {
  const table = { ...{ company: companies, person: people, deal: deals }, note: notes, task: tasks }[type];
  const rows = type === 'company' ? await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt))).limit(CRM_COLLECTION_LIMIT)
    : type === 'person' ? await tx.select({ id: people.id }).from(people).where(and(eq(people.workspaceId, workspaceId), isNull(people.deletedAt))).limit(CRM_COLLECTION_LIMIT)
    : type === 'deal' ? await tx.select({ id: deals.id }).from(deals).where(and(eq(deals.workspaceId, workspaceId), isNull(deals.deletedAt))).limit(CRM_COLLECTION_LIMIT)
    : type === 'task' ? await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspaceId, workspaceId), activeTask())).limit(CRM_COLLECTION_LIMIT)
    : await tx.select({ id: table.id }).from(table).where(eq(table.workspaceId, workspaceId)).limit(CRM_COLLECTION_LIMIT);
  if (rows.length >= CRM_COLLECTION_LIMIT) throw new InputError(`The workspace has reached its ${CRM_COLLECTION_LIMIT} ${type} record limit.`, 409);
}

const intakeRole = (tx: Transaction, workspaceId: string, actorId: string) =>
  writableAssignee(tx, workspaceId, actorId, new InputError('Intake requires workspace write access.', 403));
const intakeAssignee = (tx: Transaction, workspaceId: string, assigneeId: string) =>
  writableAssignee(tx, workspaceId, assigneeId, new InputError('Choose a current Admin or Member as follow-up owner.', 409));

async function intakeResult(db: Pick<Transaction, 'select'>, workspaceId: string, dealId: number, actorId: string, mode: 'read' | 'write' = 'read') {
  const [row] = await db.select({ dealId: deals.id, companyId: deals.companyId, personId: deals.personId,
    taskId: leadIntakes.taskId, assigneeId: tasks.assigneeId, cancelledAt: tasks.cancelledAt, archivedAt: tasks.archivedAt,
    assignedOwnerId: leadIntakes.assignedOwnerId, routingReason: leadIntakes.routingReason,
    outcome: leadIntakes.outcome, reason: leadIntakes.reason, resolvedAt: leadIntakes.resolvedAt, resolvedBy: leadIntakes.resolvedBy,
  }).from(leadIntakes)
    .innerJoin(deals, and(eq(deals.id, leadIntakes.dealId), eq(deals.workspaceId, workspaceId), isNull(deals.deletedAt), dealTeamScope(actorId, mode)))
    .leftJoin(tasks, and(eq(tasks.id, leadIntakes.taskId), eq(tasks.workspaceId, workspaceId)))
    .where(and(eq(leadIntakes.workspaceId, workspaceId), eq(leadIntakes.dealId, dealId))).limit(1);
  if (!row) throw new InputError('Intake deal not found.', 404);
  return row;
}

async function createIntake(workspaceId: string, actorId: string, b: Record<string, unknown>) {
  if (b.preparedBy !== actorId) throw new InputError('Sign in with the account that prepared this intake.', 403);
  const requestId = assigneeOf(b.requestId, 'Send a valid intake request ID.');
  const manualOwnerId = assigneeOf(b.assigneeId), territory = territoryName(b.territory);
  const dueDate = dueDateOf(b.dueDate);
  if (!requestId || !dueDate || dueDate.startsWith('0000-')) throw new InputError('Send a request ID and a valid due date.');
  if (!territory && !manualOwnerId) throw new InputError('Choose a follow-up owner or territory.');
  const name = required(b.name, 'Deal name', 120);
  const company = b.companyId ? { id: id(b.companyId) } : { name: required(b.companyName, 'Company name', 120), domain: domainOf(b.domain) };
  const person = b.personId ? { id: id(b.personId) } : { name: required(b.personName, 'Person name', 120), email: emailOf(b.email) };
  // Keep the original fingerprint for saved manual requests and retries.
  const fingerprintFields = [manualOwnerId, dueDate, name, company, person, b.companyFields, b.personFields, b.dealFields];
  if (territory) fingerprintFields.push(territory.toLowerCase());
  const fingerprint = createHash('sha256').update(JSON.stringify(fingerprintFields)).digest('hex');
  return getDb().transaction(async tx => {
    await tx.execute(identityLock(workspaceId));
    await intakeRole(tx, workspaceId, actorId);
    const [prior] = await tx.select().from(leadIntakes).where(and(eq(leadIntakes.workspaceId, workspaceId), eq(leadIntakes.submittedBy, actorId), eq(leadIntakes.requestId, requestId))).limit(1);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new InputError('This submission ID already belongs to a different intake.', 409);
      return { result: await intakeResult(tx, workspaceId, prior.dealId, actorId), replayed: true };
    }
    const { ownerId: assigneeId, reason: routingReason } = await routeIntake(tx, workspaceId, territory, manualOwnerId);
    if (!assigneeId) throw new InputError('No eligible territory owner. Choose a manual follow-up owner and retry.', 409);
    await intakeAssignee(tx, workspaceId, assigneeId);
    await capacity(tx, 'deal', workspaceId);
    await capacity(tx, 'task', workspaceId);
    await tx.execute(customLock(workspaceId));
    const companyScope = and(eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt));
    const personScope = and(eq(people.workspaceId, workspaceId), isNull(people.deletedAt));
    let companyId: number;
    if (company.id !== undefined) {
      const [linked] = await tx.select({ id: companies.id }).from(companies).where(and(companyScope, eq(companies.id, company.id))).limit(1);
      if (!linked) throw new InputError('The selected company was not found.', 404);
      companyId = linked.id;
    } else {
      const { name, domain } = company;
      if (domain && (await tx.select({ id: companies.id }).from(companies).where(and(companyScope, sql`lower(${companies.domain}) = ${domain}`)).limit(1)).length) throw new InputError('Choose the existing company with this domain.', 409);
      await capacity(tx, 'company', workspaceId);
      const [created] = await tx.insert(companies).values({ workspaceId, name, domain, intakeRestricted: true }).returning();
      companyId = created.id;
      await saveCustomValues(tx, workspaceId, 'company', companyId, b.companyFields, true);
    }
    let personId: number;
    if (person.id !== undefined) {
      const [linked] = await tx.select({ id: people.id }).from(people).where(and(personScope, eq(people.id, person.id), eq(people.companyId, companyId))).limit(1);
      if (!linked) throw new InputError('Choose an existing person at the selected company.', 404);
      personId = linked.id;
    } else {
      const { name, email } = person;
      if (email && (await tx.select({ id: people.id }).from(people).where(and(personScope, sql`lower(${people.email}) = ${email}`)).limit(1)).length) throw new InputError('This email already belongs to a person. Select that person and their company.', 409);
      await capacity(tx, 'person', workspaceId);
      const [created] = await tx.insert(people).values({ workspaceId, companyId, name, email, intakeRestricted: true }).returning();
      personId = created.id;
      await saveCustomValues(tx, workspaceId, 'person', personId, b.personFields, true);
    }
    const [owner] = await tx.select({ email: users.email }).from(users).where(eq(users.id, assigneeId));
    const [deal] = await tx.insert(deals).values({ workspaceId, name, companyId, personId, owner: owner.email.slice(0, 80), intakeRestricted: true }).returning();
    await saveCustomValues(tx, workspaceId, 'deal', deal.id, b.dealFields, true);
    await tx.insert(dealStageEvents).values({ workspaceId, dealId: deal.id, toStage: deal.stage });
    const [task] = await tx.insert(tasks).values({ workspaceId, targetType: 'deal', targetId: deal.id, title: 'Lead intake follow-up', assigneeId, dueDate }).returning();
    await tx.insert(leadIntakes).values({ workspaceId, submittedBy: actorId, requestId, fingerprint,
      dealId: deal.id, taskId: task.id, assignedOwnerId: assigneeId, routingReason });
    if (assigneeId !== actorId) await tx.insert(notifications).values({ workspaceId, recipientId: assigneeId, actorId, taskId: task.id, kind: 'task_assigned', taskVersion: task.version });
    return { result: await intakeResult(tx, workspaceId, deal.id, actorId), replayed: false };
  });
}

async function handoffIntake(workspaceId: string, actorId: string, dealId: number, b: Record<string, unknown>) {
  const outcome = b.outcome;
  if (outcome !== 'Booked' && outcome !== 'Taken over') throw new InputError('Choose Booked or Taken over.');
  const reason = required(b.reason, 'Handoff reason', 500);
  return getDb().transaction(async tx => {
    await tx.execute(identityLock(workspaceId));
    const role = await intakeRole(tx, workspaceId, actorId);
    const current = await intakeResult(tx, workspaceId, dealId, actorId, 'write');
    if (role !== 'Admin' && current.assigneeId !== actorId) throw new InputError('Only the follow-up owner or a workspace Admin can record the handoff.', 403);
    if (current.outcome) {
      if (current.outcome !== outcome || current.reason !== reason) throw new InputError('The handoff was already recorded.', 409);
      return current;
    }
    const now = new Date();
    await tx.update(leadIntakes).set({ outcome, reason, resolvedBy: actorId, resolvedAt: now })
      .where(and(eq(leadIntakes.workspaceId, workspaceId), eq(leadIntakes.dealId, dealId)));
    if (current.taskId) await tx.update(tasks).set({ cancelledAt: now, version: sql`${tasks.version} + 1` })
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, current.taskId), eq(tasks.done, false)));
    return intakeResult(tx, workspaceId, dealId, actorId, 'write');
  });
}
function fail(error: unknown) {
  if (error instanceof StageRequirementsError) return NextResponse.json({ error: error.message, missingStageFields: error.fields }, { status: 422 });
  if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof CustomFieldError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error && typeof error === 'object' && 'cause' in error && error.cause && typeof error.cause === 'object' && 'constraint' in error.cause && error.cause.constraint === 'crm_custom_values_unique_idx') return NextResponse.json({ error: 'A custom field value must be unique in this workspace.' }, { status: 409 });
  if (error instanceof CrmWriteBudgetError) return NextResponse.json({ error: error.message }, { status: error.status, headers: { 'Retry-After': String(error.retryAfter) } });
  if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error('CRM request failed', error);
  return NextResponse.json({ error: 'The workspace is unavailable. Check the database and try again.' }, { status: 503 });
}
async function visibleBatchReceipt(db: Pick<Transaction, 'select'>, workspaceId: string, actorId: string, receipt: StageBatchReceipt) {
  const ids = receipt.results.filter(result => result.name !== undefined).map(result => result.id);
  if (!ids.length) return receipt;
  const visible = await db.select({ id: deals.id }).from(deals)
    .where(and(eq(deals.workspaceId, workspaceId), inArray(deals.id, ids), dealTeamScope(actorId)));
  const allowed = new Set(visible.map(deal => deal.id));
  return { ...receipt, results: receipt.results.map(result => result.name !== undefined && !allowed.has(result.id)
    ? { id: result.id, status: 'blocked' as const, message: 'The record was not found.' } : result) };
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.get('view') === 'stage-batch') {
      const { workspaceId, user } = await workspaceAccess(request, true);
      const [saved] = await getDb().select({ receipt: stageBatchReceipts.receipt }).from(stageBatchReceipts)
        .where(and(eq(stageBatchReceipts.workspaceId, workspaceId), eq(stageBatchReceipts.actorId, user.id)))
        .orderBy(desc(stageBatchReceipts.createdAt), desc(stageBatchReceipts.batchId)).limit(1);
      return NextResponse.json({ receipt: saved ? await visibleBatchReceipt(getDb(), workspaceId, user.id, saved.receipt) : null });
    }
    const intake = params.get('intake');
    const { workspaceId, role, user } = await workspaceAccess(request, intake !== null);
    const db = getDb();
    if (intake !== null) return NextResponse.json(await intakeResult(db, workspaceId, id(intake), user.id));
    const limit = CRM_COLLECTION_LIMIT + 1;
    const [companyRows, personRows, dealRows, noteRows, taskRows, pipelines, readOnlyDeals] = await db.transaction(tx => Promise.all([
      tx.select().from(companies).where(and(eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt), visibleToRole(companies, role))).orderBy(companies.name).limit(limit),
      tx.select().from(people).where(and(eq(people.workspaceId, workspaceId), isNull(people.deletedAt), visibleToRole(people, role))).orderBy(people.name).limit(limit),
      tx.select().from(deals).where(and(eq(deals.workspaceId, workspaceId), isNull(deals.deletedAt), visibleToRole(deals, role), dealTeamScope(user.id))).orderBy(deals.createdAt).limit(limit),
      tx.select().from(notes).where(and(eq(notes.workspaceId, workspaceId), role === 'Viewer' ? ordinaryNote() : undefined, linkedDealScope(notes.targetType, notes.targetId, workspaceId, user.id))).orderBy(notes.createdAt, notes.id).limit(limit),
      tx.select().from(tasks).where(and(eq(tasks.workspaceId, workspaceId), activeTask(), linkedDealScope(tasks.targetType, tasks.targetId, workspaceId, user.id))).orderBy(tasks.createdAt).limit(limit),
      workspacePipelines(tx, workspaceId),
      role === 'Admin' ? tx.select({ id: deals.id }).from(deals).where(and(
        eq(deals.workspaceId, workspaceId), isNull(deals.deletedAt),
        dealTeamScope(user.id), not(dealTeamScope(user.id, 'write')),
      )) : [],
    ]), { isolationLevel: 'repeatable read', accessMode: 'read only' });
    if ([companyRows, personRows, dealRows, noteRows, taskRows].some(rows => rows.length > CRM_COLLECTION_LIMIT))
      throw new InputError('The workspace has exceeded its 500-record collection limit. Contact the demo owner to reduce the dataset.', 409);
    const ids = {
      company: new Set(companyRows.map(row => row.id)),
      person: new Set(personRows.map(row => row.id)),
      deal: new Set(dealRows.map(row => row.id)),
    };
    const visible = (item: { targetType: string; targetId: number }) =>
      (item.targetType === 'company' || item.targetType === 'person' || item.targetType === 'deal') && ids[item.targetType].has(item.targetId);
    return NextResponse.json({ companies: companyRows, people: personRows, deals: dealRows, pipelines, notes: noteRows.filter(visible), tasks: taskRows.filter(visible), readOnlyDealIds: readOnlyDeals.map(deal => deal.id) });
  } catch (e) { return fail(e); }
}

export async function POST(request: Request) { try {
  sameOrigin(request); const { workspaceId, user } = await workspaceAccess(request, true); checkCrmWriteBudget(workspaceId);
  const b = await bodyOf(request);
  if (b.type === 'intake') {
    const { result, replayed } = await createIntake(workspaceId, user.id, b);
    return NextResponse.json(result, { status: replayed ? 200 : 201 });
  }
  const db = getDb(); let row;
  switch (b.type) {
    case 'company': { const name=required(b.name,'Company name',120), description=optional(b.description,'Description',500), domain=domainOf(b.domain); row = await db.transaction(async tx => { await tx.execute(identityLock(workspaceId)); await capacity(tx, 'company', workspaceId); if (domain) { const duplicate=await tx.select({id:companies.id}).from(companies).where(and(eq(companies.workspaceId,workspaceId),isNull(companies.deletedAt),sql`lower(${companies.domain}) = ${domain}`)).limit(1); if (duplicate.length) throw new InputError('A company with this domain already exists in this workspace.',409); } await tx.execute(customLock(workspaceId)); const inserted = await tx.insert(companies).values({ workspaceId, name, description, domain }).returning(); await saveCustomValues(tx, workspaceId, 'company', inserted[0].id, b.customValues, true); return inserted; }); break; }
    case 'person': { const companyId = id(b.companyId); const name=required(b.name,'Person name',120), email = emailOf(b.email); row = await db.transaction(async tx => { await tx.execute(identityLock(workspaceId)); await capacity(tx, 'person', workspaceId); const [company] = await tx.select({id:companies.id}).from(companies).where(and(eq(companies.id,companyId),eq(companies.workspaceId,workspaceId),isNull(companies.deletedAt))).limit(1); if (!company) throw new InputError('The linked company changed. Review the person and try again.',409); if (email) { const duplicate=await tx.select({id:people.id}).from(people).where(and(eq(people.workspaceId,workspaceId),isNull(people.deletedAt),sql`lower(${people.email}) = ${email}`)).limit(1); if (duplicate.length) throw new InputError('A person with this email already exists in this workspace.',409); } await tx.execute(customLock(workspaceId)); const inserted = await tx.insert(people).values({ workspaceId, name, email, companyId }).returning(); await saveCustomValues(tx, workspaceId, 'person', inserted[0].id, b.customValues, true); return inserted; }); break; }
    case 'deal': {
      const companyId = id(b.companyId), personId = id(b.personId);
      await exists('company', companyId, workspaceId);
      const [person] = await db.select().from(people)
        .where(and(eq(people.id, personId), eq(people.workspaceId, workspaceId), isNull(people.deletedAt))).limit(1);
      if (!person) throw new InputError('The linked person was not found.', 404);
      if (person.companyId !== companyId) throw new InputError('The person must belong to the selected company.');
      const selectedCurrency = currency(b.currency ?? 'USD');
      const valueCents = Number(b.valueCents);
      if (!Number.isSafeInteger(valueCents) || valueCents < 0 || valueCents > 2147483647)
        throw new InputError('Value must be a nonnegative whole number of currency minor units.');
      const name = required(b.name, 'Deal name', 120), owner = required(b.owner, 'Owner', 80);
      row = await db.transaction(async tx => {
        await tx.execute(identityLock(workspaceId));
        await capacity(tx, 'deal', workspaceId);
        const pipeline = await findPipeline(tx, workspaceId, b.pipelineId);
        const selected = selectPipelineStage(pipeline, b.stage);
        const selectedStage = selected.id;
        const reason = lostReason(b.lostReason, selectedStage);
        const [linkedCompany] = await tx.select({ id: companies.id }).from(companies)
          .where(and(eq(companies.id, companyId), eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt))).limit(1);
        const [linkedPerson] = await tx.select({ id: people.id, companyId: people.companyId }).from(people)
          .where(and(eq(people.id, personId), eq(people.workspaceId, workspaceId), isNull(people.deletedAt))).limit(1);
        if (!linkedCompany || !linkedPerson || linkedPerson.companyId !== companyId)
          throw new InputError('The linked company or person changed. Review the deal and try again.', 409);
        await tx.execute(customLock(workspaceId));
        const now = new Date();
        const inserted = await tx.insert(deals).values({
          workspaceId, name, companyId, personId, pipelineId: pipeline.id, stage: selectedStage,
          owner, valueCents, currency: selectedCurrency, lostReason: reason,
          wonClosedAt: stageOutcome(selectedStage) === 'won' ? now : null,
        }).returning();
        const [deal] = inserted;
        await saveCustomValues(tx, workspaceId, 'deal', deal.id, b.customValues, true);
        await checkStageRequirements(tx, workspaceId, deal.id, selectedStage, deal);
        await tx.insert(dealStageEvents).values({
          workspaceId, dealId: deal.id, fromStage: null, toStage: selectedStage,
          toLabel: eventStageLabel(pipeline, selected), changedAt: now, lostReason: reason,
        });
        return inserted;
      });
      break;
    }
    case 'note': { const type=targetType(b.targetType), targetId=id(b.targetId); const body=required(b.body,'Note',2000); row = await db.transaction(async tx => { await tx.execute(identityLock(workspaceId)); await capacity(tx, 'note', workspaceId); const table=tableFor(type); const [target]=await tx.select({id:table.id}).from(table).where(and(eq(table.id,targetId),eq(table.workspaceId,workspaceId),isNull(table.deletedAt), type === 'deal' ? dealTeamScope(user.id, 'write') : undefined)).limit(1); if (!target) throw new InputError('The linked record changed. Review the note and try again.',409); return tx.insert(notes).values({ workspaceId, targetType:type, targetId, body }).returning(); }); break; }
    case 'task': { const type=targetType(b.targetType), targetId=id(b.targetId), dueDate=dueDateOf(b.dueDate), title=required(b.title,'Task title',160), assigneeId=assigneeOf(b.assigneeId); row = await db.transaction(async tx => { await tx.execute(identityLock(workspaceId)); await capacity(tx, 'task', workspaceId); const targetTable=tableFor(type); const [target]=await tx.select({id:targetTable.id}).from(targetTable).where(and(eq(targetTable.id,targetId),eq(targetTable.workspaceId,workspaceId),isNull(targetTable.deletedAt), type === 'deal' ? dealTeamScope(user.id, 'write') : undefined)).limit(1); if(!target) throw new InputError('The linked record was not found.',404); if(assigneeId){const [member]=await tx.select({userId:memberships.userId}).from(memberships).where(and(eq(memberships.workspaceId,workspaceId),eq(memberships.userId,assigneeId))).limit(1); if(!member) throw new InputError('Choose a member of this workspace.',404);} const inserted=await tx.insert(tasks).values({workspaceId,targetType:type,targetId,title,dueDate,assigneeId}).returning(); if(assigneeId && assigneeId!==user.id) await tx.insert(notifications).values({workspaceId,recipientId:assigneeId,actorId:user.id,taskId:inserted[0].id,kind:'task_assigned',taskVersion:inserted[0].version}); return inserted; }); break; }
    default: throw new InputError('Choose a valid record type.');
  }
  return NextResponse.json(row[0], { status:201 });
} catch(e) { return fail(e); } }
async function stageBatch(body: Record<string, unknown>, workspaceId: string, actorId: string) {
  const { mode, batchId } = body;
  if (mode !== 'preview' && mode !== 'confirm') throw new InputError('Choose preview or confirm.');
  if (mode === 'confirm' && (typeof batchId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId))) {
    throw new InputError('Send a valid batch ID.');
  }
  const destination = stageKey(body.stage);
  if (!Array.isArray(body.records) || !body.records.length || body.records.length > MAX_STAGE_BATCH) {
    throw new InputError(`Select 1–${MAX_STAGE_BATCH} deals.`);
  }
  const records = body.records.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Choose valid deals.');
    const item = value as Record<string, unknown>;
    if (typeof item.id !== 'number' || item.id > 2147483647 || typeof item.version !== 'number') throw new InputError('Choose valid deals and versions.');
    if (mode === 'confirm' && typeof item.approved !== 'boolean') throw new InputError('Confirm which deals were approved.');
    return { id: id(item.id), version: versionOf(item.version), lostReason: stageOutcome(destination) === 'lost' ? item.lostReason : undefined, approved: item.approved === true };
  });
  if (new Set(records.map(record => record.id)).size !== records.length) throw new InputError('Select each deal only once.');

  const db = getDb();
  async function review(tx: Transaction, confirm: boolean) {
    const results: StageBatchResult[] = [];
    let reservedTasks = 0;
    for (const record of records) {
      const result = { id: record.id, name: undefined as string | undefined };
      try {
        const validate = async (rowTx: Transaction): Promise<StageBatchResult> => {
          const current = await currentDeal(rowTx, workspaceId, record.id, actorId, confirm && record.approved);
          result.name = current.name;
          checkDealVersion(current, record.version);
          if (current.stage === destination) return { ...result, status: 'skipped', message: 'Already in this stage.' };
          const values = await dealValues(rowTx, workspaceId, current, { stage: destination, lostReason: record.lostReason });
          if (!confirm || !record.approved) {
            await checkStageRequirements(rowTx, workspaceId, current.id, destination, values);
            const rules = await planFollowups(rowTx, workspaceId, destination, reservedTasks);
            if (confirm) return { ...result, status: 'skipped', message: 'Excluded by the preview. Preview again to move this deal.' };
            reservedTasks += rules.length;
            return { ...result, status: 'ready', message: 'Ready to move.' };
          }
          await saveDeal(rowTx, workspaceId, actorId, current, values);
          return { ...result, status: 'moved', message: 'Stage updated.' };
        };
        // A failed follow-up must roll back this deal, including its audit rows.
        results.push(confirm ? await tx.transaction(validate) : await validate(tx));
      } catch (error) {
        if (error instanceof InputError || error instanceof AccessError || error instanceof StageRequirementsError) {
          results.push({ ...result, status: 'blocked', message: error.message });
        } else {
          if (!confirm) throw error;
          console.error('CRM batch deal update failed', error);
          results.push({ ...result, status: 'blocked', message: 'Stage could not be saved. Preview again to retry this deal.' });
        }
      }
    }
    return results;
  }

  if (mode === 'preview') {
    const results = await db.transaction(tx => review(tx, false), { isolationLevel: 'repeatable read', accessMode: 'read only' });
    return { stage: destination, results };
  }
  if (typeof batchId !== 'string') throw new InputError('Send a valid batch ID.');
  const fingerprint = createHash('sha256').update(JSON.stringify({ destination, records })).digest('hex');
  return db.transaction(async tx => {
    await tx.execute(identityLock(workspaceId));
    const [member] = await tx.select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, actorId))).for('share');
    if (!member) throw new AccessError('Workspace not found.', 404);
    if (member.role === 'Viewer') throw new AccessError('Viewers cannot change records.', 403);
    const [previous] = await tx.select().from(stageBatchReceipts).where(and(
      eq(stageBatchReceipts.workspaceId, workspaceId), eq(stageBatchReceipts.actorId, actorId), eq(stageBatchReceipts.batchId, batchId),
    )).limit(1);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new InputError('This batch ID was already used for a different selection.', 409);
      return visibleBatchReceipt(tx, workspaceId, actorId, previous.receipt);
    }
    await tx.execute(customLock(workspaceId));
    const receipt: StageBatchReceipt = { batchId, stage: destination, results: await review(tx, true) };
    await tx.insert(stageBatchReceipts).values({ workspaceId, actorId, batchId, fingerprint, receipt, createdAt: sql`clock_timestamp()` });
    return receipt;
  });
}
export async function PATCH(request: Request) { try {
  sameOrigin(request);
  const { workspaceId, user } = await workspaceAccess(request, true);
  checkCrmWriteBudget(workspaceId);
  if (new URL(request.url).searchParams.get('view') === 'stage-batch') {
    return NextResponse.json(await stageBatch(await bodyOf(request, 64 * 1024), workspaceId, user.id));
  }
  const b = await bodyOf(request), recordId = id(b.id), db = getDb();
  if (b.type === 'intake') return NextResponse.json(await handoffIntake(workspaceId, user.id, recordId, b));
  if (b.type === 'task') {
    const expectedVersion=versionOf(b.version);
    const fields=Object.keys(b).filter(key=>!['type','id','version'].includes(key));
    if (!fields.length || fields.some(key=>!['title','dueDate','done','assigneeId'].includes(key))) throw new InputError('Choose valid task fields to update.');
    const row=await db.transaction(async tx=>{
      await tx.execute(identityLock(workspaceId));
      const [intake] = await tx.select({ outcome: leadIntakes.outcome }).from(leadIntakes)
        .where(and(eq(leadIntakes.workspaceId, workspaceId), eq(leadIntakes.taskId, recordId))).limit(1);
      const role = intake && await intakeRole(tx, workspaceId, user.id);
      const [current]=await tx.select().from(tasks).where(and(eq(tasks.id,recordId),eq(tasks.workspaceId,workspaceId), linkedDealScope(tasks.targetType, tasks.targetId, workspaceId, user.id, 'write'))).for('update').limit(1);
      if(!current) throw new InputError('The record was not found.',404);
      if(current.version!==expectedVersion) throw new InputError('This task changed since you opened it. Your draft is still here; refresh before saving again.',409);
      const title='title' in b?required(b.title,'Task title',160):current.title;
      const dueDate='dueDate' in b?dueDateOf(b.dueDate):current.dueDate;
      const done='done' in b?b.done:current.done;
      if(typeof done!=='boolean') throw new InputError('Task completion must be true or false.');
      const assigneeId='assigneeId' in b?assigneeOf(b.assigneeId):current.assigneeId;
      if (intake) {
        if (role !== 'Admin' && current.assigneeId !== user.id) throw new InputError('Only the follow-up owner or a workspace Admin can edit this task.', 403);
        if (current.cancelledAt || current.archivedAt || (intake.outcome && (!done || assigneeId !== current.assigneeId))) throw new InputError('The intake handoff has already stopped follow-up.', 409);
        if (!assigneeId || !dueDate || dueDate.startsWith('0000-')) throw new InputError('Intake follow-up requires an owner and a valid due date.');
        if (assigneeId !== current.assigneeId || (!done && current.done)) await intakeAssignee(tx, workspaceId, assigneeId);
      }
      if(assigneeId && !intake){const [member]=await tx.select({userId:memberships.userId}).from(memberships).where(and(eq(memberships.workspaceId,workspaceId),eq(memberships.userId,assigneeId))).limit(1);if(!member) throw new InputError('Choose a member of this workspace.',404);}
      if(title===current.title && dueDate===current.dueDate && done===current.done && assigneeId===current.assigneeId) return current;
      const [saved]=await tx.update(tasks).set({title,dueDate,done,assigneeId,version:current.version+1}).where(and(eq(tasks.id,recordId),eq(tasks.workspaceId,workspaceId),eq(tasks.version,expectedVersion))).returning();
      if(assigneeId && assigneeId!==current.assigneeId && assigneeId!==user.id) await tx.insert(notifications).values({workspaceId,recipientId:assigneeId,actorId:user.id,taskId:recordId,kind:'task_assigned',taskVersion:saved.version});
      return saved;
    });
    return NextResponse.json(row);
  }
  if (b.type !== 'company' && b.type !== 'person' && b.type !== 'deal' && b.type !== 'note') throw new InputError('Choose a company, person, deal, or note to update.');
  const type = b.type, expectedVersion = versionOf(b.version);
  const allowed = { company: ['name', 'domain', 'description'], person: ['name', 'email', 'companyId'], deal: ['name', 'companyId', 'personId', 'stage', 'pipelineId', 'owner', 'valueCents', 'currency', 'lostReason', 'customValues'], note: ['body'] }[type];
  const fields = Object.keys(b).filter(key => key !== 'type' && key !== 'id' && key !== 'version');
  if (!fields.length || fields.some(key => !allowed.includes(key))) throw new InputError('Choose valid fields to update.');
  const result = await db.transaction(async tx => {
    await tx.execute(identityLock(workspaceId));
    const changes: Changes = {};
    const track = trackChanges(changes);
    let saved: unknown;
    if (type === 'company') {
      const [current] = await tx.select().from(companies).where(and(eq(companies.id, recordId), eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt))).for('update').limit(1);
      if (!current) throw new InputError('The record was not found.', 404);
      if (current.version !== expectedVersion) throw new InputError('This record changed since you opened it. Your draft is still here; refresh before saving again.', 409);
      const name = 'name' in b ? required(b.name, 'Company name', 120) : current.name;
      const domain = 'domain' in b ? domainOf(b.domain) : current.domain;
      const description = 'description' in b ? optional(b.description, 'Description', 500) : current.description;
      if (domain) {
        const matches = await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt), sql`lower(${companies.domain}) = ${domain}`)).limit(2);
        if (matches.some(row => row.id !== recordId)) throw new InputError('A company with this domain already exists in this workspace.', 409);
      }
      track('name', current.name, name); track('domain', current.domain, domain); track('description', current.description, description);
      saved = Object.keys(changes).length ? (await tx.update(companies).set({ name, domain, description, version: current.version + 1 }).where(and(eq(companies.id, recordId), eq(companies.workspaceId, workspaceId), eq(companies.version, expectedVersion))).returning())[0] : current;
    } else if (type === 'person') {
      const [current] = await tx.select().from(people).where(and(eq(people.id, recordId), eq(people.workspaceId, workspaceId), isNull(people.deletedAt))).for('update').limit(1);
      if (!current) throw new InputError('The record was not found.', 404);
      if (current.version !== expectedVersion) throw new InputError('This record changed since you opened it. Your draft is still here; refresh before saving again.', 409);
      const name = 'name' in b ? required(b.name, 'Person name', 120) : current.name;
      const email = 'email' in b ? emailOf(b.email) : current.email;
      const companyId = 'companyId' in b ? id(b.companyId) : current.companyId;
      const linkedCompany = await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.id, companyId), eq(companies.workspaceId, workspaceId), isNull(companies.deletedAt))).limit(1);
      if (!linkedCompany.length) throw new InputError('The linked company was not found.', 404);
      if (companyId !== current.companyId) {
        const linkedDeal = await tx.select({ id: deals.id }).from(deals).where(and(eq(deals.personId, recordId), eq(deals.workspaceId, workspaceId))).limit(1);
        if (linkedDeal.length) throw new InputError('Move this person’s deals before changing their company.', 409);
      }
      if (email) {
        const matches = await tx.select({ id: people.id }).from(people).where(and(eq(people.workspaceId, workspaceId), isNull(people.deletedAt), sql`lower(${people.email}) = ${email}`)).limit(2);
        if (matches.some(row => row.id !== recordId)) throw new InputError('A person with this email already exists in this workspace.', 409);
      }
      track('name', current.name, name); track('email', current.email, email); track('companyId', current.companyId, companyId);
      saved = Object.keys(changes).length ? (await tx.update(people).set({ name, email, companyId, version: current.version + 1 }).where(and(eq(people.id, recordId), eq(people.workspaceId, workspaceId), eq(people.version, expectedVersion))).returning())[0] : current;
    } else if (type === 'deal') {
      await tx.execute(customLock(workspaceId));
      const current = await currentDeal(tx, workspaceId, recordId, user.id, true);
      checkDealVersion(current, expectedVersion);
      const values = await dealValues(tx, workspaceId, current, b);
      const customChanged = 'customValues' in b && await saveCustomValues(tx, workspaceId, 'deal', recordId, b.customValues, false);
      return saveDeal(tx, workspaceId, user.id, current, values, customChanged);
    } else {
      const [current] = await tx.select().from(notes).where(and(eq(notes.id, recordId), eq(notes.workspaceId, workspaceId), linkedDealScope(notes.targetType, notes.targetId, workspaceId, user.id, 'write'))).for('update').limit(1);
      if (!current) throw new InputError('The record was not found.', 404);
      if (current.version !== expectedVersion) throw new InputError('This record changed since you opened it. Your draft is still here; refresh before saving again.', 409);
      const body = required(b.body, 'Note', 2000);
      track('body', current.body, body);
      if (current.body !== body) {
        const [imported] = await tx.select({ id: notes.id }).from(notes)
          .where(and(eq(notes.id, recordId), eq(notes.workspaceId, workspaceId), not(ordinaryNote()))).limit(1);
        if (imported) Object.assign(changes, noteAuditOrigin(current.id, current.targetType, current.targetId));
      }
      saved = Object.keys(changes).length ? (await tx.update(notes).set({ body, version: current.version + 1 }).where(and(eq(notes.id, recordId), eq(notes.workspaceId, workspaceId), eq(notes.version, expectedVersion))).returning())[0] : current;
    }
    if (Object.keys(changes).length) await tx.insert(recordChanges).values({ workspaceId, actorId: user.id, recordType: type, recordId, version: expectedVersion + 1, changes });
    return saved;
  });
  return NextResponse.json(result);
} catch(e) { return fail(e); } }
export async function DELETE(request: Request) { try { sameOrigin(request); const { workspaceId, user } = await workspaceAccess(request, true); checkCrmWriteBudget(workspaceId); const b=await bodyOf(request), db=getDb(), recordId=id(b.id); let row;
  if (b.type === 'note') {
    const expectedVersion = versionOf(b.version);
    row = await db.transaction(async tx => {
      await tx.execute(identityLock(workspaceId));
      const scope = and(eq(notes.id, recordId), eq(notes.workspaceId, workspaceId),
        linkedDealScope(notes.targetType, notes.targetId, workspaceId, user.id, 'write'));
      const deleted = await tx.delete(notes).where(and(scope, eq(notes.version, expectedVersion))).returning();
      if (!deleted.length && (await tx.select({ id: notes.id }).from(notes).where(scope).limit(1)).length) {
        throw new InputError('This note changed since you opened it. Refresh before removing it.', 409);
      }
      return deleted;
    });
  }
  else if (b.type==='task') {
    const expectedVersion = versionOf(b.version);
    row = await db.transaction(async tx => {
      await tx.execute(identityLock(workspaceId));
      const [intake] = await tx.select({ taskId: leadIntakes.taskId }).from(leadIntakes)
        .where(and(eq(leadIntakes.workspaceId, workspaceId), eq(leadIntakes.taskId, recordId))).limit(1);
      const scope = and(eq(tasks.id, recordId), eq(tasks.workspaceId, workspaceId),
        linkedDealScope(tasks.targetType, tasks.targetId, workspaceId, user.id, 'write'));
      if (intake) {
        const role = await intakeRole(tx, workspaceId, user.id);
        const [current] = await tx.select().from(tasks).where(scope).for('update').limit(1);
        if (!current) return [];
        if (role !== 'Admin' && current.assigneeId !== user.id) throw new InputError('Only the follow-up owner or a workspace Admin can archive this reminder.', 403);
        if (current.archivedAt) return [current];
        if (current.version !== expectedVersion) throw new InputError('This task changed. Refresh before archiving it.', 409);
        if (!current.done) throw new InputError('Complete the intake reminder before archiving it.', 409);
        return tx.update(tasks).set({ archivedAt: new Date(), archivedBy: user.id, version: current.version + 1 })
          .where(scope).returning();
      }
      const deleted = await tx.delete(tasks).where(and(scope, eq(tasks.version, expectedVersion))).returning();
      if (!deleted.length && (await tx.select({ id: tasks.id }).from(tasks).where(scope).limit(1)).length) {
        throw new InputError('This task changed since you opened it. Refresh before removing it.', 409);
      }
      return deleted;
    });
  }
  else throw new InputError('Only notes and tasks can be removed here.');
  if (!row.length) throw new InputError('The record was not found.',404); return NextResponse.json({deleted:true});
} catch(e) { return fail(e); } }
