import {readUpload} from './image-service.mjs';
import {attachmentMaxBytes,attachmentMaxMb,attachmentDocumentTypes,documentFileExtension} from './shared-core.mjs';

const validId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const officeParts={docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'};
const legacyOfficeStreams={doc:['worddocument'],xls:['workbook','book'],ppt:['powerpoint document']};
const json=(body,status)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});

function safeName(input){
 return String(input||'').normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069/\\]/g,'_').trim();
}
function zipEntries(bytes,archive=false){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const decoder=new TextDecoder();
 if(bytes.length<22)return null;
 const signature=view.getUint32(0,true);
 if(signature!==0x04034b50&&!(archive&&signature===0x06054b50))return null;
 for(let end=bytes.length-22;end>=Math.max(0,bytes.length-65557);end--){
  if(view.getUint32(end,true)!==0x06054b50||end+22+view.getUint16(end+20,true)!==bytes.length)continue;
  const count=view.getUint16(end+10,true),start=view.getUint32(end+16,true);
  if(view.getUint16(end+4,true)||view.getUint16(end+6,true)||view.getUint16(end+8,true)!==count||
     start+view.getUint32(end+12,true)!==end)return null;
  const names=new Set();
  let at=start;
  for(let i=0;i<count;i++){
   if(at+46>end||view.getUint32(at,true)!==0x02014b50)return null;
   const length=view.getUint16(at+28,true),next=at+46+length+view.getUint16(at+30,true)+view.getUint16(at+32,true);
   if(next>end||!archive&&(view.getUint16(at+8,true)&1))return null;
   names.add(decoder.decode(bytes.subarray(at+46,at+46+length)));
   at=next;
  }
  return at===end?names:null;
 }
 return null;
}

// Read only the directory of a compound Office file. Never execute or unpack its streams.
function compoundOfficeMatches(bytes,expectedNames){
 if(bytes.length<512||![0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1].every((byte,i)=>bytes[i]===byte))return false;
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const major=view.getUint16(26,true),shift=view.getUint16(30,true);
 if(view.getUint16(28,true)!==0xfffe||!((major===3&&shift===9)||(major===4&&shift===12)))return false;
 const sectorSize=2**shift,sectorCount=Math.floor(bytes.length/sectorSize)-1;
 const u32=offset=>view.getUint32(offset,true);
 const fatCount=u32(44),difatCount=u32(72),fat=[];
 const endOfChain=0xfffffffe,freeSector=0xffffffff;
 if(bytes.length%sectorSize||fatCount===0||fatCount>sectorCount||difatCount>sectorCount)return false;
 const seenFat=new Set();
 const addFatSector=sector=>{
  if(sector===freeSector)return true;
  if(sector>=sectorCount||fat.length===fatCount||seenFat.has(sector))return false;
  seenFat.add(sector);fat.push(sector);return true;
 };
 for(let offset=76;offset<512;offset+=4)if(!addFatSector(u32(offset)))return false;
 let difat=u32(68);
 const seenDifat=new Set();
 for(let i=0;i<difatCount;i++){
  if(difat>=sectorCount||seenDifat.has(difat))return false;
  seenDifat.add(difat);
  const offset=(difat+1)*sectorSize;
  for(let word=0;word<sectorSize-4;word+=4)if(!addFatSector(u32(offset+word)))return false;
  difat=u32(offset+sectorSize-4);
 }
 if(fat.length!==fatCount)return false;
 const entriesPerFat=sectorSize/4,seenDirectory=new Set(),decoder=new TextDecoder('utf-16le');
 let directory=u32(48),matched=false;
 if(directory>=sectorCount||bytes[(directory+1)*sectorSize+66]!==5)return false;
 while(directory!==endOfChain){
  const fatSector=fat[Math.floor(directory/entriesPerFat)];
  if(directory>=sectorCount||fatSector===undefined||seenDirectory.has(directory))return false;
  seenDirectory.add(directory);
  const offset=(directory+1)*sectorSize;
  for(let entry=offset;entry<offset+sectorSize;entry+=128){
   const kind=bytes[entry+66];
   if(kind!==1&&kind!==2)continue;
   const length=view.getUint16(entry+64,true);
   if(length<4||length>64||length%2||view.getUint16(entry+length-2,true)!==0)return false;
   const name=decoder.decode(bytes.subarray(entry,entry+length-2)).toLowerCase();
   if(['vba','macros','_vba_project','_vba_project_cur','vba project'].includes(name))return false;
   if(kind===2&&expectedNames.includes(name)&&u32(entry+120)>0)matched=true;
  }
  directory=u32((fatSector+1)*sectorSize+(directory%entriesPerFat)*4);
 }
 return matched;
}

