"use client";
import { useState } from 'react';
import { AttioFramework, type AttioFrameworkModel, type FrameworkRecord } from './AttioFramework';
import { AttioBadge, AttioButton, AttioField, AttioInput, AttioModal, AttioSelect } from './AttioBlocks';
import { AttioNotice } from './AttioStates';
import { AttioCard, AttioInline, AttioList, AttioSection, AttioStack, AttioStat, AttioStats } from './AttioLayouts';

// Catalog-only sample record page; customer apps supply their own recordPage.
function withDemoCompanyPage(record: FrameworkRecord): FrameworkRecord {
  const domain = record.fields.twitter ?? '';
  return { ...record, recordPage: {
    tabs: [
      { id: 'metadata', label: 'Metadata', icon: 'company' },
      { id: 'overview', label: 'Overview', icon: 'grid' },
      { id: 'activity', label: 'Activity', icon: 'bolt' },
    ],
    properties: [
      { label: 'Domains', icon: 'globe', value: domain, href: domain ? `https://${domain}` : undefined },
      { label: 'Name', icon: 'company', value: record.name },
      { label: 'Description', icon: 'note', value: record.fields.description },
      { label: 'Country', icon: 'globe', value: record.fields.country },
      { label: 'Foundation date', icon: 'clock', value: record.fields.founded },
    ],
    highlights: [
      { label: 'Connection strength', icon: 'link', value: null },
      { label: 'Next calendar interaction', icon: 'clock', value: null },
      { label: 'Twitter followers', icon: 'chart', value: record.fields.followers },
    ],
    events: record.id === 'co-1' ? [
      { id: `${record.id}-created`, actor: 'Data Workspace Framework', action: <>created Company</>, time: '22 hours ago', system: true },
    ] : [],
    actions: ['edit', 'favorite', 'copy-link', 'create-task'],
  } };
}

function withDemoRecordPage(record: FrameworkRecord, fields: { key: string; label: string }[]): FrameworkRecord {
  return { ...record, recordPage: {
    tabs: [{ id: 'metadata', label: 'Metadata', icon: 'grid' }],
    properties: [
      { label: 'Name', icon: 'note', value: record.name },
      ...fields.map(({ key, label }) => ({ label, icon: 'note' as const, value: record.fields[key] })),
    ],
    actions: ['edit'],
  } };
}

const peopleFields = [{ key: 'email', label: 'Email address' }, { key: 'company', label: 'Company' }];
const dealFields = [{ key: 'stage', label: 'Deal stage' }, { key: 'owner', label: 'Deal owner' }, { key: 'value', label: 'Deal value' }];

