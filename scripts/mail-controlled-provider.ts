// Verification-only fictional OAuth/Gmail HTTP provider. Never included in the app runtime.
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { GmailMessage } from '../server/mail-provider';
export async function controlledProvider(port=0,host='127.0.0.1') {
 const state={mailbox:'rep.cfv3@example.test',contact:'contact.cfv3@example.test',failPage:false,revoked:false,failRevoke:false,removeFirst:false,refreshes:0,lists:[] as string[],tokenDelay:0,failMessage:'',messageOverrides:{} as Record<string,{subject:string;internalDate:string}>};
 const codes=new Map<string,{redirect:string;challenge:string}>();
 const message=(id:string,labels=['Label_Review'],mime='text/plain',contact=state.contact):GmailMessage=>{
  const override=state.messageOverrides[id];
  return {
   id, labelIds:labels, internalDate:override?.internalDate??'1795600000000',
   payload:{
    mimeType:mime,
    headers:[
     {name:'From',value:`Fictional Contact <${contact}>`},
     {name:'To',value:state.mailbox},
     {name:'Subject',value:override?.subject??(id==='m1'?'CFV3 Review <script>fictional</script>':'CFV3 '+id)},
    ],
    body:{data:Buffer.from('Fictional plain-text body.\nPlease review the proposal.').toString('base64url')},
   },
  };
 };
 const server=createServer(async(req,res)=>{const u=new URL(req.url!,'http://localhost');let raw='';for await(const chunk of req)raw+=chunk;const json=(body:unknown,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
  if(u.pathname==='/control'&&req.method==='POST'){Object.assign(state,JSON.parse(raw));return json({ok:true});}
  if(u.pathname==='/authorize'){if(!u.searchParams.has('decision')){res.setHeader('content-type','text/html');const yes=new URL(u);yes.searchParams.set('decision','allow');const no=new URL(u);no.searchParams.set('decision','deny');return res.end(`<h1>Fictional controlled consent</h1><p>Test provider only. No Google account is involved.</p><a href="${yes.pathname+yes.search.replaceAll('&','&amp;')}">Allow fictional Gmail access</a><br><a href="${no.pathname+no.search.replaceAll('&','&amp;')}">Decline fictional access</a>`);}
   const redirect=u.searchParams.get('redirect_uri')!,target=new URL(redirect);target.searchParams.set('state',u.searchParams.get('state')!);if(u.searchParams.get('decision')==='deny')target.searchParams.set('error','access_denied');else{const code=randomUUID();codes.set(code,{redirect,challenge:u.searchParams.get('code_challenge')!});target.searchParams.set('code',code);}res.writeHead(302,{location:target.href});return res.end();}
  if(u.pathname==='/token'){if(state.tokenDelay)await new Promise(r=>setTimeout(r,state.tokenDelay));const b=new URLSearchParams(raw);if(b.get('grant_type')==='authorization_code'){const entry=codes.get(b.get('code')!);codes.delete(b.get('code')!);if(!entry||entry.redirect!==b.get('redirect_uri')||createHash('sha256').update(b.get('code_verifier')||'').digest('base64url')!==entry.challenge)return json({error:'invalid_grant'},400);return json({access_token:'fictional-access',refresh_token:'fictional-refresh',expires_in:30,token_type:'Bearer',scope:'https://www.googleapis.com/auth/gmail.readonly'});}state.refreshes++;if(state.revoked)return json({error:'invalid_grant'},400);return json({access_token:'fictional-refreshed',expires_in:3600,token_type:'Bearer'});}
  if(u.pathname==='/revoke')return json(state.failRevoke?{error:'unavailable'}:{},state.failRevoke?503:200);
  if(!req.headers.authorization?.startsWith('Bearer fictional-'))return json({error:'unauthorized'},401);
  if(u.pathname.endsWith('/profile'))return json({emailAddress:state.mailbox});
  if(u.pathname.endsWith('/labels'))return json({labels:[{id:'INBOX',name:'Inbox',type:'system'},{id:'Label_Review',name:'Pipeline Review',type:'user'},{id:'Label_Other',name:'Other private label',type:'user'}]});
  if(u.pathname.endsWith('/messages')){state.lists.push(u.search);if(u.searchParams.get('labelIds')!=='Label_Review'&&u.searchParams.get('labelIds')!=='Label_Other')return json({error:'label required'},400);if(u.searchParams.get('labelIds')==='Label_Other')return json({messages:[]});if(u.searchParams.get('pageToken')){if(state.failPage)return json({error:'rate limit'},429);return json({messages:[{id:'m3'},{id:'m4'},{id:'m5'},{id:'m6'}]});}return json({messages:state.removeFirst?[]:[{id:'m1'},{id:'m2'}],nextPageToken:'page-2'});}
  const id=u.pathname.split('/').at(-1)!;if(id===state.failMessage)return json({error:'temporary read failure'},503);if(id==='m1'||id==='m2')return json(message(id));if(id==='m3')return json(message(id,['Label_Review'],'text/html'));if(id==='m4')return json(message(id,['Label_Review'],'text/plain','unmatched@example.test'));if(id==='m5')return json(message(id,['Label_Review','SPAM']));if(id==='m6')return json(message(id,['INBOX']));return json({error:'missing'},404);
 });await new Promise<void>(resolve=>server.listen(port,host,resolve));return {state,origin:`http://127.0.0.1:${(server.address() as AddressInfo).port}`,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
if(process.argv.includes('--serve'))void controlledProvider(Number(process.env.CONTROLLED_MAIL_PORT||4350),'0.0.0.0').then(p=>console.log('Fictional controlled provider listening at '+p.origin));
