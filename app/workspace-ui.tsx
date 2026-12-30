'use client';
import { AppButton, AppInput } from "./controls";
import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { AttioButton, AttioNavItem, AttioSidebar, AttioHeader, AttioSearch } from '../src/neander-design-pack/attio/2.0.0/AttioBlocks';
import { AttioCollectionToolbar, AttioDataTable, AttioFilterToolbar, type AttioColumn } from '../src/neander-design-pack/attio/2.0.0/AttioCrmBlocks';
import { Icon, type IconName } from '../src/neander-design-pack/attio/2.0.0/AttioIcon';
import { DEFAULT_PIPELINE, DEFAULT_PIPELINE_ID, stageName, stageOutcome, type Pipeline } from '../shared/pipelines';
import { MAX_STAGE_BATCH, type BatchStage, type StageBatchReceipt, type StageBatchRecord, type StageBatchResult } from '../shared/stage-batch';
import { selectRecords, type ViewRecord } from '../shared/record-views';
import type { Task } from './productivity-section';

type RecordType='company'|'person'|'deal';
type Section='Home'|'Notes'|'People'|'Companies'|'Deals'|'Tasks'|'Notifications'|'Lists'|'Reports'|'Fields'|'Trash'|'Follow-ups'|'Email capture';
type SearchRecord={id:number;type:RecordType;name:string;detail:string};
const navIcons:Record<Section,IconName>={Home:'grid',Notes:'note',People:'people',Companies:'company',Deals:'folder',Tasks:'task',Notifications:'mail',Lists:'folder',Reports:'chart',Fields:'settings',Trash:'undo','Follow-ups':'task','Email capture':'mail'};
function HomeIcon(){return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 15h8"/></svg>}
export function Avatar({name}:{name:string}){return <span className="record-avatar" aria-hidden="true">{name.trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()||'?'}</span>}
/** Native modal semantics with an event boundary for editors nested in record details.
 * Uses the installed pack's modal styles and controls without changing pack-owned code.
 */
export function Dialog({open,onClose,title,children,wide=false}:{open:boolean;onClose:()=>void;title:string;children:ReactNode;wide?:boolean}){
 const dialog=useRef<HTMLDialogElement>(null),returnFocus=useRef<HTMLElement|null>(null),titleId=useId();
 useEffect(()=>{
  const node=dialog.current;if(!node)return;
  if(open&&!node.open){returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;node.showModal()}
  if(!open&&node.open){node.close();if(returnFocus.current?.isConnected)returnFocus.current.focus();returnFocus.current=null}
 },[open]);
 return <dialog ref={dialog} className={`at-block-modal at-block-modal--${wide?'wide':'default'}`} aria-labelledby={titleId} aria-modal="true" onKeyDown={event=>{
  const node=event.currentTarget;
  if(event.target instanceof Element&&event.target.closest('dialog')!==node)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();return}
  if(event.key!=='Tab'||event.defaultPrevented)return;
  const controls=Array.from(node.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]')).filter(control=>control.tabIndex>=0&&!control.matches(':disabled')&&control.getClientRects().length>0&&getComputedStyle(control).visibility!=='hidden'&&control.closest('dialog')===node);
  const first=controls[0],last=controls.at(-1);
  const destination=event.shiftKey&&document.activeElement===first?last:!event.shiftKey&&document.activeElement===last?first:null;
  if(destination){event.preventDefault();event.stopPropagation();destination.focus()}
 }} onCancel={event=>{event.preventDefault();event.stopPropagation();if(event.target===event.currentTarget)onClose()}} onPointerDown={event=>{if(event.target!==event.currentTarget)return;const bounds=event.currentTarget.getBoundingClientRect();if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)onClose()}}><div className="at-block-modal__head"><h2 id={titleId}>{title}</h2><AttioButton variant="ghost" leadingIcon="close" aria-label="Close dialog" onClick={onClose}/></div><div className="at-block-modal__body">{children}</div></dialog>;
}

