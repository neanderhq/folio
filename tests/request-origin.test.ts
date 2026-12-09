import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POST } from '../app/api/auth/route';
import { sameOrigin } from '../server/auth';

test('managed public origin survives internal forwarding; headers cannot grant a foreign origin', () => {
 const previous = {url:process.env.FOLIO_APP_URL,fixtures:process.env.FOLIO_TEST_PROVIDERS};
 try {
  delete process.env.FOLIO_TEST_PROVIDERS;
  const expected = 'https://folio-fixture.preview-staging.neander.ai';
  process.env.FOLIO_APP_URL = expected;
  const request = (origin?:string,headers:Record<string,string>={}) => new Request('http://internal-next:3000/api/auth', {method:'POST',headers:{...(origin?{origin}:{}),...headers}});
  assert.doesNotThrow(() => sameOrigin(request(expected,{'x-forwarded-host':'internal-next:3000','x-forwarded-proto':'http'})));
  for (const origin of [undefined,'null','https://unrelated.example.test',expected+'.unrelated.example.test',expected+':444','http://folio-fixture.preview-staging.neander.ai']) {
   assert.throws(() => sameOrigin(request(origin,{'host':new URL(expected).host,'x-forwarded-host':new URL(expected).host,'x-forwarded-proto':'https'})), /Invalid request origin/);
  }
  delete process.env.FOLIO_APP_URL;
  assert.throws(() => sameOrigin(request(expected)), /not configured/);
  process.env.FOLIO_APP_URL = 'http://localhost:3488';process.env.FOLIO_TEST_PROVIDERS = '1';
  assert.doesNotThrow(() => sameOrigin(request('http://localhost:3488')));
  assert.throws(() => sameOrigin(request('http://localhost:9999')), /Invalid request origin/);
 } finally {
  if(previous.url===undefined)delete process.env.FOLIO_APP_URL;else process.env.FOLIO_APP_URL=previous.url;
  if(previous.fixtures===undefined)delete process.env.FOLIO_TEST_PROVIDERS;else process.env.FOLIO_TEST_PROVIDERS=previous.fixtures;
 }
});

test('legacy password actions are rejected without opening the workspace database', async t => {
 const previousOrigin=process.env.FOLIO_APP_URL,previousDatabase=process.env.DATABASE_URL;
 const origin='https://folio-fixture.preview-staging.neander.ai';
 process.env.FOLIO_APP_URL=origin;
 delete process.env.DATABASE_URL;
 t.after(()=>{
  if(previousOrigin===undefined)delete process.env.FOLIO_APP_URL;else process.env.FOLIO_APP_URL=previousOrigin;
  if(previousDatabase===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=previousDatabase;
 });

 for(const action of ['register','login']){
  const response=await POST(new Request(origin+'/api/auth',{
   method:'POST',
   headers:{origin,'content-type':'application/json'},
   body:JSON.stringify({action,email:'member@example.test',password:'fixture-only-password'}),
  }));
  assert.equal(response.status,400);
  assert.deepEqual(await response.json(),{error:'Invalid action.'});
  assert.equal(response.headers.get('set-cookie'),null);
 }
});
