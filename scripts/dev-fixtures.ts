import {loadEnvConfig}from'@next/env';import{spawn}from'node:child_process';import{withNativeFixtures}from'./support/runtime-fixtures';
loadEnvConfig(process.cwd());
if(!process.env.DATABASE_URL)throw new Error('Set DATABASE_URL to your disposable local PostgreSQL database.');
process.env.NEANDER_TEMPLATE_TEST_ORIGIN='http://127.0.0.1:3000';process.env.FOLIO_DEV_FIXTURES='1';
const run=(cmd:string,args:string[])=>new Promise<void>((resolve,reject)=>{const child=spawn(cmd,args,{stdio:'inherit',env:process.env});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error(cmd+' stopped '+code)))});
void withNativeFixtures(async()=>{console.log('Local fictional providers only; no live inbox or managed-service acceptance.');console.log('Official Auth emulator:',process.env.FIREBASE_AUTH_EMULATOR_HOST);console.log('Fictional SES inbox:',process.env.FOLIO_TEST_SES_ENDPOINT+'/messages');await run(process.execPath,['.neander/migrate.mjs']);await run(process.execPath,['scripts/initialize-template.mjs']);await run(process.execPath,['node_modules/next/dist/bin/next','dev','--hostname','127.0.0.1']);}).catch(error=>{console.error(error);process.exitCode=1});