export function WorkspaceShell({section,workspace,email,role,unreadCount,navigate,onSettings,onNewList,searchRecords,onOpen,children}:{section:Section;workspace:string;email:string;role:string;unreadCount:number;navigate:(section:Section)=>void;onSettings:()=>void;onNewList:()=>void;searchRecords:SearchRecord[];onOpen:(type:RecordType,id:number)=>void;children:ReactNode}){
 const [searchOpen,setSearchOpen]=useState(false),[query,setQuery]=useState(''),[mobileOpen,setMobileOpen]=useState(false),[helpOpen,setHelpOpen]=useState(false);
 useEffect(()=>{const key=(event:KeyboardEvent)=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();setSearchOpen(open=>!open)}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[]);
 const results=useMemo(()=>{const q=query.trim().toLowerCase();return q?searchRecords.filter(r=>`${r.name} ${r.detail}`.toLowerCase().includes(q)):searchRecords},[searchRecords,query]);
 const go=(next:Section)=>{navigate(next);setMobileOpen(false)};
 const sidebar=<AttioSidebar header={<AppButton className="workspace-switcher" onClick={()=>{setMobileOpen(false);onSettings()}} aria-label={`${workspace}, workspace settings`}><span className="brandmark" aria-hidden="true">{workspace[0]?.toUpperCase()||'F'}</span><strong>{workspace}</strong><Icon name="chevron" size={13}/><span className="sidebar-collapse"><Icon name="panel"/></span></AppButton>} search={<div className="sidebar-search"><AppButton onClick={()=>{setMobileOpen(false);setSearchOpen(true)}}><Icon name="search"/><span>Search</span><kbd>⌘ K</kbd></AppButton><AppButton aria-label={`Notifications, ${unreadCount} unread`} onClick={()=>go('Notifications')}><Icon name="mail"/>{unreadCount>0&&<i/>}</AppButton></div>} footer={<div className="sidebarfoot"><AppButton onClick={()=>{setMobileOpen(false);onSettings()}}><Icon name="people"/><span>Members & settings</span></AppButton><AppButton onClick={()=>{setMobileOpen(false);onSettings()}}><Avatar name={email}/><span><strong>Neander CRM</strong><small>{email}</small></span><Icon name="chevron" size={12}/></AppButton></div>}>
 <nav aria-label="Workspace" className="workspace-navigation"><AppButton className={`home-nav ${section==='Home'?'is-active':''}`} aria-current={section==='Home'?'page':undefined} onClick={()=>go('Home')}><HomeIcon/>Home</AppButton>{(['Tasks','Follow-ups','Email capture','Notes','Reports'] as Section[]).map(n=><AttioNavItem key={n} icon={navIcons[n]} active={section===n} onClick={()=>go(n)}>{n}</AttioNavItem>)}<AttioNavItem icon="mail" active={section==='Notifications'} badge={unreadCount||undefined} onClick={()=>go('Notifications')}>Notifications</AttioNavItem>
 <div className="nav-group-label"><Icon name="chevron" size={12}/>Records</div>{(['Companies','People','Deals'] as Section[]).map(n=><AttioNavItem key={n} icon={navIcons[n]} iconTone={n==='Deals'?'orange':'blue'} active={section===n} onClick={()=>go(n)}>{n}</AttioNavItem>)}
 <div className="nav-group-label"><Icon name="chevron" size={12}/>Lists</div><AttioNavItem icon="folder" active={section==='Lists'} onClick={()=>go('Lists')}>All lists</AttioNavItem>{role!=='Viewer'&&<AppButton className="new-list" onClick={()=>{setMobileOpen(false);onNewList()}}><Icon name="plus" size={14}/>New list</AppButton>}
 <div className="nav-group-label">Workspace</div><AttioNavItem icon="settings" active={section==='Fields'} onClick={()=>go('Fields')}>Fields</AttioNavItem>{role!=='Viewer'&&<AttioNavItem icon="undo" active={section==='Trash'} onClick={()=>go('Trash')}>Trash</AttioNavItem>}
 </nav></AttioSidebar>;
 return <div className="at-pack at-light folio-workspace"><div className="shell"><div className="desktop-sidebar">{sidebar}</div><main className="main"><AttioHeader actions={<AttioButton variant="ghost" leadingIcon="help" onClick={()=>setHelpOpen(true)}>Help</AttioButton>}><AppButton className="mobile-nav-toggle" aria-label="Open navigation" onClick={()=>setMobileOpen(true)}><Icon name="panel"/></AppButton>{section==='Home'?<HomeIcon/>:<Icon name={navIcons[section]}/>}<span>{section}</span></AttioHeader><div className={`content ${section==='Home'?'home-content':''}`}>{children}</div></main></div>
 <Dialog open={mobileOpen} onClose={()=>setMobileOpen(false)} title="Navigation"><div className="mobile-navigation">{sidebar}</div></Dialog>
 <Dialog open={searchOpen} onClose={()=>setSearchOpen(false)} title="Search workspace"><AttioSearch aria-label="Search loaded records" placeholder="Search companies, people, deals…" value={query} onChange={e=>setQuery(e.target.value)}/><p className="muted">Searches currently loaded, authorized records in this workspace (up to 500 per record type).</p><div className="command-results">{results.slice(0,60).map(record=><AppButton key={`${record.type}-${record.id}`} onClick={()=>{setSearchOpen(false);onOpen(record.type,record.id)}}><Avatar name={record.name}/><span><strong>{record.name}</strong><small>{record.type} · {record.detail||'Open record'}</small></span><Icon name="arrow" size={14}/></AppButton>)}{!results.length&&<p className="empty">No matching records.</p>}{results.length>60&&<p className="muted">Showing 60 matches. Type more to narrow your search.</p>}</div></Dialog>
 <Dialog open={helpOpen} onClose={()=>setHelpOpen(false)} title="Neander CRM workspace help"><p>Manage relationships in Records, track processes in Lists, and follow up with Tasks.</p><p>Use <kbd>⌘ / Ctrl K</kbd> to search loaded records. Open a record to edit attributes, add notes and tasks, review history, merge, or move it to Trash.</p><p className="muted">{role} access · Workspace settings are available from the workspace name or the sidebar footer. Follow-ups creates tasks on stage changes. Email capture privately imports an opted-in Gmail label when configured; use Sync now to refresh it. AI and calendar integrations are unavailable.</p></Dialog>
 </div>;
}

