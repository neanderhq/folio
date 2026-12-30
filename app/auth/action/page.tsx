'use client';
import {useEffect,useState,type FormEvent} from 'react';
import {applyActionCode,verifyPasswordResetCode,confirmPasswordReset} from 'firebase/auth';
import {nativeAuth} from '../../native-auth';
import {AppButton,AppInput} from '../../controls';
export default function AccountAction(){
 const [action,setAction]=useState<{mode:string;code:string;back:string}|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[done,setDone]=useState(false),[password,setPassword]=useState(''),[confirmation,setConfirmation]=useState('');
 useEffect(()=>{
  const params=new URLSearchParams(window.location.search),mode=params.get('mode')||'',code=params.get('oobCode')||'',invite=params.get('invite');
  if(!['verifyEmail','resetPassword'].includes(mode)||!code||code.length>2048||(invite&&!/^[A-Za-z0-9_-]{43}$/.test(invite))){setError('This link is invalid. Request a new email from Neander CRM.');return}
  setAction({mode,code,back:invite?'/?invite='+encodeURIComponent(invite):'/'});
 },[]);
 async function complete(event:FormEvent){
  event.preventDefault();if(!action||busy)return;setError('');
  if(action.mode==='resetPassword'&&(password.length<12||password!==confirmation)){setError('Use at least 12 characters and enter the same password twice.');return}
  setBusy(true);try{
   const auth=await nativeAuth();
   if(action.mode==='verifyEmail')await applyActionCode(auth,action.code);
   else {await verifyPasswordResetCode(auth,action.code);await confirmPasswordReset(auth,action.code,password)}
   setDone(true);setPassword('');setConfirmation('');setNotice(action.mode==='verifyEmail'?'Your email is verified. Sign in to continue.':'Your password has been reset. Sign in with your new password.');
   window.history.replaceState(null,'','/auth/action');
  }catch(error){
   const code=(error as {code?:string})?.code;
   setError(['auth/expired-action-code','auth/invalid-action-code','auth/user-disabled','auth/user-not-found'].includes(code||'')
    ?'This link has expired, was already used, or belongs to another environment. Request a new email from Neander CRM.'
    :code==='auth/weak-password'?'Choose a stronger password of at least 12 characters.'
    :'The account service could not be reached. Keep this page open and try again shortly.');
  }finally{setBusy(false)}
 }
 return <main className="authscreen"><section className="panel authbox company-entry account-action entry-stack"><div className="brand"><span className="brandmark">F</span>Neander CRM</div><h1>{action?.mode==='resetPassword'?'Reset your password':'Verify your email'}</h1><p className="muted">{action?.mode==='resetPassword'?'Choose a new password for your Neander CRM account.':'Confirm your email address before creating or joining a company workspace.'}</p>{error&&<p className="alert" role="alert">{error}</p>}{notice&&<p className="success" role="status">{notice}</p>}{!done&&action&&<form className="entry-stack" onSubmit={complete}>{action.mode==='resetPassword'&&<><label className="field">New password<AppInput type="password" autoComplete="new-password" required minLength={12} value={password} onChange={e=>setPassword(e.target.value)}/></label><label className="field">Confirm new password<AppInput type="password" autoComplete="new-password" required minLength={12} value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label></>}<AppButton className="primary" disabled={busy}>{busy?'Please wait…':action.mode==='resetPassword'?'Reset password':'Verify email'}</AppButton></form>}<a href={action?.back||'/'} className="textlink">{done?'Sign in to Neander CRM':'Return to Neander CRM'}</a></section></main>;
}
