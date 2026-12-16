'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { AppButton, AppInput, AppTextarea } from './controls';
import { CreationFields, type Field } from './custom-fields-section';
import type { Member, Task } from './productivity-section';

type Company = { id: number; name: string };
type Person = { id: number; name: string; companyId: number };
type IntakeResult = {
  dealId: number;
  assigneeId: string | null;
  cancelledAt: string | null;
  outcome: 'Booked' | 'Taken over' | null;
  reason: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
};

async function intakeRequest(workspaceId: string, method: 'POST' | 'PATCH', body: object): Promise<IntakeResult> {
  const response = await fetch('/api/crm', {
    method, headers: { 'x-workspace-id': workspaceId, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'intake', ...body }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not save the intake.');
  return result;
}

export function LeadIntake({ workspaceId, companies, people, members, fields, onSaved }: {
  workspaceId: string; companies: Company[]; people: Person[]; members: Member[];
  fields: Field[]; onSaved: (dealId: number) => Promise<void>;
}) {
  const [companyId, setCompanyId] = useState(''), [personId, setPersonId] = useState('');
  const [custom, setCustom] = useState<Record<string, string | boolean>>({});
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const creation = (type: Field['objectType']) => Object.fromEntries(
    fields.filter(field => field.objectType === type && !field.archivedAt).map(field => {
      const value = custom[field.id];
      return [field.id, field.kind === 'checkbox' ? value === true : field.kind === 'number' && value ? Number(value) : value || null];
    }),
  );
  const customFields = (type: Field['objectType']) => <CreationFields type={type} fields={fields} values={custom}
    change={(id, value) => setCustom(old => ({ ...old, [id]: value }))} />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true); setError('');
    try {
      const result = await intakeRequest(workspaceId, 'POST', {
        ...values, requestId, companyFields: companyId ? undefined : creation('company'),
        personFields: personId ? undefined : creation('person'), dealFields: creation('deal'),
      });
      await onSaved(result.dealId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the intake.');
      setPending(false);
    }
  }

  return <form className="create" onSubmit={submit}>
    <fieldset className="formgrid" disabled={pending}>
      <label className="field">Company<select name="companyId" value={companyId} onChange={event => { setCompanyId(event.target.value); setPersonId(''); }}>
        <option value="">Create a company</option>{companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
      </select></label>
      {!companyId && <>
        <label className="field">Company name<AppInput name="companyName" required maxLength={120} /></label>
        <label className="field">Company domain · optional<AppInput name="domain" maxLength={253} /></label>
        {customFields('company')}
      </>}
      {companyId && <label className="field">Contact<select name="personId" value={personId} onChange={event => setPersonId(event.target.value)}>
        <option value="">Create a contact</option>{people.filter(person => String(person.companyId) === companyId).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>}
      {!personId && <>
        <label className="field">Contact name<AppInput name="personName" required maxLength={120} /></label>
        <label className="field">Contact email · optional<AppInput name="email" type="email" maxLength={254} /></label>
        {customFields('person')}
      </>}
      <label className="field">Deal name<AppInput name="name" required maxLength={120} /></label>
      <label className="field">Follow-up owner<select name="assigneeId" required defaultValue="">
        <option value="">Choose a teammate</option>{members.filter(member => member.role === 'Admin' || member.role === 'Member').map(member => <option key={member.id} value={member.id}>{member.email}</option>)}
      </select></label>
      <label className="field">Due date<AppInput name="dueDate" type="date" required /></label>
      {customFields('deal')}
    </fieldset>
    {error && <p className="alert" role="alert">{error}</p>}
    <AppButton className="primary" disabled={pending}>{pending ? 'Saving…' : 'Create intake'}</AppButton>
  </form>;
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

  if (!result && !error) return null;
  const owner = members.find(member => member.id === result?.assigneeId);
  const resolver = members.find(member => member.id === result?.resolvedBy);
  return <section>
    <h3>Lead handoff</h3>
    {owner && <p>Follow-up owner: {owner.email}</p>}
    {result?.outcome && <div>
      <p><strong>{result.outcome}</strong> · {result.reason}</p>
      {result.cancelledAt && <p>Intake reminder cancelled.</p>}
      {result.resolvedAt && <p className="muted">{resolver?.email && resolver.email + ' · '}{new Date(result.resolvedAt).toLocaleString()}</p>}
    </div>}
    {result && !result.outcome && (admin || result.assigneeId === userId) && <form onSubmit={submit}>
      <label className="field">Handoff outcome<select name="outcome" required defaultValue="" disabled={pending}>
        <option value="">Choose an outcome</option><option>Booked</option><option>Taken over</option>
      </select></label>
      <label className="field">Handoff reason<AppTextarea name="reason" required maxLength={500} disabled={pending} /></label>
      <AppButton disabled={pending}>{pending ? 'Saving…' : 'Record handoff'}</AppButton>
    </form>}
    {error && <p className="alert" role="alert">{error}</p>}
  </section>;
}
