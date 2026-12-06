import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {openDatabase,snapshot} from './database.mjs';
import {serveState} from './lib/state-service.mjs';
import {serveImages,imageContentType} from './lib/image-service.mjs';
import {documentIsLinked,serveDocuments} from './lib/document-service.mjs';
import {authenticateSession,hasFinanceAccounts,saveFinanceBackup,serveAuth,serveFinance,serveMyAuth,writeAudit} from './lib/finance-ledger.mjs';
import {servePraise} from './lib/praise-service.mjs';
import {serveProduction} from './lib/production-service.mjs';
import {serveAttendance} from './lib/attendance-service.mjs';
import {serveSalesBoard,syncWorkspaceDeals} from './lib/commission-service.mjs';
import {serveClientBilling} from './lib/client-billing.mjs';
import {diffWorkspaceStateNotifications,serveNotifications,syncPeriodicNotifications} from './lib/notification-service.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const assets={'/workspace':'workspace.html','/workspace/':'workspace.html','/workspace.html':'workspace.html','/workspace.js':'workspace.js','/cloud-boot.js':'cloud-boot.js','/style.css':'style.css','/favicon.svg':'favicon.svg','/manifest.webmanifest':'manifest.webmanifest'};
const financeAssets={'/finance':'finance.html','/finance/':'finance.html','/finance.js':'finance.js','/finance.css':'finance.css','/my':'my.html','/my/':'my.html','/my.js':'my.js','/my.css':'my.css','/notifications.js':'notifications.js','/notifications.css':'notifications.css','/shell-nav.js':'shell-nav.js','/shell-nav.css':'shell-nav.css','/tokens.css':'tokens.css'};
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml',wasm:'application/wasm',webmanifest:'application/manifest+json; charset=utf-8'};
const FINANCE_CSP="default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const WORKSPACE_CSP="default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function imageStorage(directory){
 if(!directory)return null;
 return {
  async get(id){
   try{
    const body=await readFile(join(directory,id));
    return {body,contentType:imageContentType(body)};
   }catch(error){if(error.code!=='ENOENT')throw error;return null}
  },
  async put(id,bytes){
   await mkdir(directory,{recursive:true,mode:0o700});
   await writeFile(join(directory,id),bytes,{flag:'wx',mode:0o600});
  }
 };
}

function documentStorage(directory){
 if(!directory)return null;
 return {
  async get(id){
   try{
    const name=await readFile(join(directory,id+'.name'),'utf8');
    return {body:await readFile(join(directory,id)),name};
   }catch(error){if(error.code!=='ENOENT')throw error;return null}
  },
  async put(id,bytes,name){
   await mkdir(directory,{recursive:true,mode:0o700});
   await writeFile(join(directory,id),bytes,{flag:'wx',mode:0o600});
   await writeFile(join(directory,id+'.name'),name,{flag:'wx',mode:0o600});
  }
 };
}

