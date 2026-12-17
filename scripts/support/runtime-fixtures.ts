import { spawn,type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { startEmailFixture } from './native-fixtures';
import {startAccountLinkFixture} from './account-link-fixture';
import {controlledProvider} from '../mail-controlled-provider';
const freePort=()=>new Promise<number>((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const address=s.address();if(!address||typeof address==='string')return reject(Error('No port'));s.close(()=>resolve(address.port))})});
export async function withNativeFixtures(run:()=>Promise<void>, host = '0.0.0.0'){
 if(process.env.FOLIO_TEST_PROVIDERS==='1'){await run();return}
 const previous={...process.env},directory=mkdtempSync(join(tmpdir(),'folio-native-')),port=await freePort(),hub=await freePort(),logging=await freePort();
 const email=await startEmailFixture(0,host);let gmail:Awaited<ReturnType<typeof controlledProvider>>|undefined;let child:ChildProcess|undefined,accountLinks:Awaited<ReturnType<typeof startAccountLinkFixture>>|undefined;
 try{
  const config=join(directory,'firebase.json');writeFileSync(config,JSON.stringify({emulators:{auth:{host,port},hub:{host:'127.0.0.1',port:hub},logging:{host:'127.0.0.1',port:logging},ui:{enabled:false}}}));
  const project='demo-folio-'+Date.now();Object.assign(process.env,{FOLIO_TEST_PROVIDERS:'1',FOLIO_APP_URL:process.env.NEANDER_TEMPLATE_TEST_ORIGIN||'http://127.0.0.1:8080',FIREBASE_AUTH_EMULATOR_HOST:`127.0.0.1:${port}`,NEANDER_AUTH_PROJECT_ID:project,NEANDER_AUTH_TENANT_ID:'folio-fictional',NEANDER_AUTH_API_KEY:'fictional',NEANDER_AUTH_DOMAIN:project+'.firebaseapp.com',NEANDER_AUTH_PROVIDERS:'password',AWS_REGION:'us-east-1',AWS_SES_CONFIGURATION_SET:'folio-fictional',NEANDER_EMAIL_FROM:'Folio <invite@fictional.example.test>',FOLIO_TEST_SES_ENDPOINT:email.url});
  child=spawn(process.execPath,['node_modules/firebase-tools/lib/bin/firebase.js','emulators:start','--only','auth','--project',project,'--config',config],{stdio:['ignore','pipe','pipe'],env:{...process.env,FIREBASE_CLI_DISABLE_UPDATE_CHECK:'true'}});
  let logs='';child.stdout?.on('data',chunk=>{logs+=String(chunk);if(process.env.FOLIO_DEV_FIXTURES==='1')process.stdout.write(chunk)});child.stderr?.on('data',chunk=>{logs+=String(chunk);if(process.env.FOLIO_DEV_FIXTURES==='1')process.stderr.write(chunk)});
  const deadline=Date.now()+45000;let ready=false;while(Date.now()<deadline){if(child.exitCode!==null)throw Error('Official auth emulator stopped: '+logs.slice(-2000));try{const r=await fetch(`http://127.0.0.1:${port}/emulator/v1/projects/${project}/config`,{signal:AbortSignal.timeout(1000)});if(r.ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}if(!ready)throw Error('Official auth emulator unavailable: '+logs.slice(-2000));
  accountLinks=await startAccountLinkFixture(port,project,process.env.NEANDER_AUTH_TENANT_ID!,host);
  const accountLinkHost=new URL(accountLinks.url).host;
  Object.assign(process.env,{FIREBASE_AUTH_EMULATOR_HOST:accountLinkHost,NEANDER_AUTH_ACCOUNT_LINK_URL:accountLinks.url+'/cloud/auth/account-link',GCE_METADATA_HOST:accountLinkHost,GCE_METADATA_IP:accountLinkHost});
  gmail=await controlledProvider(0,host);process.env.FOLIO_UI_TEST_GMAIL_ORIGIN=gmail.origin;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  await run();
 }finally{if(child&&child.exitCode===null){child.kill('SIGINT');await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,5000))]);if(child.exitCode===null)child.kill('SIGKILL')}if(gmail)await gmail.close();if(accountLinks){accountLinks.server.closeAllConnections();await new Promise<void>(r=>accountLinks!.server.close(()=>r()))}await new Promise<void>(r=>email.server.close(()=>r()));rmSync(directory,{recursive:true,force:true});for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous)}
}
