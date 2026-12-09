import { SESv2Client,SendEmailCommand } from '@aws-sdk/client-sesv2';
import { AccessError } from './access-error';
import { invitationMessage,accountMessage } from './email-template';
export function emailConfiguration(){
 const region=process.env.AWS_REGION,configurationSet=process.env.AWS_SES_CONFIGURATION_SET,from=process.env.NEANDER_EMAIL_FROM;
 if(!region||!configurationSet||!from)throw new AccessError('Invitation email is not configured. Neander must prepare managed email.',503);
 let endpoint:string|undefined;
 if(process.env.FOLIO_TEST_SES_ENDPOINT){const url=new URL(process.env.FOLIO_TEST_SES_ENDPOINT),origin=new URL(process.env.FOLIO_APP_URL||'https://invalid');if(process.env.FOLIO_TEST_PROVIDERS!=='1'||url.protocol!=='http:'||!['127.0.0.1','localhost','host.docker.internal'].includes(url.hostname)||!['127.0.0.1','localhost'].includes(origin.hostname))throw new AccessError('Email fixture is restricted to isolated loopback tests.',503);endpoint=url.origin}
 return {region,configurationSet,from,endpoint};
}
export {publicOrigin}from'./runtime-origin';
export async function sendInvitation(input:{email:string;workspace:string;role:string;url:string}){
 return sendMessage(input.email,invitationMessage(input));
}
export async function sendAccountEmail(purpose:'verify'|'reset',email:string,url:string){
 return sendMessage(email,accountMessage(purpose,email,url));
}
async function sendMessage(email:string,message:{subject:string;text:string;html:string}){
 const config=emailConfiguration();
 const client=new SESv2Client({region:config.region,...(config.endpoint?{endpoint:config.endpoint,credentials:{accessKeyId:'fictional-fixture',secretAccessKey:'fictional-fixture'}}:{}),maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}});
 try{const result=await client.send(new SendEmailCommand({FromEmailAddress:config.from,ConfigurationSetName:config.configurationSet,Destination:{ToAddresses:[email]},Content:{Simple:{Subject:{Data:message.subject,Charset:'UTF-8'},Body:{Text:{Data:message.text,Charset:'UTF-8'},Html:{Data:message.html,Charset:'UTF-8'}}}}}));if(!result.MessageId)throw new Error('MissingMessageId');return result.MessageId}finally{client.destroy()}
}
