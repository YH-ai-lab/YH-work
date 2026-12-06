import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {openDatabase,snapshot} from '../database.mjs';
import {createWorkspaceServer,saveBackup} from '../server.mjs';
import {diff} from '../lib/shared-core.mjs';
import {serveImages} from '../lib/image-service.mjs';
import {serveDocuments} from '../lib/document-service.mjs';
const fixture=new URL('./fixture.json',import.meta.url);
const initial=JSON.parse(readFileSync(fixture,'utf8'));

test('empty database refuses serving and seeding refuses replacement',()=>{
  const dir=mkdtempSync(join(tmpdir(),'zl-seed-')),path=join(dir,'test.db'),DB=openDatabase(path);
  try{assert.throws(()=>createWorkspaceServer({DB,origin:'http://localhost:9000'}),/尚未导入/)}finally{DB.close()}
  const run=()=>execFileSync(process.execPath,[new URL('../seed.mjs',import.meta.url).pathname.replace(/^\/(.:)/,'$1'),fixture.pathname.replace(/^\/(.:)/,'$1')],{env:{...process.env,DB_PATH:path},stdio:'pipe'});
  try{run();assert.throws(run);const reopened=openDatabase(path);assert.deepEqual(snapshot(reopened).state,initial);reopened.close()}finally{rmSync(dir,{recursive:true,force:true})}
});

test('portable server preserves shared edits, conflicts, backups and restart state',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'zl-http-')),path=join(dir,'test.db');let DB=openDatabase(path),server;
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)').run('main',JSON.stringify(initial),7,new Date().toISOString());
  // Bind first so a random available port can be used as the trusted origin.
  const probe=(await import('node:net')).createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
  const origin='http://127.0.0.1:'+port;
  const imageDir=join(dir,'images');
  server=createWorkspaceServer({DB,origin,imageDir});await new Promise(r=>server.listen(port,'127.0.0.1',r));
  const post=(ops,site=origin)=>fetch(origin+'/api/state',{method:'POST',headers:{Origin:site,'Content-Type':'application/json','X-YHWork-Edit':'public-workspace'},body:JSON.stringify({operations:ops})});
  try{
    const read=await (await fetch(origin+'/api/state')).json();assert.deepEqual(read.state,initial);assert.equal(read.revision,7);
    const a=structuredClone(initial),b=structuredClone(initial);a.clients[0].industry='甲';b.clients[1].industry='乙';
    const results=await Promise.all([post(diff(initial,a)),post(diff(initial,b))]);assert.deepEqual(results.map(r=>r.status),[200,200]);
    const conflict=structuredClone(initial);conflict.clients[0].industry='丙';assert.equal((await post(diff(initial,conflict))).status,409);
    assert.equal((await post(diff(initial,a),'https://other.example')).status,403);
    assert.equal((await fetch(origin+'/api/state',{method:'POST',headers:{'Content-Type':'application/json'},body:'x'.repeat(500001)})).status,413);
    assert.equal((await fetch(origin+'/database.mjs')).status,404);assert.equal((await fetch(origin+'/data/workspace.db')).status,404);
    assert.equal((await fetch(origin+'/workspace')).status,200);assert.match(await (await fetch(origin+'/workspace')).text(),/cloud-boot.js/);
    assert.equal((await fetch(origin+'/workspace.js')).status,200);
    assert.deepEqual(await (await fetch(origin+'/api/state?revision=9')).json(),{revision:9,unchanged:true});
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kc8cAAAAASUVORK5CYII=','base64');
    const upload=(body,site=origin)=>fetch(origin+'/api/images',{method:'POST',headers:{Origin:site,'Content-Type':'image/png','X-YHWork-Edit':'public-workspace'},body});
    assert.equal((await upload(png,'https://other.example')).status,403);
    assert.equal((await upload('<svg/>')).status,415);
    const limit=20*1024*1024;
    const tooLarge=Buffer.alloc(limit+1);
    const oversizedRequest=path=>new Request(origin+path,{method:'POST',headers:{Origin:origin,'X-YHWork-Edit':'public-workspace'},body:tooLarge});
    const unexpectedWrite={put(){assert.fail('超限附件不能进入存储')}};
    assert.equal((await serveImages(oversizedRequest('/api/images'),unexpectedWrite)).status,413);
    assert.equal((await serveDocuments(oversizedRequest('/api/documents?name=oversized.txt'),unexpectedWrite)).status,413);
    const largePng=Buffer.alloc(limit);png.copy(largePng);
    const stored=await upload(largePng);assert.equal(stored.status,201);
    const {id}=await stored.json();
    const image=await fetch(origin+'/api/images?id='+id);
    assert.equal(image.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),largePng);
    assert.equal((await fetch(origin+'/api/images?id=invalid')).status,404);
    const documentName='销售交接（测试）.txt',documentBytes=Buffer.alloc(limit,0x61);
    const uploadDoc=(name,body,site=origin)=>fetch(origin+'/api/documents?name='+encodeURIComponent(name),{
     method:'POST',headers:{Origin:site,'X-YHWork-Edit':'public-workspace'},body
    });
    assert.equal((await uploadDoc(documentName,'示例','https://other.example')).status,403);
    assert.equal((await uploadDoc('误选.pdf','示例')).status,415);
    assert.equal((await uploadDoc('脚本.html','示例')).status,415);
    const uploaded=await uploadDoc(documentName,documentBytes);assert.equal(uploaded.status,201);
    const document=await uploaded.json(),docUrl=origin+'/api/documents?id='+document.id;
    assert.equal(document.name,documentName);assert.equal(document.size,documentBytes.length);
    assert.equal((await fetch(docUrl)).status,404);
    const beforeDoc=snapshot(DB).state,withDoc=structuredClone(beforeDoc);
    withDoc.announcements=[...(withDoc.announcements??[]),{id:'test-file-announcement',title:'测试附件',content:'示例',documents:[document]}];
    assert.equal((await post(diff(beforeDoc,withDoc))).status,200);
    const downloaded=await fetch(docUrl);assert.equal(downloaded.status,200);
    assert.match(downloaded.headers.get('content-disposition'),/attachment;.*filename\*=UTF-8''/);
    assert.ok(downloaded.headers.get('content-disposition').includes(encodeURIComponent(documentName)));
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),documentBytes);
    const withoutDoc=structuredClone(withDoc);withoutDoc.announcements.at(-1).documents=[];
    assert.equal((await post(diff(withDoc,withoutDoc))).status,200);
    assert.equal((await fetch(docUrl)).status,404);
    const latest=snapshot(DB),backup=saveBackup(DB,join(dir,'backups'));assert.deepEqual(JSON.parse(readFileSync(backup,'utf8')),latest);assert.equal(saveBackup(DB,join(dir,'backups')),backup);
    await new Promise(r=>server.close(r));server=null;DB.close();DB=openDatabase(path);assert.deepEqual(snapshot(DB),latest);
    assert.deepEqual(readFileSync(join(imageDir,id)),largePng);
    assert.equal(latest.state.clients[0].industry,'甲');assert.equal(latest.state.clients[1].industry,'乙');
  }finally{if(server)await new Promise(r=>server.close(r));DB.close();rmSync(dir,{recursive:true,force:true})}
});
