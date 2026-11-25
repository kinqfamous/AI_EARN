import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic='force-dynamic';
export async function GET(request:Request){
 const staff=await getManagementContext(request); if(!staff||staff.role!=='super_admin')return Response.json({code:'ADMIN_REQUIRED'},{status:403,headers:noStoreHeaders()});
 try{return Response.json({requests:await adminRpc('admin_list_account_deletion_requests',{p_actor:staff.userId})},{headers:noStoreHeaders()});}
 catch{return Response.json({code:'DELETION_QUEUE_UNAVAILABLE'},{status:503,headers:noStoreHeaders()});}
}
export async function POST(request:Request){
 const staff=await getManagementContext(request); if(!staff||staff.role!=='super_admin')return Response.json({code:'ADMIN_REQUIRED'},{status:403,headers:noStoreHeaders()});
 if(!staff.aal2)return Response.json({code:'MFA_REQUIRED'},{status:403,headers:noStoreHeaders()});
 let body:Record<string,unknown>;try{body=await request.json();}catch{return Response.json({code:'INVALID_REQUEST'},{status:400,headers:noStoreHeaders()});}
 if(typeof body.requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(body.requestId))return Response.json({code:'INVALID_REQUEST'},{status:400,headers:noStoreHeaders()});
 try{return Response.json(await adminRpc('admin_approve_account_deletion',{p_actor:staff.userId,p_request_id:body.requestId}),{headers:noStoreHeaders()});}
 catch{return Response.json({code:'APPROVAL_FAILED'},{status:409,headers:noStoreHeaders()});}
}
