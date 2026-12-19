'use client';

import { useEffect, useState } from 'react';
import { AppButton, AppInput } from './controls';
import type { Member } from './productivity-section';

type Team = { id: string; name: string; memberIds: string[]; version: number };

async function teamRequest(workspaceId: string, body?: object, signal?: AbortSignal) {
  const response = await fetch('/api/sales-teams', {
    method: body ? 'POST' : 'GET', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json', 'x-workspace-id': workspaceId },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Sales teams are unavailable.');
  return result;
}

function useSalesTeams(workspaceId: string) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void teamRequest(workspaceId, undefined, controller.signal)
      .then(result => setTeams(result.teams))
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [workspaceId]);
  return { teams, setTeams, error, setError };
}

export function SalesTeamSettings({ workspaceId, members, onSaved }: {
  workspaceId: string; members: Member[]; onSaved: () => Promise<void>;
}) {
  const { teams, setTeams, error, setError } = useSalesTeams(workspaceId);
  const [selected, setSelected] = useState<Team | undefined>();
  const [name, setName] = useState('');
  const [roster, setRoster] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const eligible = members.filter(member => member.role === 'Admin' || member.role === 'Member');
  const unavailable = roster.filter(id => !eligible.some(member => member.id === id));

  function select(team?: Team) {
    setSelected(team);
    setName(team?.name ?? '');
    setRoster(team?.memberIds ?? []);
    setNotice('');
    setError('');
  }

  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const team: Team = await teamRequest(workspaceId, {
        action: 'save', id: selected?.id, version: selected?.version, name, memberIds: roster,
      });
      setTeams(current => [...(current ?? []).filter(item => item.id !== team.id), team]
        .sort((a, b) => a.name.localeCompare(b.name)));
      select(team);
      setNotice('Sales team saved.');
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the team.');
    } finally { setBusy(false); }
  }

  return <section className="settings-form">
    <h3>Sales teams</h3>
    {error && <p className="alert" role="alert">{error}</p>}
    {notice && <p className="success" role="status">{notice}</p>}
    {teams && <form className="entry-stack" onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset className="entry-stack" disabled={busy}>
        <label className="field">Sales team
          <select value={selected?.id ?? ''} onChange={event => select(teams.find(team => team.id === event.target.value))}>
            <option value="">New team</option>
            {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
          </select>
        </label>
        <label className="field">Team name
          <AppInput required maxLength={80} value={name} onChange={event => setName(event.target.value)} />
        </label>
        <fieldset className="entry-stack">
          <legend>Team members</legend>
          {eligible.map(member => <label className="entry-check" key={member.id}>
            <input type="checkbox" checked={roster.includes(member.id)}
              disabled={roster.length >= 100 && !roster.includes(member.id)}
              onChange={event => {
                const checked = event.target.checked;
                setRoster(ids => checked ? [...ids, member.id] : ids.filter(id => id !== member.id));
              }} />{member.email}
          </label>)}
          {unavailable.length > 0 && <AppButton type="button" onClick={() => setRoster(ids => ids.filter(id => !unavailable.includes(id)))}>
            Remove ineligible members ({unavailable.length})
          </AppButton>}
        </fieldset>
        <AppButton className="primary" disabled={unavailable.length > 0}>Save sales team</AppButton>
      </fieldset>
    </form>}
  </section>;
}

export function DealTeamScope({ workspaceId, deal, onSaved }: {
  workspaceId: string; deal: { id: number; version: number; teamId: string | null };
  onSaved: () => Promise<void>;
}) {
  const { teams, error, setError } = useSalesTeams(workspaceId);
  const [draft, setDraft] = useState(deal.teamId ?? '');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError('');
    try {
      await teamRequest(workspaceId, { action: 'assign', dealId: deal.id, version: deal.version, teamId: draft || null });
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change deal scope.');
    } finally { setBusy(false); }
  }

  return <form className="entry-stack" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="field">Deal visibility
      <select disabled={busy || !teams} value={draft} onChange={event => setDraft(event.target.value)}>
        <option value="">Workspace</option>
        {teams?.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
    </label>
    <AppButton disabled={!teams || busy || draft === (deal.teamId ?? '')}>Save deal visibility</AppButton>
    {error && <p className="alert" role="alert">{error}</p>}
  </form>;
}

export function DealCsvExport({ workspaceId }: { workspaceId: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function download() {
    setError('');
    setBusy(true);
    try {
      const response = await fetch('/api/csv?type=deals', {
        headers: { 'x-workspace-id': workspaceId }, cache: 'no-store',
      });
      if (!response.ok) throw new Error('Could not export deals.');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'folio-deals.csv';
      link.click();
      URL.revokeObjectURL(url);
    } catch { setError('Could not export deals.'); }
    finally { setBusy(false); }
  }
  return <><AppButton disabled={busy} onClick={() => void download()}>Export deals</AppButton>
    {error && <span className="alert" role="alert">{error}</span>}</>;
}
