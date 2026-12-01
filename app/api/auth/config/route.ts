import { authConfiguration } from '../../../../server/managed-identity';
export const dynamic='force-dynamic';
export function GET(){try{return Response.json({configured:true,...authConfiguration()},{headers:{'Cache-Control':'no-store'}})}catch{return Response.json({configured:false,error:'Company sign-in is not configured. Neander must prepare managed authentication.'},{status:503,headers:{'Cache-Control':'no-store'}})}}
