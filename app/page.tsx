'use client';
import { AppButton, AppInput, AppTextarea } from "./controls";
import '../src/neander-design-pack/attio/2.0.0/AttioFramework';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CURRENCIES } from '../shared/crm';
import { DEFAULT_PIPELINE, DEFAULT_PIPELINE_ID, stageName, stageOutcome, type Pipeline } from '../shared/pipelines';
import PipelineSettings from './pipeline-settings';
import { AuthScreen, WorkspaceSetup, InviteAcceptance } from './company-entry';
import InvitationsSection from './invitations-section';
import MailSection, { RecordMail } from './mail-section';
import FollowupsSection from './followups-section';
import ReportsSection from './reports-section';
import DealHistory from './deal-history';
import { LeadIntake, IntakeHandoff, retainIntakeDrafts } from './lead-intake';
import { DealCsvExport, DealTeamScope, SalesTeamSettings } from './sales-teams';
import { IntakeTerritorySettings } from './intake-territory-settings';
import ListsSection from './lists-section';
import CsvSection from './csv-section';
import RecordEditor, { RecordEditorFields, RecordHistory, type StageMove } from './record-editor';
import CustomFieldsSection, { CreationFields, CustomRecordFields, emptyFieldData, type FieldData } from './custom-fields-section';
import ProductivitySection, { TaskItem, type Task, type Member } from './productivity-section';
import { WorkspaceShell, RecordCollection, Avatar, Dialog, HomeView } from './workspace-ui';
import { AttioButton, AttioTabs } from '../src/neander-design-pack/attio/2.0.0/AttioBlocks';
import { LifecycleHistory, RecordLifecycle, TrashSection } from './record-lifecycle-section';