const initialModel: AttioFrameworkModel = {
  workspace: 'moravita', workspaceId: 'moravita', initials: 'M', workspaceColor: '#ef4591',
  showHome: true,
  home: {
    greeting: 'Good afternoon, Jordan.',
    workflow: { placeholder: 'Create a new workflow…' },
    meetings: { emptyTitle: 'Turn meetings into opportunities', emptyDescription: 'Sync your calendar to get instant meeting context', connections: [{ id: 'google', label: 'Sync Google Account' }, { id: 'microsoft', label: 'Sync Microsoft Account' }] },
    tasks: { limit: 5 },
  },
  workspaces: [
    { id: 'moravita', name: 'moravita', initials: 'M', color: '#ef4591' },
    { id: 'northstar', name: 'Northstar', initials: 'N', color: '#6f63dc' },
    { id: 'harbor', name: 'Harbor', initials: 'H', color: '#2678e8' },
  ],
  featureNav: [
    { id: 'emails', label: 'Emails', icon: 'mail' },
    { id: 'calls', label: 'Calls', icon: 'panel' },
    { id: 'reports', label: 'Reports', icon: 'chart' },
    { id: 'sequences', label: 'Sequences', icon: 'send' },
    { id: 'workflows', label: 'Workflows', icon: 'link' },
  ],
  modules: [
    { id: 'emails', label: 'Emails', singular: 'Email', icon: 'mail', columns: [
      { key: 'from', label: 'From', icon: 'people', sortable: true, width: 230 },
      { key: 'record', label: 'Related record', icon: 'company', sortable: true, width: 220 },
      { key: 'received', label: 'Received at', icon: 'clock', kind: 'date', sortable: true, width: 180 },
      { key: 'status', label: 'Status', icon: 'check', sortable: true, width: 160 },
    ], records: [
      { id: 'email-1', name: 'Renewal timeline', fields: { from: 'Maya Chen', record: 'Northstar Labs', received: 'Today, 09:42', status: 'Unread' } },
      { id: 'email-2', name: 'Re: Implementation plan', fields: { from: 'Taylor Brooks', record: 'Common Ground', received: 'Yesterday', status: 'Replied' } },
    ] },
    { id: 'calls', label: 'Calls', singular: 'Call', icon: 'panel', columns: [
      { key: 'contact', label: 'Contact', icon: 'people', sortable: true, width: 220 },
      { key: 'owner', label: 'Owner', icon: 'people', sortable: true, width: 210 },
      { key: 'scheduled', label: 'Scheduled for', icon: 'clock', kind: 'date', sortable: true, width: 190 },
      { key: 'outcome', label: 'Outcome', icon: 'check', width: 190 },
    ], records: [
      { id: 'call-1', name: 'Northstar discovery', fields: { contact: 'Maya Chen', owner: 'Jordan Lee', scheduled: 'Oct 24, 10:00', outcome: 'Scheduled' } },
    ] },
    { id: 'reports', label: 'Reports', singular: 'Report', icon: 'chart', columns: [
      { key: 'type', label: 'Report type', icon: 'chart', sortable: true, width: 210 },
      { key: 'owner', label: 'Owner', icon: 'people', sortable: true, width: 210 },
      { key: 'updated', label: 'Last updated', icon: 'clock', kind: 'date', sortable: true, width: 190 },
      { key: 'status', label: 'Status', icon: 'check', sortable: true, width: 150 },
    ], records: [
      { id: 'report-1', name: 'Pipeline coverage', fields: { type: 'Pipeline', owner: 'Jordan Lee', updated: 'Today', status: 'Ready' } },
      { id: 'report-2', name: 'Conversion by stage', fields: { type: 'Funnel', owner: 'Jordan Lee', updated: 'Yesterday', status: 'Ready' } },
    ] },
    { id: 'sequences', label: 'Sequences', singular: 'Sequence', icon: 'send', columns: [
      { key: 'audience', label: 'Audience', icon: 'people', width: 240 },
      { key: 'owner', label: 'Owner', icon: 'people', sortable: true, width: 210 },
      { key: 'steps', label: 'Steps', icon: 'task', kind: 'number', sortable: true, width: 140 },
      { key: 'status', label: 'Status', icon: 'check', sortable: true, width: 160 },
    ], records: [], emptyState: { title: 'No sequences yet', description: 'Create a sequence when the customer workflow needs automated outreach.' } },
    { id: 'workflows', label: 'Workflows', singular: 'Workflow', icon: 'link', columns: [
      { key: 'trigger', label: 'Trigger', icon: 'bolt', width: 260 },
      { key: 'owner', label: 'Owner', icon: 'people', sortable: true, width: 210 },
      { key: 'lastRun', label: 'Last run', icon: 'clock', kind: 'date', sortable: true, width: 180 },
      { key: 'status', label: 'Status', icon: 'check', sortable: true, width: 160 },
    ], records: [], emptyState: { title: 'No workflows yet', description: 'Create a workflow when this app needs an automated process.' } },
    { id: 'attio-note', label: 'This is a new stuff', singular: 'Note', icon: 'note', columns: [
      { key: 'record', label: 'Record', icon: 'company', width: 220 },
      { key: 'created', label: 'Created at', icon: 'clock', kind: 'date', sortable: true, width: 180 },
    ], records: [{ id: 'favorite-note-1', name: 'This is a new stuff', fields: { record: 'Data Workspace Framework', created: 'Today' } }] },
    { id: 'pipeline', label: 'Pipeline', singular: 'Deal', icon: 'folder', color: 'orange', views: ['kanban', 'table'], defaultView: 'kanban', kanban: { groupBy: 'stage', stages: [{ id: 'lead', label: 'Lead', color: '#2878e8' }, { id: 'progress', label: 'In Progress', color: '#f0448f' }, { id: 'won', label: 'Won', color: '#10c987' }, { id: 'lost', label: 'Lost', color: '#ff585d' }], cardFields: ['owner', 'value', 'company'] }, columns: [
      { key: 'stage', label: 'Deal stage', editable: true, width: 180 },
      { key: 'owner', label: 'Deal owner', icon: 'people', width: 210 },
      { key: 'value', label: 'Deal value', kind: 'number', sortable: true, width: 180 },
      { key: 'company', label: 'Associated company', icon: 'company', width: 220 },
    ], records: [
      { id: 'pipeline-1', name: 'Northstar expansion', fields: { stage: 'lead', owner: 'Jordan Lee', value: '$18,000', company: 'Northstar Labs' } },
      { id: 'pipeline-2', name: 'Fieldwork renewal', fields: { stage: 'progress', owner: 'Jordan Lee', value: '$32,000', company: 'Fieldwork' } },
    ].map((record) => withDemoRecordPage(record, dealFields)) },
    { id: 'sales', label: 'Sales team', singular: 'Conversation', icon: 'mail', columns: [
      { key: 'participant', label: 'Participant', icon: 'people', width: 220 },
      { key: 'message', label: 'Last message', icon: 'chat', width: 320 },
      { key: 'updated', label: 'Updated at', icon: 'clock', kind: 'date', sortable: true, width: 180 },
      { key: 'unread', label: 'Unread', icon: 'mail', kind: 'number', width: 120 },
    ], records: [{ id: 'chat-1', name: 'Northstar account', fields: { participant: 'Maya Chen', message: 'Can we review the proposal?', updated: '10 minutes ago', unread: '1' } }] },
  ],
  favorites: [{ id: 'attio-note', label: 'This is a new stuff', meta: 'Data Workspace Framework', icon: 'note' }],
  lists: [{ id: 'pipeline', label: 'Pipeline' }],
  chats: [{ id: 'sales', label: 'Sales team' }],
  // A page with no ready-made framework screen, composed only from the page
  // primitives and shared controls; it must match the rest of the product.
  pages: [{
    id: 'campaigns',
    label: 'Campaigns',
    icon: 'send',
    title: 'Campaigns',
    description: 'Outreach campaigns for your accounts.',
    actions: <AttioButton variant="primary" leadingIcon="plus">New campaign</AttioButton>,
    content: <AttioStack gap={6}>
      <AttioStats>
        <AttioStat label="Active campaigns" value="4" detail="2 launching this week" />
        <AttioStat label="Contacts reached" value="1,284" detail="Last 30 days" />
        <AttioStat label="Reply rate" value="18.4%" detail="Up from 15.1%" />
        <AttioStat label="Meetings booked" value="23" detail="From campaign replies" />
      </AttioStats>
      <AttioSection title="Next steps" description="Follow-ups due from active campaigns.">
        <AttioList items={[
          { id: 'n1', title: 'Call Northstar Labs', description: 'Opened the renewal email twice', meta: <AttioBadge tone="orange">Today</AttioBadge> },
          { id: 'n2', title: 'Send pricing to Fieldwork', description: 'Replied asking for annual pricing', meta: 'Tomorrow' },
          { id: 'n3', title: 'Review bounce list', description: '6 addresses bounced in the last send', meta: 'Fri' },
        ]}/>
      </AttioSection>
      <AttioSection title="Spring renewal push" description="Renewal reminders for accounts due in May." actions={<AttioInline><AttioButton>Preview</AttioButton><AttioButton variant="primary">Launch</AttioButton></AttioInline>}>
        <AttioCard>
          <AttioStack gap={3}>
            <AttioInline gap={2}><AttioBadge tone="green">Scheduled</AttioBadge><AttioBadge>42 accounts</AttioBadge></AttioInline>
            <span>Three-step email sequence with a follow-up call task for accounts that open but do not reply.</span>
            <AttioButton leadingIcon="note">Edit sequence</AttioButton>
          </AttioStack>
        </AttioCard>
      </AttioSection>
    </AttioStack>,
  }],
  objects: [
    { id: 'companies', label: 'Companies', singular: 'Company', icon: 'company', color: 'blue', columns: [
      { key: 'description', label: 'Description', kind: 'text', editable: true, width: 300 },
      { key: 'country', label: 'Country', kind: 'location', sortable: true, width: 210 },
      { key: 'founded', label: 'Foundation date', kind: 'date', sortable: true, width: 180 },
      { key: 'followers', label: 'Twitter followers', kind: 'number', sortable: true, width: 180 },
      { key: 'twitter', label: 'Twitter', kind: 'link', width: 160 },
    ], records: [
      { id: 'co-1', name: 'Google', fields: { description: 'Google specializes in organizing and making information accessible.', country: 'United States of America', founded: '1998', followers: '28,946,065', twitter: 'google.com' } },
      { id: 'co-2', name: 'Microsoft', fields: { description: 'Microsoft develops, licenses, and supports software and services.', country: 'United States of America', founded: '1975', followers: '12,814,907', twitter: 'microsoft.com' } },
      { id: 'co-3', name: 'Disney', fields: { description: 'Disney serves as a comprehensive hub for global entertainment.', country: 'United States of America', founded: '1923', followers: '10,140,332', twitter: 'disney.com' } },
      { id: 'co-4', name: 'Apple', fields: { description: 'Apple is a multinational technology company.', country: 'United States of America', founded: '1976', followers: '9,119,742', twitter: 'apple.com' } },
      { id: 'co-5', name: 'United Airlines', fields: { description: 'United Airlines connects customers to destinations worldwide.', country: 'United States of America', founded: '1926', followers: '1,174,209', twitter: 'united.com' } },
      { id: 'co-6', name: 'PayPal', fields: { description: 'PayPal provides a comprehensive digital payments platform.', country: 'United States of America', founded: '1998', followers: '969,425', twitter: 'paypal.com' } },
      { id: 'co-7', name: 'Airbnb', fields: { description: "Airbnb is the world's largest community for unique stays.", country: 'United States of America', founded: '2008', followers: '883,549', twitter: 'airbnb.com' } },
      { id: 'co-8', name: 'LVMH', fields: { description: 'LVMH is the world leader in luxury products.', country: 'France', founded: '1987', followers: '198,135', twitter: 'lvmh.com' } },
      { id: 'co-9', name: 'Intercom', fields: { description: 'Intercom provides an AI driven customer service platform.', country: 'United States of America', founded: '2011', followers: '42,427', twitter: 'intercom.com' } },
      { id: 'co-10', name: 'Data Workspace Framework', fields: { description: 'Data Workspace Framework provides a customizable and data driven workspace.', country: 'United Kingdom', founded: '2019', followers: '1,340', twitter: 'data-workspace.example' } },
    ].map(withDemoCompanyPage) },
    { id: 'people', label: 'People', singular: 'Person', icon: 'people', color: 'blue', columns: [{ key: 'email', label: 'Email address' }, { key: 'company', label: 'Company', sortable: true }, { key: 'strength', label: 'Connection strength', sortable: true }, { key: 'lastContact', label: 'Last email interaction' }], records: [
      { id: 'p-1', name: 'Maya Chen', fields: { email: 'maya@northstar.example', company: 'Northstar Labs', strength: 'Very strong', lastContact: 'Yesterday' } },
      { id: 'p-2', name: 'Taylor Brooks', fields: { email: 'taylor@common.example', company: 'Common Ground', strength: 'Good', lastContact: '2 days ago' } },
      { id: 'p-3', name: 'Alex Rivera', fields: { email: 'alex@fieldwork.example', company: 'Fieldwork', strength: 'No communication', lastContact: 'No contact' } },
      { id: 'p-4', name: 'Jess Morgan', fields: { email: 'jess@bluebird.example', company: 'Bluebird Studio', strength: 'Good', lastContact: 'Today' } },
    ].map((record) => withDemoRecordPage(record, peopleFields)) },
    { id: 'deals', label: 'Deals', singular: 'Deal', icon: 'folder', color: 'orange', views: ['kanban', 'table'], defaultView: 'kanban', kanban: { groupBy: 'stage', stages: [{ id: 'lead', label: 'Lead', color: '#2878e8' }, { id: 'progress', label: 'In Progress', color: '#f0448f' }, { id: 'won', label: 'Won', color: '#10c987' }, { id: 'lost', label: 'Lost', color: '#ff585d' }], cardFields: ['owner', 'value', 'company'] }, columns: [{ key: 'stage', label: 'Deal stage', editable: true }, { key: 'owner', label: 'Deal owner' }, { key: 'value', label: 'Deal value', sortable: true }, { key: 'company', label: 'Associated company' }], records: [
      { id: 'd-1', name: 'Northstar expansion', fields: { stage: 'lead', owner: 'Jordan Lee', value: '$18,000', company: 'Northstar Labs' } },
      { id: 'd-2', name: 'Fieldwork renewal', fields: { stage: 'progress', owner: 'Jordan Lee', value: '$32,000', company: 'Fieldwork' } },
    ].map((record) => withDemoRecordPage(record, dealFields)) },
    { id: 'users', label: 'Users', singular: 'User', icon: 'people', color: 'cyan', columns: [{ key: 'person', label: 'Person' }, { key: 'email', label: 'Primary email address' }, { key: 'created', label: 'Created at' }], records: [] },
    { id: 'workspaces', label: 'Workspaces', singular: 'Workspace', icon: 'grid', color: 'purple', columns: [{ key: 'members', label: 'Members' }, { key: 'created', label: 'Created at' }], records: [] },
  ],
  tasks: [
    { id: 't-1', title: 'Review account notes', due: 'Due today', dueSort: 1, group: 'Today', record: 'Northstar Labs', assignee: 'Jordan Lee' },
    { id: 't-2', title: 'Follow up with Maya', due: 'Due today', dueSort: 2, group: 'Today', record: 'Maya Chen', assignee: 'Jordan Lee' },
    { id: 't-3', title: 'Prepare renewal plan', due: 'Due tomorrow', dueSort: 3, group: 'This week', record: 'Fieldwork', assignee: 'Jordan Lee' },
    { id: 't-4', title: 'Review proposal', due: 'Due in 3 days', dueSort: 4, group: 'This week', record: 'Common Ground', assignee: 'Jordan Lee' },
    { id: 't-5', title: 'Send project update', due: 'Due in 4 days', dueSort: 5, group: 'This week', record: 'Bluebird Studio', assignee: 'Jordan Lee' },
  ],
  notes: [
    { id: 'n-1', title: 'Discovery conversation', creator: 'Jordan Lee', record: 'Northstar Labs', created: 'Today' },
    { id: 'n-2', title: 'Renewal context', creator: 'Jordan Lee', record: 'Fieldwork', created: 'Today', favorite: true },
  ],
  importRun: { filename: 'accounts.csv', total: 4, completed: 4, created: 3, updated: 1, skipped: 0, failed: 0, rows: [
    { id: 'i-1', name: 'Northstar Labs', fields: { status: 'Updated', description: 'Customer analytics platform' } },
    { id: 'i-2', name: 'Common Ground', fields: { status: 'Created', description: 'Community software' } },
    { id: 'i-3', name: 'Fieldwork', fields: { status: 'Created', description: 'Field sales platform' } },
  ] },
  profile: { firstName: 'Jordan', lastName: 'Lee', email: 'jordan@harbor.example', timezone: 'Asia/Kolkata' },
};

