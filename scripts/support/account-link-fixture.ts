/** Isolated native account-code + workload metadata protocol fixture.
 * Real code issuance/redemption stays in the official Firebase Auth emulator.
 * Application code cannot call sendOobCode directly through this proxy. */
import {createServer,request as forwardRequest} from 'node:http';
export async function startAccountLinkFixture(upstreamPort:number,project:string,tenant:string,host='0.0.0.0'){
 if(!project.startsWith('demo-'))throw Error('Account-code fixture requires a demo identity project');
 const endpoint='/cloud/auth/account-link',expires=Math.floor(Date.now()/1000)+3600;
 const state={mode:'ready',metadataDenied:false,requests:0,issued:0,metadataRequests:0};
 const token=(audience:string)=>'fixture.'+Buffer.from(JSON.stringify({aud:audience,exp:expires})).toString('base64url')+'.signature';
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url||'/','http://'+req.headers.host),json=(status:number,value:object)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value))};
  if(url.pathname==='/computeMetadata/v1/instance/service-accounts/default/identity'){
   state.metadataRequests++;const audience=url.searchParams.get('audience');
   if(state.metadataDenied||req.headers['metadata-flavor']!=='Google'||audience!==url.origin+endpoint){res.writeHead(403,{'metadata-flavor':'Google'});res.end();return}
   res.writeHead(200,{'metadata-flavor':'Google'});res.end(token(audience));return;
  }
  if(url.pathname==='/__folio_account_link_control'){
   if(req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;const change=JSON.parse(raw);if(change.mode)state.mode=change.mode;if(change.metadataDenied!==undefined)state.metadataDenied=change.metadataDenied}
   json(200,state);return;
  }
  if(url.pathname.endsWith(':sendOobCode')){json(403,{error:{message:'PERMISSION_DENIED'}});return}
  if(url.pathname!==endpoint){
   const upstream=forwardRequest({host:'127.0.0.1',port:upstreamPort,path:req.url,method:req.method,headers:req.headers},result=>{res.writeHead(result.statusCode||502,result.headers);result.pipe(res)});
   upstream.on('error',()=>{res.writeHead(502);res.end()});req.pipe(upstream);return;
  }
  state.requests++;
  if(req.method!=='POST'||req.headers.authorization!=='Bearer '+token(url.origin+endpoint)){json(401,{status:'denied'});return}
  if(state.mode==='denied'){json(403,{status:'denied'});return}
  if(state.mode==='uncertain'){req.socket.destroy();return}
  if(state.mode==='malformed'){json(200,{status:'issued',code:null});return}
  try{
   let raw='';for await(const chunk of req)raw+=chunk;
   const {purpose,email,...other}=JSON.parse(raw),requestType=purpose==='verify'?'VERIFY_EMAIL':purpose==='reset'?'PASSWORD_RESET':null;
   if(!requestType||typeof email!=='string'||Object.keys(other).length){json(422,{status:'invalid_request'});return}
   const response=await fetch(`http://127.0.0.1:${upstreamPort}/identitytoolkit.googleapis.com/v1/projects/${project}/tenants/${tenant}/accounts:sendOobCode`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer owner'},body:JSON.stringify({requestType,email,returnOobLink:true})});
   const body=await response.json();if(!response.ok){json(body?.error?.message==='EMAIL_NOT_FOUND'?200:503,{status:body?.error?.message==='EMAIL_NOT_FOUND'?'no_action':'unavailable'});return}
   const code=new URL(body.oobLink).searchParams.get('oobCode');if(!code){json(503,{status:'unavailable'});return}
   state.issued++;json(200,{status:'issued',code});
  }catch{json(503,{status:'unavailable'})}
 });
 await new Promise<void>(r=>server.listen(0,host,r));const address=server.address();if(!address||typeof address==='string')throw Error('No account-code fixture port');
 return {server,state,url:`http://127.0.0.1:${address.port}`};
}
