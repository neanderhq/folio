'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { MAX_TERRITORY_MEMBERS, MAX_TERRITORY_NAME, type IntakeRoster, type IntakeTerritory } from '../shared/intake-territories';
import { AppButton, AppInput } from './controls';
import type { Member } from './productivity-section';

export async function loadIntakeTerritories<T extends IntakeTerritory>(workspaceId: string, signal?: AbortSignal): Promise<T[]> {
  const response = await fetch('/api/intake-territories', {
    headers: { 'x-workspace-id': workspaceId }, cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error('Could not load intake territories.');
  return (await response.json()).territories;
}

export function IntakeTerritorySettings({ workspaceId, members }: { workspaceId: string; members: Member[] }) {
  const [rosters, setRosters] = useState<IntakeRoster[] | null>(null);
  const [current, setCurrent] = useState<IntakeRoster | null>(null);
  const [name, setName] = useState('');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void loadIntakeTerritories<IntakeRoster>(workspaceId, controller.signal)
      .then(setRosters)
      .catch(() => { if (!controller.signal.aborted) setError('Could not load intake territories. Reopen workspace settings to retry.'); });
    return () => controller.abort();
  }, [workspaceId]);

  function select(roster: IntakeRoster | null) {
    setCurrent(roster);
    setName(roster?.name ?? '');
    setMemberIds(roster?.memberIds ?? []);
    setError('');
    setNotice('');
  }

  async function save(action: 'save' | 'remove') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/intake-territories', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-workspace-id': workspaceId },
        body: JSON.stringify({ action, name, memberIds, version: current?.version ?? null }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save the territory roster.');
      setRosters(await loadIntakeTerritories<IntakeRoster>(workspaceId));
      select(null);
      setNotice(action === 'save' ? 'Territory roster saved.' : 'Territory roster removed.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the territory roster.');
    } finally { setBusy(false); }
  }

  const eligible = members.filter(member => member.role === 'Admin' || member.role === 'Member');
  const unavailable = memberIds.filter(id => !eligible.some(member => member.id === id));
  function toggle(id: string, checked: boolean) {
    setMemberIds(ids => checked ? [...ids, id] : ids.filter(memberId => memberId !== id));
  }

  return <section className="settings-form">
    <h3>Intake territories</h3>
    {error && <p className="alert" role="alert">{error}</p>}
    {notice && <p className="success" role="status">{notice}</p>}
    {rosters && <form className="entry-stack" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save('save'); }}>
      <fieldset className="entry-stack" disabled={busy}>
        <label className="field">Territory roster
          <select value={current?.name ?? ''} onChange={event => select(rosters.find(roster => roster.name === event.target.value) ?? null)}>
            <option value="">New territory</option>
            {rosters.map(roster => <option key={roster.name}>{roster.name}</option>)}
          </select>
        </label>
        <label className="field">Territory name
          <AppInput required maxLength={MAX_TERRITORY_NAME} value={name} readOnly={Boolean(current)} onChange={event => setName(event.target.value)} />
        </label>
        <fieldset className="entry-stack">
          <legend>Eligible members</legend>
          {eligible.map(member => <label className="entry-check" key={member.id}>
            <input type="checkbox" checked={memberIds.includes(member.id)}
              disabled={memberIds.length >= MAX_TERRITORY_MEMBERS && !memberIds.includes(member.id)}
              onChange={event => toggle(member.id, event.target.checked)} />{member.email}
          </label>)}
          {unavailable.map(id => <label className="entry-check" key={id}>
            <input type="checkbox" checked onChange={() => toggle(id, false)} />
            {members.find(member => member.id === id)?.email ?? 'Former member'} (ineligible)
          </label>)}
        </fieldset>
        <div className="entry-actions">
          <AppButton className="primary" disabled={!memberIds.length || unavailable.length > 0}>Save territory roster</AppButton>
          {current && <AppButton type="button" onClick={() => void save('remove')}>Remove territory roster</AppButton>}
        </div>
      </fieldset>
    </form>}
  </section>;
}