type DemoMode = 'full' | 'task-assistant' | 'tasks-only' | 'companies-only' | 'failed-share' | 'failed-profile' | 'failed-favorite' | 'failed-note' | 'failed-record' | 'failed-module' | 'failed-task' | 'failed-inline-edit' | 'unwired-actions' | 'unwired-module-edit' | 'slow-kanban' | 'failed-deletion' | 'failed-export';

function modelForMode(mode: DemoMode): AttioFrameworkModel {
  if (mode === 'task-assistant') return { ...initialModel, taskAssistant: { title: 'Pending items overview', initialQuestion: "What's pending", initialAnswer: 'You have 5 open tasks. Review the items below by due date.', sourceLabel: 'Task data', initiallyOpen: true } };
  if (mode === 'tasks-only') return {
    workspace: initialModel.workspace,
    workspaceId: initialModel.workspaceId,
    initials: initialModel.initials,
    workspaceColor: initialModel.workspaceColor,
    objects: [],
    tasks: initialModel.tasks,
  };
  if (mode === 'companies-only') return {
    workspace: initialModel.workspace,
    workspaceId: initialModel.workspaceId,
    initials: initialModel.initials,
    workspaceColor: initialModel.workspaceColor,
    objects: initialModel.objects.filter((object) => object.id === 'companies'),
  };
  return initialModel;
}

