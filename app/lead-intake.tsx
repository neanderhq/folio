'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AppButton, AppInput, AppTextarea } from './controls';
import type { IntakeTerritory } from '../shared/intake-territories';
import { loadIntakeTerritories } from './intake-territory-settings';
import { CreationFields, type Field } from './custom-fields-section';
import type { Member, Task } from './productivity-section';

type Company = { id: number; name: string };
type Person = { id: number; name: string; companyId: number };
type IntakeResult = {
  dealId: number;
  taskId: number | null;
  archivedAt: string | null;
  assigneeId: string | null;
  assignedOwnerId: string | null;
  routingReason: string | null;
  cancelledAt: string | null;
  outcome: 'Booked' | 'Taken over' | null;
  reason: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
};

class IntakeRejection extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function intakeRequest(workspaceId: string, method: 'POST' | 'PATCH', body: object): Promise<IntakeResult> {
  const response = await fetch('/api/crm', {
    method, headers: { 'x-workspace-id': workspaceId, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'intake', ...body }),
  });
  const result = await response.json();
  if (!response.ok) throw new IntakeRejection(result.error || 'Could not save the intake.', response.status);
  return result;
}

type Submission = Record<string, unknown> & { requestId: string; name: string; preparedBy: string };

const intakeStoragePrefix = 'folio.intake.';

export function retainIntakeDrafts(userId: string | null) {
  try {
    const ownedPrefix = userId ? `${intakeStoragePrefix}${userId}.` : null;
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(intakeStoragePrefix) && (!ownedPrefix || !key.startsWith(ownedPrefix))) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // A browser that blocks session storage also cannot save intake drafts.
  }
}


