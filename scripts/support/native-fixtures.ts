/** Fictional provider fixture. No live identity, inbox or AWS credentials. */
import { createServer } from 'node:http';
export async function startEmailFixture(port=0,host='127.0.0.1'){
 const state={mode:'success',messages:[] as {MessageId:string;input:any}[]};
 const server=createServer(async(req,res)=>{let text='';for await(const chunk of req)text+=chunk;res.setHeader('content-type','application/json');
  if(req.url==='/control'&&req.method==='POST'){state.mode=JSON.parse(text).mode;res.end('{}');return}
  if(req.url==='/messages'&&req.method==='GET'){res.end(JSON.stringify(state.messages));return}
  if(req.url!=='/v2/email/outbound-emails'||req.method!=='POST'){res.writeHead(404);res.end('{}');return}
  const input=JSON.parse(text);if(input.FromEmailAddress!=='Folio <invite@fictional.example.test>'||input.ConfigurationSetName!=='folio-fictional'||!req.headers.authorization?.includes('Credential=fictional-fixture/')){res.writeHead(400);res.end(JSON.stringify({message:'Invalid fixture SES contract'}));return}
  if(state.mode==='reject'){res.writeHead(400,{'x-amzn-errortype':'MessageRejected'});res.end(JSON.stringify({message:'Fictional rejection'}));return}
  const MessageId=`fictional-ses-${state.messages.length+1}`;state.messages.push({MessageId,input});
  if(state.mode==='uncertain'){req.socket.destroy();return}
  res.end(JSON.stringify({MessageId}));
 });await new Promise<void>(r=>server.listen(port,host,r));const address=server.address();if(!address||typeof address==='string')throw new Error('No fixture port');return {server,state,url:`http://127.0.0.1:${address.port}`};
}
