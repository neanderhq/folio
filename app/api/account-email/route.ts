import {NextResponse} from 'next/server';
import {sameOrigin,AccessError} from '../../../server/auth';
import {requestAccountEmail} from '../../../server/account-email';
import {readBodyText} from '../../../server/request-body';
export const dynamic='force-dynamic';
export async function POST(request:Request){
 try{
  sameOrigin(request);const raw=await readBodyText(request,24000,()=>new AccessError('Form too large.',413));
  let body;try{body=JSON.parse(raw)}catch{throw new AccessError('Invalid form.',400)}
  if(!body||typeof body!=='object'||Array.isArray(body))throw new AccessError('Invalid form.',400);
  return NextResponse.json(await requestAccountEmail(body),{headers:{'Cache-Control':'no-store'}});
 }catch(error){
  const known=error instanceof AccessError;
  return NextResponse.json({error:known?error.message:'Account email is temporarily unavailable. Try again later.'},{status:known?error.status:503,headers:{'Cache-Control':'no-store'}});
 }
}