type Company={id:number;name:string;description:string|null;domain:string|null};
type Person={id:number;name:string;email:string|null;companyId:number};
type Deal={id:number;version:number;name:string;companyId:number;personId:number;pipelineId:string;stage:string;owner:string;valueCents:number;currency:string};
function revealFocusedDeal({ currentTarget: board, target }: FocusEvent<HTMLDivElement>) {
  const card = target.closest('.dealcard') ?? target;
  const viewport = board.getBoundingClientRect();
  const bounds = card.getBoundingClientRect();
  const margin = 6;
  const left = bounds.left - (viewport.left + margin);
  const right = bounds.right - (viewport.left + board.clientWidth - margin);
  if (left < 0) board.scrollBy({ left });
  else if (right > 0) board.scrollBy({ left: right });
}
const formatMoney=(value:number,currency:string)=>new Intl.NumberFormat('en-US',{style:'currency',currency}).format(value/100);
const dealLabel = (name: string, id: number | string) => `${name} (deal #${id})`;
const batchPath = '/api/crm?view=stage-batch';
type Preview = { stage: BatchStage; results: StageBatchResult[] };
type Confirmation = { mode: 'confirm'; batchId: string; stage: BatchStage; records: (StageBatchRecord & { approved: boolean })[] };

function StageBatchDialog({ workspaceId, selection, pipelines, pipeline, latest, onClose, onSaved }: {
  workspaceId: string;
  selection: Deal[];
  pipelines: Pipeline[];
  pipeline: Pipeline;
  latest: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [stage, setStage] = useState<BatchStage | ''>('');
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<Preview>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [receipt, setReceipt] = useState<StageBatchReceipt | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  useEffect(() => {
    if (!latest) return;
    const controller = new AbortController();
    void fetch(batchPath, { headers: { 'x-workspace-id': workspaceId }, cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load batch results.');
        if (!controller.signal.aborted) setReceipt(data.receipt);
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load batch results.');
      });
    return () => controller.abort();
  }, [latest, workspaceId]);

  async function send(body: { mode: 'preview'; stage: BatchStage; records: StageBatchRecord[] }, result: (data: Preview) => void): Promise<void>;
  async function send(body: Confirmation, result: (data: StageBatchReceipt) => void): Promise<void>;
  async function send(body: { mode: 'preview'; stage: BatchStage; records: StageBatchRecord[] } | Confirmation, result: (data: StageBatchReceipt) => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(batchPath, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-workspace-id': workspaceId },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not complete the stage batch.');
      result(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not complete the stage batch.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function requestPreview() {
    if (!stage) return;
    const records = selection.map(({ id, version }) => ({ id, version, lostReason: stageOutcome(stage) === 'lost' ? reasons[id] ?? '' : undefined }));
    void send({ mode: 'preview', stage, records }, data => {
      const ready = new Set(data.results.filter(row => row.status === 'ready').map(row => row.id));
      setPreview(data);
      setConfirmation({
        mode: 'confirm', batchId: crypto.randomUUID(), stage,
        records: records.map(record => ({ ...record, approved: ready.has(record.id) })),
      });
    });
  }

  const [confirmAttempted, setConfirmAttempted] = useState(false);
  const result = receipt || preview;
  const ready = preview?.results.filter(row => row.status === 'ready').length ?? 0;
  const close = () => { if (!inFlight.current) onClose(); };
  return <Dialog open onClose={close} title={latest || receipt ? 'Stage batch results' : 'Move selected deals'} wide>
    {error && <p role="alert" className="alert">{error}</p>}
    {latest && receipt === undefined && !error && <p role="status">Loading batch results…</p>}
    {latest && receipt === null && <p>No stage batch has been confirmed.</p>}
    {!latest && !receipt && <>
      <label className="field">Destination stage
        <select value={stage} disabled={busy || confirmAttempted} onChange={event => { setStage(event.target.value as BatchStage | ''); setPreview(undefined); }}>
          <option value="">Choose a stage</option>
          {pipeline.stages.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>
      <ul>{selection.map(deal => <li key={deal.id}>
        {dealLabel(deal.name, deal.id)} · {stageName(pipelines, deal.stage)}
        {stageOutcome(stage) === 'lost' && stageOutcome(deal.stage) !== 'lost' && <label className="field">
          Lost reason for {dealLabel(deal.name, deal.id)}
          <AppInput maxLength={500} disabled={busy || confirmAttempted} value={reasons[deal.id] ?? ''} onChange={event => {
            setReasons({ ...reasons, [deal.id]: event.target.value });
            setPreview(undefined);
          }}/>
        </label>}
      </li>)}</ul>
      <AttioButton onClick={requestPreview} disabled={busy || !stage || confirmAttempted}>Preview move</AttioButton>
    </>}
    {result && <section aria-label={receipt ? 'Saved outcomes' : 'Preview outcomes'}>
      <h3>{receipt ? `Saved results · ${stageName(pipelines, receipt.stage)}` : `${ready} of ${result.results.length} ready to move to ${stageName(pipelines, result.stage)}`}</h3>
      <ul>{result.results.map(row => <li key={row.id}>
        <strong>{dealLabel(row.name ?? 'Deal', row.id)}</strong> · {row.message}
      </li>)}</ul>
    </section>}
    {!receipt && preview && confirmation && ready > 0 && <AttioButton variant="primary" disabled={busy} onClick={() => {
      setConfirmAttempted(true);
      void send(confirmation, data => { setReceipt(data); onSaved(); });
    }}>{confirmAttempted ? 'Retry confirmation' : `Confirm move for ${ready} ${ready === 1 ? 'deal' : 'deals'}`}</AttioButton>}
  </Dialog>;
}

export function RecordCollection({section,companies,people,deals,readOnlyDealIds=[],pipelines,onManagePipelines,canWrite,saving,stageDrafts,moveDeal,open,onCreate,onCsv,workspaceId,onBatchSaved}:{section:'Companies'|'People'|'Deals';companies:Company[];people:Person[];deals:Deal[];readOnlyDealIds?:number[];pipelines:Pipeline[];onManagePipelines?:()=>void;canWrite:boolean;saving:boolean;stageDrafts:Record<number,string>;moveDeal:(id:number,stage:string)=>Promise<void>;open:(type:RecordType,id:number)=>void;onCreate:(pipeline?:Pipeline)=>void;onCsv:()=>void;workspaceId:string;onBatchSaved:()=>void}){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[filterOpen,setFilterOpen]=useState(false),[sort,setSort]=useState<{key:keyof ViewRecord;direction:1|-1}>({key:'name',direction:1}),[view,setView]=useState(section==='Deals'?'Board':'Table');
 const [selected,setSelected]=useState<number[]>([]);
 const [batchDialog,setBatchDialog]=useState<'preview'|'latest'>();
 const [batchSelection,setBatchSelection]=useState<Deal[]>([]);
 const [pipelineId,setPipelineId]=useState(DEFAULT_PIPELINE_ID);
 const pipeline = pipelines.find(item=>item.id===pipelineId) ?? DEFAULT_PIPELINE;
 const canBatch=section==='Deals' && canWrite;
 const type=section==='Companies'?'company':section==='People'?'person':'deal';
 const rows=useMemo(()=>{
  const blank={company:'',email:'',domain:'',description:'',stage:'',owner:'',value:0,currency:'USD',people:0,deals:0};
  if(section==='Companies')return companies.map(c=>({...blank,id:String(c.id),name:c.name,domain:c.domain||'',description:c.description||'',people:people.filter(p=>p.companyId===c.id).length,deals:deals.filter(d=>d.companyId===c.id).length}));
  if(section==='People')return people.map(p=>({...blank,id:String(p.id),name:p.name,email:p.email||'',company:companies.find(c=>c.id===p.companyId)?.name||''}));
  return deals.filter(deal=>deal.pipelineId===pipeline.id).map(d=>({...blank,id:String(d.id),name:d.name,company:companies.find(c=>c.id===d.companyId)?.name||'',person:people.find(p=>p.id===d.personId)?.name||'',stage:d.stage,stageLabel:pipeline.stages.find(stage=>stage.id===d.stage)?.name,owner:d.owner,value:d.valueCents,currency:d.currency}));
 },[section,companies,people,deals,pipeline]);
 const visible=useMemo(()=>selectRecords(rows,{query,filter,sort:sort.key,direction:sort.direction}),[rows,query,filter,sort]);
 const visibleIds = new Set(visible.map(row => Number(row.id)));
 const readOnly = new Set(readOnlyDealIds);
 const writableDeal = (id:number) => canWrite && !readOnly.has(id);
 const visibleSelection = selected.filter(id => visibleIds.has(id) && writableDeal(id));
 const nameColumn:AttioColumn<ViewRecord> = {
  key:'name', label:section==='People'?'Name':section==='Companies'?'Company':'Deal',
  icon:section==='People'?'people':section==='Companies'?'company':'folder', sortable:true, width:320,
  render:(_,row)=>{
   const id = Number(row.id);
   const checked = visibleSelection.includes(id);
   const label = canBatch ? dealLabel(row.name,id) : row.name;
   return <span className="flex items-center gap-2">
    {canBatch&&<input type="checkbox" className="shrink-0" aria-label={`Select ${label}`} checked={checked}
      disabled={!writableDeal(id) || (!checked && visibleSelection.length >= MAX_STAGE_BATCH)}
      onChange={event=>setSelected(event.target.checked ? [...visibleSelection,id] : visibleSelection.filter(value=>value!==id))}/>}
    <AppButton className="record-name" onClick={()=>open(type,id)}><Avatar name={row.name}/><strong>{row.name}</strong></AppButton>
    {canBatch&&<small className="muted">#{id}</small>}
   </span>;
  },
 };
 const columns:AttioColumn<ViewRecord>[]=section==='Companies'?[nameColumn,{key:'domain',label:'Domains',icon:'globe',sortable:true,render:(_,r)=>r.domain||<span className="faint">—</span>},{key:'description',label:'Description',icon:'note',sortable:true},{key:'people',label:'People',icon:'people',sortable:true},{key:'deals',label:'Deals',icon:'folder',sortable:true}]:section==='People'?[nameColumn,{key:'email',label:'Email addresses',icon:'mail',sortable:true},{key:'company',label:'Company',icon:'company',sortable:true}]:[nameColumn,{key:'stage',label:'Stage',icon:'activity',sortable:true,render:(_,r)=><div className="table-stage"><select className="stage-select" aria-label={`Stage for ${r.name}`} disabled={saving||!writableDeal(Number(r.id))} value={writableDeal(Number(r.id)) ? stageDrafts[Number(r.id)]??r.stage : r.stage} onChange={e=>void moveDeal(Number(r.id),e.target.value)}>{pipeline.stages.map(stage=><option key={stage.id} value={stage.id}>{stage.name}</option>)}</select>{writableDeal(Number(r.id))&&stageDrafts[Number(r.id)]&&<AppButton className="textlink" disabled={saving} onClick={()=>void moveDeal(Number(r.id),stageDrafts[Number(r.id)])}>Retry stage</AppButton>}</div>},{key:'company',label:'Company',icon:'company',sortable:true},{key:'owner',label:'Owner',icon:'people',sortable:true},{key:'value',label:'Value',sortable:false,render:(_,r)=>formatMoney(r.value,r.currency)}];
 const filterOptions=section==='Deals'?pipeline.stages.map(s=>({value:`stage:${s.id}`,label:s.name})):section==='People'?[{value:'has-email',label:'Email is set'},{value:'no-email',label:'Email is empty'}]:[{value:'has-domain',label:'Domain is set'},{value:'no-domain',label:'Domain is empty'}];
 return <section className="records-collection"><AttioCollectionToolbar view={view} views={section==='Deals'?['Board','Table']:['Table']} onViewChange={next=>{setView(next);setSelected([])}} secondaryAction={section!=='Deals'?<AttioButton className="folio-labelled-action" leadingIcon="download" onClick={onCsv}>Import / export</AttioButton>:undefined} primaryAction={canWrite?<AttioButton className="folio-labelled-action" variant="primary" leadingIcon="plus" onClick={()=>onCreate(section==='Deals'?pipeline:undefined)}>New {type}</AttioButton>:undefined}/>
 {section==='Deals'&&<div className="active-filters pipeline-toolbar">
   <label className="field">Pipeline<select value={pipeline.id} onChange={event=>{setPipelineId(event.target.value);setFilter('all');setSelected([])}}>
     {pipelines.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
   </select></label>
   {onManagePipelines&&<AttioButton onClick={onManagePipelines}>Manage pipelines</AttioButton>}
 </div>}
 <AttioFilterToolbar sortLabel={sort.key==='name'?(sort.direction===1?'Name A–Z':'Name Z–A'):String(sort.key)} sortOptions={['Name A–Z','Name Z–A']} onSortChange={label=>setSort({key:'name',direction:label==='Name A–Z'?1:-1})} onFilter={()=>setFilterOpen(true)} filterActive={filter!=='all'} trailingAction={<AttioSearch aria-label={`Search ${section.toLowerCase()}`} placeholder={`Search ${section.toLowerCase()}…`} value={query} onChange={e=>{setQuery(e.target.value);setSelected([])}}/>}/>
 {filter!=='all'&&<div className="active-filters"><span>{filterOptions.find(o=>o.value===filter)?.label}</span><AttioButton variant="ghost" leadingIcon="close" aria-label="Clear filter" onClick={()=>{setFilter('all');setSelected([])}}/></div>}
 {canBatch&&view==='Table'&&<div className="active-filters">
   <AttioButton disabled={!visibleSelection.length} onClick={()=>{
     const byId = new Map(deals.map(deal=>[deal.id,deal]));
     setBatchSelection(visibleSelection.flatMap(id=>byId.get(id) ?? []));
     setBatchDialog('preview');
   }}>Move selected deals{visibleSelection.length ? ` (${visibleSelection.length})` : ''}</AttioButton>
   <AttioButton onClick={()=>setBatchDialog('latest')}>Last batch results</AttioButton>
   {visibleSelection.length === MAX_STAGE_BATCH && <span>Up to {MAX_STAGE_BATCH} deals per batch</span>}
 </div>}
 {view==='Board'?<div className="board" onFocus={revealFocusedDeal}>{pipeline.stages.filter(s=>filter==='all'||filter===`stage:${s.id}`).map(({id:stage,name,outcome})=><section className="column" key={stage}><header><h2><span className={`stage-dot stage-${outcome === 'open' ? (stage.startsWith('s_') ? 'lead' : stage.toLowerCase()) : outcome}`}/>{name}</h2><span>{visible.filter(d=>d.stage===stage).length}</span></header>{visible.filter(d=>d.stage===stage).map(d=><article className="dealcard" key={d.id}><AppButton className="cardopen" onClick={()=>open('deal',Number(d.id))}><Avatar name={d.name}/><strong>{d.name}</strong></AppButton><p className="muted">{d.company}</p><div className="cardfoot"><strong>{formatMoney(d.value,d.currency)}</strong><small>{d.owner}</small></div><label className="cardstage">Stage<select aria-label={`Stage for ${d.name}`} disabled={saving||!writableDeal(Number(d.id))} value={writableDeal(Number(d.id)) ? stageDrafts[Number(d.id)]??d.stage : d.stage} onChange={e=>void moveDeal(Number(d.id),e.target.value)}>{pipeline.stages.map(stage=><option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label>{writableDeal(Number(d.id))&&stageDrafts[Number(d.id)]&&<AttioButton disabled={saving} onClick={()=>void moveDeal(Number(d.id),stageDrafts[Number(d.id)])}>Retry stage</AttioButton>}</article>)}{!visible.some(d=>d.stage===stage)&&<p className="columnempty">No deals</p>}</section>)}</div>:<AttioDataTable columns={columns} rows={visible} selectable={false} sort={sort} onSortChange={setSort}/>}
 {!visible.length&&view!=='Board'&&<div className="collection-empty"><Icon name={type==='company'?'company':type==='person'?'people':'folder'} size={28}/><h2>{query||filter!=='all'?'No matching records':`Your ${section.toLowerCase()} start here`}</h2><p>{query||filter!=='all'?'Try another search or clear your filter.':`Create a ${type} to start building your workspace.`}</p>{canWrite&&!query&&filter==='all'&&<AttioButton leadingIcon="plus" onClick={()=>onCreate(section==='Deals'?pipeline:undefined)}>New {type}</AttioButton>}</div>}
 <div className="table-footer">{visible.length} {visible.length===1?'record':'records'}<span>Loaded workspace records · up to 500 per type</span></div>
 <Dialog open={filterOpen} onClose={()=>setFilterOpen(false)} title={`Filter ${section.toLowerCase()}`}><label className="field">{section==='Deals'?'Pipeline stage':'Attribute'}<select value={filter} onChange={e=>{setFilter(e.target.value);setSelected([])}}><option value="all">All records</option>{filterOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label><AttioButton variant="primary" onClick={()=>setFilterOpen(false)}>Apply filter</AttioButton></Dialog>
 {canBatch&&batchDialog&&<StageBatchDialog workspaceId={workspaceId} selection={batchSelection} pipelines={pipelines} pipeline={pipeline} latest={batchDialog==='latest'}
   onClose={()=>setBatchDialog(undefined)} onSaved={()=>{setSelected([]);onBatchSaved()}}/>}
 </section>;
}

export function HomeView({email,tasks,userId,recordName,openRecord,navigate,canWrite,create}:{email:string;tasks:Task[];userId:string;recordName:(type:string,id:number)=>string|undefined;openRecord:(type:RecordType,id:number)=>void;navigate:(section:Section)=>void;canWrite:boolean;create:(type:RecordType)=>void}){
 const mine=tasks.filter(t=>!t.done&&t.assigneeId===userId),hour=new Date().getHours();
 const greeting=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
 return <section className="home-view"><h1>{greeting}, {email.split('@')[0]}.</h1><p className="home-subtitle">Your workspace, ready for the next step.</p><div className="home-quick-actions"><AttioButton leadingIcon="search" onClick={()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true}))}>Find a record <kbd>⌘ K</kbd></AttioButton>{canWrite&&<><AttioButton leadingIcon="plus" onClick={()=>create('company')}>New company</AttioButton><AttioButton leadingIcon="plus" onClick={()=>create('person')}>New person</AttioButton><AttioButton leadingIcon="plus" onClick={()=>create('deal')}>New deal</AttioButton></>}</div>
 <div className="home-section"><div className="sectionhead"><h2>My tasks <span className="muted">{mine.length}</span></h2><AttioButton variant="ghost" onClick={()=>navigate('Tasks')}>View all <Icon name="arrow" size={14}/></AttioButton></div>{mine.length?<div>{mine.slice(0,6).map(task=><AppButton className="home-task" key={task.id} onClick={()=>openRecord(task.targetType as RecordType,task.targetId)}><span className="task-circle"/><span><strong>{task.title}</strong><small>{recordName(task.targetType,task.targetId)}</small></span><span className="muted">{task.dueDate||'No due date'}</span></AppButton>)}</div>:<div className="home-empty"><span className="empty-icon"><Icon name="task" size={24}/></span><h3>Stay on top of work</h3><p>Tasks assigned to you will appear here. Add tasks from a record to keep the next step close.</p><AttioButton leadingIcon="task" onClick={()=>navigate('Tasks')}>Open tasks</AttioButton></div>}</div>
 <div className="home-section"><div className="sectionhead"><h2>Your workspace</h2><span className="muted">{new Date().toLocaleDateString('en-US',{weekday:'long',month:'short',day:'numeric'})}</span></div><div className="home-links">{(['Companies','People','Deals'] as Section[]).map(n=><AppButton key={n} onClick={()=>navigate(n)}><span className={`object-icon ${n==='Deals'?'orange':'blue'}`}><Icon name={navIcons[n]}/></span><span><strong>{n}</strong><small>{n==='Deals'?'Move opportunities forward':'Keep your relationships connected'}</small></span><Icon name="arrow" size={14}/></AppButton>)}</div></div>
 </section>;
}
