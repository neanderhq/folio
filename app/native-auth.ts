'use client';
import {initializeApp,getApps} from 'firebase/app';
import {getAuth,connectAuthEmulator,setPersistence,browserSessionPersistence} from 'firebase/auth';
export async function nativeAuth(){
 const response=await fetch('/api/auth/config',{cache:'no-store'}),config=await response.json();
 if(!response.ok)throw new Error(config.error||'Company sign-in is unavailable.');
 const app=getApps().find(a=>a.name==='folio-company')||initializeApp({apiKey:config.apiKey,authDomain:config.authDomain,projectId:config.projectId},'folio-company');
 const auth=getAuth(app);auth.tenantId=config.tenantId;
 if(config.emulatorUrl&&!auth.emulatorConfig)connectAuthEmulator(auth,config.emulatorUrl,{disableWarnings:true});
 await setPersistence(auth,browserSessionPersistence);return auth;
}
