import assert from 'node:assert/strict';
import { test } from 'node:test';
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
