'use client';
import { AppButton, AppInput } from "./controls";
import { Checkbox } from '@/components/ui/checkbox';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AttioButton, AttioNavItem, AttioSidebar, AttioHeader, AttioSearch } from '../src/neander-design-pack/attio/2.0.0/AttioBlocks';
import { AttioCollectionToolbar, AttioDataTable, AttioFilterToolbar, type AttioColumn } from '../src/neander-design-pack/attio/2.0.0/AttioCrmBlocks';
import { Icon, type IconName } from '../src/neander-design-pack/attio/2.0.0/AttioIcon';
import { STAGES, MAX_BATCH_DEALS, type BatchStageReceipt, type BatchStageResult } from '../shared/crm';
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
 const sidebar=<AttioSidebar header={<AppButton className="workspace-switcher" onClick={()=>{setMobileOpen(false);onSettings()}} aria-label={`${workspace}, workspace settings`}><span className="brandmark" aria-hidden="true">{workspace[0]?.toUpperCase()||'F'}</span><strong>{workspace}</strong><Icon name="chevron" size={13}/><span className="sidebar-collapse"><Icon name="panel"/></span></AppButton>} search={<div className="sidebar-search"><AppButton onClick={()=>{setMobileOpen(false);setSearchOpen(true)}}><Icon name="search"/><span>Search</span><kbd>⌘ K</kbd></AppButton><AppButton aria-label={`Notifications, ${unreadCount} unread`} onClick={()=>go('Notifications')}><Icon name="mail"/>{unreadCount>0&&<i/>}</AppButton></div>} footer={<div className="sidebarfoot"><AppButton onClick={()=>{setMobileOpen(false);onSettings()}}><Icon name="people"/><span>Members & settings</span></AppButton><AppButton onClick={()=>{setMobileOpen(false);onSettings()}}><Avatar name={email}/><span><strong>Folio</strong><small>{email}</small></span><Icon name="chevron" size={12}/></AppButton></div>}>
 <nav aria-label="Workspace" className="workspace-navigation"><AppButton className={`home-nav ${section==='Home'?'is-active':''}`} aria-current={section==='Home'?'page':undefined} onClick={()=>go('Home')}><HomeIcon/>Home</AppButton>{(['Tasks','Follow-ups','Email capture','Notes','Reports'] as Section[]).map(n=><AttioNavItem key={n} icon={navIcons[n]} active={section===n} onClick={()=>go(n)}>{n}</AttioNavItem>)}<AttioNavItem icon="mail" active={section==='Notifications'} badge={unreadCount||undefined} onClick={()=>go('Notifications')}>Notifications</AttioNavItem>
 <div className="nav-group-label"><Icon name="chevron" size={12}/>Records</div>{(['Companies','People','Deals'] as Section[]).map(n=><AttioNavItem key={n} icon={navIcons[n]} iconTone={n==='Deals'?'orange':'blue'} active={section===n} onClick={()=>go(n)}>{n}</AttioNavItem>)}
 <div className="nav-group-label"><Icon name="chevron" size={12}/>Lists</div><AttioNavItem icon="folder" active={section==='Lists'} onClick={()=>go('Lists')}>All lists</AttioNavItem>{role!=='Viewer'&&<AppButton className="new-list" onClick={()=>{setMobileOpen(false);onNewList()}}><Icon name="plus" size={14}/>New list</AppButton>}
 <div className="nav-group-label">Workspace</div><AttioNavItem icon="settings" active={section==='Fields'} onClick={()=>go('Fields')}>Fields</AttioNavItem>{role!=='Viewer'&&<AttioNavItem icon="undo" active={section==='Trash'} onClick={()=>go('Trash')}>Trash</AttioNavItem>}
 </nav></AttioSidebar>;
 return <div className="at-pack at-light folio-workspace"><div className="shell"><div className="desktop-sidebar">{sidebar}</div><main className="main"><AttioHeader actions={<AttioButton variant="ghost" leadingIcon="help" onClick={()=>setHelpOpen(true)}>Help</AttioButton>}><AppButton className="mobile-nav-toggle" aria-label="Open navigation" onClick={()=>setMobileOpen(true)}><Icon name="panel"/></AppButton>{section==='Home'?<HomeIcon/>:<Icon name={navIcons[section]}/>}<span>{section}</span></AttioHeader><div className={`content ${section==='Home'?'home-content':''}`}>{children}</div></main></div>
 <Dialog open={mobileOpen} onClose={()=>setMobileOpen(false)} title="Navigation"><div className="mobile-navigation">{sidebar}</div></Dialog>
 <Dialog open={searchOpen} onClose={()=>setSearchOpen(false)} title="Search workspace"><AttioSearch aria-label="Search loaded records" placeholder="Search companies, people, deals…" value={query} onChange={e=>setQuery(e.target.value)}/><p className="muted">Searches currently loaded, authorized records in this workspace (up to 500 per record type).</p><div className="command-results">{results.slice(0,60).map(record=><AppButton key={`${record.type}-${record.id}`} onClick={()=>{setSearchOpen(false);onOpen(record.type,record.id)}}><Avatar name={record.name}/><span><strong>{record.name}</strong><small>{record.type} · {record.detail||'Open record'}</small></span><Icon name="arrow" size={14}/></AppButton>)}{!results.length&&<p className="empty">No matching records.</p>}{results.length>60&&<p className="muted">Showing 60 matches. Type more to narrow your search.</p>}</div></Dialog>
 <Dialog open={helpOpen} onClose={()=>setHelpOpen(false)} title="Folio workspace help"><p>Manage relationships in Records, track processes in Lists, and follow up with Tasks.</p><p>Use <kbd>⌘ / Ctrl K</kbd> to search loaded records. Open a record to edit attributes, add notes and tasks, review history, merge, or move it to Trash.</p><p className="muted">{role} access · Workspace settings are available from the workspace name or the sidebar footer. Follow-ups creates tasks on stage changes. Email capture privately imports an opted-in Gmail label when configured; use Sync now to refresh it. AI and calendar integrations are unavailable.</p></Dialog>
 </div>;
}

