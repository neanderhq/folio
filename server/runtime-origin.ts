import {AccessError}from'./access-error';
/** Provisioned deployment origin; fixtures may use an explicit loopback origin. */
export function publicOrigin(){
 const value=process.env.FOLIO_APP_URL;if(!value)throw new AccessError('The workspace address is not configured.',503);
 let url:URL;try{url=new URL(value)}catch{throw new AccessError('The workspace address is invalid.',503)}
 if(url.protocol!=='https:'&&!(process.env.FOLIO_TEST_PROVIDERS==='1'&&url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))throw new AccessError('The workspace address must use HTTPS.',503);
 return url.origin;
}
