import { adminDb, adminRpc, getVerifiedSession } from '@/lib/admin/auth';
import { noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
function recentAuth(request: Request) {
  const token=request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  try {
    const payload=JSON.parse(Buffer.from(token!.split('.')[1],'base64url').toString()) as {auth_time?:unknown};
    return typeof payload.auth_time==='number' && payload.auth_time<=Date.now()/1000 && Date.now()/1000-payload.auth_time<=300;
  } catch { return false; }
}
async function snapshot(userId:string) {
  const [wallet,settings,state]=await Promise.all([
    adminDb<Array<{available_diamonds:string}>>(`diamond_wallets?select=available_diamonds&user_id=eq.${userId}&limit=1`),
    adminDb<Array<{diamonds_per_usdc:number}>>('withdrawal_settings?select=diamonds_per_usdc&id=eq.1&limit=1'),
    adminRpc<Record<string,unknown>|null>('get_account_deletion_request',{p_user_id:userId}),
  ]);
  const balance=wallet[0]?.available_diamonds??'0';
  const rate=settings[0]?.diamonds_per_usdc;
  let usdcEquivalent:string|null=null;
  if(rate&&Number.isSafeInteger(rate)&&rate>0){const micro=BigInt(balance)*1_000_000n/BigInt(rate);usdcEquivalent=`${micro/1_000_000n}.${String(micro%1_000_000n).padStart(6,'0')}`;}
  return {availableDiamonds:balance,usdcEquivalent,diamondsPerUsdc:rate??null,request:state?.request??null,blockers:Array.isArray(state?.blockers)?state.blockers:[]};
}
export async function GET(request:Request) {
  const session=await getVerifiedSession(request);
  if(!session)return Response.json({code:'AUTH_REQUIRED'},{status:401,headers});
  try{return Response.json(await snapshot(session.userId),{headers});}
  catch{return Response.json({code:'DELETION_STATUS_UNAVAILABLE'},{status:503,headers});}
}
export async function POST(request:Request) {
  const session=await getVerifiedSession(request);
  if(!session)return Response.json({code:'AUTH_REQUIRED'},{status:401,headers});
  if(!recentAuth(request))return Response.json({code:'RECENT_SIGN_IN_REQUIRED',message:'Sign in again, then submit the request within five minutes.'},{status:403,headers});
  let body:Record<string,unknown>;
  try{body=await request.json();}catch{return Response.json({code:'INVALID_REQUEST'},{status:400,headers});}
  if(body.confirmation!=='DELETE'||body.burnAcknowledged!==true||typeof body.acknowledgedBalance!=='string'||!/^\d{1,18}$/.test(body.acknowledgedBalance))return Response.json({code:'CONFIRMATION_REQUIRED'},{status:400,headers});
  try{
    const result=await adminRpc('request_account_deletion',{p_user_id:session.userId,p_acknowledged_balance:body.acknowledgedBalance,p_burn_acknowledged:true});
    return Response.json({request:result}, {headers});
  }catch{return Response.json({code:'REQUEST_NOT_ACCEPTED',message:'The balance changed or an earlier request has already been processed. Refresh and try again.'},{status:409,headers});}
}
