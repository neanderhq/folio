'use client';

import { useState, type FormEvent } from 'react';
import { AppButton, AppInput } from './controls';
import { Dialog } from './workspace-ui';
import { DEFAULT_PIPELINE, DEFAULT_PIPELINE_ID, MAX_PIPELINE_STAGES, MAX_PIPELINES, type Pipeline, type PipelineStage } from '../shared/pipelines';

type DraftStage = Omit<PipelineStage, 'id'> & { id?: string };
type Draft = { id?: string; version?: number; name: string; stages: DraftStage[] };

const blank = (): Draft => ({ name: '', stages: [
  { name: 'Lead', outcome: 'open' }, { name: 'Won', outcome: 'won' }, { name: 'Lost', outcome: 'lost' },
] });
const draftFor = (pipeline: Pipeline): Draft => ({
  id: pipeline.id, version: pipeline.version, name: pipeline.name, stages: pipeline.stages,
});

export default function PipelineSettings({ open, workspaceId, pipelines, onClose, onSaved }: {
  open: boolean; workspaceId: string; pipelines: Pipeline[]; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftFor(pipelines[0]));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const original = draft.id === DEFAULT_PIPELINE_ID ? new Set(DEFAULT_PIPELINE.stages.map(stage => stage.id)) : new Set<string>();
  function move(index: number, direction: number) {
    const next = [...draft.stages];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    setDraft({ ...draft, stages: next });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const response = await fetch('/api/pipelines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-workspace-id': workspaceId },
        body: JSON.stringify(draft),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save the pipeline.');
      setDraft(draftFor(result.pipeline));
      await onSaved();
      setMessage('Pipeline saved.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the pipeline.');
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (busy) return;
    setDraft(draftFor(pipelines.find(pipeline => pipeline.id === draft.id) ?? pipelines[0]));
    setError('');
    setMessage('');
    onClose();
  }
  return <Dialog open={open} onClose={close} title="Manage pipelines" wide>
    <form className="record-editor" onSubmit={event => void save(event)}>
      <label className="field">Pipeline to edit
        <select disabled={busy} value={draft.id ?? ''} onChange={event => {
          const saved = pipelines.find(pipeline => pipeline.id === event.target.value);
          setDraft(saved ? draftFor(saved) : blank());
          setError(''); setMessage('');
        }}>
          {pipelines.map(pipeline => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}
          {pipelines.length < MAX_PIPELINES && <option value="">New pipeline</option>}
        </select>
      </label>
      <label className="field">Pipeline name
        <AppInput required maxLength={80} disabled={busy} value={draft.name}
          onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <fieldset className="custom-fieldset" disabled={busy}>
        <legend>Stages in order</legend>
        {draft.stages.map((stage, index) => <div key={stage.id ?? `new-${index}`} className="activityitem">
          <label className="field">Stage {index + 1} name
            <AppInput required maxLength={60} value={stage.name} onChange={event =>
              setDraft({ ...draft, stages: draft.stages.map((item, i) => i === index ? { ...item, name: event.target.value } : item) })} />
          </label>
          <div className="view-actions pipeline-stage-actions">
            <span>{({ open: 'Open', won: 'Won', lost: 'Lost' })[stage.outcome]}</span>
            <AppButton type="button" aria-label={`Move up stage ${index + 1}`}
              disabled={index === 0 || (index === 1 && stage.outcome !== 'open')} onClick={() => move(index, -1)}>Move up</AppButton>
            <AppButton type="button" aria-label={`Move down stage ${index + 1}`}
              disabled={index === draft.stages.length - 1 || (index === 0 && draft.stages[1]?.outcome !== 'open')} onClick={() => move(index, 1)}>Move down</AppButton>
            {stage.outcome === 'open' && !original.has(stage.id ?? '') && <AppButton type="button"
              aria-label={`Remove stage ${index + 1}`} disabled={draft.stages.length <= 3}
              onClick={() => setDraft({ ...draft, stages: draft.stages.filter((_, i) => i !== index) })}>Remove</AppButton>}
          </div>
        </div>)}
        <AppButton type="button" disabled={draft.stages.length >= MAX_PIPELINE_STAGES}
          onClick={() => setDraft({ ...draft, stages: [...draft.stages, { name: '', outcome: 'open' }] })}>Add open stage</AppButton>
      </fieldset>
      {error && <p role="alert" className="alert">{error}</p>}
      {message && <p role="status" className="success">{message}</p>}
      <AppButton className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save pipeline'}</AppButton>
    </form>
  </Dialog>;
}
