import {attachmentMaxBytes,attachmentMaxMb} from './shared-core.mjs';

const validId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const contentTypes=['image/png','image/jpeg','image/webp'];
const json=(body,status)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

export function imageContentType(bytes){
 const at=(offset,signature)=>signature.every((byte,i)=>bytes[offset+i]===byte);
 if(at(0,[137,80,78,71,13,10,26,10]))return 'image/png';
 if(at(0,[255,216,255]))return 'image/jpeg';
 if(at(0,[82,73,70,70])&&at(8,[87,69,66,80]))return 'image/webp';
 return '';
}

export async function readUpload(request,maxBytes){
 if(Number(request.headers.get('content-length'))>maxBytes||!request.body)return null;
 const reader=request.body.getReader();
 const chunks=[];
 let size=0;
 for(;;){
  const {done,value}=await reader.read();
  if(done)break;
  size+=value.length;
  if(size>maxBytes){await reader.cancel();return null}
  chunks.push(value);
 }
 const bytes=new Uint8Array(size);
 let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
 return bytes;
}

export async function serveImages(request,storage){
 if(!storage)return json({error:'图片存储尚未连接'},503);
 const url=new URL(request.url);
 try{
  if(request.method==='GET'){
   const id=url.searchParams.get('id')||'';
   if(!validId.test(id))return json({error:'图片不存在'},404);
   const image=await storage.get(id);
   if(!image||!contentTypes.includes(image.contentType))return json({error:'图片不存在'},404);
   return new Response(image.body,{headers:{
    'Content-Type':image.contentType,'Cache-Control':'private, max-age=3600',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"
   }});
  }
  if(request.method!=='POST')return json({error:'不支持此操作'},405);
  if(request.headers.get('origin')!==url.origin||request.headers.get('x-yhwork-edit')!=='public-workspace'){
   return json({error:'请从工作台上传图片'},403);
  }
  const bytes=await readUpload(request,attachmentMaxBytes);
  if(!bytes)return json({error:`每张图片最多 ${attachmentMaxMb} MB`},413);
  const contentType=imageContentType(bytes);
  if(!contentType||contentType!==request.headers.get('content-type'))return json({error:'请选择 JPG、PNG 或 WebP 图片'},415);
  const id=crypto.randomUUID();
  await storage.put(id,bytes,contentType);
  return json({id},201);
 }catch{
  return json({error:'暂时无法处理图片，请稍后重试'},503);
 }
}
