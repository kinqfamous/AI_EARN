import 'server-only';
import { adminDbConfig } from '@/lib/admin/auth';
import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';
import sharp from 'sharp';

// Keep multipart uploads within the deployment adapter's buffered binary limit.
export const blogMediaLimit=4*1024*1024;
export type BlogMedia={id:string;mime:'image/webp'|'image/jpeg'|'image/png';width:number;height:number;state:'ready'|'uploading'|'deleting'};

function imageFormat(bytes:Buffer) {
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return 'jpeg';
  if (bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP') return 'webp';
  return null;
}

export async function optimizeBlogImage(bytes:Buffer) {
  const format=imageFormat(bytes);
  if (!format||bytes.length>blogMediaLimit) throw new Error('BLOG_INVALID_MEDIA');
  try {
    const image=sharp(bytes,{limitInputPixels:30_000_000,failOn:'warning'}).timeout({seconds:8});
    const metadata=await image.metadata();
    if (metadata.format!==format||(metadata.pages??1)>1) throw new Error('BLOG_INVALID_MEDIA');
    const {data,info}=await image.rotate().resize({width:1920,height:1920,fit:'inside',withoutEnlargement:true})
      .webp({quality:84}).toBuffer({resolveWithObject:true});
    if (data.length>blogMediaLimit) throw new Error('BLOG_INVALID_MEDIA');
    return {data,width:info.width,height:info.height};
  } catch { throw new Error('BLOG_INVALID_MEDIA'); }
}

async function storageObject(id:string,method:'GET'|'POST'|'DELETE',bytes?:Buffer) {
  const config=adminDbConfig();
  if (!config.configured) throw new Error('BLOG_UNAVAILABLE');
  const path=method==='GET'?'object/authenticated':'object';
  return fetch(config.url+'/storage/v1/'+path+'/blog-media/'+encodeURIComponent(id),{
    method,cache:'no-store',redirect:'error',
    headers:{apikey:config.key,Authorization:'Bearer '+config.key,
      ...(bytes?{'Content-Type':'image/webp','x-upsert':'false'}:{})},
    body:bytes?new Uint8Array(bytes):undefined,
    signal:deadlineSignal(method==='GET'?REQUEST_DEADLINES.read:REQUEST_DEADLINES.mutation),
  });
}

export async function uploadBlogMedia(id:string,bytes:Buffer) {
  const result=await storageObject(id,'POST',bytes);
  if (!result.ok) throw new Error('BLOG_STORAGE_UPLOAD_FAILED');
}

export async function removeBlogMedia(id:string) {
  const result=await storageObject(id,'DELETE');
  if (!result.ok&&result.status!==404) throw new Error('BLOG_STORAGE_DELETE_FAILED');
}

export async function renderBlogMedia(request:Request,media:BlogMedia,isPublic:boolean) {
  const width=Number(new URL(request.url).searchParams.get('w'));
  const variant=[480,960,1440].includes(width)&&width<media.width?width:0;
  const headers:Record<string,string>={
    'Content-Type':variant?'image/webp':media.mime,
    'X-Content-Type-Options':'nosniff',
    'Cache-Control':isPublic?'public, max-age=0, must-revalidate':'private, no-store',
  };
  if (!isPublic) headers['X-Robots-Tag']='noindex, nofollow';
  if (isPublic) {
    const etag='"'+media.id+'-'+variant+'"';
    headers.ETag=etag;
    if (request.headers.get('if-none-match')?.split(',').map(key=>key.trim()).includes(etag))
      return new Response(null,{status:304,headers});
  }
  const result=await storageObject(media.id,'GET');
  if (!result.ok||!result.body) return new Response(null,{status:result.status===404?404:503,headers:{'Cache-Control':'no-store'}});
  if (!variant) return new Response(result.body,{headers});
  const reduced=await sharp(Buffer.from(await result.arrayBuffer()),{limitInputPixels:4_000_000})
    .timeout({seconds:5}).resize({width:variant,withoutEnlargement:true}).webp({quality:82}).toBuffer();
  return new Response(new Uint8Array(reduced),{headers});
}