type Company={id:number;version:number;name:string;description:string|null;domain:string|null};
type Person={id:number;version:number;name:string;email:string|null;companyId:number};
type Deal={id:number;teamId:string|null;version:number;name:string;companyId:number;personId:number;pipelineId:string;stage:string;owner:string;valueCents:number;currency:string;lostReason:string|null;wonClosedAt:string|null};
type Note={id:number;version:number;targetType:string;targetId:number;body:string;createdAt:string};
type Data={readOnlyDealIds?:number[];companies:Company[];people:Person[];deals:Deal[];pipelines:Pipeline[];notes:Note[];tasks:Task[]};
type Section='Home'|'Notes'|'People'|'Companies'|'Deals'|'Tasks'|'Notifications'|'Lists'|'Reports'|'Fields'|'Trash'|'Follow-ups'|'Email capture';
type Target={type:'company'|'person'|'deal';id:number};
const empty:Data={companies:[],people:[],deals:[],pipelines:[DEFAULT_PIPELINE],notes:[],tasks:[]};
const money=(c:number,currency='USD')=>new Intl.NumberFormat('en-US',{style:'currency',currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(c/100);
const initial={name:'',description:'',domain:'',email:'',companyId:'',personId:'',pipelineId:DEFAULT_PIPELINE_ID,stage:'Lead',owner:'',value:'0',currency:'USD',lostReason:''};
export default function Home(){
 const [account,setAccount]=useState<{user:{id:string;email:string};workspaces:{id:string;name:string;role:string}[]}|null|undefined>(undefined),[workspaceId,setWorkspaceId]=useState(''),[workspaceName,setWorkspaceName]=useState(''),[workspaceExamples,setWorkspaceExamples]=useState(false),[memberEmail,setMemberEmail]=useState(''),[memberRole,setMemberRole]=useState('Member');
 const [data,setData]=useState<Data>(empty),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saving,setSaving]=useState(false);
 const [loadedScope, setLoadedScope] = useState('');
 const [inviteToken,setInviteToken]=useState('');
 useEffect(()=>{setInviteToken(new URLSearchParams(window.location.search).get('invite')||'')},[]);
 const currentWorkspaceId=useRef(workspaceId);
 currentWorkspaceId.current=workspaceId;
 const [section,setSection]=useState<Section>('Home'),[target,setTarget]=useState<Target|null>(null);
 const [form,setForm]=useState(initial),[note,setNote]=useState(''),[task,setTask]=useState(''),[due,setDue]=useState(''),[taskAssignee,setTaskAssignee]=useState(''),[members,setMembers]=useState<Member[]>([]),[unreadCount,setUnreadCount]=useState(0);
 const [fieldData,setFieldData]=useState<FieldData>(emptyFieldData),[customDraft,setCustomDraft]=useState<Record<string,string|boolean>>({});
 const [intakeOpen,setIntakeOpen]=useState(false);
 const [pipelineSettings,setPipelineSettings]=useState(false);
 const accountId = account?.user.id;
 const workspaceScope = accountId && workspaceId ? `${accountId}/${workspaceId}` : '';
 const workspaceReady = Boolean(workspaceScope && loadedScope === workspaceScope);
 const currentAccountId = useRef<string | null>(null);
 const accountGeneration = useRef(0);
 useEffect(()=>setIntakeOpen(false),[workspaceId,accountId]);
 const [listCreateRequest,setListCreateRequest]=useState(0);
 const [createType,setCreateType]=useState<'company'|'person'|'deal'|null>(null),[csvOpen,setCsvOpen]=useState(false),[settingsOpen,setSettingsOpen]=useState(false);
 const [detailTab,setDetailTab]=useState('notes'),[lostDealId,setLostDealId]=useState<number|null>(null),[lostReasonDraft,setLostReasonDraft]=useState('');
 const [stageDrafts,setStageDrafts]=useState<Record<number,string>>({});
 const [stageCorrection,setStageCorrection]=useState<(StageMove & { id: number }) | null>(null);
 const sessionChannel = useRef<BroadcastChannel | null>(null);
 const accountRequest = useRef(0);
 const closeWorkspaceEditors = useCallback(() => {
  setTarget(null);
  setIntakeOpen(false);
  setPipelineSettings(false);
  setCreateType(null);
  setCsvOpen(false);
  setSettingsOpen(false);
  setLostDealId(null);
  setLostReasonDraft('');
  setStageDrafts({});
  setStageCorrection(null);
  setForm(initial);
  setCustomDraft({});
  setNote('');
  setTask('');
  setDue('');
  setTaskAssignee('');
  setWorkspaceName('');
  setWorkspaceExamples(false);
  setMemberEmail('');
  setMemberRole('Member');
  setNotice('');
  setError('');
  setSaving(false);
 }, []);
 const clearSession = useCallback(() => {
  accountRequest.current++;
  accountGeneration.current++;
  currentAccountId.current = null;
  retainIntakeDrafts(null);
  setAccount(null);
  setWorkspaceId('');
  setLoadedScope('');
  closeWorkspaceEditors();
 }, [closeWorkspaceEditors]);
 const refreshAccount = useCallback(async () => {
  const request = ++accountRequest.current;
  try {
   const response = await fetch('/api/auth', { cache: 'no-store' });
   if (request !== accountRequest.current) return;
   if (!response.ok) {
    if (response.status === 401) clearSession();
    else setAccount(null);
    return;
   }
   const next = await response.json();
   if (request !== accountRequest.current) return;
   if (currentAccountId.current !== next.user.id) {
    currentAccountId.current = next.user.id;
    accountGeneration.current++;
    setLoadedScope('');
    closeWorkspaceEditors();
   }
   retainIntakeDrafts(next.user.id);
   setAccount(next);
   const params = new URLSearchParams(window.location.search);
   const requested = params.get('workspace');
   const hasWorkspace = (id: string | null) => next.workspaces.some((workspace: { id: string }) => workspace.id === id);
   setWorkspaceId(current => hasWorkspace(current) ? current : requested && hasWorkspace(requested) ? requested : next.workspaces[0]?.id || '');
   if (params.has('list')) setSection('Lists');
   if (params.has('mail')) setSection('Email capture');
  } catch {
   if (request === accountRequest.current) setAccount(null);
  }
 }, [clearSession, closeWorkspaceEditors]);
 useEffect(() => {
  void refreshAccount();
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel('folio-session');
  sessionChannel.current = channel;
  channel.onmessage = ({ data }) => {
   if (data === 'signed-out') clearSession();
   if (data === 'signed-in') void refreshAccount();
  };
  return () => {
   sessionChannel.current = null;
   channel.close();
  };
 }, [clearSession, refreshAccount]);
 const load = useCallback(async () => {
  const generation = accountGeneration.current;
  const isCurrent = () => currentAccountId.current === accountId &&
   currentWorkspaceId.current === workspaceId && accountGeneration.current === generation;
  if (!workspaceScope || !isCurrent()) return;
  try {
   const options = { cache: 'no-store' as const, headers: { 'x-workspace-id': workspaceId } };
   const [recordsResponse, productivityResponse, fieldsResponse] = await Promise.all([
    fetch('/api/crm', options), fetch('/api/productivity', options), fetch('/api/custom-fields', options),
   ]);
   const [records, productivity, custom] = await Promise.all([
    recordsResponse.json(), productivityResponse.json(), fieldsResponse.json(),
   ]);
   if (!isCurrent()) return;
   if (!recordsResponse.ok) throw new Error(records.error || 'Could not load records.');
   if (!productivityResponse.ok) throw new Error(productivity.error || 'Could not load workspace members.');
   if (!fieldsResponse.ok) throw new Error(custom.error || 'Could not load custom fields.');
   setData(records);
   setFieldData(custom);
   setMembers(productivity.members);
   setUnreadCount(productivity.unreadCount);
   setLoadedScope(workspaceScope);
   setError('');
  } catch (error) {
   if (isCurrent()) setError(error instanceof Error ? error.message : 'Could not load records.');
  } finally {
   if (isCurrent()) setLoading(false);
  }
 }, [accountId, workspaceId, workspaceScope]);
 useEffect(() => {
  if (!workspaceScope) return;
  setLoading(true);
  setData(empty);
  setFieldData(emptyFieldData);
  setCustomDraft({});
  setMembers([]);
  setUnreadCount(0);
  void load();
 }, [load, workspaceScope]);
 async function mutate(method:'POST'|'PATCH'|'DELETE',body:object,success:string,onMissingStageFields?: (error: string) => Promise<void>){setSaving(true);setError('');setNotice('');try{const r=await fetch('/api/crm',{method,headers:{'Content-Type':'application/json','x-workspace-id':workspaceId},body:JSON.stringify(body)});const j=await r.json();if(onMissingStageFields&&r.status===422&&Array.isArray(j.missingStageFields)){await onMissingStageFields(j.error);return null;}if(!r.ok)throw new Error(j.error||'Save failed.');await load();setNotice(success);return j;}catch(e){setError(e instanceof Error?e.message:'Save failed.');return null;}finally{setSaving(false)}}
 const activeWorkspace=account?.workspaces.find(w=>w.id===workspaceId),canWrite=!!activeWorkspace&&activeWorkspace.role!=='Viewer';
 async function authAction(action: string, body: object) {
  setError('');
  const response = await fetch('/api/auth', {
   method: 'POST', headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}) },
   body: JSON.stringify({ action, ...body }),
  });
  const result = await response.json();
  if (!response.ok) {
   setError(result.error || 'Request failed.');
   return false;
  }
  if (action === 'logout') {
   clearSession();
   sessionChannel.current?.postMessage('signed-out');
  } else {
   await refreshAccount();
  }
  return true;
 }
 const company=(id:number)=>data.companies.find(x=>x.id===id),person=(id:number)=>data.people.find(x=>x.id===id);
 const canWriteTarget=!!canWrite&&(target?.type!=='deal'||!data.readOnlyDealIds?.includes(target.id));
 const details=target?.type==='company'?company(target.id):target?.type==='person'?person(target.id):target?.type==='deal'?data.deals.find(x=>x.id===target.id):null;
 const pipelines = data.pipelines;
 const pipelineFor = (id: string) => pipelines.find(pipeline => pipeline.id === id) ?? DEFAULT_PIPELINE;
 const fields=(key:keyof typeof initial,value:string)=>setForm(f=>({...f,[key]:value,...(key==='companyId'?{personId:''}:{})}));
 async function create(e:FormEvent<HTMLFormElement>,type:'company'|'person'|'deal'){e.preventDefault();let body:object={type};if(type==='company')body={...body,name:form.name,description:form.description,domain:form.domain};if(type==='person')body={...body,name:form.name,email:form.email,companyId:form.companyId};if(type==='deal'){const value=Number(form.value);body={...body,name:form.name,companyId:form.companyId,personId:form.personId,pipelineId:form.pipelineId,stage:form.stage,owner:form.owner,currency:form.currency,lostReason:form.lostReason,valueCents:Number.isFinite(value)?Math.round(value*100):null};}const customValues=Object.fromEntries(fieldData.fields.filter(field=>field.objectType===type&&!field.archivedAt).map(field=>[field.id,field.kind==='checkbox'?(customDraft[field.id]===true):field.kind==='number'?(customDraft[field.id]===''||customDraft[field.id]===undefined?null:Number.isFinite(Number(customDraft[field.id]))?Number(customDraft[field.id]):customDraft[field.id]):(customDraft[field.id]||null)]));body={...body,customValues};const saved=await mutate('POST',body,`${type[0].toUpperCase()+type.slice(1)} saved in the workspace.`);if(saved){setForm(initial);setCustomDraft({});setCreateType(null);open(type,saved.id);}}
 function clearStageDraft(id: number) {
  setStageDrafts(current => { const next = { ...current }; delete next[id]; return next; });
 }
 async function saveStage(deal: Deal, stage: string, reason: string | null) {
  const generation = accountGeneration.current;
  const current = () => currentWorkspaceId.current === workspaceId && generation === accountGeneration.current;
  const saved = await mutate('PATCH', { type: 'deal', id: deal.id, version: deal.version, stage, lostReason: reason }, 'Stage updated.', async error => {
   await load();
   if (!current()) return;
   setLostDealId(null);
   setStageCorrection({ id: deal.id, stage, lostReason: reason ?? '', error });
  });
  if (saved && current()) { clearStageDraft(deal.id); setLostDealId(null); }
 }
 async function moveDeal(id: number, stage: string) {
  if (data.readOnlyDealIds?.includes(id)) {
    setError('Only members of this sales team can edit the deal.');
    return;
  }
  const deal = data.deals.find(item => item.id === id);
  if (!deal) return;
  setStageDrafts(current => ({ ...current, [id]: stage }));
  if (stageOutcome(stage) === 'lost') { setLostDealId(id); setLostReasonDraft(deal.lostReason || ''); return; }
  await saveStage(deal, stage, null);
 }
 const correctionDeal = stageCorrection && data.deals.find(deal => deal.id === stageCorrection.id);
 function closeStageCorrection() {
  if (stageCorrection) clearStageDraft(stageCorrection.id);
  setStageCorrection(null);
 }
 function closeRecord(){setTarget(null);const url=new URL(window.location.href);url.searchParams.delete('recordType');url.searchParams.delete('recordId');window.history.replaceState(null,'',url)}

 const open=(type:Target['type'],id:number)=>{setTarget({type,id});setDetailTab('notes');setNote('');setTask('');setDue('');setTaskAssignee('');setNotice('');const url=new URL(window.location.href);url.searchParams.set('workspace',workspaceId);url.searchParams.set('recordType',type);url.searchParams.set('recordId',String(id));window.history.replaceState(null,'',url)};
 useEffect(()=>{if(loading||!workspaceReady||!workspaceId||target)return;const url=new URL(window.location.href),type=url.searchParams.get('recordType'),id=url.searchParams.get('recordId');if(!type||!id)return;const controller=new AbortController();void fetch(`/api/records/lifecycle?action=resolve&type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`,{headers:{'x-workspace-id':workspaceId},signal:controller.signal,cache:'no-store'}).then(async r=>{const result=await r.json();if(!r.ok)throw new Error(result.error||'Record link is unavailable.');if(!controller.signal.aborted){setSection(result.type==='company'?'Companies':result.type==='person'?'People':'Deals');setTarget({type:result.type,id:result.id});if(result.redirected){url.searchParams.set('recordId',String(result.id));window.history.replaceState(null,'',url)}}}).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Record link is unavailable.');});return()=>controller.abort();},[loading,workspaceReady,workspaceId,target]);
 const recordName=(type:string,id:number)=>type==='company'?company(id)?.name:type==='person'?person(id)?.name:data.deals.find(x=>x.id===id)?.name;
 const navigate=(next:Section)=>{setSection(next);setTarget(null);setNotice('');const url=new URL(window.location.href);if(next!=='Lists')url.searchParams.delete('list');url.searchParams.delete('recordType');url.searchParams.delete('recordId');window.history.replaceState(null,'',url)};
 if(account===undefined)return <main className="authscreen">Loading sign-in…</main>;
 if(!account)return <AuthScreen onSignedIn={async()=>{sessionChannel.current?.postMessage('signed-in');await refreshAccount()}} invited={!!inviteToken}/>;
 if(inviteToken)return <InviteAcceptance token={inviteToken} email={account.user.email} onJoined={async id=>{const url=new URL(window.location.href);url.searchParams.delete('invite');url.searchParams.set('workspace',id);window.history.replaceState(null,'',url);setWorkspaceId(id);setInviteToken('');await refreshAccount()}} onSignOut={async()=>{await authAction('logout',{})}}/>;
 if(!account.workspaces.length)return <WorkspaceSetup onCreated={refreshAccount}/>;

 return <WorkspaceShell section={section} workspace={activeWorkspace?.name||'Workspace'} email={account.user.email} role={activeWorkspace?.role||'Viewer'} unreadCount={workspaceReady?unreadCount:0} navigate={navigate} onSettings={()=>setSettingsOpen(true)} onNewList={()=>{navigate('Lists');setListCreateRequest(v=>v+1)}} searchRecords={workspaceReady?[...data.companies.map(r=>({id:r.id,type:'company' as const,name:r.name,detail:r.domain||r.description||''})),...data.people.map(r=>({id:r.id,type:'person' as const,name:r.name,detail:r.email||company(r.companyId)?.name||''})),...data.deals.map(r=>({id:r.id,type:'deal' as const,name:r.name,detail:company(r.companyId)?.name||''}))]:[]} onOpen={(type,id)=>{navigate(type==='company'?'Companies':type==='person'?'People':'Deals');open(type,id)}}>
 {activeWorkspace?.role==='Viewer'&&<div className="warning">Viewer access · You can read records but cannot change them.</div>}
 {error&&<div className="alert" role="alert">{error} <AppButton onClick={()=>void load()}>Retry loading</AppButton></div>}{notice&&<div className="success" role="status">{notice}</div>}
 {loading||!workspaceReady?<div className="panel loading" role="status">Loading workspace…</div>:<>
 {section==='Deals'&&<div className="toolbar">
   {canWrite&&<AppButton onClick={()=>setIntakeOpen(true)}>Lead intake</AppButton>}
   <DealCsvExport workspaceId={workspaceId}/>
 </div>}
 {section==='Email capture'?<MailSection key={workspaceId} workspaceId={workspaceId} openRecord={open}/>:section==='Follow-ups'?<FollowupsSection key={workspaceId} workspaceId={workspaceId} pipelines={pipelines} openRecord={open}/>:section==='Trash'?<TrashSection key={workspaceId} workspaceId={workspaceId} onChanged={load}/>:section==='Fields'?<CustomFieldsSection key={workspaceId} workspaceId={workspaceId} pipelines={pipelines} role={activeWorkspace?.role||'Viewer'} data={fieldData} onSaved={load}/>:section==='Lists'?<ListsSection key={workspaceId} createRequest={listCreateRequest} onCreateHandled={()=>setListCreateRequest(0)} workspaceId={workspaceId} records={{companies:data.companies,deals:data.deals}} readOnlyDealIds={data.readOnlyDealIds} canCreate={!!canWrite}/>:section==='Reports'?<ReportsSection key={workspaceId} workspaceId={workspaceId} openRecord={open}/>:section==='Tasks'||section==='Notifications'?<ProductivitySection key={`${workspaceId}-${section}`} mode={section} workspaceId={workspaceId} userId={account.user.id} tasks={data.tasks} readOnlyDealIds={data.readOnlyDealIds} canWrite={!!canWrite} recordName={recordName} openRecord={(type,id)=>{setSection(type==='company'?'Companies':type==='person'?'People':'Deals');open(type,id)}} onSaved={load}/>:section==='Notes'?<section><div className="heading"><h1>Notes</h1><span className="muted">{data.notes.length} notes</span>{canWrite&&<AppButton onClick={()=>setCsvOpen(true)}>Import notes CSV</AppButton>}</div><p className="subtitle">Context and updates from your records. Open a record to add or edit notes.</p><div className="notes-index">{data.notes.map(n=><AppButton className="note-preview" key={n.id} onClick={()=>open(n.targetType as Target['type'],n.targetId)}><span className="muted">{recordName(n.targetType,n.targetId)} · {new Date(n.createdAt).toLocaleDateString()}</span><p>{n.body}</p><span className="textlink">Open record →</span></AppButton>)}{!data.notes.length&&<p className="empty">No notes yet. Add context from any record.</p>}</div></section>:section==='Home'?<HomeView email={account.user.email} tasks={data.tasks} userId={account.user.id} recordName={recordName} openRecord={open} navigate={navigate} canWrite={!!canWrite} create={type=>{setSection(type==='company'?'Companies':type==='person'?'People':'Deals');setCreateType(type)}}/>:
 <RecordCollection key={`${workspaceId}-${section}`} section={section as 'Companies'|'People'|'Deals'} companies={data.companies} people={data.people} deals={data.deals} readOnlyDealIds={data.readOnlyDealIds} pipelines={pipelines} onManagePipelines={activeWorkspace?.role==='Admin'?()=>setPipelineSettings(true):undefined} canWrite={!!canWrite} saving={saving} stageDrafts={stageDrafts} moveDeal={moveDeal} open={open} onCreate={pipeline=>{if(section==='Deals'&&pipeline)setForm({...initial,pipelineId:pipeline.id,stage:pipeline.stages[0].id});setCreateType(section==='Companies'?'company':section==='People'?'person':'deal')}} onCsv={()=>setCsvOpen(true)} workspaceId={workspaceId} onBatchSaved={load}/>
 }
 </>}
 <RecordEditorFields.Provider value={fieldData}>
 {workspaceReady&&activeWorkspace?.role==='Admin'&&<PipelineSettings key={workspaceId} open={pipelineSettings} workspaceId={workspaceId} pipelines={pipelines} onClose={()=>setPipelineSettings(false)} onSaved={load}/>}
 {(() => {
   const canWrite = canWriteTarget;
   return (
 <Dialog open={!!target&&!!details&&workspaceReady} onClose={closeRecord} title="Record details" wide><div className="record-detail-body">{error&&<p role="alert" className="alert">{error}</p>}{notice&&<p role="status" className="success">{notice}</p>}{target&&details&&<><div className="heading"><div><p className="eyebrow">{target.type} / {target.id}</p><h1><Avatar name={details.name}/>{details.name}</h1></div></div><div className="detailgrid"><section className="panel"><h2>Attributes</h2>{target.type==='company'&&<><div className="detailrow"><span>Domain</span><strong>{(details as Company).domain||'—'}</strong></div><p>{(details as Company).description||'No description yet.'}</p><h3>People</h3>{data.people.filter(p=>p.companyId===target.id).map(p=><AppButton className="textlink" key={p.id} onClick={()=>open('person',p.id)}>{p.name}</AppButton>)}<h3>Deals</h3>{data.deals.filter(d=>d.companyId===target.id).map(d=><AppButton className="textlink" key={d.id} onClick={()=>open('deal',d.id)}>{d.name}</AppButton>)}</>}
 {target.type==='person'&&<><p>{(details as Person).email||'No email saved'}</p><p>Company <AppButton className="textlink" onClick={()=>open('company',(details as Person).companyId)}>{company((details as Person).companyId)?.name}</AppButton></p></>}
 {target.type==='deal'&&<><div className="detailrow"><span>Pipeline</span><strong>{pipelineFor((details as Deal).pipelineId).name}</strong></div><div className="detailrow"><span>Company</span><AppButton className="textlink" onClick={()=>open('company',(details as Deal).companyId)}>{company((details as Deal).companyId)?.name}</AppButton></div><div className="detailrow"><span>Person</span><AppButton className="textlink" onClick={()=>open('person',(details as Deal).personId)}>{person((details as Deal).personId)?.name}</AppButton></div><div className="detailrow"><span>Owner label</span><strong>{(details as Deal).owner}</strong></div><div className="detailrow"><span>Value · {(details as Deal).currency}</span><strong>{money((details as Deal).valueCents,(details as Deal).currency)}</strong></div><label className="field">Pipeline stage<select disabled={saving||!canWrite} value={stageDrafts[target.id]??(details as Deal).stage} onChange={e=>void moveDeal(target.id,e.target.value)} >{pipelineFor((details as Deal).pipelineId).stages.map(stage=><option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label>{stageDrafts[target.id]&&<AppButton className="textlink" disabled={saving} onClick={()=>void moveDeal(target.id,stageDrafts[target.id])}>Retry selected stage</AppButton>}{(details as Deal).lostReason&&<p>Lost reason: {(details as Deal).lostReason}</p>}{(details as Deal).wonClosedAt&&<p>Won on {new Date((details as Deal).wonClosedAt!).toLocaleString()}</p>}</>}
 {target.type==='deal'&&activeWorkspace?.role==='Admin'&&<DealTeamScope key={`${workspaceId}-${target.id}-${details.version}`} workspaceId={workspaceId} deal={details as Deal} onSaved={load}/>}
 {target.type==='deal'&&canWrite&&<IntakeHandoff key={`intake-${workspaceId}-${target.id}`} workspaceId={workspaceId} dealId={target.id} userId={account.user.id} admin={activeWorkspace?.role==='Admin'} members={members} tasks={data.tasks} onSaved={load}/>}
 <CustomRecordFields key={`fields-${workspaceId}-${target.type}-${target.id}`} type={target.type} id={target.id} version={details.version} workspaceId={workspaceId} data={fieldData} canWrite={!!canWrite} onSaved={load}/>{canWrite&&<RecordEditor key={`editor-${workspaceId}-${target.type}-${target.id}`} type={target.type} record={details} workspaceId={workspaceId} companies={data.companies} people={data.people} pipelines={pipelines} canWrite={!!canWrite} onSaved={load} onRefresh={load}/>}{canWrite&&<RecordLifecycle key={`lifecycle-${workspaceId}-${target.type}-${target.id}`} workspaceId={workspaceId} type={target.type} record={details} records={target.type==='company'?data.companies:target.type==='person'?data.people:data.deals} onChanged={load} onRemoved={()=>{setTarget(null);const url=new URL(window.location.href);url.searchParams.delete('recordType');url.searchParams.delete('recordId');window.history.replaceState(null,'',url)}} onMerged={id=>open(target.type,id)}/>}</section><section className="panel activity"><AttioTabs ariaLabel="Record activity" tabs={[{id:'notes',label:'Notes',icon:'note'},{id:'tasks',label:'Tasks',icon:'task'},{id:'history',label:'Activity',icon:'activity'}]} active={detailTab} onChange={setDetailTab}/><div hidden={detailTab!=='notes'}><h2>Notes</h2>{data.notes.filter(n=>n.targetType===target.type&&n.targetId===target.id).map(n=><div className="activityitem" key={n.id}><p>{n.body}</p><small>{new Date(n.createdAt).toLocaleString()}</small>{canWrite&&<RecordEditor key={`${workspaceId}-note-${n.id}`} type="note" record={n} workspaceId={workspaceId} companies={data.companies} people={data.people} pipelines={pipelines} canWrite={!!canWrite} onSaved={load} onRefresh={load}/>}<RecordHistory type="note" id={n.id} version={n.version} workspaceId={workspaceId}/>{canWrite&&<AppButton aria-label="Delete note" onClick={()=>void mutate('DELETE',{type:'note',id:n.id,version:n.version},'Note removed.')}>Remove</AppButton>}</div>)}{!data.notes.some(n=>n.targetType===target.type&&n.targetId===target.id)&&<p className="muted">No notes yet.</p>}{canWrite&&<form onSubmit={async e=>{e.preventDefault();if(await mutate('POST',{type:'note',targetType:target.type,targetId:target.id,body:note},'Note saved.'))setNote('')}}><label className="field">Add a note<AppTextarea required maxLength={2000} value={note} onChange={e=>setNote(e.target.value)} placeholder="Add context for the team"/></label><AppButton className="primary" disabled={saving||!canWrite}>{saving?'Saving…':'Save note'}</AppButton></form>}</div><div hidden={detailTab!=='tasks'}><h2>Tasks</h2>{data.tasks.filter(t=>t.targetType===target.type&&t.targetId===target.id).map(t=><TaskItem key={`${workspaceId}-${t.id}`} task={t} members={members} workspaceId={workspaceId} canWrite={!!canWrite} recordName={recordName} openRecord={open} onSaved={load}/>)}{!data.tasks.some(t=>t.targetType===target.type&&t.targetId===target.id)&&<p className="muted">No tasks yet.</p>}{canWrite&&<form onSubmit={async e=>{e.preventDefault();if(await mutate('POST',{type:'task',targetType:target.type,targetId:target.id,title:task,dueDate:due,assigneeId:taskAssignee},'Task saved.')){setTask('');setDue('');setTaskAssignee('')}}}><label className="field">Task title<AppInput required maxLength={160} value={task} onChange={e=>setTask(e.target.value)}/></label><label className="field">Due date · optional<AppInput type="date" value={due} onChange={e=>setDue(e.target.value)}/></label><label className="field">Assigned to<select value={taskAssignee} onChange={e=>setTaskAssignee(e.target.value)}><option value="">Unassigned</option>{members.map(member=><option key={member.id} value={member.id}>{member.email}</option>)}</select></label><AppButton className="primary" disabled={saving||!canWrite}>{saving?'Saving…':'Add task'}</AppButton></form>}</div>{target.type!=='deal'&&<RecordMail key={`mail-${workspaceId}-${target.type}-${target.id}`} workspaceId={workspaceId} type={target.type} id={target.id} openRecord={open}/>}<div hidden={detailTab!=='history'}>{target.type==='deal'&&<DealHistory workspaceId={workspaceId} dealId={target.id} stage={(details as Deal).stage}/>}<RecordHistory type={target.type} id={target.id} version={details.version} workspaceId={workspaceId}/><LifecycleHistory workspaceId={workspaceId} type={target.type} id={target.id} version={details.version}/></div></section></div></>}</div></Dialog>
   );
 })()}
 <Dialog open={workspaceReady&&canWrite&&lostDealId!==null} onClose={()=>{if(lostDealId!==null)clearStageDraft(lostDealId);setLostDealId(null)}} title="Mark deal as lost"><form className="create" onSubmit={async e=>{e.preventDefault();const deal=data.deals.find(d=>d.id===lostDealId);if(!deal)return;await saveStage(deal,stageDrafts[deal.id],lostReasonDraft)}}><p className="muted">A Lost deal requires a reason. This is saved with its stage history.</p><label className="field">Lost reason<AppInput required maxLength={500} value={lostReasonDraft} onChange={e=>setLostReasonDraft(e.target.value)}/></label>{error&&<p role="alert" className="alert">{error}</p>}<AppButton className="primary" disabled={saving}>{saving?'Saving…':'Mark as lost'}</AppButton></form></Dialog>
 {workspaceReady && canWrite && stageCorrection && correctionDeal && !data.readOnlyDealIds?.includes(correctionDeal.id) && <RecordEditor
   key={`${workspaceId}-stage-${correctionDeal.id}`} type="deal" record={correctionDeal}
   workspaceId={workspaceId} companies={data.companies} people={data.people} pipelines={pipelines} canWrite={!!canWrite}
   stageMove={stageCorrection} onClose={closeStageCorrection} onRefresh={load}
   onSaved={async () => { await load(); closeStageCorrection(); setNotice('Stage updated.'); }} />}
 </RecordEditorFields.Provider>
 <Dialog open={workspaceReady&&canWrite&&intakeOpen} onClose={()=>setIntakeOpen(false)} title="Lead intake">
 {intakeOpen&&canWrite&&workspaceReady&&<LeadIntake key={`${account.user.id}-${workspaceId}`} workspaceId={workspaceId} userId={account.user.id} companies={data.companies} people={data.people} members={members} fields={fieldData.fields} onSaved={async id=>{await load();if(currentWorkspaceId.current===workspaceId&&currentAccountId.current===accountId){setIntakeOpen(false);setSection('Deals');open('deal',id)}}}/>}
 </Dialog>
 <Dialog open={workspaceReady&&canWrite&&!!createType} onClose={()=>setCreateType(null)} title={`New ${createType||'record'}`}>
 {error&&<p className="alert" role="alert">{error}</p>}
 {createType==='company'&&<form className="create" onSubmit={e=>void create(e,'company')}><h2>Add company</h2><div className="formgrid"><label className="field">Company name<AppInput required maxLength={120} value={form.name} onChange={e=>fields('name',e.target.value)}/></label><label className="field">Domain · optional for manual entry<AppInput maxLength={253} placeholder="example.com" value={form.domain} onChange={e=>fields('domain',e.target.value)}/></label><label className="field">Description · optional<AppInput maxLength={500} value={form.description} onChange={e=>fields('description',e.target.value)}/></label></div><CreationFields type="company" fields={fieldData.fields} values={customDraft} change={(id,value)=>setCustomDraft(old=>({...old,[id]:value}))}/><AppButton className="primary" disabled={saving||!canWrite}>{saving?'Saving…':'Create company'}</AppButton></form>}
 {createType==='person'&&<form className="create" onSubmit={e=>void create(e,'person')}><h2>Add person</h2><div className="formgrid"><label className="field">Person name<AppInput required maxLength={120} value={form.name} onChange={e=>fields('name',e.target.value)}/></label><label className="field">Company<select required value={form.companyId} onChange={e=>fields('companyId',e.target.value)}><option value="">Choose company</option>{data.companies.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label><label className="field">Email · optional<AppInput type="email" maxLength={254} value={form.email} onChange={e=>fields('email',e.target.value)}/></label></div><CreationFields type="person" fields={fieldData.fields} values={customDraft} change={(id,value)=>setCustomDraft(old=>({...old,[id]:value}))}/><AppButton className="primary" disabled={saving||!canWrite||!data.companies.length}>{saving?'Saving…':'Create person'}</AppButton></form>}
 {createType==='deal'&&<form className="create" onSubmit={e=>void create(e,'deal')}><h2>Add deal</h2><div className="formgrid"><label className="field">Deal name<AppInput required maxLength={120} value={form.name} onChange={e=>fields('name',e.target.value)}/></label><label className="field">Company<select required value={form.companyId} onChange={e=>fields('companyId',e.target.value)}><option value="">Choose company</option>{data.companies.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label className="field">Person at company<select required value={form.personId} onChange={e=>fields('personId',e.target.value)}><option value="">Choose person</option>{data.people.filter(p=>String(p.companyId)===form.companyId).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label className="field">Pipeline<select value={form.pipelineId} onChange={e=>{const pipeline=pipelineFor(e.target.value);setForm({...form,pipelineId:pipeline.id,stage:pipeline.stages[0].id})}}>{pipelines.map(pipeline=><option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}</select></label><label className="field">Stage<select value={form.stage} onChange={e=>fields('stage',e.target.value)}>{pipelineFor(form.pipelineId).stages.map(stage=><option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label><label className="field">Currency<select value={form.currency} onChange={e=>fields('currency',e.target.value)}>{CURRENCIES.map(c=><option key={c}>{c}</option>)}</select></label>{stageOutcome(form.stage)==='lost'&&<label className="field">Lost reason<AppInput required maxLength={500} value={form.lostReason} onChange={e=>fields('lostReason',e.target.value)}/></label>}<label className="field">Owner label<AppInput required maxLength={80} value={form.owner} onChange={e=>fields('owner',e.target.value)} placeholder="e.g. Sam"/></label><label className="field">Value in currency units<AppInput required type="number" min="0" max="21474836.47" step="0.01" value={form.value} onChange={e=>fields('value',e.target.value)}/></label></div><CreationFields type="deal" fields={fieldData.fields} values={customDraft} change={(id,value)=>setCustomDraft(old=>({...old,[id]:value}))}/><AppButton className="primary" disabled={saving||!canWrite||!data.people.length}>{saving?'Saving…':'Create deal'}</AppButton></form>}
 </Dialog>
 <Dialog open={workspaceReady&&csvOpen} onClose={()=>setCsvOpen(false)} title="Import / export CSV" wide><CsvSection key={`${workspaceId}-${section}`} type={section==='Notes'?'notes':section==='People'?'people':'companies'} workspaceId={workspaceId} canWrite={!!canWrite} onImported={load}/></Dialog>
 <Dialog open={settingsOpen} onClose={()=>setSettingsOpen(false)} title="Workspace settings">
 {error&&<p className="alert" role="alert">{error}</p>}{notice&&<p className="success" role="status">{notice}</p>}
 <p className="muted">{account.user.email} · {activeWorkspace?.role}</p>
 <label className="field">Workspace<select value={workspaceId} onChange={e=>{setWorkspaceId(e.target.value);setTarget(null);setNotice('');setError('');setCreateType(null);setCsvOpen(false);const url=new URL(window.location.href);url.searchParams.set('workspace',e.target.value);url.searchParams.delete('list');url.searchParams.delete('recordType');url.searchParams.delete('recordId');window.history.replaceState(null,'',url)}}>{account.workspaces.map(w=><option key={w.id} value={w.id}>{w.name} · {w.role}</option>)}</select></label>
 <form className="settings-form" onSubmit={async e=>{e.preventDefault();if(await authAction('createWorkspace',{name:workspaceName,examples:workspaceExamples})){setNotice('Workspace created.');setTarget(null)}}}><h3>New workspace</h3><label className="field">Workspace name<AppInput required maxLength={120} value={workspaceName} onChange={e=>setWorkspaceName(e.target.value)}/></label><label className="entry-check"><input type="checkbox" checked={workspaceExamples} onChange={e=>setWorkspaceExamples(e.target.checked)}/> Include fictional examples in new workspace</label><AppButton className="primary">Create workspace</AppButton></form>
 {activeWorkspace?.role==='Admin'&&<form className="settings-form" onSubmit={async e=>{e.preventDefault();if(await authAction('setMember',{email:memberEmail,role:memberRole})){setNotice('Membership saved.');await load()}}}><h3>Change a member’s role</h3><p className="muted">This changes access for an existing workspace member. Keep at least one admin.</p><label className="field">Email<AppInput type="email" value={memberEmail} onChange={e=>setMemberEmail(e.target.value)} required/></label><label className="field">Role<select value={memberRole} onChange={e=>setMemberRole(e.target.value)}><option>Admin</option><option>Member</option><option>Viewer</option></select></label><AppButton className="primary">Save membership</AppButton></form>}
 {settingsOpen&&workspaceReady&&activeWorkspace?.role==='Admin'&&<SalesTeamSettings key={`teams-${account.user.id}-${workspaceId}`} workspaceId={workspaceId} members={members} onSaved={load}/>}
 {settingsOpen&&workspaceReady&&activeWorkspace?.role==='Admin'&&<IntakeTerritorySettings key={`${account.user.id}-${workspaceId}`} workspaceId={workspaceId} members={members}/>}
 {workspaceReady&&activeWorkspace?.role==='Admin'&&<InvitationsSection key={workspaceId} workspaceId={workspaceId} onChanged={load}/>}
 {workspaceReady&&<div className="member-list">{members.map(member=><div className="detailrow" key={member.id}><span>{member.email}</span><span>{member.role}</span></div>)}</div>}
 <AttioButton onClick={async()=>{if(await authAction('logout',{}))setSettingsOpen(false)}}>Sign out</AttioButton>
 </Dialog>
 </WorkspaceShell>
}
