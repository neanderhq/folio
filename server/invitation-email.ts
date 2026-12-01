import { SESv2Client,SendEmailCommand } from '@aws-sdk/client-sesv2';
import { AccessError } from './access-error';
export function emailConfiguration(){
 const region=process.env.AWS_REGION,configurationSet=process.env.AWS_SES_CONFIGURATION_SET,from=process.env.NEANDER_EMAIL_FROM;
 if(!region||!configurationSet||!from)throw new AccessError('Invitation email is not configured. Neander must prepare managed email.',503);
 let endpoint:string|undefined;
 if(process.env.FOLIO_TEST_SES_ENDPOINT){const url=new URL(process.env.FOLIO_TEST_SES_ENDPOINT),origin=new URL(process.env.FOLIO_APP_URL||'https://invalid');if(process.env.FOLIO_TEST_PROVIDERS!=='1'||url.protocol!=='http:'||!['127.0.0.1','localhost','host.docker.internal'].includes(url.hostname)||!['127.0.0.1','localhost'].includes(origin.hostname))throw new AccessError('Email fixture is restricted to isolated loopback tests.',503);endpoint=url.origin}
 return {region,configurationSet,from,endpoint};
}
export {publicOrigin}from'./runtime-origin';
export async function sendInvitation(input:{email:string;workspace:string;role:string;url:string}){
 const config=emailConfiguration();
 const client=new SESv2Client({region:config.region,...(config.endpoint?{endpoint:config.endpoint,credentials:{accessKeyId:'fictional-fixture',secretAccessKey:'fictional-fixture'}}:{}),maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}});
 try{const result=await client.send(new SendEmailCommand({FromEmailAddress:config.from,ConfigurationSetName:config.configurationSet,Destination:{ToAddresses:[input.email]},Content:{Simple:{Subject:{Data:`Invitation to ${input.workspace} on Folio`,Charset:'UTF-8'},Body:{Text:{Data:`You were invited to ${input.workspace} as ${input.role}.\n\nSign in with ${input.email}, verify your email, then explicitly accept:\n${input.url}\n\nThis link expires in seven days. Ignore it if you did not expect an invitation. CRM records are shared within the company; personal captured email remains private.`,Charset:'UTF-8'}}}}}));if(!result.MessageId)throw new Error('MissingMessageId');return result.MessageId}finally{client.destroy()}
}