export function LeadIntake({ workspaceId, userId, companies, people, members, fields, onSaved }: {
  workspaceId: string; userId: string; companies: Company[]; people: Person[]; members: Member[];
  fields: Field[]; onSaved: (dealId: number) => Promise<void>;
}) {
  const [companyId, setCompanyId] = useState(''), [personId, setPersonId] = useState('');
  const [territories, setTerritories] = useState<IntakeTerritory[]>([]);
  const [territory, setTerritory] = useState('');
  const [territoryError, setTerritoryError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadIntakeTerritories(workspaceId, controller.signal).then(setTerritories)
      .catch(() => { if (!controller.signal.aborted) setTerritoryError(true); });
    return () => controller.abort();
  }, [workspaceId]);
  const [custom, setCustom] = useState<Record<string, string | boolean>>({});
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const storageKey = `${intakeStoragePrefix}${userId}.${workspaceId}`;
  const [submission, setSubmission] = useState<Submission | null>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
      return typeof saved?.requestId === 'string' && typeof saved?.name === 'string' && saved.preparedBy === userId ? saved : null;
    } catch { return null; }
  });
  const sending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const creation = (type: Field['objectType']) => Object.fromEntries(
    fields.filter(field => field.objectType === type && !field.archivedAt).map(field => {
      const value = custom[field.id];
      return [field.id, field.kind === 'checkbox' ? value === true : field.kind === 'number' && value ? Number(value) : value || null];
    }),
  );
  const customFields = (type: Field['objectType']) => <CreationFields type={type} fields={fields} values={custom}
    change={(id, value) => setCustom(old => ({ ...old, [id]: value }))} />;

  async function send(body: Submission, retrying = false) {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError('');
    const saved = JSON.stringify(body);
    try {
      try {
        sessionStorage.setItem(storageKey, saved);
      } catch {
        throw new Error('Enable session storage before submitting this intake so it can be retried safely.');
      }
      setSubmission(body);
      const result = await intakeRequest(workspaceId, 'POST', body);
      if (!Number.isSafeInteger(result.dealId) || result.dealId <= 0) throw new Error('Could not confirm the intake was saved.');
      // A reopened dialog may already have discarded this submission and started another.
      if (sessionStorage.getItem(storageKey) === saved) sessionStorage.removeItem(storageKey);
      if (mounted.current) {
        setSubmission(null);
        await onSaved(result.dealId);
      }
    } catch (cause) {
      const editable = !retrying && cause instanceof IntakeRejection && [400, 401, 403, 404, 409, 413, 422, 429].includes(cause.status);
      if (editable) {
        try {
          if (sessionStorage.getItem(storageKey) === saved) sessionStorage.removeItem(storageKey);
          if (mounted.current) setSubmission(null);
        } catch {
          // Preserve the recovery view if the browser could not clear the saved request.
        }
      }
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not confirm the intake was saved.');
    } finally {
      sending.current = false;
      if (mounted.current) setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void send({
      ...Object.fromEntries(values), name: String(values.get('name')), requestId: crypto.randomUUID(), preparedBy: userId,
      companyFields: companyId ? undefined : creation('company'),
      personFields: personId ? undefined : creation('person'), dealFields: creation('deal'),
    });
  }

  function discard() {
    try {
      sessionStorage.removeItem(storageKey);
      setSubmission(null);
      setError('');
    } catch {
      setError('Could not discard this submission. Try again.');
    }
  }

  return <>
    {submission && <div className="create">
    <p>{pending ? 'Saving' : 'Awaiting confirmation for'} <strong>{submission.name}</strong>.</p>
    {error && <p className="alert" role="alert">{error}</p>}
    {!pending && <>
      <p className="muted">Retry to confirm the original submission. Discarding clears this retry and leaves any saved records in place.</p>
      <AppButton className="primary" onClick={() => void send(submission, true)}>Retry intake</AppButton>
      <AppButton onClick={discard}>Discard submission</AppButton>
    </>}
    </div>}
    <div hidden={Boolean(submission)}>
    <form className="create" onSubmit={submit}>
    <fieldset className="formgrid" disabled={pending}>
      <label className="field">Company<select name="companyId" aria-label="Company" value={companyId} onChange={event => { setCompanyId(event.target.value); setPersonId(''); }}>
        <option value="">Create a company</option>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
      </select></label>
      {!companyId && <>
        <label className="field">Company name<AppInput name="companyName" required maxLength={120} /></label>
        <label className="field">Company domain · optional<AppInput name="domain" maxLength={253} /></label>
        {customFields('company')}
      </>}
      {companyId && <label className="field">Contact<select name="personId" aria-label="Contact" value={personId} onChange={event => setPersonId(event.target.value)}>
        <option value="">Create a contact</option>{people.filter(person => String(person.companyId) === companyId).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>}
      {!personId && <>
        <label className="field">Contact name<AppInput name="personName" required maxLength={120} /></label>
        <label className="field">Contact email · optional<AppInput name="email" type="email" maxLength={254} /></label>
        {customFields('person')}
      </>}
      <label className="field">Deal name<AppInput name="name" required maxLength={120} /></label>
      {territories.length > 0 && <label className="field">Territory
        <select name="territory" value={territory} onChange={event => setTerritory(event.target.value)}>
          <option value="">Manual assignment</option>
          {territories.map(item => <option key={item.name}>{item.name}</option>)}
        </select>
      </label>}
      {territoryError && <p className="muted" role="status">Territories unavailable. Choose a follow-up owner manually.</p>}
      <label className="field">{territory ? 'Fallback follow-up owner' : 'Follow-up owner'}
        <select name="assigneeId" required={!territory} defaultValue="">
        <option value="">{territory ? 'No manual fallback' : 'Choose a teammate'}</option>{members.filter(member => member.role === 'Admin' || member.role === 'Member').map(member => <option key={member.id} value={member.id}>{member.email}</option>)}
      </select></label>
      <label className="field">Due date<AppInput name="dueDate" type="date" required /></label>
      {customFields('deal')}
    </fieldset>
    {error && <p className="alert" role="alert">{error}</p>}
    <AppButton className="primary" disabled={pending}>{pending ? 'Saving…' : 'Create intake'}</AppButton>
    </form></div>
  </>;
}

export function IntakeHandoff({ workspaceId, dealId, userId, admin, members, tasks, onSaved }: {
  workspaceId: string; dealId: number; userId: string; admin: boolean; members: Member[];
  tasks: Task[]; onSaved: () => Promise<void>;
}) {
  const [result, setResult] = useState<IntakeResult | null>(null);
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const response = await fetch('/api/crm?intake=' + dealId, {
        cache: 'no-store', headers: { 'x-workspace-id': workspaceId }, signal: controller.signal,
      });
      if (response.status === 404) return;
      if (!response.ok) throw new Error('Could not load the lead intake.');
      const saved = await response.json();
      if (!controller.signal.aborted) setResult(saved);
    }
    void read().catch(() => { if (!controller.signal.aborted) setError('Could not load the lead intake.'); });
    return () => controller.abort();
  }, [workspaceId, dealId, tasks]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true); setError('');
    try {
      setResult(await intakeRequest(workspaceId, 'PATCH', { id: dealId, ...body }));
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not record the handoff.');
    } finally { setPending(false); }
  }

  async function archiveReminder(task: Task) {
    setPending(true); setError('');
    try {
      const response = await fetch('/api/crm', {
        method: 'DELETE', headers: { 'x-workspace-id': workspaceId, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'task', id: task.id, version: task.version }),
      });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not archive the completed reminder.');
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not archive the completed reminder.');
    } finally { setPending(false); }
  }

  if (!result && !error) return null;
  const completed = tasks.find(task => task.id === result?.taskId && task.done);
  const canManage = admin || result?.assigneeId === userId;
  const owner = members.find(member => member.id === result?.assigneeId);
  const originalOwner = members.find(member => member.id === result?.assignedOwnerId);
  const resolver = members.find(member => member.id === result?.resolvedBy);
  return <section>
    <h3>Lead handoff</h3>
    {owner && <p>Follow-up owner: {owner.email}</p>}
    {result?.routingReason && <p>Routing reason: {result.routingReason}
      {originalOwner && originalOwner.id !== owner?.id && <> Originally assigned to {originalOwner.email}.</>}
    </p>}
    {result?.outcome && <div>
      <p><strong>{result.outcome}</strong> · {result.reason}</p>
      {result.cancelledAt && <p>Intake reminder cancelled.</p>}
      {result.resolvedAt && <p className="muted">{resolver?.email && resolver.email + ' · '}{new Date(result.resolvedAt).toLocaleString()}</p>}
    </div>}
    {result?.archivedAt && <p>Completed intake reminder archived.</p>}
    {canManage && completed && !result?.archivedAt && <AppButton type="button" disabled={pending}
      onClick={() => void archiveReminder(completed)}>Archive completed intake reminder</AppButton>}
    {result && !result.outcome && canManage && <form onSubmit={submit}>
      <label className="field">Handoff outcome<select name="outcome" aria-label="Handoff outcome" required defaultValue="" disabled={pending}>
        <option value="">Choose an outcome</option><option>Booked</option><option>Taken over</option>
      </select></label>
      <label className="field">Handoff reason<AppTextarea name="reason" required maxLength={500} disabled={pending} /></label>
      <AppButton disabled={pending}>{pending ? 'Saving…' : 'Record handoff'}</AppButton>
    </form>}
    {error && <p className="alert" role="alert">{error}</p>}
  </section>;
}