function validText(bytes,encodings){
 return encodings.some(encoding=>{
  try{return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(new TextDecoder(encoding,{fatal:true}).decode(bytes))}catch{return false}
 });
}

function matchesFormat(bytes,extension){
 if(!bytes.length)return false;
 if(extension==='pdf')return [37,80,68,70,45].every((byte,i)=>bytes[i]===byte);
 if(extension==='txt'||extension==='md')return validText(bytes,['utf-8']);
 if(extension==='csv'){
  if(bytes[0]===0xff&&bytes[1]===0xfe)return validText(bytes,['utf-16le']);
  if(bytes[0]===0xfe&&bytes[1]===0xff)return validText(bytes,['utf-16be']);
  return validText(bytes,['utf-8','gb18030']);
 }
 if(extension==='zip')return zipEntries(bytes,true)!==null;
 if(Object.hasOwn(legacyOfficeStreams,extension))return compoundOfficeMatches(bytes,legacyOfficeStreams[extension]);
 const entries=zipEntries(bytes);
 return entries?.has('[Content_Types].xml')&&entries.has(officeParts[extension])&&
  ![...entries].some(name=>/(?:^|\/)vbaProject\.bin$/i.test(name));
}

export function documentIsLinked(state,id){
 return ['announcements','feedback'].some(key=>state[key]?.some(row=>!row.deletedAt&&row.documents?.some(file=>file.id===id)));
}

export async function serveDocuments(request,storage,isLinked){
 if(!storage)return json({error:'文件存储尚未连接'},503);
 const url=new URL(request.url);
 try{
  if(request.method==='GET'){
   const id=url.searchParams.get('id')||'';
   if(!validId.test(id)||!await isLinked(id))return json({error:'附件不存在或已移除'},404);
   const file=await storage.get(id);
   const extension=documentFileExtension(file?.name);
   if(!file||!Object.hasOwn(attachmentDocumentTypes,extension))return json({error:'附件不存在或已移除'},404);
   const filename=encodeURIComponent(safeName(file.name)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
   return new Response(file.body,{headers:{
    'Content-Type':attachmentDocumentTypes[extension],'Content-Disposition':`attachment; filename="attachment.${extension}"; filename*=UTF-8''${filename}`,
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"
   }});
  }
  if(request.method!=='POST')return json({error:'不支持此操作'},405);
  if(request.headers.get('origin')!==url.origin||request.headers.get('x-yhwork-edit')!=='public-workspace'){
   return json({error:'请从工作台上传附件'},403);
  }
  const name=safeName(url.searchParams.get('name'));
  const extension=documentFileExtension(name);
  if(name.length>180||!Object.hasOwn(attachmentDocumentTypes,extension))return json({error:'请选择 PPT/PPTX、Word、Excel、PDF、CSV、TXT、MD 或 ZIP 文件'},415);
  const bytes=await readUpload(request,attachmentMaxBytes);
  if(!bytes)return json({error:`每个文件最多 ${attachmentMaxMb} MB`},413);
  if(!matchesFormat(bytes,extension))return json({error:'文件为空、已损坏或与扩展名不符'},415);
  const id=crypto.randomUUID();
  await storage.put(id,bytes,name);
  return json({id,name,size:bytes.length},201);
 }catch{return json({error:'暂时无法处理附件，请稍后重试'},503)}
}