export function createWorkspaceServer({DB,origin,publicDir=join(root,'public'),imageDir,financeAttachmentDir}={}){
  const base=new URL(origin);
  if(!['http:','https:'].includes(base.protocol)||base.pathname!=='/'||base.search||base.hash||base.username||base.password)throw Error('PUBLIC_ORIGIN 必须为完整网站来源，如 https://crm.example.cn');
  snapshot(DB);
  const images=imageStorage(imageDir);
  const documents=documentStorage(imageDir&&join(imageDir,'documents'));
  const attachmentDir=financeAttachmentDir??(imageDir?join(dirname(imageDir),'finance-attachments'):null);
  const requireWorkspaceAuth=(req,url)=>{
    if(!hasFinanceAccounts(DB))return null;
    const account=authenticateSession(req,url,DB);
    if(!account)throw Object.assign(new Error('请先登录个人账号'),{status:401});
    return account;
  };
  const securityBase={'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',...(base.protocol==='https:'?{'Strict-Transport-Security':'max-age=31536000; includeSubDomains'}:{})};
  const staticCache=new Map();
  const serveStaticFile=(req,finish,filename,contentType,extraHeaders={})=>{
    let stat;
    try{stat=statSync(filename);}catch(e){if(e.code==='ENOENT')return finish(404,'页面不存在');throw e;}
    let entry=staticCache.get(filename);
    if(!entry||entry.mtimeMs!==stat.mtimeMs||entry.size!==stat.size){
      const data=readFileSync(filename);
      const etag='"'+createHash('sha256').update(data).digest('hex').slice(0,20)+'"';
      entry={mtimeMs:stat.mtimeMs,size:stat.size,data,etag};
      staticCache.set(filename,entry);
    }
    const inm=req.headers['if-none-match'];
    if(inm&&String(inm).split(',').map(s=>s.trim()).some(t=>t===entry.etag||t==='W/'+entry.etag||t==='*')){
      return finish(304,'',{'Cache-Control':'no-cache','ETag':entry.etag,...extraHeaders});
    }
    return finish(200,req.method==='HEAD'?'':entry.data,{'Content-Type':contentType,'Cache-Control':'no-cache','ETag':entry.etag,...extraHeaders});
  };
  return createServer(async(req,res)=>{
    const finish=(status,body,headers={})=>{res.writeHead(status,{...securityBase,...headers});res.end(body)};
    try{
      if(req.headers.host!==base.host)return finish(421,'访问地址不匹配');
      const url=new URL(req.url,base);
      if(url.origin!==base.origin)return finish(400,'访问地址无效');
      if(url.pathname==='/healthz')return finish(200,'ok',{'Content-Type':'text/plain'});
      if(url.pathname==='/api/auth'||url.pathname.startsWith('/api/auth/')){
        const response=await serveAuth(req,url,DB);
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/praise'||url.pathname.startsWith('/api/praise/')){
        const account=requireWorkspaceAuth(req,url);
        const response=await servePraise(req,url,DB,account);
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/production'||url.pathname.startsWith('/api/production/')){
        const account=requireWorkspaceAuth(req,url);
        const response=await serveProduction(req,url,DB,account,{writeAudit});
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/attendance'||url.pathname.startsWith('/api/attendance/')){
        const account=requireWorkspaceAuth(req,url);
        const response=await serveAttendance(req,url,DB,account,{writeAudit});
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/sales-board'){
        requireWorkspaceAuth(req,url);
        const response=await serveSalesBoard(req,url,DB);
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/client-billing'){
        requireWorkspaceAuth(req,url);
        const response=await serveClientBilling(req,url,DB);
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/notifications'||url.pathname.startsWith('/api/notifications/')){
        const account=requireWorkspaceAuth(req,url);
        const response=await serveNotifications(req,url,DB,account);
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/my'||url.pathname.startsWith('/api/my/')){
        const response=await serveMyAuth(req,url,DB);
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/finance'||url.pathname.startsWith('/api/finance/')){
        const response=await serveFinance(req,url,DB,{attachmentDir});
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/images'||url.pathname==='/api/documents'){
        requireWorkspaceAuth(req,url);
        const upload=req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{};
        const request=new Request(url,{method:req.method,headers:req.headers,...upload});
        const response=url.pathname==='/api/images'?await serveImages(request,images):
          await serveDocuments(request,documents,id=>documentIsLinked(snapshot(DB).state,id));
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(url.pathname==='/api/state'){
        const authAccount=requireWorkspaceAuth(req,url);
        let body;
        if(req.method==='POST'){
          if(Number(req.headers['content-length'])>500000)return finish(413,'本次修改太大');
          body=await new Promise((accept,reject)=>{
            const chunks=[];let size=0,large=false;
            req.on('data',chunk=>{size+=chunk.length;if(size>500000)large=true;else chunks.push(chunk)});
            req.on('end',()=>large?reject(Object.assign(Error('本次修改太大'),{status:413})):accept(Buffer.concat(chunks)));
            req.on('error',reject);
          });
        }
        let prevState=null;
        if(req.method==='POST'){
          try{prevState=snapshot(DB).state}catch{}
        }
        const request=new Request(url,{method:req.method,headers:req.headers,...(body?{body}: {})});
        const response=await serveState(request,DB,null,{account:authAccount});
        if(req.method==='POST'&&response.status===200){
          let nextState=null;
          try{nextState=snapshot(DB).state}catch(err){console.error('读取最新工作台状态失败:',err)}
          if(nextState){
            try{syncWorkspaceDeals(DB,nextState)}catch(err){console.error('CRM 新单与周期同步失败:',err)}
            try{
              if(prevState)diffWorkspaceStateNotifications(DB,prevState,nextState,authAccount);
              syncPeriodicNotifications(DB,nextState,{force:true});
            }catch(err){console.error('工作台消息通知同步失败:',err)}
          }
        }
        return finish(response.status,Buffer.from(await response.arrayBuffer()),Object.fromEntries(response.headers));
      }
      if(!['GET','HEAD'].includes(req.method))return finish(405,'不支持此操作',{'Allow':'GET, HEAD'});
      if(url.pathname==='/')return finish(302,'',{'Location':'/workspace','Cache-Control':'no-store'});
      if(url.pathname==='/shared-core.mjs'||url.pathname==='/client-lifecycle.mjs'){
        return serveStaticFile(req,finish,join(root,'lib',url.pathname.slice(1)),types.mjs,{'Content-Security-Policy':WORKSPACE_CSP});
      }
      const pdfAsset=/^\/pdfjs\/(?:pdf(?:\.worker)?\.min\.mjs|(?:cmaps|standard_fonts|wasm|iccs)\/[A-Za-z0-9_.-]+\.(?:bcmap|ttf|pfb|js|wasm|icc))$/.test(url.pathname);
      const financeAsset=financeAssets[url.pathname];
      const file=assets[url.pathname]||financeAsset||(pdfAsset?url.pathname.slice(1):null);
      if(!file)return finish(404,'页面不存在');
      const filename=join(publicDir,file);
      return serveStaticFile(req,finish,filename,types[file.split('.').at(-1)]??'application/octet-stream',{
        'Content-Security-Policy':financeAsset?FINANCE_CSP:WORKSPACE_CSP
      });
    }catch(error){return finish(error.status||500,JSON.stringify({error:error.status?error.message:'暂时无法完成操作，请稍后重试'}),{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})}
  });
}

export function saveBackup(DB,directory){
  mkdirSync(directory,{recursive:true,mode:0o700});
  const file=join(directory,'workspace-'+new Date().toISOString().slice(0,10)+'.json');
  if(!existsSync(file))writeFileSync(file,JSON.stringify(snapshot(DB)),{flag:'wx',mode:0o600});
  return file;
}

export function saveFullDatabaseBackup(DB,directory,{keepDays=30,now=new Date()}={}){
  mkdirSync(directory,{recursive:true,mode:0o700});
  const day=now.toISOString().slice(0,10);
  const file=join(directory,'full-'+day+'.db');
  if(!existsSync(file)){
    DB.sql.exec("VACUUM INTO '"+file.replace(/'/g,"''")+"'");
    try{chmodSync(file,0o600);}catch{}
  }
  if(keepDays>0){
    const cutoff=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-keepDays)).toISOString().slice(0,10);
    for(const dir of [directory,join(directory,'finance')]){
      if(!existsSync(dir))continue;
      for(const name of readdirSync(dir)){
        const m=/^(?:full|workspace|finance)-(\d{4}-\d{2}-\d{2})\.(?:db|json)$/.exec(name);
        if(m&&m[1]<cutoff)rmSync(join(dir,name),{force:true});
      }
    }
  }
  return file;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const port=Number(process.env.PORT||8080),origin=process.env.PUBLIC_ORIGIN;
  if(!origin)throw Error('请先设置 PUBLIC_ORIGIN，禁止自动信任代理请求头。');
  const dbPath=resolve(process.env.DB_PATH||'data/workspace.db');
  const DB=openDatabase(dbPath);
  const server=createWorkspaceServer({DB,origin,imageDir:join(dirname(dbPath),'images'),financeAttachmentDir:join(dirname(dbPath),'finance-attachments')});
  const backup=()=>{try{const directory=resolve(process.env.BACKUP_DIR||'data/backups');saveFullDatabaseBackup(DB,directory);saveBackup(DB,directory);saveFinanceBackup(DB,join(directory,'finance'))}catch(err){console.error('自动备份失败，请检查磁盘与目录权限。',err?.message||'')}};
  backup();const timer=setInterval(backup,3600000);timer.unref();
  server.requestTimeout=30000;server.headersTimeout=15000;
  server.listen(port,'127.0.0.1',()=>console.log('工作台已启动，监听本机端口 '+port));
  const stop=()=>{clearInterval(timer);server.close(()=>{DB.close();process.exit(0)})};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