export function AttioFrameworkDemo({ initialPage, mode = 'full' }: { initialPage?: 'home' | 'tasks' | 'notes' | 'settings' | 'import' | `object:${string}` | `module:${string}`; mode?: DemoMode }) {
  const [model, setModel] = useState(() => modelForMode(mode));
  const [shareOpen, setShareOpen] = useState(false);
  const [shareAccess, setShareAccess] = useState('Workspace members');
  const [sharePending, setSharePending] = useState(false);
  const [shareError, setShareError] = useState(false);
  const [shareSaved, setShareSaved] = useState(false);
  const submitShare = async () => {
    if (sharePending) return;
    setSharePending(true);
    setShareError(false);
    try {
      if (mode === 'failed-share') { await new Promise((resolve) => window.setTimeout(resolve, 200)); throw new Error('Unable to share'); }
      setShareOpen(false);
      setShareSaved(true);
    } catch { setShareError(true); } finally { setSharePending(false); }
  };
  const resolvedInitialPage = initialPage ?? (mode === 'tasks-only' || mode === 'failed-task' ? 'tasks' : mode === 'failed-profile' ? 'settings' : mode === 'failed-note' ? 'notes' : mode === 'failed-module' ? 'module:emails' : 'object:companies');
  return <><AttioFramework model={model} actions={{
    createRecord: mode === 'failed-record' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); return false; } : (objectId, fields) => { setModel((current) => ({ ...current, objects: current.objects.map((object) => {
      if (object.id !== objectId) return object;
      const record: FrameworkRecord = { id: `${objectId}-${Date.now()}`, name: fields.name, fields: Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'name')) };
      const demoRecord = objectId === 'people' ? withDemoRecordPage(record, peopleFields) : objectId === 'deals' ? withDemoRecordPage(record, dealFields) : objectId === 'companies' ? withDemoCompanyPage(record) : record;
      return { ...object, records: [...object.records, demoRecord] };
    }) })); return true; },
    // Demo state is the store, so a synchronous update is already saved.
    updateRecords: mode === 'unwired-actions' ? undefined : mode === 'failed-inline-edit' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); return false; } : mode === 'slow-kanban' ? async (objectId, records) => { await new Promise((resolve) => window.setTimeout(resolve, 500)); setModel((current) => ({ ...current, objects: current.objects.map((object) => object.id === objectId ? { ...object, records } : object) })); return true; } : (objectId, records) => { setModel((current) => ({ ...current, objects: current.objects.map((object) => object.id === objectId ? { ...object, records } : object) })); return true; },
    createModuleRecord: mode === 'failed-module' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); return false; } : (moduleId, fields) => { setModel((current) => ({ ...current, modules: current.modules?.map((module) => module.id === moduleId ? { ...module, records: [...module.records, { id: `${moduleId}-${Date.now()}`, name: fields.name, fields: Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'name')) } as FrameworkRecord] } : module) })); return true; },
    updateModuleRecords: mode === 'unwired-module-edit' ? undefined : (moduleId, records) => { setModel((current) => ({ ...current, modules: current.modules?.map((module) => module.id === moduleId ? { ...module, records } : module) })); return true; },
    toggleTask: (id, done) => setModel((current) => ({ ...current, tasks: (current.tasks ?? []).map((task) => task.id === id ? { ...task, done } : task) })),
    createTask: mode === 'failed-task' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); return false; } : (title, due) => { setModel((current) => ({ ...current, tasks: [...(current.tasks ?? []), { id: `task-${Date.now()}`, title, due, group: 'Upcoming', record: '', assignee: current.profile?.firstName ?? 'You' }] })); return true; },
    createWorkflowFromPrompt: (mode === 'full' || mode === 'task-assistant') ? (prompt) => { setModel((current) => ({ ...current, modules: current.modules?.map((item) => item.id === 'workflows' ? { ...item, records: [...item.records, { id: `workflow-${Date.now()}`, name: prompt, fields: {} }] } : item) })); return true; } : undefined,
    connectMeetingProvider: (mode === 'full' || mode === 'task-assistant') ? (providerId) => { setModel((current) => ({ ...current, home: current.home ? { ...current.home, meetings: current.home.meetings ? { ...current.home.meetings, connectedLabel: `${providerId === 'google' ? 'Google' : 'Microsoft'} account connected in preview` } : undefined } : undefined })); return true; } : undefined,
    askTaskAssistant: (mode === 'full' || mode === 'task-assistant') ? (question) => `${question}: ${model.tasks?.filter((task) => !task.done).length ?? 0} open tasks are listed below.` : undefined,
    createNote: mode === 'failed-note'
      ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); return false; }
      : (title, record) => { setModel((current) => ({ ...current, notes: [...(current.notes ?? []), { id: `note-${Date.now()}`, title, record, creator: current.profile?.firstName ?? 'You', created: 'Today' }] })); return true; },
    updateProfile: mode === 'failed-profile'
      ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 1000)); return false; }
      : (profile) => { setModel((current) => ({ ...current, profile })); return true; },
    ...(mode === 'full' || mode === 'task-assistant' || mode === 'failed-share' || mode === 'failed-favorite' || mode === 'failed-deletion' || mode === 'failed-export' ? {
      openShare: () => { setShareSaved(false); setShareError(false); setShareOpen(true); },
      openComments: () => true,
      openMoreActions: () => undefined,
      exportRecords: mode === 'failed-export' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 350)); return false; } : (objectId: string) => {
        const object = [...model.objects, ...(model.modules ?? [])].find((item) => item.id === objectId);
        if (!object) return false;
        const keys = ['name', ...object.columns.map((column) => column.key)];
        const csv = [keys.join(','), ...object.records.map((record) => keys.map((key) => JSON.stringify(key === 'name' ? record.name : record.fields[key] ?? '')).join(','))].join('\n');
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        link.download = `${object.id}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
        return true;
      },
      recordAction: (objectId: string, recordId: string, action: string) => {
        if (action !== 'favorite') return true;
        if (mode === 'failed-favorite') return false;
        setModel((current) => {
          const object = current.objects.find((item) => item.id === objectId);
          const record = object?.records.find((item) => item.id === recordId);
          if (!record) return current;
          if (current.favorites?.some((item) => item.id === record.id && item.collectionId === objectId)) return { ...current, favorites: current.favorites.filter((item) => item.id !== record.id || item.collectionId !== objectId) };
          return { ...current, favorites: [...(current.favorites ?? []), { id: record.id, label: record.name, meta: object?.singular, icon: object?.icon, collectionId: objectId }] };
        });
        return true;
      },
      switchWorkspace: (id: string) => setModel((current) => {
        const workspace = current.workspaces?.find((item) => item.id === id);
        return workspace ? { ...current, workspace: workspace.name, workspaceId: workspace.id, initials: workspace.initials, workspaceColor: workspace.color } : current;
      }),
      createWorkspace: (workspace) => { if (!workspace) return false; setModel((current) => ({ ...current, workspace: workspace.name, workspaceId: workspace.id, initials: workspace.initials, workspaceColor: workspace.color, workspaces: [...(current.workspaces ?? []), workspace] })); return true; },
      deleteWorkspace: mode === 'failed-deletion' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 350)); return false; } : (id: string) => { setModel((current) => {
        const workspaces = (current.workspaces ?? []).filter((item) => item.id !== id);
        const active = id === current.workspaceId ? workspaces[0] : workspaces.find((item) => item.id === current.workspaceId);
        return { ...current, workspaces, ...(active ? { workspace: active.name, workspaceId: active.id, initials: active.initials, workspaceColor: active.color } : {}) };
      }); return true; },
      createList: (label) => { if (!label) return false; setModel((current) => { const id = `list-${Date.now()}`; return { ...current, lists: [...(current.lists ?? []), { id, label }], modules: [...(current.modules ?? []), { id, label, singular: 'Item', icon: 'grid', columns: [{ key: 'status', label: 'Status' }, { key: 'owner', label: 'Owner' }, { key: 'updated', label: 'Updated at', kind: 'date' }], records: [], emptyState: { title: `No items in ${label}`, description: 'Add the first record when this list is ready.' } }] }; }); return true; },
      deleteList: mode === 'failed-deletion' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 350)); return false; } : (id: string) => { setModel((current) => ({ ...current, lists: (current.lists ?? []).filter((item) => item.id !== id), modules: current.modules?.filter((item) => item.id !== id) })); return true; },
      createChat: (label) => { if (!label) return false; setModel((current) => { const id = `chat-${Date.now()}`; return { ...current, chats: [...(current.chats ?? []), { id, label }], modules: [...(current.modules ?? []), { id, label, singular: 'Conversation', icon: 'mail', columns: [{ key: 'participant', label: 'Participant' }, { key: 'message', label: 'Last message' }, { key: 'updated', label: 'Updated at', kind: 'date' }], records: [], emptyState: { title: `No conversations in ${label}`, description: 'Start the first conversation when the team is ready.' } }] }; }); return true; },
      deleteChat: mode === 'failed-deletion' ? async () => { await new Promise((resolve) => window.setTimeout(resolve, 350)); return false; } : (id: string) => { setModel((current) => ({ ...current, chats: (current.chats ?? []).filter((item) => item.id !== id), modules: current.modules?.filter((item) => item.id !== id) })); return true; },
    } : {}),
  }} initialPage={resolvedInitialPage} />
  <div className="at-pack at-light">
    {shareSaved && <div className="at-framework__feedback"><AttioNotice tone="success" onDismiss={() => setShareSaved(false)}>Sharing settings updated</AttioNotice></div>}
    <AttioModal open={shareOpen} onClose={() => { if (!sharePending) setShareOpen(false); }} title="Share view" size="wide" footer={<><AttioButton disabled={sharePending} onClick={() => setShareOpen(false)}>Cancel</AttioButton><AttioButton variant="primary" disabled={sharePending} onClick={() => { void submitShare(); }}>Update access</AttioButton></>}>
      {shareError && <AttioNotice tone="error" onDismiss={() => setShareError(false)}>The action could not be completed. Please try again.</AttioNotice>}
      <div className="at-framework__flow-stack"><p>Choose who can open this view. The host application supplies the final permission check.</p><AttioSelect label="View access" value={shareAccess} options={['Workspace members', 'Invited people', 'Private']} onChange={setShareAccess}/><AttioField label="Share link">{(id) => <AttioInput id={id} readOnly value={`${window.location.href.split('#')[0]}#shared-view`}/>}</AttioField></div>
    </AttioModal>
  </div></>;
}
