import { fixtureToken } from './support/auth-fixture';
import { withNativeFixtures } from './support/runtime-fixtures';
import assert from 'node:assert/strict';
import { execFileSync,spawn,type SpawnOptions } from 'node:child_process';
import { randomUUID,randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync,chmodSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim();
const runFile=(command:string,args:string[],options:SpawnOptions={})=>new Promise<void>((resolve,reject)=>{const child=spawn(command,args,{stdio:'inherit',...options});child.once('error',reject);child.once('exit',(code,signal)=>code===0?resolve():reject(new Error(`${command} failed: ${code??signal}`)))});
type Account = { cookie: string; workspace: string; user: string };
type Records = { companies: { id: number; name: string; version: number }[]; people: { id: number; companyId: number }[]; deals: { id: number; companyId: number; personId: number }[]; notes: unknown[]; tasks: unknown[] };

async function main() {
  const image = process.env.NEANDER_TEMPLATE_IMAGE, database = process.env.DATABASE_URL;
  assert(image && database, 'Run through neander-template verify with a disposable PostgreSQL database.');
  const origin = new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN ?? 'http://127.0.0.1:8080');
  assert(origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname));
  const containerDatabase = new URL(database);
  if (['localhost', '127.0.0.1', '[::1]'].includes(containerDatabase.hostname)) containerDatabase.hostname = 'host.docker.internal';
  const name = `attio-template-${randomUUID()}`, directory = mkdtempSync(join(tmpdir(), 'attio-template-'));
  const bundle = join(directory, 'environment');
  const testNames=['FOLIO_TEST_PROVIDERS','FOLIO_APP_URL','FIREBASE_AUTH_EMULATOR_HOST','NEANDER_AUTH_PROJECT_ID','NEANDER_AUTH_TENANT_ID','NEANDER_AUTH_API_KEY','NEANDER_AUTH_DOMAIN','NEANDER_AUTH_PROVIDERS','NEANDER_AUTH_ACCOUNT_LINK_URL','GCE_METADATA_HOST','GCE_METADATA_IP','AWS_REGION','AWS_SES_CONFIGURATION_SET','NEANDER_EMAIL_FROM','FOLIO_TEST_SES_ENDPOINT'];
  const testEnvironment=testNames.map(name=>{let value=process.env[name]||'';if(['FIREBASE_AUTH_EMULATOR_HOST','FOLIO_TEST_SES_ENDPOINT','NEANDER_AUTH_ACCOUNT_LINK_URL','GCE_METADATA_HOST','GCE_METADATA_IP'].includes(name))value=value.replace('127.0.0.1','host.docker.internal');return name+'='+value}).join('\n');
  writeFileSync(bundle, `DATABASE_URL=${containerDatabase}\n${testEnvironment}\n`, { mode: 0o444 });
  const client = new Client({ connectionString: database });
  const workspaceIds: string[] = [], userIds: string[] = [];
  let started = false;
  const upgradeName='folio_upgrade_'+randomUUID().replaceAll('-','');
  let upgradeCreated=false;
  try {
    await client.connect();
    const emulated = process.arch === 'arm64' && docker('image', 'inspect', '--format', '{{.Architecture}}', image) === 'amd64';
    const start = () => {
      docker('run', '--detach', '--name', name, ...(emulated ? ['--env', 'NODE_OPTIONS=--jitless'] : []), '--add-host', 'host.docker.internal:host-gateway', '--publish', `127.0.0.1:${origin.port || '80'}:8080`, '--mount', `type=bind,source=${bundle},target=/run/secrets/neander_environment,readonly`, image);
      started = true;
    };
    const request = async (path: string, account?: Account, body?: object, method = body ? 'POST' : 'GET', status = 200) => {
      const response = await fetch(new URL(path, origin), { method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000), headers: { connection: 'close', ...(body ? { origin: origin.origin, 'content-type': 'application/json' } : {}), ...(account ? { cookie: account.cookie, 'x-workspace-id': account.workspace } : {}) } });
      assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`);
      return response;
    };
    const ready = async () => {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        try { const response = await fetch(new URL('/api/health', origin), { signal: AbortSignal.timeout(2000), headers: { connection: 'close' } }); const ok = response.ok; await response.body?.cancel(); if (ok) return; } catch {}
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      throw new Error('Built image did not become ready within 60 seconds.');
    };
    const register = async (label: string, examples = true) => {
      const email=`${label}-${randomUUID()}@example.test`,password=randomUUID();
      const response=await request('/api/auth',undefined,{action:'session',idToken:await fixtureToken(email,password,true)});
      const cookie = response.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
      assert(cookie.includes('ledger_session='));
      const me = await (await request('/api/auth', { cookie, workspace: '', user: '' })).json();
      const provisional={cookie,workspace:'',user:me.user.id};
      const created=await (await request('/api/auth',provisional,{action:'createWorkspace',name:`Fictional ${label}`,examples},'POST',201)).json();
      const account={...provisional,workspace:created.workspace.id};
      workspaceIds.push(account.workspace); userIds.push(account.user);
      return account;
    };
    const records = async (account: Account) => await (await request('/api/crm', account)).json() as Records;
    start(); await ready();
    for (const [path, limit] of [['/api/auth', 24_000], ['/api/account-email', 24_000], ['/api/invitations', 4_096]] as const) {
      const oversized = Buffer.from(JSON.stringify({ extra: ' '.repeat(limit) }));
      const upload = httpRequest(new URL(path, origin), {
        method: 'POST', signal: AbortSignal.timeout(8_000),
        headers: { origin: origin.origin, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      });
      try {
        const reply = new Promise<{ status?: number; body: string }>((resolve, reject) => {
          upload.once('error', reject);
          upload.once('response', response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.once('error', reject);
            response.once('end', () => resolve({ status: response.statusCode, body }));
          });
        });
        upload.write(oversized.subarray(0, limit / 2));
        upload.write(oversized.subarray(limit / 2));
        const tooLarge = await reply;
        assert.equal(tooLarge.status, 413, path + ' rejects the form before the fixture upload ends');
        assert.deepEqual(JSON.parse(tooLarge.body), { error: 'Form too large.' });
      } finally {
        upload.destroy();
      }
    }
    await request('/api/health');
    await runFile('python3', ['scripts/test_entrypoint.py'], { stdio: 'inherit', env: { ...process.env, ...(emulated ? { DOCKER_DEFAULT_PLATFORM: 'linux/amd64', NEANDER_TEMPLATE_EMULATED: '1' } : {}) } });
    await runFile('python3', ['scripts/smoke.py', origin.origin], { stdio: 'inherit' });
    if(process.env.NEANDER_TEMPLATE_BROWSER_TESTS==='1')await runFile('node',['--import','tsx','scripts/check-email-quality.ts'],{stdio:'inherit',timeout:180000,env:{...process.env}});
    if(process.env.NEANDER_TEMPLATE_BROWSER_TESTS==='1')await runFile('node',['--import','tsx','scripts/check-company-entry-ui.ts'],{stdio:'inherit',timeout:180000,env:{...process.env,NEANDER_TEMPLATE_UI_ORIGIN:origin.origin}});
    if(process.env.NEANDER_TEMPLATE_BROWSER_TESTS==='1')await runFile('node',['--import','tsx','scripts/check-account-action-ui.ts'],{stdio:'inherit',timeout:180000,env:{...process.env,NEANDER_TEMPLATE_UI_ORIGIN:origin.origin}});
    if(process.env.NEANDER_TEMPLATE_BROWSER_TESTS==='1')await runFile('node',['--import','tsx','scripts/check-core-ui.ts'],{stdio:'inherit',timeout:180000,env:{...process.env,NEANDER_TEMPLATE_UI_ORIGIN:origin.origin}});
    if(process.env.NEANDER_TEMPLATE_BROWSER_TESTS==='1')await runFile('node',['--import','tsx','scripts/check-pipelines-ui.ts'],{stdio:'inherit',timeout:180000,env:{...process.env,NEANDER_TEMPLATE_UI_ORIGIN:origin.origin}});
    if (process.env.NEANDER_TEMPLATE_BROWSER_TESTS === '1') {
      await runFile('node', ['--import', 'tsx', 'scripts/check-record-editor-ui.ts'], {
        stdio: 'inherit', timeout: 180_000,
        env: { ...process.env, NEANDER_TEMPLATE_UI_ORIGIN: origin.origin },
      });
    }
    if (process.env.NEANDER_TEMPLATE_BROWSER_TESTS === '1') {
      const evidence=process.env.NEANDER_TEMPLATE_UI_EVIDENCE;
      await runFile('node',['--import','tsx','scripts/check-selected-features-ui.ts'],{stdio:'inherit',timeout:180000,env:{...process.env,NEANDER_TEMPLATE_UI_ORIGIN:origin.origin,...(evidence?{NEANDER_TEMPLATE_UI_EVIDENCE:join(evidence,'gmail-unconfigured')}:{})}});
      // The configured UI must exercise actual OAuth/label/sync/recovery, not
      // silently pass through only the unconfigured branch. Keep both checks.
      const controlled=process.env.FOLIO_UI_TEST_GMAIL_ORIGIN;assert(controlled,'Owned fictional Gmail protocol provider is required');
      const gmail={FOLIO_GOOGLE_CLIENT_ID:'fictional-client',FOLIO_GOOGLE_CLIENT_SECRET:'fictional-secret',FOLIO_GOOGLE_REDIRECT_URI:origin.origin+'/api/mail/callback',FOLIO_MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),FOLIO_MAIL_CONTROLLED_PROVIDER:'1',FOLIO_MAIL_TEST_TRANSPORT_ORIGIN:controlled.replace('127.0.0.1','host.docker.internal'),FOLIO_MAIL_TEST_AUTH_ORIGIN:controlled};
      docker('rm','--force','--volumes',name);started=false;chmodSync(bundle,0o600);writeFileSync(bundle,`DATABASE_URL=${containerDatabase}\n${testEnvironment}\n${Object.entries(gmail).map(([key,value])=>key+'='+value).join('\n')}\n`);chmodSync(bundle,0o444);start();await ready();
      await runFile('node',['--import','tsx','scripts/check-selected-features-ui.ts'],{stdio:'inherit',timeout:180000,env:{...process.env,NEANDER_TEMPLATE_UI_ORIGIN:origin.origin,FOLIO_REQUIRE_CONFIGURED_MAIL_UI:'1',...(evidence?{NEANDER_TEMPLATE_UI_EVIDENCE:join(evidence,'gmail-configured')}:{})}});
    }
    await client.query(`CREATE DATABASE ${upgradeName}`);upgradeCreated=true;
    const upgradeDatabase=new URL(database);upgradeDatabase.pathname='/'+upgradeName;
    await runFile('node',['--import','tsx','scripts/check-onboarding-upgrade.ts'],{stdio:'inherit',timeout:150000,env:{...process.env,DATABASE_URL:upgradeDatabase.href,FOLIO_UPGRADE_EMPTY_DATABASE:'1'}});
    await request('/api/crm', undefined, undefined, 'GET', 401);
    // Existing/ordinary workspaces are unaffected; disabling initialization survives retries.
    await client.query("UPDATE crm_template_settings SET enabled=false WHERE id='attio-starter-v1'");
    await runFile('node', ['--import', 'tsx', 'scripts/check-crm-api.ts'], { stdio: 'inherit', timeout: 120_000 });
    await runFile('node', ['--import', 'tsx', '--test', 'tests/crm-capacity.test.ts'], { stdio: 'inherit', timeout: 120_000 });
    await runFile('node', ['--import', 'tsx', 'scripts/check-followups.ts'], { stdio: 'inherit', timeout: 120_000 });
    await runFile('node', ['--import', 'tsx', 'scripts/check-business-views.ts'], { stdio: 'inherit', timeout: 120_000 });
    await runFile('node', ['--import', 'tsx', 'scripts/check-mail.ts'], { stdio: 'inherit', timeout: 120_000 });
    await runFile('node', ['--import', 'tsx', '--test', 'tests/mail-lease.test.ts'], { stdio: 'inherit', timeout: 120_000 });
    for(const suite of ['check-csv-api','check-custom-fields','check-lists-api','check-productivity','check-record-edits','check-record-lifecycle','check-reports-api','check-company-onboarding','check-account-email'])await runFile('node',['--import','tsx',`scripts/${suite}.ts`],{stdio:'inherit',timeout:150000});
    const existing = await register('existing',false);
    await runFile('node', ['scripts/initialize-template.mjs'], { stdio: 'inherit' });
    assert.equal((await client.query("SELECT enabled FROM crm_template_settings WHERE id='attio-starter-v1'")).rows[0].enabled, false);
    await client.query("UPDATE crm_template_settings SET enabled=true WHERE id='attio-starter-v1'");
    const owner = await register('owner'), other = await register('other');
    const seeded = await records(owner);
    assert.equal(seeded.companies.length, 3); assert.equal(seeded.people.length, 3); assert.equal(seeded.deals.length, 3); assert.equal(seeded.notes.length, 3); assert.equal(seeded.tasks.length, 3);
    assert(seeded.companies.every(item => item.name.endsWith('(demo)')));
    assert(seeded.people.every(person => seeded.companies.some(company => company.id === person.companyId)));
    assert(seeded.deals.every(deal => seeded.people.some(person => person.id === deal.personId && person.companyId === deal.companyId)));
    assert.equal((await records(existing)).companies.length, 0, 'Initialization must not add examples to an existing workspace.');
    await request('/api/crm', { ...other, workspace: owner.workspace }, undefined, 'GET', 404);
    const company = seeded.companies.find(item => item.name === 'Northstar Studio (demo)')!;
    assert(company);
    await request('/api/crm', owner, { type: 'company', id: company.id, version: company.version, name: 'My renamed company' }, 'PATCH');
    await request('/api/crm', { ...other, workspace: owner.workspace }, { type: 'company', id: company.id, version: 2, name: 'Unauthorized' }, 'PATCH', 404);
    const deletedNote = (await (await request('/api/crm', owner)).json()).notes[0];
    await request('/api/crm', owner, { type: 'note', id: deletedNote.id, version: deletedNote.version }, 'DELETE');
    await runFile('node', ['scripts/initialize-template.mjs'], { stdio: 'inherit' });
    await runFile('node', ['--import', 'tsx', 'scripts/seed.ts'], { stdio: 'inherit', env: { ...process.env, DEMO_WORKSPACE_ID: owner.workspace } });
    docker('rm', '--force', '--volumes', name); started = false;
    start(); await ready();
    const persisted = await records(owner);
    assert.equal(persisted.companies.length, 3);
    assert(persisted.companies.some(item => item.id === company.id && item.name === 'My renamed company'));
    assert.equal(persisted.notes.length, 2, 'Retry must not recreate deleted sample records.');
    assert.equal((await records(other)).companies.filter(item => item.name === 'My renamed company').length, 0);
    assert.equal((await records(existing)).companies.length, 0);
    const additional = await (await request('/api/auth', owner, { action: 'createWorkspace', name: 'Second private workspace', examples: true }, 'POST', 201)).json();
    workspaceIds.push(additional.workspace.id);
    assert.equal((await records({ ...owner, workspace: additional.workspace.id })).companies.length, 3);
    const emptyWorkspace=await (await request('/api/auth',owner,{action:'createWorkspace',name:'Empty private workspace'},'POST',201)).json();
    workspaceIds.push(emptyWorkspace.workspace.id);
    assert.equal((await records({...owner,workspace:emptyWorkspace.workspace.id})).companies.length,0,'Default remains empty after restart.');
    console.log('Verified production image: static assets, literal secrets, seeded private signup/workspaces, isolation, persistent edits/deletion, initialization retry and container replacement.');
  } catch (error) {
    if (started) console.error(docker('logs', '--tail', '50', name));
    throw error;
  } finally {
    if (started) docker('rm', '--force', '--volumes', name);
    rmSync(directory, { recursive: true, force: true });
    // Delete only the verification identities/workspaces, never other database rows.
    if (workspaceIds.length) for (const table of ['record_changes', 'crm_notifications', 'tasks', 'notes', 'deal_stage_events', 'deals', 'people', 'companies', 'crm_workspace_seeds', 'crm_memberships', 'crm_workspaces']) {
      await client.query(`DELETE FROM ${table} WHERE ${table === 'crm_workspaces' ? 'id' : 'workspace_id'} = ANY($1::uuid[])`, [workspaceIds]);
    }
    if (userIds.length) { await client.query('DELETE FROM crm_sessions WHERE user_id = ANY($1::uuid[])', [userIds]); await client.query('DELETE FROM crm_users WHERE id = ANY($1::uuid[])', [userIds]); }
    if(upgradeCreated)await client.query(`DROP DATABASE ${upgradeName} WITH (FORCE)`);
    await client.end();
  }
}
withNativeFixtures(main).catch(error => { console.error(error); process.exitCode = 1; });