type Company={id:number;name:string;description:string|null;domain:string|null};
type Person={id:number;name:string;email:string|null;companyId:number};
type Deal={id:number;version:number;name:string;companyId:number;personId:number;stage:string;owner:string;valueCents:number;currency:string};
const formatMoney=(value:number,currency:string)=>new Intl.NumberFormat('en-US',{style:'currency',currency}).format(value/100);
const dealReference=(id:number|string)=>`Deal #${id}`;
const batchDealLabel=(id:number|string,name?:string)=>name ? `${name} (${dealReference(id)})` : dealReference(id);
export function RecordCollection({section,companies,people,deals,workspaceId,onChanged,canWrite,saving,stageDrafts,moveDeal,open,onCreate,onCsv}:{workspaceId:string;onChanged:()=>Promise<void>;section:'Companies'|'People'|'Deals';companies:Company[];people:Person[];deals:Deal[];canWrite:boolean;saving:boolean;stageDrafts:Record<number,string>;moveDeal:(id:number,stage:string)=>Promise<void>;open:(type:RecordType,id:number)=>void;onCreate:()=>void;onCsv:()=>void}){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[filterOpen,setFilterOpen]=useState(false),[sort,setSort]=useState<{key:keyof ViewRecord;direction:1|-1}>({key:'name',direction:1}),[view,setView]=useState(section==='Deals'?'Board':'Table');
 const [selection,setSelection]=useState<string[]>([]);
 const [batchDeals,setBatchDeals]=useState<Deal[]>([]);
 const [receipt,setReceipt]=useState<BatchStageReceipt | null>(null);
 const [showReceipt,setShowReceipt]=useState(false);
 const canBatch=section==='Deals'&&canWrite;
 useEffect(()=>{
  if (!canBatch) return;
  const controller=new AbortController();
  void fetch('/api/crm?view=latest-stage-batch', {
   headers: {'x-workspace-id':workspaceId}, signal:controller.signal, cache:'no-store',
  }).then(async response=>{
   if (!response.ok) return;
   const data=await response.json() as {receipt:BatchStageReceipt | null};
   if (!controller.signal.aborted) setReceipt(current=>current ?? data.receipt);
  }).catch(()=>{});
  return ()=>controller.abort();
 },[canBatch,workspaceId]);
 const type=section==='Companies'?'company':section==='People'?'person':'deal';
 const rows=useMemo(()=>{
  const blank={company:'',email:'',domain:'',description:'',stage:'',owner:'',value:0,currency:'USD',people:0,deals:0};
  if(section==='Companies')return companies.map(c=>({...blank,id:String(c.id),name:c.name,domain:c.domain||'',description:c.description||'',people:people.filter(p=>p.companyId===c.id).length,deals:deals.filter(d=>d.companyId===c.id).length}));
  if(section==='People')return people.map(p=>({...blank,id:String(p.id),name:p.name,email:p.email||'',company:companies.find(c=>c.id===p.companyId)?.name||''}));
  return deals.map(d=>({...blank,id:String(d.id),name:d.name,company:companies.find(c=>c.id===d.companyId)?.name||'',person:people.find(p=>p.id===d.personId)?.name||'',stage:d.stage,owner:d.owner,value:d.valueCents,currency:d.currency}));
 },[section,companies,people,deals]);
 const visible=useMemo(()=>selectRecords(rows,{query,filter,sort:sort.key,direction:sort.direction}),[rows,query,filter,sort]);
 const selectDeals=canBatch&&view==='Table';
 const selected=visible.filter(row=>selection.includes(row.id));
 const selectedIds=selected.map(row=>row.id);
 const pickFilter=(value:string)=>{setFilter(value);setSelection([])};
 const changeView=(value:string)=>{setView(value);setSelection([])};
 const toggleDeal=(id:string,checked:boolean)=>setSelection(current=>checked
  ? [...current.filter(value=>selectedIds.includes(value)),id].slice(0,MAX_BATCH_DEALS)
  : current.filter(value=>value!==id));
 const nameColumn:AttioColumn<ViewRecord>={key:'name',label:section==='People'?'Name':section==='Companies'?'Company':'Deal',icon:section==='People'?'people':section==='Companies'?'company':'folder',sortable:true,width:320,render:(_,r)=><span className="batch-deal-name">
  {selectDeals&&<Checkbox aria-label={`Select ${batchDealLabel(r.id,r.name)}`} checked={selectedIds.includes(r.id)}
   disabled={saving||(!selectedIds.includes(r.id)&&selectedIds.length>=MAX_BATCH_DEALS)}
   onCheckedChange={checked=>toggleDeal(r.id,checked===true)}/>}
  <AppButton className="record-name" onClick={()=>open(type,Number(r.id))}><Avatar name={r.name}/><strong>{r.name}</strong></AppButton>
  {selectDeals&&<small className="muted batch-deal-reference">{dealReference(r.id)}</small>}
 </span>};
 const columns:AttioColumn<ViewRecord>[]=section==='Companies'?[nameColumn,{key:'domain',label:'Domains',icon:'globe',sortable:true,render:(_,r)=>r.domain||<span className="faint">—</span>},{key:'description',label:'Description',icon:'note',sortable:true},{key:'people',label:'People',icon:'people',sortable:true},{key:'deals',label:'Deals',icon:'folder',sortable:true}]:section==='People'?[nameColumn,{key:'email',label:'Email addresses',icon:'mail',sortable:true},{key:'company',label:'Company',icon:'company',sortable:true}]:[nameColumn,{key:'stage',label:'Stage',icon:'activity',sortable:true,render:(_,r)=><div className="table-stage"><select className="stage-select" aria-label={`Stage for ${r.name}`} disabled={saving||!canWrite} value={stageDrafts[Number(r.id)]??r.stage} onChange={e=>void moveDeal(Number(r.id),e.target.value)}>{STAGES.map(s=><option key={s}>{s}</option>)}</select>{stageDrafts[Number(r.id)]&&<AppButton className="textlink" disabled={saving} onClick={()=>void moveDeal(Number(r.id),stageDrafts[Number(r.id)])}>Retry stage</AppButton>}</div>},{key:'company',label:'Company',icon:'company',sortable:true},{key:'owner',label:'Owner',icon:'people',sortable:true},{key:'value',label:'Value',sortable:false,render:(_,r)=>formatMoney(r.value,r.currency)}];
 const filterOptions=section==='Deals'?STAGES.map(s=>({value:`stage:${s}`,label:s})):section==='People'?[{value:'has-email',label:'Email is set'},{value:'no-email',label:'Email is empty'}]:[{value:'has-domain',label:'Domain is set'},{value:'no-domain',label:'Domain is empty'}];
 return <section className="records-collection"><AttioCollectionToolbar view={view} views={section==='Deals'?['Board','Table']:['Table']} onViewChange={changeView} secondaryAction={section!=='Deals'?<AttioButton className="folio-labelled-action" leadingIcon="download" onClick={onCsv}>Import / export</AttioButton>:undefined} primaryAction={canWrite?<AttioButton className="folio-labelled-action" variant="primary" leadingIcon="plus" onClick={onCreate}>New {type}</AttioButton>:undefined}/>
 <AttioFilterToolbar sortLabel={sort.key==='name'?(sort.direction===1?'Name A–Z':'Name Z–A'):String(sort.key)} sortOptions={['Name A–Z','Name Z–A']} onSortChange={label=>setSort({key:'name',direction:label==='Name A–Z'?1:-1})} onFilter={()=>setFilterOpen(true)} filterActive={filter!=='all'} trailingAction={<AttioSearch aria-label={`Search ${section.toLowerCase()}`} placeholder={`Search ${section.toLowerCase()}…`} value={query} onChange={e=>{setQuery(e.target.value);setSelection([])}}/>}/>
 {filter!=='all'&&<div className="active-filters"><span>{filterOptions.find(o=>o.value===filter)?.label}</span><AttioButton variant="ghost" leadingIcon="close" aria-label="Clear filter" onClick={()=>pickFilter('all')}/></div>}
 {(selectDeals || (canBatch&&receipt))&&<div className="batch-stage-toolbar">
  {selectDeals&&<><span aria-live="polite">{selected.length} of {MAX_BATCH_DEALS} deals selected</span>
   <AppButton disabled={!selected.length||saving} onClick={()=>setBatchDeals(selected.flatMap(row=>{
    const deal=deals.find(item=>item.id===Number(row.id));
    return deal ? [deal] : [];
   }))}>Move selected deals</AppButton>
   {selected.length>0&&<AppButton onClick={()=>setSelection([])}>Clear selection</AppButton>}</>}
  {canBatch&&receipt&&<AppButton onClick={()=>setShowReceipt(true)}>Latest stage move results</AppButton>}
 </div>}
 {view==='Board'?<div className="board">{STAGES.filter(s=>filter==='all'||filter===`stage:${s}`).map(stage=><section className="column" key={stage}><header><h2><span className={`stage-dot stage-${stage.toLowerCase()}`}/>{stage}</h2><span>{visible.filter(d=>d.stage===stage).length}</span></header>{visible.filter(d=>d.stage===stage).map(d=><article className="dealcard" key={d.id}><AppButton className="cardopen" onClick={()=>open('deal',Number(d.id))}><Avatar name={d.name}/><strong>{d.name}</strong></AppButton><p className="muted">{d.company}</p><div className="cardfoot"><strong>{formatMoney(d.value,d.currency)}</strong><small>{d.owner}</small></div><label className="cardstage">Stage<select aria-label={`Stage for ${d.name}`} disabled={saving||!canWrite} value={stageDrafts[Number(d.id)]??d.stage} onChange={e=>void moveDeal(Number(d.id),e.target.value)}>{STAGES.map(s=><option key={s}>{s}</option>)}</select></label>{stageDrafts[Number(d.id)]&&<AttioButton disabled={saving} onClick={()=>void moveDeal(Number(d.id),stageDrafts[Number(d.id)])}>Retry stage</AttioButton>}</article>)}{!visible.some(d=>d.stage===stage)&&<p className="columnempty">No deals</p>}</section>)}</div>:<AttioDataTable columns={columns} rows={visible} selectable={false} sort={sort} onSortChange={setSort}/>}
 {!visible.length&&view!=='Board'&&<div className="collection-empty"><Icon name={type==='company'?'company':type==='person'?'people':'folder'} size={28}/><h2>{query||filter!=='all'?'No matching records':`Your ${section.toLowerCase()} start here`}</h2><p>{query||filter!=='all'?'Try another search or clear your filter.':`Create a ${type} to start building your workspace.`}</p>{canWrite&&!query&&filter==='all'&&<AttioButton leadingIcon="plus" onClick={onCreate}>New {type}</AttioButton>}</div>}
 <div className="table-footer">{visible.length} {visible.length===1?'record':'records'}<span>Loaded workspace records · up to 500 per type</span></div>
 <Dialog open={filterOpen} onClose={()=>setFilterOpen(false)} title={`Filter ${section.toLowerCase()}`}><label className="field">{section==='Deals'?'Pipeline stage':'Attribute'}<select value={filter} onChange={e=>pickFilter(e.target.value)}><option value="all">All records</option>{filterOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label><AttioButton variant="primary" onClick={()=>setFilterOpen(false)}>Apply filter</AttioButton></Dialog>
 {canBatch&&batchDeals.length>0&&<BatchStageDialog deals={batchDeals} workspaceId={workspaceId} onClose={()=>setBatchDeals([])}
  onConfirmed={result=>{setReceipt(result);setSelection([]);setBatchDeals([]);setShowReceipt(true);void onChanged()}}/>}
 {canBatch&&receipt&&<Dialog open={showReceipt} onClose={()=>setShowReceipt(false)} title="Latest stage move results" wide>
  <p>{receipt.results.filter(result=>result.status==='moved').length} of {receipt.results.length} deals moved to {receipt.stage}.</p>
  <BatchStageResults results={receipt.results}/>
 </Dialog>}
 </section>;
}

function BatchStageResults({results}:{results:BatchStageResult[]}) {
 return <ul className="batch-stage-results">{results.map(result=><li key={result.id}>
  <strong>{batchDealLabel(result.id,result.name)}</strong>
  <span>{result.fromStage&&`${result.fromStage} · `}
   {'message' in result ? result.message : result.status==='eligible' ? 'Ready to move' : 'Moved'}</span>
 </li>)}</ul>;
}

function BatchStageDialog({deals,workspaceId,onClose,onConfirmed}:{
 deals:Deal[];workspaceId:string;onClose:()=>void;onConfirmed:(receipt:BatchStageReceipt)=>void;
}) {
 const [destination,setDestination]=useState('');
 const [reasons,setReasons]=useState<Record<number,string>>({});
 const [preview,setPreview]=useState<BatchStageResult[] | null>(null);
 const [confirmationId,setConfirmationId]=useState<string | null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const inFlight=useRef(false);
 const eligible=preview?.filter(result=>result.status==='eligible').length ?? 0;

 async function submit(mode:'preview'|'confirm') {
  if (inFlight.current || !destination || (mode==='confirm'&&!eligible)) return;
  inFlight.current=true;
  setBusy(true);
  setError('');
  try {
   const batchId=mode==='confirm' ? (confirmationId ?? crypto.randomUUID()) : undefined;
   if (batchId) setConfirmationId(batchId);
   const records=deals.map(deal=>({
    id:deal.id,version:deal.version,
    lostReason:destination==='Lost' ? (reasons[deal.id] ?? (deal.stage==='Lost' ? undefined : '')) : undefined,
    approved:mode==='confirm' ? preview?.some(result=>result.id===deal.id&&result.status==='eligible') : undefined,
   }));
   const response=await fetch('/api/crm?view=stage-batch',{
    method:'PATCH',headers:{'x-workspace-id':workspaceId,'Content-Type':'application/json'},
    body:JSON.stringify({mode,stage:destination,records,batchId}),
   });
   const data=await response.json();
   if (!response.ok) throw new Error(data.error||'The stage move request failed.');
   if (mode==='preview') setPreview(data.results);
   else onConfirmed(data);
  } catch (error) {
   setError(error instanceof Error ? error.message : 'The stage move request failed.');
  } finally {
   inFlight.current=false;
   setBusy(false);
  }
 }

 return <Dialog open onClose={()=>{if(!inFlight.current)onClose()}} title="Move selected deals" wide>
  <div className="batch-stage-form" aria-busy={busy}>
   <label className="field">Destination stage<select value={destination} disabled={busy||!!confirmationId}
    onChange={event=>{setDestination(event.target.value);setPreview(null);setError('')}}>
    <option value="">Choose a stage</option>{STAGES.map(stage=><option key={stage}>{stage}</option>)}
   </select></label>
   {destination==='Lost'&&deals.filter(deal=>deal.stage!=='Lost').map(deal=><label key={deal.id} className="field">
    Lost reason for {batchDealLabel(deal.id,deal.name)}<AppInput maxLength={500} value={reasons[deal.id]??''} disabled={busy||!!confirmationId}
     onChange={event=>{setReasons({...reasons,[deal.id]:event.target.value});setPreview(null);setError('')}}/>
   </label>)}
   {preview&&<><p role="status">{eligible} of {preview.length} deals ready to move to {destination}.</p>
    <BatchStageResults results={preview}/></>}
   {error&&<p role="alert" className="alert">{error}</p>}
   <div className="batch-stage-actions">
    {!confirmationId&&<AppButton disabled={!destination||busy} onClick={()=>void submit('preview')}>Preview stage move</AppButton>}
    {preview&&<AppButton className="primary" disabled={!eligible||busy} onClick={()=>void submit('confirm')}>
     {confirmationId ? 'Retry confirmation' : 'Confirm stage move'}
    </AppButton>}
   </div>
  </div>
 </Dialog>;
}

export function HomeView({email,tasks,userId,recordName,openRecord,navigate,canWrite,create}:{email:string;tasks:Task[];userId:string;recordName:(type:string,id:number)=>string|undefined;openRecord:(type:RecordType,id:number)=>void;navigate:(section:Section)=>void;canWrite:boolean;create:(type:RecordType)=>void}){
 const mine=tasks.filter(t=>!t.done&&t.assigneeId===userId),hour=new Date().getHours();
 const greeting=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
 return <section className="home-view"><h1>{greeting}, {email.split('@')[0]}.</h1><p className="home-subtitle">Your workspace, ready for the next step.</p><div className="home-quick-actions"><AttioButton leadingIcon="search" onClick={()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true}))}>Find a record <kbd>⌘ K</kbd></AttioButton>{canWrite&&<><AttioButton leadingIcon="plus" onClick={()=>create('company')}>New company</AttioButton><AttioButton leadingIcon="plus" onClick={()=>create('person')}>New person</AttioButton><AttioButton leadingIcon="plus" onClick={()=>create('deal')}>New deal</AttioButton></>}</div>
 <div className="home-section"><div className="sectionhead"><h2>My tasks <span className="muted">{mine.length}</span></h2><AttioButton variant="ghost" onClick={()=>navigate('Tasks')}>View all <Icon name="arrow" size={14}/></AttioButton></div>{mine.length?<div>{mine.slice(0,6).map(task=><AppButton className="home-task" key={task.id} onClick={()=>openRecord(task.targetType as RecordType,task.targetId)}><span className="task-circle"/><span><strong>{task.title}</strong><small>{recordName(task.targetType,task.targetId)}</small></span><span className="muted">{task.dueDate||'No due date'}</span></AppButton>)}</div>:<div className="home-empty"><span className="empty-icon"><Icon name="task" size={24}/></span><h3>Stay on top of work</h3><p>Tasks assigned to you will appear here. Add tasks from a record to keep the next step close.</p><AttioButton leadingIcon="task" onClick={()=>navigate('Tasks')}>Open tasks</AttioButton></div>}</div>
 <div className="home-section"><div className="sectionhead"><h2>Your workspace</h2><span className="muted">{new Date().toLocaleDateString('en-US',{weekday:'long',month:'short',day:'numeric'})}</span></div><div className="home-links">{(['Companies','People','Deals'] as Section[]).map(n=><AppButton key={n} onClick={()=>navigate(n)}><span className={`object-icon ${n==='Deals'?'orange':'blue'}`}><Icon name={navIcons[n]}/></span><span><strong>{n}</strong><small>{n==='Deals'?'Move opportunities forward':'Keep your relationships connected'}</small></span><Icon name="arrow" size={14}/></AppButton>)}</div></div>
 </section>;
}
