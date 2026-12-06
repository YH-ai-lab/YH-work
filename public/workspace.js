let syncMirror=null,syncQueue=[],syncBusy=false,syncConflict=null,syncError='',syncAuthExpired=false,syncRevision=window.ZL_CLOUD.revision,syncDeferred=null;
const tabStorageKey='zl-shared-tab-'+location.host;
const tabIdentity=sessionStorage.getItem(tabStorageKey)||crypto.randomUUID();
sessionStorage.setItem(tabStorageKey,tabIdentity);
const queueKey='zl-shared-pending-'+location.host+'-'+tabIdentity,cacheKey='zl-shared-cache-'+location.host;
function prefersReducedMotion(){return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)}
function syncDirtyForm(){return !!document.querySelector('.drawer,[data-composing],[data-service-dragging],[data-calendar-dragging],[data-crm-cell]:focus,[data-prod-cell]:focus,input[type="search"]:focus,[data-sheet-filter-open],[data-flower-comment-composer]')||Object.keys(summaryDrafts).length>0||prodSheetDrafts.size>0||prodNewRows.length>0}
function syncStatus(){const el=document.querySelector('#cloud-status');if(!el)return;let label='团队数据已同步',mode='ok';if(syncConflict){label='修改冲突 · 点击处理';mode='error'}else if(syncError){label='同步失败 · 点击重试';mode='error'}else if(syncBusy||syncQueue.length){label='正在同步…';mode='pending'}el.textContent=label;el.dataset.mode=mode}
function syncCache(){try{localStorage.setItem(queueKey,JSON.stringify(syncQueue));localStorage.setItem(cacheKey,JSON.stringify(db))}catch{syncError='本机备份空间不足';syncStatus()}}
function syncAccept(snapshot){
 syncRevision=snapshot.revision;
 syncDeferred=snapshot;
 if(syncQueue.length||syncDirtyForm())return;
 const changed=window.ZL_PATCH.diff(db,snapshot.state).length>0;
 if(changed)db=structuredClone(snapshot.state);
 syncMirror=structuredClone(db);
 syncDeferred=null;
 syncCache();
 if(changed){void loadClientBilling(month,{force:true});render();}
 syncStatus();
}
function syncSave({quiet=false,celebration}={}){
 const operations=window.ZL_PATCH.diff(syncMirror,db);
 if(operations.length){
  syncQueue.push({id:crypto.randomUUID(),operations,quiet,celebration});
  syncMirror=structuredClone(db);
  syncCache();
  syncFlush();
 }
 syncStatus();
 return true;
}
async function syncFlush(){
 if(syncBusy||syncConflict||!syncQueue.length||syncAuthExpired)return;
 syncBusy=true;
 syncError='';
 syncStatus();
 let showSuccess=false,celebration;
 try{
  while(syncQueue.length){
   const item=syncQueue[0];
   const response=await fetch('/api/state',{method:'POST',headers:{'Content-Type':'application/json','X-YHWork-Edit':'public-workspace'},body:JSON.stringify({operations:item.operations})});
   if(response.status===401){syncAuthExpired=true;syncError='登录已失效，点击重新登录';syncStatus();return}
   const result=await response.json();
   if(response.status===403){
    syncQueue.shift();
    syncCache();
    try{const cleanRes=await fetch('/api/state',{cache:'no-store'});if(cleanRes.ok)syncAccept(await cleanRes.json())}catch{}
    syncError='';
    render();
    toast(result.error||'当前账号无权执行该修改');
    return;
   }
   if(response.status===409){syncConflict=result;throw Error('需要核对修改冲突')}
   if(!response.ok)throw Error(result.error||'同步失败');
   showSuccess||=!item.quiet;
   if(item.celebration)celebration=item.celebration;
   syncQueue.shift();
   syncRevision=result.revision;
   syncDeferred=result;
   syncCache();
  }
  if(syncDeferred)syncAccept(syncDeferred);
  if(!(celebration&&showMilestone(celebration))&&showSuccess)toast(savedToast);
 }catch(error){
  syncError=error.message;
  if(!syncConflict)toast('尚未同步成功，修改已留在本机，请重试');
 }finally{
  syncBusy=false;
  syncStatus();
 }
}
async function syncPoll(){if(syncBusy||syncQueue.length||syncDirtyForm()||syncAuthExpired||!document.hasFocus())return;try{const response=await fetch('/api/state?revision='+syncRevision,{cache:'no-store'});if(response.status===401){syncAuthExpired=true;syncError='登录已失效，点击重新登录';syncStatus();return}if(!response.ok)throw Error('无法连接共享数据');const data=await response.json();syncError='';if(!data.unchanged&&data.revision!==syncRevision)syncAccept(data);else if(syncDeferred)syncAccept(syncDeferred);syncStatus();if(Date.now()-praiseLastFetch>15000)void loadPraise();if(Date.now()-salesBoardLastFetch>15000)void loadSalesBoard();if(Date.now()-clientBillingLastFetch>15000)void loadClientBilling(month,{force:true});}catch{syncError='无法连接共享数据';syncStatus()}}
function syncFieldLabel(path){const labels={showOnOverview:'显示在工作总览',cooperationMode:'合作模式',requiresFilming:'需要拍摄',otherNotes:'其他备注',handoffNote:'成交交接摘要',followUp:'下一步跟进',price:'合作月费',intent:'意向等级',paymentDate:'签约打款日',serviceStartedOn:'服务起始日',rebateRate:'给客返点',serviceBreaks:'服务暂停与恢复',priorityClass:'重点分类',start:'上线起算日',deletedAt:'回收站状态',summary:'整体情况 / 卡点',owner:'所属销售 / 负责人',opsOwner:'所属运营',deliveredCount:'已交付条数',deliveryTarget:'应交付条数',status:'状态',note:'进展说明',deadline:'预计完成日',dailyBudget:'日预算',recharge:'月充值',fee:'应收服务费',received:'已收服务费',name:'名称',industry:'行业',contact:'联系方式',role:'岗位',renewal:'续费状态',actor:'演员需求',slot:'拍摄时段',date:'拍摄日期',shootCount:'拍摄条数',content:'反馈内容'};let subject='';if(path[0]==='periods')subject=client(path[1].split(':')[0])?.name||'客户';else if(path[0]==='clients')subject=client(path[1])?.name||'客户';else if(path[0]==='people')subject=person(path[1]);else if(path[0]==='batches')subject='视频批次';else if(path[0]==='feedback')subject='团队反馈';else if(path[0]==='announcements')subject='公告';return subject+' · '+(path[2]==='tasks'?(taskNames[Number(path[3])]+' · '):'')+(labels[path.at(-1)]||'记录内容')}
function syncConflictModal(){if(syncAuthExpired){location.reload();return}if(!syncConflict){syncFlush();syncPoll();return}const value=(c,s)=>{const v=c[s].value;return ['owner','opsOwner'].includes(c.path.at(-1))?person(v):typeof v==='object'?JSON.stringify(v):String(v??'未填写')};modal('核对同时修改的内容',`<div class="notice">有人修改了相同内容，你的修改已保存在本机，尚未覆盖线上内容。</div>${syncConflict.conflicts.map(c=>`<div class="log"><b style="font-size:12px">${esc(syncFieldLabel(c.path))}</b><p>线上：${esc(value(c,'current'))}<br>我的：${esc(value(c,'desired'))}</p></div>`).join('')}<p class="sub">选择如何处理冲突字段，其他没有冲突的修改继续保留。</p><div class="actions">${btn('冲突字段采用线上值','sync-use-remote')}${btn('冲突字段保留我的修改','sync-keep-local',true)}</div>`)}
function syncResolve(keepLocal){if(!syncConflict)return;const remote=syncConflict.state;let desired=structuredClone(remote);const skip=keepLocal?[]:syncConflict.conflicts.map(c=>c.path);for(const batch of syncQueue)desired=window.ZL_PATCH.applyOps(desired,batch.operations,{force:true,skip}).state;const operations=window.ZL_PATCH.diff(remote,desired);syncQueue=operations.length?[{id:crypto.randomUUID(),operations}]:[];db=desired;syncMirror=structuredClone(db);syncRevision=syncConflict.revision;syncConflict=null;syncError='';syncDeferred=null;syncCache();close();render();syncStatus();syncFlush()}
function syncStart(){syncMirror=structuredClone(db);try{const pending=JSON.parse(localStorage.getItem(queueKey)||'[]');if(Array.isArray(pending)&&pending.length){for(const item of pending){window.ZL_PATCH.validateOps(item.operations);db=window.ZL_PATCH.applyOps(db,item.operations,{force:true}).state}syncQueue=pending;syncMirror=structuredClone(db)}}catch{syncError='本机待同步记录需要人工恢复'}setInterval(syncPoll,5000);window.addEventListener('online',()=>{syncFlush();syncPoll()});window.addEventListener('beforeunload',event=>{if(syncQueue.length){event.preventDefault();event.returnValue='仍有修改尚未同步'}});syncCache();syncFlush();void loadClientBilling(month,{force:true});void loadPraise(true);void loadSalesBoard(true);if(page==='production')void loadProduction(true);}

const brandMark="/favicon.svg";
const $=s=>document.querySelector(s), KEY='yh-work-demo-v1';
const stages=['初步接触','已报价','待签约','已成交','已停投','暂不合作'], renewalStates=['待续费','不续费'], onboardingNames=['资质认领','账号基础搭建'], taskNames=['文案脚本策划','视频拍摄排期','素材加工','对接项目预算','发布上线与投放'];
const displayRenewalState=s=>s==='已续费'||s==='不续费'?s:'待续费';
const productionStages=[0,1,2,4], taskStatuses=['进行中','已完成','不需要'];
const plans={'基础版':{fee:2000,talk:0,mix:15},'标准版':{fee:3800,talk:15,mix:15},'尊享版':{fee:5800,talk:25,mix:25}};
const iconAssets={"home":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWxheW91dC1ncmlkIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHJlY3Qgd2lkdGg9IjciIGhlaWdodD0iNyIgeD0iMyIgeT0iMyIgcng9IjEiPjwvcmVjdD48cmVjdCB3aWR0aD0iNyIgaGVpZ2h0PSI3IiB4PSIxNCIgeT0iMyIgcng9IjEiPjwvcmVjdD48cmVjdCB3aWR0aD0iNyIgaGVpZ2h0PSI3IiB4PSIxNCIgeT0iMTQiIHJ4PSIxIj48L3JlY3Q+PHJlY3Qgd2lkdGg9IjciIGhlaWdodD0iNyIgeD0iMyIgeT0iMTQiIHJ4PSIxIj48L3JlY3Q+PC9zdmc+","clients":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXVzZXItcm91bmQtcGx1cyIgYXJpYS1oaWRkZW49InRydWUiPjxwYXRoIGQ9Ik0yIDIxYTggOCAwIDAgMSAxMy4yOTItNiI+PC9wYXRoPjxjaXJjbGUgY3g9IjEwIiBjeT0iOCIgcj0iNSI+PC9jaXJjbGU+PHBhdGggZD0iTTE5IDE2djYiPjwvcGF0aD48cGF0aCBkPSJNMjIgMTloLTYiPjwvcGF0aD48L3N2Zz4=","projects":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cmVjdCB3aWR0aD0iMTgiIGhlaWdodD0iMTgiIHg9IjMiIHk9IjMiIHJ4PSIyIi8+PHBhdGggZD0iTTggN3Y3Ii8+PHBhdGggZD0iTTEyIDd2NCIvPjxwYXRoIGQ9Ik0xNiA3djkiLz48L3N2Zz4=","nonservice":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48Y2lyY2xlIGN4PSIxMiIgY3k9IjEyIiByPSIxMCIvPjxsaW5lIHgxPSIxMCIgeDI9IjEwIiB5MT0iMTUiIHkyPSI5Ii8+PGxpbmUgeDE9IjE0IiB4Mj0iMTQiIHkxPSIxNSIgeTI9IjkiLz48L3N2Zz4=","sales":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cG9seWxpbmUgcG9pbnRzPSIyMiA3IDEzLjUgMTUuNSA4LjUgMTAuNSAyIDE3Ii8+PHBvbHlsaW5lIHBvaW50cz0iMTYgNyAyMiA3IDIyIDEzIi8+PC9zdmc+","announcements":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJtMyAxMSAxOC01djEyTDMgMTR2LTN6Ii8+PHBhdGggZD0iTTExLjYgMTYuOGEzIDMgMCAxIDEtNS44LTEuNiIvPjwvc3ZnPg==","ledger":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJNNCAydjIwbDItMSAyIDEgMi0xIDIgMSAyLTEgMiAxIDItMSAyIDFWMmwtMiAxLTItMS0yIDEtMi0xLTIgMS0yLTEtMiAxWiIvPjxwYXRoIGQ9Ik04IDdoOCIvPjxwYXRoIGQ9Ik04IDExaDgiLz48cGF0aCBkPSJNOCAxNWg1Ii8+PC9zdmc+","calendar":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNhbGVuZGFyLWRheXMiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJNOCAydjMiPjwvcGF0aD48cGF0aCBkPSJNMTYgMnYzIj48L3BhdGg+PHJlY3QgeD0iMyIgeT0iMyIgd2lkdGg9IjE4IiBoZWlnaHQ9IjE4IiByeD0iMiI+PC9yZWN0PjxwYXRoIGQ9Ik0zIDloMTgiPjwvcGF0aD48cGF0aCBkPSJNOCAxM2guMDEiPjwvcGF0aD48cGF0aCBkPSJNMTIgMTNoLjAxIj48L3BhdGg+PHBhdGggZD0iTTE2IDEzaC4wMSI+PC9wYXRoPjxwYXRoIGQ9Ik04IDE3aC4wMSI+PC9wYXRoPjxwYXRoIGQ9Ik0xMiAxN2guMDEiPjwvcGF0aD48cGF0aCBkPSJNMTYgMTdoLjAxIj48L3BhdGg+PC9zdmc+","production":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cmVjdCB3aWR0aD0iMTgiIGhlaWdodD0iMTgiIHg9IjMiIHk9IjMiIHJ4PSIyIi8+PHBhdGggZD0iTTcgM3YxOCIvPjxwYXRoIGQ9Ik0zIDcuNWg0Ii8+PHBhdGggZD0iTTMgMTJoMTgiLz48cGF0aCBkPSJNMyAxNi41aDQiLz48cGF0aCBkPSJNMTcgM3YxOCIvPjxwYXRoIGQ9Ik0xNyA3LjVoNCIvPjxwYXRoIGQ9Ik0xNyAxNi41aDQiLz48L3N2Zz4=","finance":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWRhdGFiYXNlIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PGVsbGlwc2UgY3g9IjEyIiBjeT0iNSIgcng9IjkiIHJ5PSIzIj48L2VsbGlwc2U+PHBhdGggZD0iTTMgNVYxOUE5IDMgMCAwIDAgMjEgMTlWNSI+PC9wYXRoPjxwYXRoIGQ9Ik0zIDEyQTkgMyAwIDAgMCAyMSAxMiI+PC9wYXRoPjwvc3ZnPg==","team":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXVzZXJzLXJvdW5kIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTE4IDIxYTggOCAwIDAgMC0xNiAwIj48L3BhdGg+PGNpcmNsZSBjeD0iMTAiIGN5PSI4IiByPSI1Ij48L2NpcmNsZT48cGF0aCBkPSJNMjIgMjBjMC0zLjM3LTItNi41LTQtOGE1IDUgMCAwIDAtLjQ1LTguMyI+PC9wYXRoPjwvc3ZnPg==","feedback":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLW1lc3NhZ2VzLXNxdWFyZSIgYXJpYS1oaWRkZW49InRydWUiPjxwYXRoIGQ9Ik0xNiAxMGEyIDIgMCAwIDEtMiAySDYuODI4YTIgMiAwIDAgMC0xLjQxNC41ODZsLTIuMjAyIDIuMjAyQS43MS43MSAwIDAgMSAyIDE0LjI4NlY0YTIgMiAwIDAgMSAyLTJoMTBhMiAyIDAgMCAxIDIgMnoiPjwvcGF0aD48cGF0aCBkPSJNMjAgOWEyIDIgMCAwIDEgMiAydjEwLjI4NmEuNzEuNzEgMCAwIDEtMS4yMTIuNTAybC0yLjIwMi0yLjIwMkEyIDIgMCAwIDAgMTcuMTcyIDE5SDEwYTIgMiAwIDAgMS0yLTJ2LTEiPjwvcGF0aD48L3N2Zz4=","plus":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXBsdXMiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJNNSAxMmgxNCI+PC9wYXRoPjxwYXRoIGQ9Ik0xMiA1djE0Ij48L3BhdGg+PC9zdmc+","minus":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLW1pbnVzIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTUgMTJoMTQiPjwvcGF0aD48L3N2Zz4=","bell":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWJlbGwiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJNMTAuMjY4IDIxYTIgMiAwIDAgMCAzLjQ2NCAwIj48L3BhdGg+PHBhdGggZD0iTTMuMjYyIDE1LjMyNkExIDEgMCAwIDAgNCAxN2gxNmExIDEgMCAwIDAgLjc0LTEuNjczQzE5LjQxIDEzLjk1NiAxOCAxMi40OTkgMTggOEE2IDYgMCAwIDAgNiA4YzAgNC40OTktMS40MTEgNS45NTYtMi43MzggNy4zMjYiPjwvcGF0aD48L3N2Zz4=","arrow":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWFycm93LXJpZ2h0IiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTUgMTJoMTQiPjwvcGF0aD48cGF0aCBkPSJtMTIgNSA3IDctNyA3Ij48L3BhdGg+PC9zdmc+","check":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSIjMzI5MzRiIiBzdHJva2U9IiNmZmZmZmYiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNpcmNsZS1jaGVjayIgYXJpYS1oaWRkZW49InRydWUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIj48L2NpcmNsZT48cGF0aCBkPSJtOSAxMiAyIDIgNC00Ij48L3BhdGg+PC9zdmc+","active":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSIjZWRmNGZmIiBzdHJva2U9IiMwNzU0ZTgiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNpcmNsZS1wbGF5IiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTkgOS4wMDNhMSAxIDAgMCAxIDEuNTE3LS44NTlsNC45OTcgMi45OTdhMSAxIDAgMCAxIDAgMS43MThsLTQuOTk3IDIuOTk3QTEgMSAwIDAgMSA5IDE0Ljk5NnoiPjwvcGF0aD48Y2lyY2xlIGN4PSIxMiIgY3k9IjEyIiByPSIxMCI+PC9jaXJjbGU+PC9zdmc+","pending":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiNhMWE4YjMiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNpcmNsZSIgYXJpYS1oaWRkZW49InRydWUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIj48L2NpcmNsZT48L3N2Zz4=","blocked":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSIjZmZmYWYwIiBzdHJva2U9IiNlNjkzMTAiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNpcmNsZS1hbGVydCIgYXJpYS1oaWRkZW49InRydWUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIj48L2NpcmNsZT48bGluZSB4MT0iMTIiIHgyPSIxMiIgeTE9IjgiIHkyPSIxMiI+PC9saW5lPjxsaW5lIHgxPSIxMiIgeDI9IjEyLjAxIiB5MT0iMTYiIHkyPSIxNiI+PC9saW5lPjwvc3ZnPg==","late":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSIjZWE2MTU3IiBzdHJva2U9IiNmZmZmZmYiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNpcmNsZS1hbGVydCIgYXJpYS1oaWRkZW49InRydWUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIj48L2NpcmNsZT48bGluZSB4MT0iMTIiIHgyPSIxMiIgeTE9IjgiIHkyPSIxMiI+PC9saW5lPjxsaW5lIHgxPSIxMiIgeDI9IjEyLjAxIiB5MT0iMTYiIHkyPSIxNiI+PC9saW5lPjwvc3ZnPg==","sofa":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXNvZmEiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJNMjAgOVY2YTIgMiAwIDAgMC0yLTJINmEyIDIgMCAwIDAtMiAydjMiPjwvcGF0aD48cGF0aCBkPSJNMiAxNmEyIDIgMCAwIDAgMiAyaDE2YTIgMiAwIDAgMCAyLTJ2LTVhMiAyIDAgMCAwLTQgMHYxLjVhLjUuNSAwIDAgMS0uNS41aC0xMWEuNS41IDAgMCAxLS41LS41VjExYTIgMiAwIDAgMC00IDB6Ij48L3BhdGg+PHBhdGggZD0iTTQgMTh2MiI+PC9wYXRoPjxwYXRoIGQ9Ik0yMCAxOHYyIj48L3BhdGg+PHBhdGggZD0iTTEyIDR2OSI+PC9wYXRoPjwvc3ZnPg==","tooth":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXN0ZXRob3Njb3BlIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTExIDJ2MiI+PC9wYXRoPjxwYXRoIGQ9Ik01IDJ2MiI+PC9wYXRoPjxwYXRoIGQ9Ik01IDNINGEyIDIgMCAwIDAtMiAydjRhNiA2IDAgMCAwIDEyIDBWNWEyIDIgMCAwIDAtMi0yaC0xIj48L3BhdGg+PHBhdGggZD0iTTggMTVhNiA2IDAgMCAwIDEyIDB2LTMiPjwvcGF0aD48Y2lyY2xlIGN4PSIyMCIgY3k9IjEwIiByPSIyIj48L2NpcmNsZT48L3N2Zz4=","coffee":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNvZmZlZSIgYXJpYS1oaWRkZW49InRydWUiPjxwYXRoIGQ9Ik0xMCAydjIiPjwvcGF0aD48cGF0aCBkPSJNMTQgMnYyIj48L3BhdGg+PHBhdGggZD0iTTE2IDhhMSAxIDAgMCAxIDEgMXY4YTQgNCAwIDAgMS00IDRIN2E0IDQgMCAwIDEtNC00VjlhMSAxIDAgMCAxIDEtMWgxNGE0IDQgMCAxIDEgMCA4aC0xIj48L3BhdGg+PHBhdGggZD0iTTYgMnYyIj48L3BhdGg+PC9zdmc+","dumbbell":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWR1bWJiZWxsIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTE3LjU5NiAxMi43NjhhMiAyIDAgMSAwIDIuODI5LTIuODI5bC0xLjc2OC0xLjc2N2EyIDIgMCAwIDAgMi44MjgtMi44MjlsLTIuODI4LTIuODI4YTIgMiAwIDAgMC0yLjgyOSAyLjgyOGwtMS43NjctMS43NjhhMiAyIDAgMSAwLTIuODI5IDIuODI5eiI+PC9wYXRoPjxwYXRoIGQ9Im0yLjUgMjEuNSAxLjQtMS40Ij48L3BhdGg+PHBhdGggZD0ibTIwLjEgMy45IDEuNC0xLjQiPjwvcGF0aD48cGF0aCBkPSJNNS4zNDMgMjEuNDg1YTIgMiAwIDEgMCAyLjgyOS0yLjgyOGwxLjc2NyAxLjc2OGEyIDIgMCAxIDAgMi44MjktMi44MjlsLTYuMzY0LTYuMzY0YTIgMiAwIDEgMC0yLjgyOSAyLjgyOWwxLjc2OCAxLjc2N2EyIDIgMCAwIDAtMi44MjggMi44Mjl6Ij48L3BhdGg+PHBhdGggZD0ibTkuNiAxNC40IDQuOC00LjgiPjwvcGF0aD48L3N2Zz4=","design":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXBlbi10b29sIiBhcmlhLWhpZGRlbj0idHJ1ZSI+PHBhdGggZD0iTTE1LjcwNyAyMS4yOTNhMSAxIDAgMCAxLTEuNDE0IDBsLTEuNTg2LTEuNTg2YTEgMSAwIDAgMSAwLTEuNDE0bDUuNTg2LTUuNTg2YTEgMSAwIDAgMSAxLjQxNCAwbDEuNTg2IDEuNTg2YTEgMSAwIDAgMSAwIDEuNDE0eiI+PC9wYXRoPjxwYXRoIGQ9Im0xOCAxMy0xLjM3NS02Ljg3NGExIDEgMCAwIDAtLjc0Ni0uNzc2TDMuMjM1IDIuMDI4YTEgMSAwIDAgMC0xLjIwNyAxLjIwN0w1LjM1IDE1Ljg3OWExIDEgMCAwIDAgLjc3Ni43NDZMMTMgMTgiPjwvcGF0aD48cGF0aCBkPSJtMi4zIDIuMyA3LjI4NiA3LjI4NiI+PC9wYXRoPjxjaXJjbGUgY3g9IjExIiBjeT0iMTEiIHI9IjIiPjwvY2lyY2xlPjwvc3ZnPg==","brief":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWJyaWVmY2FzZS1idXNpbmVzcyIgYXJpYS1oaWRkZW49InRydWUiPjxwYXRoIGQ9Ik0xMiAxMmguMDEiPjwvcGF0aD48cGF0aCBkPSJNMTYgNlY0YTIgMiAwIDAgMC0yLTJoLTRhMiAyIDAgMCAwLTIgMnYyIj48L3BhdGg+PHBhdGggZD0iTTIyIDEzYTE4LjE1IDE4LjE1IDAgMCAxLTIwIDAiPjwvcGF0aD48cmVjdCB3aWR0aD0iMjAiIGhlaWdodD0iMTQiIHg9IjIiIHk9IjYiIHJ4PSIyIj48L3JlY3Q+PC9zdmc+","chevron":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNoZXZyb24tcmlnaHQiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJtOSAxOCA2LTYtNi02Ij48L3BhdGg+PC9zdmc+","bulb":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWxpZ2h0YnVsYiIgYXJpYS1oaWRkZW49InRydWUiPjxwYXRoIGQ9Ik0xNSAxNGMuMi0xIC43LTEuNyAxLjUtMi41IDEtLjkgMS41LTIuMiAxLjUtMy41QTYgNiAwIDAgMCA2IDhjMCAxIC4yIDIuMiAxLjUgMy41LjcuNyAxLjMgMS41IDEuNSAyLjUiPjwvcGF0aD48cGF0aCBkPSJNOSAxOGg2Ij48L3BhdGg+PHBhdGggZD0iTTEwIDIyaDQiPjwvcGF0aD48L3N2Zz4=","camera":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLWNhbWVyYSIgYXJpYS1oaWRkZW49InRydWUiPjxwYXRoIGQ9Ik0xMy45OTcgNGEyIDIgMCAwIDEgMS43NiAxLjA1bC40ODYuOUEyIDIgMCAwIDAgMTguMDAzIDdIMjBhMiAyIDAgMCAxIDIgMnY5YTIgMiAwIDAgMS0yIDJINGEyIDIgMCAwIDEtMi0yVjlhMiAyIDAgMCAxIDItMmgxLjk5N2EyIDIgMCAwIDAgMS43NTktMS4wNDhsLjQ4OS0uOTA0QTIgMiAwIDAgMSAxMC4wMDQgNHoiPjwvcGF0aD48Y2lyY2xlIGN4PSIxMiIgY3k9IjEzIiByPSIzIj48L2NpcmNsZT48L3N2Zz4=","close":"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiMyNjMyNDQiIHN0cm9rZS13aWR0aD0iMS43IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIGNsYXNzPSJsdWNpZGUgbHVjaWRlLXgiIGFyaWEtaGlkZGVuPSJ0cnVlIj48cGF0aCBkPSJNMTggNiA2IDE4Ij48L3BhdGg+PHBhdGggZD0ibTYgNiAxMiAxMiI+PC9wYXRoPjwvc3ZnPg=="};
const ico=n=>`<span class="ico"><img src="${iconAssets[n]||iconAssets.home}" alt="" aria-hidden="true"></span>`;
const lucideIcon=paths=>'data:image/svg+xml;utf8,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#263244" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`);
iconAssets.script=lucideIcon('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>');
iconAssets.perf=lucideIcon('<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>');
const financeEntryHref=c=>`/finance/?tab=ledger&search=${encodeURIComponent(c?.name||'')}`;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function formatDate(value,withTime=false){
 const text=String(value??'');
 if(/^\d{4}-\d{2}(?:-\d{2})?$/.test(text))return text.replaceAll('-','.');
 const date=new Date(text);
 if(!text||!Number.isFinite(date.getTime()))return '';
 return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
  ...(withTime?{hour:'2-digit',minute:'2-digit'}:{})}).format(date).replaceAll('-','.');
}
function md(text,sections){
 const links=text=>text.split(/(https?:\/\/[^\s<>"']+)/gi).map((part,i)=>{
  if(i%2===0)return esc(part);
  const url=part.replace(/[.,!?;，。！？；、）】》]+$/u,'');
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>${esc(part.slice(url.length))}`;
 }).join('');
 const inline=line=>line.split(/\*\*([^*]+)\*\*/g).map((part,i)=>i%2?'<strong>'+links(part)+'</strong>':links(part)).join('');
 const blocks=[];
 let items=[];
 for(const line of String(text??'').replace(/\r\n?/g,'\n').split('\n')){
  if(line.startsWith('- ')){items.push('<li>'+inline(line.slice(2))+'</li>');continue}
  if(items.length){blocks.push('<ul>'+items.join('')+'</ul>');items=[]}
  const heading=line.match(/^(#{1,2})\s+(.+)$/);
  if(heading){
   const tag=heading[1]==='#'?'h3':'h4';
   const anchor=sections?`reader-section-${sections.length+1}`:'';
   if(sections)sections.push({anchor,label:heading[2].replace(/\*\*([^*]+)\*\*/g,'$1'),level:heading[1].length});
   blocks.push(`<${tag}${anchor?` id="${anchor}" tabindex="-1"`:''}>${inline(heading[2])}</${tag}>`);
  }
  else blocks.push(line?'<div>'+inline(line)+'</div>':'<br>');
 }
 if(items.length)blocks.push('<ul>'+items.join('')+'</ul>');
 return blocks.join('');
}
const dateStr=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const today=()=>dateStr(new Date()); const monthNow=()=>today().slice(0,7); const uid=()=>crypto.randomUUID();
const names={home:'工作总览',projects:'在服务客户',nonservice:'无服务客户',sales:'销售跟进',clients:'CRM管理',calendar:'排期/考勤 日历',scripts:'视频文案库',production:'素材统计表',finance:'费用台账',team:'红花榜',announcements:'公告栏',knowledge:'团队知识库',feedback:'反馈箱'};
const initialHash=String(location.hash||'').replace(/^#/,'');
const initialQuery=new URLSearchParams(location.search);
let page=Object.hasOwn(names,initialHash)?initialHash:'home',month=monthNow(),query='',filter='全部',db;
const uiPrefKey=name=>`zl-${name}-${location.host}`;
function readUiPref(name,fallback){try{return localStorage.getItem(uiPrefKey(name))||fallback}catch{return fallback}}
function writeUiPref(name,value){try{localStorage.setItem(uiPrefKey(name),value)}catch{}}
let sidebarCollapsed=readUiPref('sidebar-collapsed','0')==='1';
let serviceViewMode=readUiPref('service-view','list')==='kanban'?'kanban':'list';
let calendarViewMode=readUiPref('calendar-view','month')==='week'?'week':'month';
let homeWorkFilter='all',calendarOwnerFilter='',calendarActorFilter='',calendarSearchQuery='',calendarWeekAnchor=today();
let drawerClientList=[],composerExpanded=false,lastRenderedPage='';
if(page==='sales')var initialSalesFlag=true;
const money=v=>'¥ '+Number(v||0).toLocaleString('zh-CN',{maximumFractionDigits:2});
const LC=window.ZL_CLIENT_LIFECYCLE;
function shiftMonth(m,n){return LC.shiftMonth(m,n)}
function dueDate(start,m){return LC.dueDateForMonth(start,m)}
 function seed(){const m=monthNow(),prev=shiftMonth(m,-1);const people=[{id:'t1',name:'林默',role:'销售'},{id:'t2',name:'周扬',role:'销售'},{id:'t3',name:'苏晴',role:'运营'},{id:'t4',name:'许安',role:'运营'},{id:'t5',name:'何川',role:'运营'},{id:'t6',name:'沈禾',role:'摄影'},{id:'t7',name:'唐宁',role:'剪辑'},{id:'t8',name:'陆遥',role:'剪辑'}];
 const clients=[{id:'c1',name:'木野家居',industry:'家居生活',contact:'微信：muye_demo',intent:'高',owner:'t1',stage:'已成交',plan:'标准版',start:prev+'-05',createdAt:prev+'-01'},{id:'c2',name:'青禾口腔',industry:'医疗服务',contact:'微信：qinghe_demo',intent:'高',owner:'t1',stage:'已成交',plan:'尊享版',start:prev+'-18',createdAt:prev+'-10'},{id:'c3',name:'山岚咖啡',industry:'餐饮零售',contact:'微信：shanlan_demo',intent:'中',owner:'t2',stage:'已成交',plan:'基础版',start:prev+'-08',createdAt:prev+'-03'},{id:'c4',name:'原点健身',industry:'运动健康',contact:'微信：yuandian_demo',intent:'高',owner:'t1',stage:'待签约',plan:'标准版',start:'',createdAt:m+'-01'},{id:'c5',name:'知味烘焙',industry:'餐饮零售',contact:'微信：zhiwei_demo',intent:'中',owner:'t2',stage:'已报价',plan:'基础版',start:'',createdAt:m+'-02'},{id:'c6',name:'泊远设计',industry:'设计服务',contact:'微信：boyuan_demo',intent:'低',owner:'t1',stage:'初步接触',plan:'标准版',start:'',createdAt:m+'-03'}];
 const periods={};clients.slice(0,3).forEach((c,i)=>{const tDone=taskNames.map((_,k)=>({owner:(['t3','t4','t7','t5','t3'][k]||'t3'),status:'已完成'}));const tCur=taskNames.map((_,k)=>({owner:(['t3','t4','t7','t5','t3'][k]||'t3'),status:k<(i===0?3:2)?'已完成':'进行中'}));c.currentTasks=tCur;c.cycleNo=1;c.cycleHistory=[];periods[`${c.id}:${prev}`]={fee:plans[c.plan].fee,received:plans[c.plan].fee,recharge:3000,spend:2400,inquiries:45,leads:20,renewal:'已续费',note:'示例：客户认可本月交付，继续合作。',tasks:tDone};periods[`${c.id}:${m}`]={fee:plans[c.plan].fee,received:i===0?0:plans[c.plan].fee,recharge:[3500,8000,1500][i],spend:[2100,5600,900][i],inquiries:[63,106,34][i],leads:[28,42,16][i],renewal:i===0?'待打款':'待沟通',note:'',tasks:tCur}});
 const batches=[{id:'b1',client:'c1',month:m,name:'第一批 · 产品场景种草',talk:8,mix:7,date:m+'-12',from:'09:30',to:'12:00',place:'木野家居展厅',owner:'t3',status:'素材加工'},{id:'b2',client:'c2',month:m,name:'第一批 · 口腔科普专场',talk:12,mix:13,date:m+'-15',from:'14:00',to:'17:30',place:'青禾口腔门店',owner:'t3',status:'待拍摄'},{id:'b3',client:'c3',month:m,name:'第一批 · 门店日常混剪',talk:0,mix:8,date:'',from:'',to:'',place:'客户提供素材',owner:'t3',status:'已发布'}];
 clients.forEach(c=>{c.onboarding=onboardingNames.map((_,i)=>({owner:c.stage==='已成交'?people[i+2].id:'',status:c.stage==='已成交'?'已完成':'进行中'}))});Object.values(periods).forEach(p=>p.hasReport=true);return {version:2,people,clients,periods,batches,logs:[{id:'l1',client:'c1',person:'t1',time:new Date().toISOString(),text:'示例：已确认本月拍摄方向，续费款待客户安排。'},{id:'l2',client:'c4',person:'t1',time:new Date().toISOString(),text:'示例：标准版报价已沟通，客户正在确认合作。'}]};}
db=structuredClone(window.ZL_CLOUD.state);
function migrateOnboarding(data){
 if(data.version>=2)return;
 data.clients.forEach(c=>{
  if(c.onboarding)return;
  const history=Object.entries(data.periods).filter(([key])=>key.startsWith(c.id+':')).sort(([a],[b])=>b.localeCompare(a));
  c.onboarding=onboardingNames.map((_,i)=>{
   const candidates=history.map(([,p])=>p.tasks?.[i]).filter(Boolean);
   const chosen=candidates.find(t=>t.status==='已完成')||candidates.find(t=>t.status==='进行中')||candidates[0];
   return chosen?{...chosen,status:chosen.status==='待开始'?'进行中':chosen.status}:{owner:'',status:'进行中'};
  });
 });
 Object.values(data.periods).forEach(p=>{if(Array.isArray(p.tasks)){p.legacyTasks=p.tasks;p.tasks=p.tasks.slice(2,7)}});
 data.version=2;
}
function onboarding(c){return (c.onboarding||onboardingNames.map(()=>({owner:'',status:'进行中'}))).map(t=>({...t,status:t.status==='待开始'||!t.status?'进行中':t.status}))}
function editOnboarding(c){if(!c.onboarding)c.onboarding=onboarding(c);return c.onboarding}
function operationsOwner(c){
 if(c.opsOwner!==undefined)return c.opsOwner;
 const ids=new Set([...(c.onboarding||[]).map(t=>t.owner),...Object.entries(db.periods).filter(([key])=>key.startsWith(c.id+':')).flatMap(([,p])=>p.tasks.filter((_,i)=>i!==2).map(t=>t.owner)),...db.batches.filter(b=>b.client===c.id).map(b=>b.owner)].filter(id=>id&&ownerAllowed(id,'运营')));
 return ids.size===1?[...ids][0]:'';
}
function customerOwners(c){return `<span>销售：${esc(person(c.owner))}</span><span>运营：${esc(person(operationsOwner(c)))}</span>`}
function firstRenewalDate(c){return c.start?dueDate(c.start,shiftMonth(c.start.slice(0,7),1)):null}
function firstServiceEnd(c){const renewal=firstRenewalDate(c);if(!renewal)return '';const [y,m,d]=renewal.split('-').map(Number);return dateStr(new Date(y,m-1,d-1))}
function isRenewalCustomer(c,asOf=today()){return LC.isRenewalCustomer(c,asOf)}
let lastLifecycleDate=today();
function refreshLifecycle(){const day=today();if(day===lastLifecycleDate||$('.drawer')||Object.keys(summaryDrafts).length)return;lastLifecycleDate=day;render()}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshLifecycle()});
if(typeof window.setInterval==='function')window.setInterval(refreshLifecycle,60000);
function deliveryCounts(c){const p=period(c),bs=visibleBatches().filter(b=>b.client===c.id&&b.month===month);return {done:p.deliveredCount??bs.filter(b=>b.status==='已发布').reduce((n,b)=>n+b.talk+b.mix,0),target:p.deliveryTarget??c.deliveryTarget??bs.reduce((n,b)=>n+b.talk+b.mix,0)}}
function deliveryButton(c,label='已交付条数'){const n=deliveryCounts(c);return `<button class="delivery-count" data-action="delivery:${c.id}" aria-label="${esc(c.name)} 已交付条数 ${n.done}/${n.target}"><b>${n.done}<span> / ${n.target}</span></b><small>${esc(label)}</small></button>`}
function deliveryForm(id){
 const sheet=$('.drawer.sheet')?.dataset;
 if(sheet?.clientSheet===id)returnToClientDetail={id,tab:clientDetailTab,fromService:Boolean(sheet.serviceSheet),fromSales:Boolean(sheet.salesSheet)};
 const c=client(id),n=deliveryCounts(c);
 modal('更新已交付条数',`<div class="notice">${esc(c.name)} · ${month}<br>按月填写，保留其他月份的交付记录。</div>`+
  form(steppedField('已交付条数','deliveredCount',n.done,{step:5})+steppedField('应交付条数','deliveryTarget',n.target,{step:5}),`delivery:${id}`));
}
function parseShootDate(value,year){const match=String(value||'').trim().match(/^(\d{1,2})[/.\-](\d{1,2})$/);if(!match)return null;const mo=Number(match[1]),day=Number(match[2]),date=new Date(Number(year),mo-1,day);return mo>=1&&mo<=12&&date.getFullYear()===Number(year)&&date.getMonth()===mo-1&&date.getDate()===day?dateStr(date):null}
function ownershipForm(id){const c=client(id);modal('设置客户归属',`<div class="notice">${esc(c.name)}<br>每个客户固定一位销售、一位运营，所有环节统一沿用。素材加工由剪辑岗位负责。</div>`+form(selectField('所属销售 *','owner',memberOptions(c.owner,'销售'))+selectField('所属运营 *','opsOwner',memberOptions(operationsOwner(c),'运营')),`ownership:${id}`))}
function onboardingView(c){if(isRenewalCustomer(c))return '';const tasks=onboarding(c),applicable=tasks.filter(t=>t.status!=='不需要'),done=applicable.filter(t=>t.status==='已完成').length;if(!applicable.length||done===applicable.length)return '';return `<details class="onboarding-block new-customer-setup" open><summary>首次开通 <span class="pill orange">${done} / ${applicable.length} 已完成</span><span class="setup-note">由客户所属运营完成一次</span><span class="setup-toggle">${ico('chevron')}</span></summary><div class="tasks setup-tasks">${onboardingNames.map((name,i)=>`<div class="task"><div class="task-title">${name}</div><select aria-label="${esc(c.name)} ${name} 状态" data-setup-client="${c.id}" data-setup-index="${i}" data-setup-field="status">${options(taskStatuses,tasks[i].status)}</select></div>`).join('')}</div></details>`}
migrateOnboarding(db);
function save(options){return syncSave(options)}
const person=id=>db.people.find(p=>p.id===id)?.name||'未分配';const client=id=>db.clients.find(c=>c.id===id);const visibleClients=()=>db.clients.filter(c=>!c.deletedAt);
const actorKey='zl-actor-'+location.host;
const actorBoundKey='zl-actor-bound-'+location.host;
const authAccount=()=>window.ZL_AUTH||null;
const authPersonId=()=>{const pid=authAccount()?.personId;return pid&&db.people.some(p=>p.id===pid)?pid:''};
const isStaffAuth=()=>authAccount()?.role==='staff';
(function bindAuthActor(){
 const acc=authAccount(),pid=authPersonId();
 if(!acc||!pid)return;
 try{
  if(isStaffAuth()||localStorage.getItem(actorBoundKey)!==acc.username){
   localStorage.setItem(actorKey,pid);
   localStorage.setItem(actorBoundKey,acc.username);
  }
 }catch{}
})();
function currentActor(){
 if(isStaffAuth()&&authPersonId())return authPersonId();
 try{
  const id=localStorage.getItem(actorKey);
  if(db.people.some(p=>p.id===id))return id;
 }catch{}
 return authPersonId();
}
function actorAvatar(){
 const id=currentActor(),acc=authAccount(),name=id?person(id):(acc?.name||'');
 if(!name)return `<button type="button" class="actor-avatar actor-reminder" data-action="choose-actor" aria-haspopup="dialog" aria-label="选择当前操作人">请先选择操作人</button>`;
 const delegated=acc&&authPersonId()&&id&&id!==authPersonId();
 const display=delegated?`代录·${name}`:name;
 if(acc){
  return `<button type="button" class="actor-avatar actor-selected" data-action="account-menu" aria-haspopup="dialog"
   aria-label="当前账号：${esc(acc.name)}，当前操作人：${esc(name)}，点击查看账号设置"><span class="avatar">${esc(Array.from(name)[0])}</span><span>${esc(display)}</span></button>`;
 }
 return `<button type="button" class="actor-avatar actor-selected" data-action="choose-actor" aria-haspopup="dialog"
  aria-label="当前操作人：${esc(name)}，点击切换"><span class="avatar">${esc(Array.from(name)[0])}</span><span>${esc(name)}</span></button>`;
}
function openAccountMenu(){
 const acc=authAccount();
 if(!acc)return chooseActor();
 const bound=db.people.find(p=>p.id===acc.personId);
 const activeId=currentActor();
 const roleLabel=acc.role==='editor'?'财务管理员':acc.role==='viewer'?'财务只读':'员工账号';
 const boundLabel=bound?`${bound.name}（${bound.role}）`:'暂未绑定团队成员';
 const activeHint=(!isStaffAuth()&&activeId&&bound&&activeId!==bound.id)?`<p class="sub" style="margin:6px 0 0">当前代录操作人：<b>${esc(person(activeId))}</b></p>`:'';
 modal('当前账号与快捷入口',`
  <div class="account-card">
   <div class="account-card-head">
    <span class="avatar">${esc(Array.from(acc.name)[0]||'员')}</span>
    <div class="account-card-meta">
     <strong>${esc(acc.name)} <span class="sub">@${esc(acc.username||'')}</span></strong>
     <span>绑定档案：${esc(boundLabel)}</span>
    </div>
    <span class="account-badge">${esc(roleLabel)}</span>
   </div>
   ${activeHint}
  </div>
  <div class="account-actions-grid">
   ${btn('查看我的业绩','go-my-perf',true)}
   ${!isStaffAuth()?btn('进入财务中心','go-finance-center'):''}
   ${btn('修改登录密码','account-password')}
   ${!isStaffAuth()?btn('临时切换操作人','choose-actor'):''}
   <button type="button" class="btn danger btn-full" data-action="account-logout">退出当前登录</button>
  </div>`);
}
function openAccountPasswordModal(){
 modal('修改登录密码',`<p class="notice">修改后下次打开工作台或个人业绩页需使用新密码登录（本设备及其他设备登录状态将在退出后失效）。</p>`+
  form(field('当前密码 *','currentPassword','','password','required maxlength="128" autocomplete="current-password"')+
   field('新密码（8 位以上）*','newPassword','','password','required minlength="8" maxlength="128" autocomplete="new-password"')+
   field('确认新密码 *','confirmPassword','','password','required minlength="8" maxlength="128" autocomplete="new-password"'),
  'account-password','确认修改密码'));
}
async function submitAccountPasswordForm(data){
 const cur=String(data.currentPassword||''),next=String(data.newPassword||''),confirm=String(data.confirmPassword||'');
 if(next.length<8||next.length>128)return toast('新密码须为 8 至 128 位字符');
 if(next!==confirm)return toast('两次输入的新密码不一致');
 try{
  const res=await fetch('/api/auth/password',{method:'POST',headers:{'Content-Type':'application/json','X-YHWork-Finance':'1'},body:JSON.stringify({currentPassword:cur,newPassword:next})});
  const body=await res.json().catch(()=>({}));
  if(!res.ok)throw Error(body.error||'修改密码失败');
  close({force:true});
  toast('登录密码已更新');
 }catch(err){toast(err.message||'修改密码失败')}
}
async function logoutWorkspaceAccount(){
 try{await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','X-YHWork-Finance':'1'},body:'{}'})}catch{}
 try{localStorage.removeItem(actorBoundKey)}catch{}
 location.reload();
}
function chooseActor(clientId){
 if(isStaffAuth()&&authPersonId())return openAccountMenu();
 if(clientId&&$('.drawer.sheet[data-client-sheet]')?.dataset.clientSheet===clientId){
  const picker=$('#sheet-actors');
  if(picker){
   picker.hidden=!picker.hidden;
   if(!picker.hidden)picker.querySelector('button')?.focus();
  }
  return;
 }
 const selected=currentActor();
 modal('选择当前操作人',`<div class="actor-choices">
  ${db.people.map(p=>`<button type="button" class="actor-choice" data-action="set-actor:${esc(p.id)}" aria-pressed="${p.id===selected}">
   <strong>${esc(p.name)}</strong><span>${esc(p.role)}${p.id===selected?' · 当前':''}</span>
  </button>`).join('')||'<div class="empty">暂无团队成员</div>'}
 </div>`);
}
function setActor(id,clientId){
 if(!db.people.some(p=>p.id===id))return;
 try{localStorage.setItem(actorKey,id)}catch{return toast('当前浏览器无法记住操作人')}
 if(clientId&&$('.drawer.sheet[data-client-sheet]')?.dataset.clientSheet===clientId){
  $('#sheet-actor-name').textContent=person(id);
  $('.actor-avatar')?.replaceWith(document.createRange().createContextualFragment(actorAvatar()));
  const owner=$('#f-followUpOwner');
  if(owner&&owner.value===([...owner.options].find(option=>option.defaultSelected)?.value??'')){
   for(const option of owner.options)option.defaultSelected=option.value===id;
   owner.value=id;
  }
  $('#sheet-actors').hidden=true;
  $('#sheet-actor-switch').focus();
  return;
 }
 if(pendingServiceQuick===page){serviceQuickFilters[page]='mine';collaborationOwner=''}
 const flowerTarget=pendingFlowerTo;
 pendingFlowerTo=null;
 close({force:true});
 render();
 checkIncomingFlowers();
 if(flowerTarget!==null){openFlowerModal(flowerTarget);return;}
 $('.actor-avatar')?.focus();
}
function batchClientName(b){return (b?.client&&client(b.client)?.name)||b?.name||'未关联客户'}
function batchCustomerVisible(b){if(!b?.client)return true;const c=client(b.client);return c&&!c.deletedAt}
const visibleBatches=()=>db.batches.filter(b=>!b.deletedAt&&batchCustomerVisible(b));
const visibleBatch=id=>visibleBatches().find(b=>b.id===id);
const shootCompletedStatuses=['已拍摄','素材加工','待发布','已发布'];
const batchStatuses=['待拍摄',...shootCompletedStatuses];
const isBatchFilmed=b=>shootCompletedStatuses.includes(b?.status);
const defaultShootOwnerId=()=>db.people.find(p=>hasRole(p,'摄影'))?.id||'';
const batchShootOwner=b=>b?.shootOwner||defaultShootOwnerId();
function batchActorFeeStatus(b,c=b?.client?client(b.client):null){return b?.actorFeeStatus||(batchActor(b,c)==='需要'?'未付':'无演员费')}
function isBatchUnpaidActor(b,c=b?.client?client(b.client):null){return isBatchFilmed(b)&&batchActorFeeStatus(b,c)==='未付'}
const isArchiveStage=stage=>stage==='已成交'||stage==='已停投';
const stoppedClients=()=>visibleClients().filter(c=>c.stage==='已停投');
const rebateRate=c=>c.rebateRate??0;
const cooperationMode=c=>LC.inferCooperationMode(c);
const isRebateClient=c=>LC.isPureRebateClient(c);
const hasServiceAgreement=c=>LC.isManagedServiceClient(c);
const rebateClients=()=>visibleClients().filter(isRebateClient);
const active=()=>visibleClients().filter(c=>hasServiceAgreement(c)&&overlapsServiceMonth(c,month));
const serviceStart=c=>c.serviceStartedOn||c.start||'';
function serviceIntervals(c){return LC.serviceIntervals(c)}
function overlapsServiceMonth(c,m,asOf=today()){return LC.overlapsServiceMonth(c,m,asOf)}
function currentServiceStart(c){return LC.currentServiceStart(c)}
function billingIntervals(c){return LC.billingIntervals(c)}
function currentBillingStart(c){return LC.currentBillingStart(c)}
function preLaunchService(c,asOf=today()){
 const started=currentServiceStart(c);
 return Boolean(started&&started<=asOf&&(!c.start||c.start>asOf));
}
const clientBillingCache=new Map(),clientBillingHistoryCache=new Map(),clientBillingInFlight=new Set();
let latestRenewedMonthsByClient={},clientBillingLastFetch=0;
function ingestClientBillingPayload(data,fallbackMonth='',clientId=''){
 if(!data||!Array.isArray(data.items))return false;
 const targetMonth=data.month||fallbackMonth;
 if(!clientId){
  clientBillingCache.set(targetMonth,{
   itemsByClient:new Map(data.items.map(it=>[it.clientId,it])),
   fetchedAt:Date.now(),
  });
  if(data.renewedMonthsByClient&&typeof data.renewedMonthsByClient==='object'){
   latestRenewedMonthsByClient=data.renewedMonthsByClient;
  }
  clientBillingLastFetch=Date.now();
 }else{
  if(data.client&&clientBillingCache.has(targetMonth)){
   clientBillingCache.get(targetMonth).itemsByClient.set(clientId,data.client);
  }
  if(data.renewedMonthsByClient&&Array.isArray(data.renewedMonthsByClient[clientId])){
   latestRenewedMonthsByClient={...latestRenewedMonthsByClient,[clientId]:data.renewedMonthsByClient[clientId]};
  }
  if(Array.isArray(data.history)){
   clientBillingHistoryCache.set(clientId,{history:data.history,fetchedAt:Date.now()});
  }
 }
 return true;
}
if(window.ZL_BILLING)ingestClientBillingPayload(window.ZL_BILLING,window.ZL_BILLING.month||'','');
async function loadClientBilling(targetMonth=month,{force=false,clientId=''}={}){
 if(!window.ZL_CLOUD||!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth))return;
 const flightKey=clientId?`${targetMonth}:${clientId}`:targetMonth;
 if(clientBillingInFlight.has(flightKey))return;
 if(!force){
  const cached=clientId?clientBillingHistoryCache.get(clientId):clientBillingCache.get(targetMonth);
  if(cached&&Date.now()-cached.fetchedAt<10000)return;
 }
 clientBillingInFlight.add(flightKey);
 try{
  const qs=new URLSearchParams({month:targetMonth});
  if(clientId)qs.set('clientId',clientId);
  const res=await fetch('/api/client-billing?'+qs.toString(),{cache:'no-store'});
  if(!res.ok)return;
  const data=await res.json().catch(()=>null);
  if(!ingestClientBillingPayload(data,targetMonth,clientId))return;
  const openSheetId=$('.drawer.sheet')?.dataset?.clientSheet||'';
  if(openSheetId&&clientDetailTab==='overview'&&(!clientId||clientId===openSheetId)){
   const sec=$('#sheet-billing-section'),openClient=client(openSheetId);
   if(sec&&openClient)sec.outerHTML=customerBillingContent(openClient);
  }else if(!$('.drawer')&&!syncDirtyForm()){
   render();
  }
 }catch{}finally{
  clientBillingInFlight.delete(flightKey);
 }
}
function projectedBilling(c,m=month){return c?clientBillingCache.get(m)?.itemsByClient?.get(c.id)||null:null}
function isProjectedRenewed(clientId,m){return Boolean(clientId&&Array.isArray(latestRenewedMonthsByClient?.[clientId])&&latestRenewedMonthsByClient[clientId].includes(m))}
function monthlyChargeDates(c,m){return LC.monthlyChargeDates(c,m)}
function chargeCount(c,m){return monthlyChargeDates(c,m).length}
function recordedServiceFee(p,c){return Boolean(p&&(p.feeRecorded??(p.received>0||p.fee!==price(c))))}
function financeCustomers(m=month){
 return visibleClients().filter(c=>{
  if(hasServiceAgreement(c)&&overlapsServiceMonth(c,m))return true;
  const proj=projectedBilling(c,m);
  if(proj&&(proj.receivedCents>0||proj.rechargeRecorded||proj.rechargeCents>0||proj.expectedCents>0))return true;
  const p=db.periods[c.id+':'+m];
  return c.paymentDate?.slice(0,7)===m||c.firstWonAt?.slice(0,7)===m||chargeCount(c,m)>0||recordedServiceFee(p,c)||
   Boolean(p&&(p.received>0||p.rechargeRecorded||p.recharge>0||p.spend>0));
 });
}
function financePeriod(c,m=month){
 const p=period(c,m);
 const stored=db.periods[c.id+':'+m];
 const proj=projectedBilling(c,m);
 if(proj){
  const expected=Number((proj.expectedCents/100).toFixed(2));
  const received=Number((proj.receivedCents/100).toFixed(2));
  const recharge=Number((proj.rechargeCents/100).toFixed(2));
  const charges=Array.isArray(proj.dueDates)?proj.dueDates.length:chargeCount(c,m);
  const feePendingLaunch=Boolean(proj.feePendingLaunch);
  const feeUnrecorded=!feePendingLaunch&&!charges&&!hasServiceAgreement(c)&&expected===0&&received===0;
  return {
   ...p,
   fee:expected,
   received,
   recharge,
   rechargeRecorded:Boolean(proj.rechargeRecorded),
   feePendingLaunch,
   feeUnrecorded,
   feeRecorded:proj.receivedCents>0||(!feePendingLaunch&&(charges>0||Boolean(stored?.feeRecorded))),
   renewal:proj.renewalStatus==='已续费'?'已续费':proj.renewalStatus==='不续费'?'不续费':p.renewal,
  };
 }
 const extraRenewal=isProjectedRenewed(c.id,m)?{renewal:'已续费'}:{};
 if((!c.start||m<c.start.slice(0,7))&&(c.serviceStartedOn||c.paymentDate||stored?.received>0)&&
   !stored?.feeRecorded&&(!stored||stored.fee===price(c))){
  return {...p,...extraRenewal,fee:0,feePendingLaunch:true};
 }
 if(recordedServiceFee(stored,c))return {...p,...extraRenewal};
 if(!c.serviceBreaks?.length&&hasServiceAgreement(c))return {...p,...extraRenewal};
 const charges=chargeCount(c,m);
 return {...p,...extraRenewal,fee:Number((LC.standardMonthlyFeeCents(c,m)/100).toFixed(2)),feeUnrecorded:!charges&&!hasServiceAgreement(c)};
}
function renewalPeriod(c,m,start){
 const p=financePeriod(c,m);
 if(p.renewal==='已续费'||isProjectedRenewed(c.id,m)){
  const note=!start||start===c.start?p.note:(p.serviceRenewals?.[start]?.note??'');
  return {...p,renewal:'已续费',note};
 }
 if(!start||start===c.start)return p;
 const saved=p.serviceRenewals?.[start];
 return {...p,renewal:saved?.renewal??'待沟通',note:saved?.note??''};
}
function validServiceDay(date){
 return /^\d{4}-\d{2}-\d{2}$/.test(date)&&parseShootDate(date.slice(5),date.slice(0,4))===date;
}
function serviceAction(c){
 if(cooperationMode(c)==='rebate')return '';
 if(c.stage==='已停投')return 'resume-service';
 if(hasServiceAgreement(c)&&currentServiceStart(c)&&currentServiceStart(c)<=today())return 'pause-service';
 return '';
}
function serviceTransition(c,nextStage,nextMode=cooperationMode(c)){
 if(!c)return '';
 if(nextStage==='已停投'&&serviceAction(c)==='pause-service')return 'pause-service';
 if(nextStage==='已成交'&&nextMode==='service'&&(c.stage==='已停投'||c.serviceBreaks?.at(-1)?.resumedOn===''))return 'resume-service';
 return '';
}
function serviceTransitionFields(c){
 if(!c)return '';
 return `<div class="field full client-service-transition" id="client-service-transition" data-client="${esc(c.id)}" hidden>
  <p class="sub" id="client-service-hint"></p>
  ${field('服务日期','serviceDate',today(),'date',`max="${today()}" disabled`)}
  <div id="client-prior-pause" hidden>${field('原停服日（选填）','priorPause','','date',`max="${today()}" disabled`)}</div>
 </div>`;
}
function refreshClientServiceTransition(){
 const box=$('#client-service-transition');
 if(!box)return;
 const c=client(box.dataset.client);
 if(!c)return;
 const operation=serviceTransition(c,$('#f-stage').value,$('#f-cooperationMode')?.value||cooperationMode(c));
 const paused=operation==='pause-service';
 const date=$('#f-serviceDate');
 box.hidden=!operation;
 date.disabled=!operation;
 date.required=Boolean(operation);
 box.querySelector('label[for="f-serviceDate"]').textContent=paused?'停服日':'恢复日';
 $('#client-service-hint').textContent=paused?'从停服日暂停计费和续费提醒。':'从恢复日开启新的月度服务周期。';
 const last=c.serviceBreaks?.at(-1);
 const showPrior=operation==='resume-service'&&(!last||last.resumedOn)&&serviceStart(c);
 $('#client-prior-pause').hidden=!showPrior;
 $('#f-priorPause').disabled=!showPrior;
}
function applyServiceLifecycle(c,kind,date,priorPause){
 if(!c||c.deletedAt||serviceAction(c)!==kind)return '该客户当前无法执行此操作';
 if(!validServiceDay(date)||date>today())return '请选择有效的实际服务日期';
 const previous=c.serviceBreaks??[],last=previous.at(-1);
 let next;
 if(kind==='pause-service'){
  const start=currentServiceStart(c);
  if(date<start||last?.resumedOn&&date<=last.resumedOn)return '停服日须在本轮服务开始后';
  next=[...previous,{id:uid(),pausedOn:date,resumedOn:''}];
 }else if(last&&!last.resumedOn){
  if(date<=last.pausedOn)return '恢复日须晚于停服日';
  next=[...previous.slice(0,-1),{...last,resumedOn:date}];
 }else{
  const start=last?.resumedOn||serviceStart(c);
  if(start&&date<=start)return '恢复日须晚于原服务开始日';
  if(priorPause&&(!validServiceDay(priorPause)||priorPause<start||priorPause>=date||last&&priorPause===last.resumedOn)){
   return '原停服日须在本轮服务开始日和恢复日之间';
  }
  next=[...previous,{id:uid(),pausedOn:priorPause||'',resumedOn:date,...(c.stopDetails?{stopDetails:c.stopDetails}:{})}];
 }
 c.serviceBreaks=next;
 c.stage=kind==='pause-service'?'已停投':'已成交';
 if(!serviceStart(c))c.serviceStartedOn=date;
 return '';
}
function serviceHistory(c){
 const rows=(c.serviceBreaks??[]).toReversed().map(gap=>`<div class="log"><p>暂停 ${formatDate(gap.pausedOn)||'日期未补录'} · 恢复 ${formatDate(gap.resumedOn)||'待恢复'}</p>
 ${gap.stopDetails?.lastServiceDate?`<p>最后服务 ${formatDate(gap.stopDetails.lastServiceDate)}</p>`:''}${gap.stopDetails?.reason?`<p>停投原因：${esc(gap.stopDetails.reason)}</p>`:''}</div>`);
 return rows.length?`<div class="section-title">服务暂停与恢复</div>${rows.join('')}`:'';
}
function openServiceBreak(c){
 const breakRecord=c.serviceBreaks?.at(-1);
 return breakRecord&&!breakRecord.resumedOn?breakRecord:null;
}
function stopDetails(c){
 const open=openServiceBreak(c);
 return (open?open.stopDetails:c.stopDetails)??{};
}
function lastServiceDate(c){
 const recorded=stopDetails(c).lastServiceDate;
 if(recorded)return recorded;
 const pause=openServiceBreak(c)?.pausedOn;
 const start=c.serviceBreaks?.at(-2)?.resumedOn||serviceStart(c);
 return pause&&(!start||pause>start)?shiftDay(pause,-1):'';
}
function stopDetailsFields(c){
 const {lastServiceDate='',reason=''}=c?stopDetails(c):{};
 return field('最后服务日期（选填）','stopLastDate',lastServiceDate,'date',`max="${today()}"`)+
  textField('停投原因 / 卡点（选填）','stopReason',reason,'maxlength="1000" rows="3" placeholder="例如：投放效果未达预期，客户决定暂停"');
}
function readStopDetails(data){
 const lastServiceDate=data.stopLastDate||'',reason=(data.stopReason||'').trim();
 return lastServiceDate&&(!validServiceDay(lastServiceDate)||lastServiceDate>today())||reason.length>1000?null:{lastServiceDate,reason};
}
function updateStopDetails(c,details){
 const open=openServiceBreak(c);
 if(open){c.serviceBreaks=[...c.serviceBreaks.slice(0,-1),{...open,stopDetails:details}];return}
 c.stopDetails=details;
}
function stopDetailsForm(id){
 const c=client(id);
 if(!c||c.deletedAt||c.stage!=='已停投')return;
 const fallback=!stopDetails(c).lastServiceDate&&lastServiceDate(c);
 modal('编辑停投信息',`<p class="notice">${esc(c.name)}${fallback?` · 最后服务日暂按停服日前一天 ${formatDate(fallback)} 显示。`:''}</p>`+
  form(stopDetailsFields(c),`stop-details:${esc(id)}`,'保存停投信息'));
}
function clientPriceKnown(c){return LC.clientPriceKnown(c)}
function price(c){return !c?0:(c.price===undefined?(plans[c.plan]?.fee||0):Number(c.price))}
function delivery(c){return !c?null:(c.price===undefined?plans[c.plan]||null:Object.values(plans).find(p=>p.fee===price(c))||null)}
function actorLabel(c){return c?.actor==='需要'?'需要':'不需要'}
function requiresFilming(c){return c?.requiresFilming!==false}
function pendingFilmingSchedules(c){
 return visibleBatches().filter(b=>b.client===c.id&&b.date>=today()&&!isBatchFilmed(b))
  .sort((a,b)=>a.date.localeCompare(b.date)||(shootSlot(a)||'').localeCompare(shootSlot(b)||''));
}
function filmingSchedules(id){
 const c=client(id);
 if(!c||c.deletedAt)return;
 const rows=pendingFilmingSchedules(c).map(b=>`<div class="batch-item"><div><b>${esc(shootWhen(b))}</b><div class="sub">拍摄 ${shootCount(b)} 条</div></div><button class="link" data-action="edit-batch:${esc(b.id)}">查看排期</button></div>`);
 modal('核对已有排期',`<p class="notice">${esc(c.name)} · 已有排期仍显示在排期/考勤 日历，确认取消后可删除。</p>`+
  (rows.join('')||'<div class="empty">没有需要核对的排期</div>'));
}
function shootActor(c,t=period(c).tasks[1]){return t?.actor==='需要'?'需要':t?.actor==='不需要'?'不需要':actorLabel(c)}
function batchActor(batch,c){return batch?.actor??shootActor(c)}
function normalizeTaskStatus(s){return taskStatuses.includes(s)?s:'进行中'}
function latestPeriodTasks(c){
 const entries=Object.entries(db.periods||{}).filter(([key])=>key.startsWith(c.id+':')).sort(([a],[b])=>b.localeCompare(a));
 for(const [,p] of entries){
  if(Array.isArray(p?.tasks)&&p.tasks.length===taskNames.length){
   const touched=p.tasks.some(t=>t&&(t.updatedAt||t.owner||(t.status&&t.status!=='待开始')));
   if(touched)return p.tasks.map(t=>({owner:t?.owner||'',status:normalizeTaskStatus(t?.status),...(t?.updatedAt?{updatedAt:t.updatedAt}:{}),...(t?.deadline?{deadline:t.deadline}:{}),...(t?.actor?{actor:t.actor}:{})}));
  }
 }
 return taskNames.map(()=>({owner:'',status:'进行中'}));
}
function clientTasks(c){
 if(Array.isArray(c?.currentTasks)&&c.currentTasks.length===taskNames.length){
  return c.currentTasks.map(t=>({owner:t?.owner||'',status:normalizeTaskStatus(t?.status),...(t?.updatedAt?{updatedAt:t.updatedAt}:{}),...(t?.deadline?{deadline:t.deadline}:{}),...(t?.actor?{actor:t.actor}:{})}));
 }
 return latestPeriodTasks(c);
}
function editClientTasks(c){
 if(!Array.isArray(c.currentTasks)||c.currentTasks.length!==taskNames.length){
  c.currentTasks=latestPeriodTasks(c);
 }
 return c.currentTasks;
}
function startNewServiceCycle(c,reason='手动开启新周期'){
 const current=clientTasks(c);
 c.cycleHistory=[...(c.cycleHistory||[]),{cycleNo:c.cycleNo||1,endedAt:today(),reason,tasks:structuredClone(current)}].slice(-50);
 c.cycleNo=(c.cycleNo||1)+1;
 const now=new Date().toISOString();
 c.currentTasks=current.map(t=>({owner:t?.owner||'',status:'进行中',updatedAt:now}));
}
function period(c,m=month){if(!c)return {fee:0,received:0,recharge:0,spend:0,inquiries:0,leads:0,renewal:'待沟通',note:'',hasReport:false,tasks:taskNames.map(()=>({owner:'',status:'进行中'}))};return db.periods[c.id+':'+m]||{fee:price(c),received:0,recharge:0,spend:0,inquiries:0,leads:0,renewal:'待沟通',note:'',hasReport:false,tasks:taskNames.map(()=>({owner:'',status:'进行中'}))}}
function editPeriod(c,m=month){const key=c.id+':'+m;if(!db.periods[key])db.periods[key]=period(c,m);return db.periods[key]}
const renewalLeadDays=5;
function shiftDay(day,offset){
 const date=new Date(day+'T00:00:00Z');
 date.setUTCDate(date.getUTCDate()+offset);
 return date.toISOString().slice(0,10);
}
function reminders(asOf=today()){
 const items=[];
 for(const c of visibleClients()){
  for(const win of LC.collectClientRenewalDueMonths(c,{asOf,leadDays:renewalLeadDays})){
   const p=renewalPeriod(c,win.month,win.billingStart);
   if(p.fee>0&&!['已续费','不续费'].includes(p.renewal))items.push({c,m:win.month,due:win.due,p});
  }
 }
 return items.sort((a,b)=>a.due.localeCompare(b.due));
}
const pill=(s,cls)=>`<span class="pill ${cls||(['已完成','已成交','已发布','已续费','高'].includes(s)?'green':['待打款','待续费','待签约','进行中','素材加工','待拍摄'].includes(s)?'orange':s==='低'||s==='不续费'?'red':'')} ">${esc(s)}</span>`;
const options=(arr,value)=>arr.map(v=>{const x=typeof v==='string'?{value:v,label:v}:v;return `<option value="${esc(x.value)}" ${x.value===value?'selected':''}>${esc(x.label)}</option>`}).join('');
function hasRole(p,role){return !!p&&String(p.role||'').includes(role)}
function ownerAllowed(id,role){
 const member=db.people.find(p=>p.id===id);
 return !id||hasRole(member,role)||(role==='销售'&&hasRole(member,'运营'));
}
function taskRole(index){return Number(index)===2?'剪辑':'运营'}
function workOwner(id,role){return person(id)+(id&&!ownerAllowed(id,role)?'（需调整）':'')}
const memberOptions=(v,role='')=>{const eligible=db.people.filter(p=>!role||ownerAllowed(p.id,role));return options([{value:'',label:'未分配'},...eligible.map(p=>({value:p.id,label:p.name}))],v)+(v&&role&&!ownerAllowed(v,role)?`<option value="${esc(v)}" selected disabled>${esc(person(v))}（原负责人，需调整）</option>`:'')};
const btn=(text,action,primary=false)=>`<button type="button" class="btn ${primary?'primary':''}" data-action="${action}">${text}</button>`;
function hasUnsavedCrmSheet(){return page==='clients'&&crmTab==='sheet'&&crmSheetDrafts.size>0}
function guardUnsavedCrmSheet(proceed){
 if(!hasUnsavedCrmSheet())return proceed();
 window._pendingSheetLeave=proceed;
 modal('表格有未保存修改',`<p class="notice">当前表格编辑中还有 <strong>${crmSheetDrafts.size} 家</strong>客户的修改尚未保存，离开后未保存的内容将丢失。</p>
  <div class="actions" style="justify-content:flex-end;margin-top:16px">
   <button type="button" class="btn" data-action="close">留在本页</button>
   <button type="button" class="btn danger" data-action="sheet-leave-discard">放弃修改并继续</button>
   <button type="button" class="btn primary" data-action="sheet-leave-save">保存并继续</button>
  </div>`);
}
function nav(p){
 if(!Object.hasOwn(names,p))return;
 const go=()=>{
  const exec=()=>{
   page=p;resetCrmFilters();
   if(p==='sales')crmTab='presales';
   if(p==='clients')crmTab='sheet';
   if(p==='scripts')void loadScripts(false);
   if(p==='production')void loadProduction(false);
   if(p==='calendar')void loadAttendance(false);
   if(p==='finance'||p==='home')void loadClientBilling(month,{force:p==='finance'});
   if(location.hash!=='#'+p)history.replaceState?.(null,'','#'+p);
   render();window.scrollTo?.({top:0,behavior:'instant'});
  };
  if(page==='production'&&p!=='production'&&(prodSheetDrafts.size||prodDeletedIds.size)){
   void guardProdSheetFlush(exec);
   return;
  }
  exec();
 };
 if(page!==p){if(page==='clients'&&crmTab==='sheet')flushCrmSheetAutosave();if(hasUnsavedCrmSheet())return guardUnsavedCrmSheet(go)}
 go();
}
function toggleSidebar(){
 sidebarCollapsed=!sidebarCollapsed;
 writeUiPref('sidebar-collapsed',sidebarCollapsed?'1':'0');
 $('.shell')?.classList.toggle('sidebar-collapsed',sidebarCollapsed);
 const btnEl=$('.sidebar-toggle');
 if(btnEl)btnEl.setAttribute('aria-label',sidebarCollapsed?'展开侧边栏':'收起侧边栏');
}
function sidebarNavigation(count){
 const button=k=>{const iconKey=k==='knowledge'?'brief':k==='scripts'?'script':k;return `<button class="nav-btn ${page===k?'active':''}" data-nav="${k}" title="${names[k]}" aria-label="${names[k]}">${ico(iconKey)}<span class="nav-btn-text">${names[k]}</span></button>`;};
 const group=(label,keys,extra='')=>`<div class="nav-group" role="group" aria-label="${label}"><div class="nav-label">${label}</div>${keys.map(button).join('')}${extra}</div>`;
 const extLink=(href,label,icon)=>`<a class="nav-btn" href="${href}" data-finance-link="1" title="${label}（新页面）" aria-label="${label}（跳转到独立页面）">${ico(icon)}<span class="nav-btn-text">${label}<span class="nav-ext" aria-hidden="true">↗</span></span></a>`;
 const financeExtras=(isStaffAuth()?'':extLink('/finance/','财务中心','ledger'))+extLink('/my/','我的业绩','perf');
 return button('home')+group('客户与销售',['clients','sales','projects','nonservice'])+group('交付生产',['calendar','scripts','production'])+
  group('财务与绩效',['finance'],financeExtras)+group('团队协作',['team','announcements','knowledge','feedback']);
}
function syncPageHash(){
 if(location.hash!=='#'+page||location.search)history.replaceState?.(null,'',location.pathname+'#'+page);
}
function syncActiveClientHighlight(){
 const activeId=$('.drawer.sheet')?.dataset?.clientSheet||'';
 for(const el of $('#app')?.querySelectorAll?.('[data-service-client],[data-kanban-client]')??[]){
  const id=el.dataset.serviceClient||el.dataset.kanbanClient;
  el.classList.toggle('is-active-client',Boolean(activeId&&id===activeId));
 }
}
let lastRenderedNavHtml='',lastMountedNotifKey='';
function render(){
 if(initialSalesFlag){initialSalesFlag=false;crmTab='presales';}
 const scroller=$('.crm-sheet-scroll'),sheetScroll=scroller&&[scroller.scrollLeft,scroller.scrollTop];
 const rs=reminders();
 const pageChanged=lastRenderedPage!==page;
 lastRenderedPage=page;
 const viewHtml=({home:homeView,clients:clientsView,projects:projectsView,nonservice:noServiceView,sales:salesView,finance:financeView,team:teamView,announcements:announcementsView,knowledge:()=>announcementsView(true),feedback:feedbackView,calendar:calendarView,scripts:scriptsView,production:productionView})[page]();
 const navHtml=sidebarNavigation(rs.length);
 const shell=$('#app > .shell');
 if(!shell){
  lastRenderedNavHtml=navHtml;
  $('#app').innerHTML=`<div class="shell${sidebarCollapsed?' sidebar-collapsed':''}"><aside class="sidebar">
   <div class="brand"><img class="brand-mark" src="${brandMark}" alt="YH"><div class="brand-text"><b>YH Work</b><small>业务工作台</small></div>
    <button type="button" class="sidebar-toggle" data-action="toggle-sidebar" aria-label="${sidebarCollapsed?'展开侧边栏':'收起侧边栏'}" title="收起 / 展开侧边栏">
     <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
    </button>
   </div>
   <nav id="sidebar-nav" aria-label="主导航">${navHtml}</nav>
   <div class="sidebar-bottom"><div class="local-info">${ico('bulb')}<strong>保持深度思考</strong></div><div class="profile"><span class="avatar">YH</span><div>YH Work 团队<small>团队在线协作</small></div></div></div>
  </aside><main class="main"><header class="topbar">
   <div class="crumb">YH Work <span class="crumb-sep">/</span> <b id="topbar-crumb">${names[page]}</b></div>
   <div class="top-actions">
    <button type="button" class="topbar-search" data-action="command-palette" aria-label="全局快速查找（Ctrl+K）">
     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
     <span>快速查找</span><kbd>${/Mac|iPhone|iPad/i.test(navigator.platform||'')?'⌘K':'Ctrl K'}</kbd>
    </button>
    <button id="cloud-status" data-action="sync-status" data-mode="${syncConflict||syncError?'error':syncBusy||syncQueue.length?'pending':'ok'}">${syncConflict?'修改冲突 · 点击处理':syncError?'同步失败 · 点击重试':syncBusy||syncQueue.length?'正在同步…':'团队数据已同步'}</button>
    <span class="top-date">${formatDate(today())} · 周${'日一二三四五六'[new Date().getDay()]}</span>
    <span id="topbar-notifications" class="zl-notif-wrap"></span>
    <span id="topbar-actor">${actorAvatar()}</span>
   </div>
  </header><div class="content${pageChanged?' page-enter':''}" id="page-content">${viewHtml}<div class="footer-note"><span>YH Work · 服务型团队经营工作台</span><span>共用线上数据 · 约每5秒同步更新</span></div></div></main></div>`;
 }else{
  shell.classList.toggle('sidebar-collapsed',sidebarCollapsed);
  if(navHtml!==lastRenderedNavHtml){lastRenderedNavHtml=navHtml;$('#sidebar-nav').innerHTML=navHtml;}
  $('#topbar-crumb').textContent=names[page];
  $('#topbar-actor').innerHTML=actorAvatar();
  const content=$('#page-content');
  if(pageChanged){
   content.classList.remove('page-enter');
   requestAnimationFrame(()=>content.classList.add('page-enter'));
  }else{
   content.classList.remove('page-enter');
  }
  content.innerHTML=`${viewHtml}<div class="footer-note"><span>YH Work · 服务型团队经营工作台</span><span>共用线上数据 · 约每5秒同步更新</span></div>`;
 }
 mountWorkspaceNotifications();
 showDemoImages($('#app'));
 syncActiveClientHighlight();
 if(page==='scripts'&&scriptsSubTab==='scripts')requestAnimationFrame(autoSizeAllScriptTextareas);
 const sheet=$('.crm-sheet-scroll');if(sheet&&sheetScroll){[sheet.scrollLeft,sheet.scrollTop]=sheetScroll}
 syncPageHash();
 if(window.innerWidth<=720)requestAnimationFrame(()=>$('.sidebar .nav-btn.active')?.scrollIntoView?.({inline:'center',block:'nearest'}));
}
function heading(eye,title,desc,buttons=''){return `<div class="page-title"><div><div class="eyebrow">${eye}</div><h1>${title}</h1><div class="sub">${desc}</div></div><div class="actions">${buttons}</div></div>`}
function monthInput(){return `<input class="month" aria-label="选择业务月份" type="month" value="${month}" data-month>`}
function metric(label,value,unit,foot,icon,featured=false,ratio=null){
 const meter=ratio===null?'':`<div class="metric-meter"><i style="width:${Math.max(0,Math.min(100,Math.round(ratio*100)))}%"></i></div>`;
 return `<div class="metric ${featured?'featured':''}"><div class="label">${label}</div><span class="corner">${ico(icon)}</span><div class="value">${value}<span>${unit}</span></div>${meter}<div class="foot">${foot}</div></div>`;
}
function clientName(c){return `<div class="company"><span class="company-icon">${esc(c.name.slice(0,1))}</span><div><b>${esc(c.name)}</b><small>${c.industry?esc(c.industry)+' · ':''}${clientPriceKnown(c)?money(price(c))+'/月':'服务费待补'}</small></div></div>`}
function renewalUrgency(due,day=today()){
 const days=Math.round((Date.parse(due)-Date.parse(day))/86400000);
 return {days,tone:days<=1?'critical':days<=3?'soon':'later',label:days<0?`已逾期 ${-days} 天`:days===0?'今天到期':`${days} 天后到期`};
}
function renewalTopButton(items){
 const count=items.length;
 return `<button type="button" class="renewal-top-button" title="续费提醒${count?' · '+count+' 项':''}" aria-label="查看到期续费提醒" data-action="reminders">${ico('bell')}${count?`<b aria-label="${count} 项">${count}</b>`:''}</button>`;
}
function renewalHomeBanner(items,day=today()){
 if(!items.length)return '';
 const overdue=items.filter(item=>item.due<day).length,dueToday=items.filter(item=>item.due===day).length;
 if(!overdue&&!dueToday)return '';
 return `<section class="renewal-home-banner is-urgent" aria-label="续费提醒">
  ${ico('bell')}<div><strong>${overdue+dueToday} 项续费急需处理</strong><div class="renewal-home-counts">${[
   overdue&&`<span class="overdue">已逾期 ${overdue} 项</span>`,dueToday&&`<span class="due-today">今日到期 ${dueToday} 项</span>`,
   items.length-overdue-dueToday>0&&`<span>另有 ${items.length-overdue-dueToday} 项即将到期</span>`].filter(Boolean).join('')}</div></div>
  <button type="button" class="btn small" data-action="reminders">查看续费提醒 →</button></section>`;
}
function renewalRows(items,day=today()){
 const isFinEditor=authAccount()?.role==='editor';
 return items.length?items.map(({c,m,due,p})=>{
  const urgency=renewalUrgency(due,day);
  const ren=displayRenewalState(p.renewal);
  return `<div class="renew-row renewal-reminder-row">
  <div class="renewal-reminder-date ${urgency.tone}" aria-label="${urgency.label}"><small>${urgency.days<0?'已逾期':urgency.days===0?'今天到期':'剩余'}</small><strong>${Math.abs(urgency.days)}</strong><small> 天</small><time datetime="${due}">${formatDate(due)}</time></div>
  <div class="info"><strong>${esc(c.name)}</strong><div class="sub">服务费 ${money(p.fee)}</div><div class="renew-owners">${customerOwners(c)}</div></div>
  <div class="renewal-row-actions">${pill(ren)}<button class="link" data-action="detail:${c.id}:timeline">跟进沟通 →</button>
  ${isFinEditor?`<a class="btn small primary" href="${esc(financeEntryHref(c))}" data-finance-link>去财务登记续费 →</a>`:''}<button class="btn small" data-action="confirm-no-renewal:${c.id}:${m}">不续费</button></div>
 </div>`}).join(''):'<div class="empty">当前没有待处理的续费提醒</div>';
}
function openRenewalReminders(){
 modal('到期续费提醒',`<div class="renewal-help"><p>续费提前 ${renewalLeadDays} 天提醒；财务中心录入并确认「续费服务费」后自动标为已续费。</p><details><summary aria-label="查看续费提醒规则">?</summary><p>按月度合作日计算，次月没有对应日期时取月末。应收为零不提醒；运营/销售只需在客户确定流失时点「不续费」。</p></details></div>${renewalRows(reminders())}`,true);
}
function defaultNoRenewalPauseDate(due){return due&&due<=today()?due:today()}
function confirmRenewalStatus(id,m,status){
 const item=reminders().find(r=>r.c.id===id&&r.m===m);
 if(!item)return toast('这期续费提醒已处理或已失效');
 if(status==='不续费'){
  const pauseDate=defaultNoRenewalPauseDate(item.due);
  modal('确认续费结果',`<p class="notice">将 <strong>${esc(item.c.name)}</strong> 的 ${formatDate(m)} 服务标记为「不续费」，同时把该客户移入「无服务客户（已停投）」，从停服日起停止计费与后续续费提醒。</p>`+
   form(`<input type="hidden" name="renewal" value="不续费">${field('停服日','pauseDate',pauseDate,'date',`max="${today()}" required`)}${textField('停投原因（选填）','stopReason','','maxlength="1000" placeholder="如：合同到期不续费"')}`,`renew-quick:${id}:${m}`,'确认不续费并移入无服务客户','reminders'));
 }
}
function renewalPreview(items){
 const customers=new Map();
 for(const item of items){
  if(!customers.has(item.c.id))customers.set(item.c.id,[]);
  customers.get(item.c.id).push(item);
 }
 return [...customers.values()].slice(0,2).map(group=>group.length===1?renewalRows(group):
  `<details class="renewal-group"><summary>${esc(group[0].c.name)} · ${group.length} 期待处理</summary>${renewalRows(group)}</details>`).join('')||
  renewalRows([]);
}
let workOwnerFilter='',workOwnerDefaulted=false;
function myWorkItems(renewals,day=today()){
 const work=[];
 const add=(c,label,date,action,owners,details={})=>{
  if(!workOwnerFilter||owners.includes(workOwnerFilter))work.push({c,label,date,action,...details});
 };
 const shootHorizon=shiftDay(day,3);
 for(const b of visibleBatches().filter(b=>b.date&&b.date>=day&&b.date<=shootHorizon&&!isBatchFilmed(b))){
  const c=client(b.client);
  if(c)add(c,`${b.date===day?'今日拍摄':'拍摄 · '+formatDate(b.date)} · ${shootSlot(b)||'时段待确认'} · ${shootCount(b)} 条`,b.date,'edit-batch:'+b.id,[operationsOwner(c),batchShootOwner(b)],{dateLabel:'拍摄日',verb:'看排期'});
 }
 for(const b of visibleBatches().filter(b=>isBatchUnpaidActor(b))){
  const c=client(b.client);
  if(c)add(c,`演员费待处理 · ${formatDate(b.date)}`,b.date,'edit-batch:'+b.id,[batchShootOwner(b),operationsOwner(c)],{dateLabel:'拍摄日',verb:'处理演员费'});
 }
 const salesHorizon=shiftDay(day,3);
 for(const c of visibleClients()){
  if(c.deletedAt||isArchiveStage(c.stage)||c.stage==='暂不合作')continue;
  const next=salesFollowUp(c);
  if(!next?.date||next.date>salesHorizon)continue;
  add(c,(next.date<day?'售前跟进已逾期 · ':'售前跟进 · ')+(next.text||'待安排沟通'),next.date,`detail:${c.id}:timeline`,[c.owner],{dateLabel:'跟进日',verb:'记录跟进'});
 }
 for(const {c,m,due,p} of renewals){
  const label=`续费 · ${renewalUrgency(due,day).label}`;
  const fee=clientPriceKnown(c)||p.feeRecorded||p.fee>0||p.received>0?money(p.fee):'待补';
  add(c,label,due,`detail:${c.id}:timeline`,[c.owner,operationsOwner(c)],{fee,dateLabel:'续费到期日',verb:'跟进续费',secondary:`confirm-no-renewal:${c.id}:${m}`,secondaryLabel:'标记不续费'});
 }
 const deadline=shiftDay(day,7);
 for(const [key,p] of Object.entries(db.periods)){
  const next=p.followUp;
  if(!next||next.done||!(next.text||next.owner||next.due)||next.due>deadline)continue;
  const [id,m]=key.split(':'),c=client(id);
  if(!c||c.deletedAt||!hasServiceAgreement(c))continue;
  add(c,(next.due&&next.due<day?'跟进已逾期 · ':'客户跟进 · ')+(next.text||'待补充'),next.due,`edit-summary:${id}:${m}`,next.owner?[next.owner]:[c.owner,operationsOwner(c)],{verb:'更新跟进'});
 }
 return work.sort((a,b)=>(a.date||'9999').localeCompare(b.date||'9999'));
}
function myWorkView(renewals,day=today(),work=myWorkItems(renewals,day)){
 const allGroups=[
  ['today','今天',work.filter(item=>item.date===day)],
  ['overdue','已逾期',work.filter(item=>item.date&&item.date<day)],
  ['upcoming','接下来',work.filter(item=>!item.date||item.date>day)]
 ];
 const counts={all:work.length,today:allGroups[0][2].length,overdue:allGroups[1][2].length,upcoming:allGroups[2][2].length};
 const groups=homeWorkFilter==='all'?allGroups:allGroups.filter(([k])=>k===homeWorkFilter);
 const row=({c,label,date,action,fee,verb,secondary,secondaryLabel='标记不续费',dateLabel='截止日'})=>`<div class="my-work-item">
  <span class="my-work-date ${!date?'undated':date<day?'overdue':date===day?'due-today':''}">
   <span>${dateLabel}</span>${date?`<time datetime="${esc(date)}">${esc(formatDate(date))}</time>`:'<b>待定</b>'}
  </span>
  <span class="my-work-client"><b>${esc(c.name)}</b><span class="my-work-owners">${customerOwners(c)}</span></span>
  <span class="my-work-details"><span>${esc(label)}</span>${fee!==undefined?`<span class="my-work-fee">本期服务费 <b>${esc(fee)}</b></span>`:''}</span>
  <span class="my-work-actions"><button type="button" class="link" data-action="${esc(action)}">${verb}</button>${secondary?`<button type="button" class="link" data-action="${esc(secondary)}">${esc(secondaryLabel)}</button>`:''}</span>
 </div>`;
 const showLimit=homeWorkFilter==='all'?3:6;
 const sections=groups.filter(([,,items])=>items.length).map(([,label,items])=>`<section class="my-work-group"><h3>${label} <span>${items.length} 项</span></h3>
  ${items.slice(0,showLimit).map(row).join('')}
  ${items.length>showLimit?`<details><summary>展开其余 ${items.length-showLimit} 项</summary>${items.slice(showLimit).map(row).join('')}</details>`:''}</section>`);
 const filterTabs=[['all','全部'],['today','今天'],['overdue','已逾期'],['upcoming','接下来']];
 return `<section class="panel my-work"><div class="panel-head"><div><h2>我的待办</h2><small>售前跟进、近 3 天拍摄、续费和到期跟进</small></div>
  <div class="my-work-controls">
   <div class="service-quick-filters" role="group" aria-label="待办时段">${filterTabs.map(([k,l])=>`<button type="button" class="tab ${homeWorkFilter===k?'on':''}" data-action="home-work-filter:${k}">${l}${counts[k]?` <span class="tag-count">${counts[k]}</span>`:''}</button>`).join('')}</div>
   <select class="filter" aria-label="待办负责人" data-work-owner>${options([{value:'',label:'全部负责人'},...db.people.map(p=>({value:p.id,label:p.name}))],workOwnerFilter)}</select>
  </div></div>
  ${sections.join('')||'<div class="empty">当前筛选下没有待办事项</div>'}</section>`;
}
function homePipeline(){
 const all=visibleClients(),max=Math.max(1,...stages.map(s=>all.filter(c=>c.stage===s).length));
 return `<section class="panel"><div class="panel-head"><div><h2>客户推进</h2><small>每一次沟通，都离合作更近一步</small></div><div class="pipeline-links"><button class="link" data-nav="sales">售前跟进 ${ico('arrow')}</button><button class="link" data-nav="clients">客户总表 ${ico('arrow')}</button></div></div><div class="pipeline">${stages.map(s=>{const n=all.filter(c=>c.stage===s).length;return `<button class="pipe ${s==='已成交'?'won':''}" data-stage-filter="${s}"><span>${s}</span><b>${n}<span>家</span></b><div class="pipe-bar"><i style="width:${Math.round(n/max*100)}%"></i></div></button>`}).join('')}</div><div class="pipeline-note"><span class="dot"></span>高意向客户 ${all.filter(c=>c.intent==='高'&&!['已成交','暂不合作'].includes(c.stage)).length} 家，继续推进下一步沟通。</div></section>`;
}
function homeDeliveryTable(cs){return `<div class="table-wrap"><table><thead><tr><th>客户 / 合作月费</th><th>执行进度</th><th>已交付条数</th><th>销售负责人</th><th>续费状态</th><th></th></tr></thead><tbody>${cs.length?cs.map(c=>{const p=period(c),{done,total}=taskSummary(c),nb=deliveryCounts(c).done,target=deliveryCounts(c).target;return `<tr><td>${clientName(c)}</td><td><span class="num">${done} / ${total}</span> <span class="muted" style="font-size:10px">环节完成</span><div class="progress-track"><i style="width:${done/total*100}%"></i></div></td><td><span class="num">${nb}${target===null?'':' / '+target}</span> <span class="muted">条</span></td><td>${esc(person(c.owner))}</td><td>${pill(p.renewal)}</td><td><button class="link" data-action="detail:${c.id}">查看 →</button></td></tr>`}).join(''):'<tr><td colspan="6" class="empty">该月还没有在服务客户，可在客户档案填写上线起算日。</td></tr>'}</tbody></table></div>`}
function deliveryBehind(c,day=today()){
 const {done,target}=deliveryCounts(c);
 return target>done&&(month<day.slice(0,7)||taskSummary(c).applicable.some(t=>t.status!=='已完成'&&t.deadline&&t.deadline<day));
}
function deliveryTotals(customers=active()){
 const totals={done:0,total:0,running:0,behind:0};
 for(const c of customers){
  const {done,target}=deliveryCounts(c),summary=taskSummary(c);
  totals.done+=done;totals.total+=target??0;
  if(summary.done<summary.total)totals.running++;
  if(deliveryBehind(c))totals.behind++;
 }
 return totals;
}
function homeAlerts(won=visibleClients().filter(c=>c.stage==='已成交'),customers=active(),totals=deliveryTotals(customers)){
 const missing=won.filter(c=>hasServiceAgreement(c)&&!customers.includes(c)).length;
 const overdue=financeCustomers().map(c=>ledgerRecord(c)).filter(r=>r.overdue);
 const unassigned=won.filter(c=>!c.owner).length;
 return [
  {level:'orange',title:'本月未启动服务',desc:`${missing} 家已成交客户`,count:missing,action:'home-alert:unstarted'},
  {level:'red',title:'逾期未收',desc:`${overdue.length} 家 · ${money(overdue.reduce((sum,r)=>sum+r.balance,0))}`,count:overdue.length,action:'home-alert:overdue'},
  {level:'gray',title:'未分配销售',desc:`${unassigned} 家已成交客户`,count:unassigned,action:'home-alert:unassigned'},
  {level:'orange',title:'交付进度落后',desc:`${totals.behind} 家 · 逾期环节或上月未交齐`,count:totals.behind,action:'home-alert:behind'}
 ];
}
function openHomeAlert(key){
 if(key==='behind')return openHomeDeliveries(true);
 if(key==='overdue'){
  ledgerTab='service';ledgerQuery='';Object.assign(ledgerFilters.service,{sales:'',operations:'',status:'overdue'});
  return nav('finance');
 }
 page='clients';crmTab='sheet';resetCrmFilters();
 crmFilters.status=key==='unstarted'?'未启动服务':'';
 if(key==='unassigned')Object.assign(crmFilters,{sales:'unassigned',status:'已成交客户'});
 render();window.scrollTo?.({top:0,behavior:'instant'});
}
function openHomeDeliveries(onlyBehind=false){
 const customers=active().filter(c=>!onlyBehind||deliveryBehind(c));
 modal(onlyBehind?'交付进度落后':'月度交付进度',`<p class="notice">${formatDate(month)} · ${customers.length} 家</p>`+homeDeliveryTable(customers),true);
}
let homeAttRecords=null,homeAttFetched=0,homeAttLoading=false,homeFeedExpanded=false,homeFeedCategory='all';
const homeFeedFoldKey='zl-home-team-feed-'+location.host;
let homeTeamFeedOpen=false;
try{homeTeamFeedOpen=localStorage.getItem(homeFeedFoldKey)==='1'}catch{}
async function loadHomeAttendance(force=false){
 if(homeAttLoading||!window.ZL_CLOUD)return;
 if(!force&&homeAttRecords&&Date.now()-homeAttFetched<20000)return;
 homeAttLoading=true;
 try{
  const from=today(),to=shiftDay(from,3);
  const data=await attendanceApi(`?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  homeAttRecords=data.records||[];
  homeAttFetched=Date.now();
  if(page==='home'&&!$('.drawer'))render();
 }catch{}finally{homeAttLoading=false}
}
function collectHomeTeamEvents(){
 const t=today(),t3=shiftDay(t,3),ago7=shiftDay(t,-6);
 const items=[];
 for(const r of (homeAttRecords||[])){
  if(r.kind==='其他扣款'||r.workDate<t||r.workDate>t3)continue;
  const rel=r.workDate===t?'今天':(r.workDate===shiftDay(t,1)?'明天':r.workDate.slice(5));
  const detail=r.note?` · ${r.note}`:'';
  items.push({
   id:'att:'+r.id,kind:'attendance',badge:'考勤',tone:r.kind==='事假'||r.kind==='病假'?'warn':'blue',
   sortTime:r.workDate===t?`${t}T23:59`:`${r.workDate}T08:00`,
   title:`🗓️ ${person(r.personId)} ${r.kind}（${rel} ${r.slot}）`,
   desc:detail?detail.slice(3):'点击查看排期/考勤日历',
   timeLabel:rel,
   action:`go-calendar-date:${r.workDate}`,
  });
 }
 for(const b of visibleBatches()){
  if(b.date!==t)continue;
  items.push({
   id:'shoot:'+b.id,kind:'shoot',badge:'外拍',tone:'orange',
   sortTime:`${t}T22:00`,
   title:`🎬 今日外拍 · ${batchClientName(b)}（${shootSlot(b)}）`,
   desc:`${shootCount(b)} 条 · 摄影 ${person(batchShootOwner(b))}`,
   timeLabel:'今天',
   action:`edit-batch:${b.id}`,
  });
 }
 const actor=currentActor();
 for(const c of (praiseState?.celebrations||[])){
  const dayStr=String(c.createdAt||'').slice(0,10);
  if(dayStr&&dayStr<ago7)continue;
  const claps=c.claps||[];
  items.push({
   id:'cel:'+c.id,kind:'celebration',badge:'喜报',tone:'gold',
   sortTime:String(c.createdAt||t),
   title:`${c.title||'🎉 团队喜报'}`,
   desc:c.message||'',
   timeLabel:formatDate(c.createdAt,true),
   celId:c.id,clapCount:claps.length,clapped:Boolean(actor&&claps.includes(actor)),
   action:c.clientId?`detail:${c.clientId}`:'',
  });
 }
 for(const f of (praiseState?.flowers||[])){
  const dayStr=String(f.day||f.createdAt||'').slice(0,10);
  if(dayStr&&dayStr<ago7)continue;
  items.push({
   id:'flw:'+f.id,kind:'flower',badge:'小红花',tone:'pink',
   sortTime:String(f.createdAt||f.day||t),
   title:`🌸 ${person(f.fromId)} 送给 ${person(f.toId)} 一朵小红花${f.tag?` · ${f.tag}`:''}`,
   desc:f.note?`「${f.note}」`:'',
   timeLabel:formatDate(f.createdAt||f.day,true),
   flowerId:f.id,
   commentCount:Number(f.commentCount||0),
   action:`go-flower-comment:${f.id}`,
  });
 }
 for(const v of (hotVideosState?.videos||[])){
  const dayStr=String(v.createdAt||'').slice(0,10);
  if(dayStr&&dayStr<ago7)continue;
  const tags=[v.industry,v.tier,v.videoType,...(v.perfTags||[])].filter(Boolean).slice(0,4).join(' · ');
  items.push({
   id:'hv:'+v.id,kind:'hot',badge:'跑量',tone:'red',
   sortTime:String(v.createdAt||t),
   title:`🔥 新跑量案例 · ${v.title||v.clientName||'视频案例'}`,
   desc:[v.clientName,tags,v.note].filter(Boolean).join(' · ').slice(0,90),
   timeLabel:formatDate(v.createdAt,true),
   action:'go-hot-videos',
  });
 }
 for(const item of [...visibleAnnouncements(false).map(x=>({...x,_k:false})),...visibleAnnouncements(true).map(x=>({...x,_k:true}))]){
  const dayStr=String(item.createdAt||item.updatedAt||'').slice(0,10);
  if(dayStr&&dayStr<ago7)continue;
  items.push({
   id:'ann:'+item.id,kind:'announce',badge:item._k?'知识库':'公告',tone:'blue',
   sortTime:String(item.updatedAt||item.createdAt||t),
   title:`📢 ${item.title}`,
   desc:`${person(item.author)} 发布`,
   timeLabel:formatDate(item.updatedAt||item.createdAt,true),
   action:(item._k?'view-knowledge:':'view-announcement:')+item.id,
  });
 }
 for(const f of (db.feedback||[]).filter(x=>!x.deletedAt)){
  const dayStr=String(f.createdAt||'').slice(0,10);
  if(dayStr&&dayStr<ago7)continue;
  items.push({
   id:'fb:'+f.id,kind:'feedback',badge:'反馈',tone:'gray',
   sortTime:String(f.createdAt||t),
   title:`💬 新反馈 · ${f.title}`,
   desc:`${person(f.author)} · ${f.status||'待处理'}`,
   timeLabel:formatDate(f.createdAt,true),
   action:`feedback-detail:${f.id}`,
  });
 }
 items.sort((a,b)=>String(b.sortTime).localeCompare(String(a.sortTime)));
 return items;
}
function homeTeamFeed(){
 const all=collectHomeTeamEvents();
 if(!all.length)return '';
 const cats=[['all','全部'],['attendance','考勤'],['shoot','外拍'],['celebration','喜报'],['flower','小红花'],['hot','跑量'],['announce','公告'],['feedback','反馈']];
 const counts=Object.fromEntries(cats.map(([k])=>[k,k==='all'?all.length:all.filter(x=>x.kind===k).length]));
 if(homeFeedCategory!=='all'&&!counts[homeFeedCategory])homeFeedCategory='all';
 const summaryParts=cats.slice(1).filter(([k])=>counts[k]>0).map(([k,l])=>`${l} ${counts[k]}`).join(' · ');
 const list=homeFeedCategory==='all'?all:all.filter(x=>x.kind===homeFeedCategory);
 const shown=homeFeedExpanded?list:list.slice(0,4);
 const filterBar=cats.filter(([k])=>k==='all'||counts[k]>0).map(([k,l])=>`<button type="button" class="team-feed-chip${homeFeedCategory===k?' is-on':''}" data-action="team-feed-cat:${k}">${l}${counts[k]?` <small>${counts[k]}</small>`:''}</button>`).join('');
 const rowsHtml=shown.map(it=>`<div class="team-feed-item">
  <span class="team-feed-badge is-${it.tone}">${esc(it.badge)}</span>
  <div class="team-feed-main">
   <div class="team-feed-title">${it.action?`<button type="button" class="link team-feed-link" data-action="${esc(it.action)}">${esc(it.title)}</button>`:`<strong>${esc(it.title)}</strong>`}</div>
   ${it.desc?`<div class="team-feed-desc">${esc(it.desc)}</div>`:''}
  </div>
  <div class="team-feed-right">
   ${it.celId?`<button type="button" class="clap-btn${it.clapped?' is-clapped':''}" data-action="praise-clap:${esc(it.celId)}" aria-pressed="${it.clapped}" aria-label="为 ${esc(it.title)} 鼓掌，当前 ${it.clapCount} 次">👏 <b>${it.clapCount}</b></button>`:''}
   ${it.flowerId?`<button type="button" class="flower-comment-toggle-btn" data-action="go-flower-comment:${esc(it.flowerId)}">💬 ${it.commentCount?it.commentCount:'评论'}</button>`:''}
   <time class="team-feed-time">${esc(it.timeLabel)}</time>
  </div>
 </div>`).join('');
 const moreBtn=list.length>4?`<button type="button" class="link" data-action="team-feed-toggle">${homeFeedExpanded?'收起 ↑':`展开全部 (${list.length}) ↓`}</button>`:'';
 const sendFlowerBtn=currentActor()&&praiseState?.todaySentByPerson?.[currentActor()]?'':'<button type="button" class="link" data-action="open-flower:">🌸 送红花</button>';
 return `<details class="panel home-team-feed home-team-feed-fold" data-home-fold="team-feed"${homeTeamFeedOpen?' open':''} aria-label="团队动态">
  <summary class="home-team-feed-summary">
   <span class="home-team-feed-title"><strong>📣 团队动态</strong><span>共 ${all.length} 条${summaryParts?`（${summaryParts}）`:''}</span></span>
   <span class="home-team-feed-latest">${esc(all[0].title)}</span>
   <span class="compact-group-toggle"><span class="when-open">收起</span><span class="when-closed">展开</span>${ico('chevron')}</span>
  </summary>
  <div class="home-team-feed-fold-body">
   <div class="home-team-feed-head">
    <div class="home-team-feed-tools">${filterBar}${moreBtn}${sendFlowerBtn}</div>
   </div>
   <div class="home-team-feed-list">${rowsHtml}</div>
  </div>
 </details>`;
}
function homeRoleLinks(){
 const me=db.people.find(p=>p.id===authPersonId());
 if(!me)return '';
 const links=[];
 if(hasRole(me,'销售'))links.push(['sales','销售跟进']);
 if(hasRole(me,'运营'))links.push(['projects','在服务客户']);
 if(hasRole(me,'摄影'))links.push(['calendar','排期/考勤 日历']);
 if(hasRole(me,'剪辑'))links.push(['production','素材统计表'],['scripts','视频文案库']);
 return `<section class="panel home-role-links"><div class="panel-head"><div><h2>我的常用入口</h2><small>${esc(me.name)} · ${esc(me.role||'成员')}</small></div></div><div class="home-role-links-row">${links.map(([k,l])=>`<button type="button" class="btn" data-nav="${k}">${esc(l)}</button>`).join('')}<a class="btn" href="/my/" data-finance-link="1">我的业绩 ↗</a></div></section>`;
}
function homeView(){
 const staffView=isStaffAuth()&&!!authPersonId();
 if(staffView&&!workOwnerDefaulted){workOwnerDefaulted=true;if(!workOwnerFilter)workOwnerFilter=authPersonId();}
 if(window.ZL_CLOUD){
  queueMicrotask(()=>{
   void loadHomeAttendance(false);
   void loadHotVideos(false);
   void loadClientBilling(month,{force:false});
  });
 }
 const cs=active(),won=visibleClients().filter(c=>c.stage==='已成交');
 const ps=financeCustomers().map(c=>ledgerRecord(c)),rs=reminders(),work=myWorkItems(rs);
 const totals=deliveryTotals(cs),alerts=homeAlerts(won,cs,totals),missing=won.length-cs.length;
 const alertOrder={red:0,orange:1,gray:2};
 const visibleAlerts=alerts.filter(a=>a.count>0).sort((a,b)=>(alertOrder[a.level]??9)-(alertOrder[b.level]??9));
 const alertsBody=visibleAlerts.length
  ?visibleAlerts.map(a=>`<div class="home-alert"><i class="home-alert-${a.level}" aria-hidden="true"></i><div><b>${a.title}</b><small>${a.desc}</small></div><button class="link" data-action="${a.action}" aria-label="查看${a.title}">查看 →</button></div>`).join('')
  :`<div class="empty">✓ 今日无异常</div>`;
 const sum=get=>ps.reduce((total,row)=>total+get(row),0);
 const ratio=(a,b)=>a.toLocaleString('zh-CN')+'<span class="ratio-divider">/</span>'+b.toLocaleString('zh-CN');
 const receivedSum=sum(r=>r.p.received),feeSum=sum(r=>r.known?r.p.fee:0);
 const [year,m]=month.split('-');
 const shoots=visibleBatches().filter(b=>b.date===today()).length;
 const todayLeaveCount=new Set((homeAttRecords||[]).filter(r=>r.workDate===today()&&r.kind!=='其他扣款').map(r=>r.personId)).size;
 const leaveText=todayLeaveCount?`、${todayLeaveCount} 人请假/外出`:'';
 const deliveryCard=totals.total>0
  ?metric('本月交付条数',ratio(totals.done,totals.total),'条',`进行中 ${totals.running} · <button class="link" data-action="home-alert:behind">异常 ${totals.behind} 家</button> · <button class="link" data-action="home-delivery">明细 →</button>`,'check',false,totals.done/totals.total)
  :metric('本月交付条数',totals.done.toLocaleString('zh-CN'),'条',`进行中 ${totals.running}${totals.behind?` · <button class="link" data-action="home-alert:behind">异常 ${totals.behind} 家</button>`:''} · 目标未设定 · <button class="link" data-action="home-delivery">去补目标 →</button>`,'check',false,null);
 const metricsHtml=`<div class="metric-grid overview-metrics">
  ${metric('在服务客户',ratio(cs.length,won.length),'家已成交',`其中 ${missing} 家本月未启动 · <button class="link" data-action="home-alert:unstarted">去处理 →</button>`,'clients',true,won.length?cs.length/won.length:0)}
  ${metric('本月服务费 · 已收 / 应收',ratio(receivedSum,feeSum),'元',`待收 ${money(sum(r=>r.balance??0))}`,'finance',false,feeSum?receivedSum/feeSum:0)}
  ${deliveryCard}
  ${metric('本月待续费',rs.length,'项',`逾期 ${rs.filter(r=>r.due<today()).length} · 5天内到期 ${rs.filter(r=>r.due>=today()).length} · <button class="link" data-action="reminders">处理 →</button>`,'bell')}
 </div>`;
 const alertsPanel=`<section class="panel home-alerts"><div class="panel-head"><div><h2>异常提醒</h2><small>需优先核查的客户与账目异常</small></div></div>
    ${alertsBody}
   </section>`;
 return `<div class="home-heading">${heading('','工作总览',`${year} 年 ${Number(m)} 月 · 今天有 ${shoots} 场拍摄${leaveText}、${work.length} 项待办`,monthInput()+btn(ico('plus')+'新增客户','new-client',true))}</div>`+
  renewalHomeBanner(rs)+overviewAnnouncements()+homeTeamFeed()+
  (staffView?`<details class="home-company-overview"><summary><span>全司经营概览</span><small>在服务客户、服务费、交付与异常提醒</small></summary>${metricsHtml}${alertsPanel}</details>`+homeRoleLinks():metricsHtml)+`
 <div class="home-cockpit">
  <div class="home-cockpit-col">
   ${myWorkView(rs,today(),work)}
  </div>
  <div class="home-cockpit-col">
   ${staffView?'':alertsPanel}
   ${homePipeline()}
  </div>
 </div>
 <div class="home-boards-row">${homeSalesBoardCard()}${homePraiseCard()}</div>`;
}
let crmTab='sheet',salesScope='mine';
const crmFilters={sales:'',operations:'',intent:'',status:''};
const isCrmArchiveView=tab=>tab==='archive'||tab==='sheet';
function resetCrmFilters(){
 query='';filter='全部';
 for(const key of Object.keys(crmFilters))crmFilters[key]='';
 crmSheetPage=0;
}
function crmCustomers(tab=crmTab){
 if(tab==='trash')return db.clients.filter(c=>c.deletedAt).sort((a,b)=>b.deletedAt.localeCompare(a.deletedAt));
 return visibleClients().filter(c=>isArchiveStage(c.stage)===isCrmArchiveView(tab));
}
function archivePhase(c,asOf=today()){
 const hasReceivedPayment=Boolean(
  c.paymentDate||
  projectedBilling(c,month)?.receivedCents>0||
  (clientBillingHistoryCache.get(c.id)?.history||[]).some(h=>h.receivedCents>0)||
  Object.entries(db.periods).some(([key,p])=>key.startsWith(c.id+':')&&p.received>0)
 );
 return LC.classifyClient(c,{asOf,hasReceivedPayment}).phaseLabel;
}
function handoffStatus(c){
 if(!hasServiceAgreement(c))return '';
 const missing=[];
 if(!operationsOwner(c))missing.push('待分配运营');
 if(!serviceStart(c))missing.push('待开始服务');
 return missing.join(' · ')||'可交接';
}
function mergedClientNoteText(c){
 if(!c)return '';
 const h=(c.handoffNote||'').trim(),o=(c.otherNotes||'').trim();
 if(h&&o)return h===o?o:(o.includes(h)?o:(h.includes(o)?h:`${h}\n${o}`));
 return h||o;
}
function serviceRowNotePreview(c){
 const full=mergedClientNoteText(c);
 if(!full)return '';
 const flat=full.replace(/\s+/g,' ').trim();
 const chars=Array.from(flat);
 const short=chars.length>28?chars.slice(0,28).join('')+'…':flat;
 return `<div class="service-row-note-preview" title="${esc(full)}">${esc(short)}</div>`;
}
function handoffNote(){
 return '';
}
function editHandoff(id){
 const c=client(id);
 if(!c||c.deletedAt)return;
 clientForm(id);
 const del=$('#client-delivery-fields');if(del)del.hidden=false;
 $(operationsOwner(c)?'#f-serviceStartedOn':'#f-opsOwner')?.focus();
}
function fillLaunch(id){
 const c=client(id);
 if(!c||c.deletedAt)return;
 clientForm(id);
 const del=$('#client-delivery-fields');if(del)del.hidden=false;
 $('#f-start')?.focus();
}
function startServiceNow(){
 const input=$('#f-serviceStartedOn');
 if(!input||$('#f-stage').value!=='已成交')return;
 if(!input.value)input.value=today();
 input.focus();
}
const priorityClasses=['A','B','C'];
const priorityClass=c=>c.priorityClass??'C';
function serviceRank(c){return c.serviceRank??db.clients.indexOf(c)*1024}
function serviceGroups(cs=[...active(),...stoppedClients(),...rebateClients()],asOf=today()){
 const ordered=cs.filter(c=>!c.deletedAt).sort((a,b)=>serviceRank(a)-serviceRank(b));
 const current=ordered.filter(hasServiceAgreement).sort((a,b)=>priorityClasses.indexOf(priorityClass(a))-priorityClasses.indexOf(priorityClass(b)));
 return {newClients:current.filter(c=>!isRenewalCustomer(c,asOf)),established:current.filter(c=>isRenewalCustomer(c,asOf)),stopped:ordered.filter(c=>c.stage==='已停投'),rebate:ordered.filter(isRebateClient)};
}
function serviceOrderList(id){
 const c=client(id);
 if(!c)return;
 const group=Object.values(serviceGroups()).find(items=>items.includes(c));
 return hasServiceAgreement(c)?group?.filter(item=>priorityClass(item)===priorityClass(c)):group;
}
function reorderServiceCustomer(id,targetId,after){
 if(id===targetId)return false;
 const group=serviceOrderList(id);
 if(!group)return false;
 const isService=hasServiceAgreement(group[0]);
 if(isService&&serviceSort)return false;
 const visible=isService?visibleServiceRows(group):group.filter(serviceCustomerFilter(false));
 const source=visible.find(c=>c.id===id),target=visible.find(c=>c.id===targetId);
 if(!source||!target)return false;
 const ordered=visible.filter(c=>c!==source);
 ordered.splice(ordered.indexOf(target)+Number(after),0,source);
 if(ordered.every((c,i)=>c===visible[i]))return false;
 const positions=new Set(visible);
 let next=0;
 const reordered=group.map(c=>positions.has(c)?ordered[next++]:c);
 const ranks=group.map(serviceRank);
 const tied=ranks.some((rank,i)=>i>0&&rank===ranks[i-1]);
 reordered.forEach((c,i)=>{
  if(tied)c.serviceRank=i*1024;
  else if(c!==group[i])c.serviceRank=ranks[i];
 });
 return true;
}
function commitServiceOrder(id,targetId,after,focus=false){
 if(!reorderServiceCustomer(id,targetId,after)||!save({quiet:true}))return;
 const results=refreshServiceCustomerResults();
 const movedEl=results?.querySelector(`[data-service-client="${CSS.escape(id)}"]`);
 movedEl?.classList?.add('row-just-moved');
 if(focus)[...results.querySelectorAll('[data-service-drag]')].find(el=>el.dataset.serviceDrag===id)?.focus({preventScroll:true});
 toast('已保存客户顺序');
}
let serviceDrag;
function startServiceDrag(event){
 const handle=event.target.closest?.('[data-service-drag]');
 if(!handle||handle.disabled||!event.isPrimary||event.button!==0||serviceDrag)return;
 const row=handle.closest('[data-service-client]');
 serviceDrag={handle,row,group:row.closest('[data-service-group]'),pointer:event.pointerId,
  x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY};
 handle.setPointerCapture(event.pointerId);
 row.dataset.serviceDragging='true';
}
function markServiceDrop(drag){
 let row=document.elementFromPoint(drag.x,drag.y)?.closest('tr');
 if(row?.hasAttribute('data-service-setup'))row=row.previousElementSibling;
 if(!row?.hasAttribute('data-service-client')||row===drag.row||row.closest('[data-service-group]')!==drag.group||
    row.dataset.servicePriorityClass!==drag.row.dataset.servicePriorityClass)row=null;
 const setup=row?.nextElementSibling?.hasAttribute('data-service-setup')?row.nextElementSibling:null;
 const top=row?.getBoundingClientRect().top;
 const bottom=(setup||row)?.getBoundingClientRect().bottom;
 const after=Boolean(row&&drag.y>(top+bottom)/2);
 const marker=after&&setup?setup:row;
 if(drag.marker!==marker)drag.marker?.removeAttribute('data-service-drop');
 if(marker)marker.dataset.serviceDrop=after?'after':'before';
 Object.assign(drag,{target:row,marker,after});
}
function serviceDragScroll(drag){
 if(serviceDrag!==drag)return;
 drag.frame=0;
 const edge=60;
 const speed=drag.y<edge?-12:drag.y>window.innerHeight-edge?12:0;
 if(!speed)return;
 const before=window.scrollY;
 window.scrollBy(0,speed);
 markServiceDrop(drag);
 if(window.scrollY!==before)drag.frame=requestAnimationFrame(()=>serviceDragScroll(drag));
}
function trackServiceDrag(event){
 const drag=serviceDrag;
 if(!drag||drag.pointer!==event.pointerId)return;
 drag.x=event.clientX;drag.y=event.clientY;
 if(!drag.active&&Math.hypot(drag.x-drag.startX,drag.y-drag.startY)<6)return;
 drag.active=true;
 drag.row.classList.add('service-drag-source');
 markServiceDrop(drag);
 if(!drag.frame)drag.frame=requestAnimationFrame(()=>serviceDragScroll(drag));
}
function endServiceDrag(event){
 const drag=serviceDrag;
 if(!drag||(event?.pointerId!==undefined&&event.pointerId!==drag.pointer))return;
 serviceDrag=null;
 if(drag.frame)cancelAnimationFrame(drag.frame);
 drag.row.removeAttribute('data-service-dragging');
 drag.row.classList.remove('service-drag-source');
 drag.marker?.removeAttribute('data-service-drop');
 if(drag.handle.hasPointerCapture(drag.pointer))drag.handle.releasePointerCapture(drag.pointer);
 if(event?.type==='pointerup'&&drag.active&&drag.target){
  commitServiceOrder(drag.handle.dataset.serviceDrag,drag.target.dataset.serviceClient,drag.after);
 }
}
function moveServiceOrderByKeyboard(handle,direction){
 const id=handle.dataset.serviceDrag;
 const candidates=serviceOrderList(id)??[];
 const group=candidates.length&&hasServiceAgreement(candidates[0])?visibleServiceRows(candidates):candidates.filter(serviceCustomerFilter(false));
 const index=group.findIndex(c=>c.id===id),target=group[index+direction];
 if(index!==-1&&target)commitServiceOrder(id,target.id,direction>0,true);
}
function customerNote(c){
 const value=mergedClientNoteText(c);
 if(!value)return '';
 const characters=Array.from(value);
 if(characters.length<=56)return `<div class="customer-note"><b>交接与备注</b><span>${esc(value)}</span></div>`;
 const preview=characters.slice(0,56).join('')+'…';
 return `<details class="customer-note"><summary><b>交接与备注</b><span class="customer-note-preview">${esc(preview)}</span></summary><p>${esc(value)}</p></details>`;
}
function serviceSummaryHistory(c,m,p=period(c,m)){
 const records=db.logs.filter(log=>log.kind==='service-summary'&&log.client===c.id&&log.month===m).reverse();
 if(p.summary?.trim())records.push({text:p.summary,time:p.summaryUpdatedAt||''});
 return records.sort((a,b)=>b.time.localeCompare(a.time));
}

function serviceSummaryCell(c,p){
 const latest=serviceSummaryHistory(c,month,p)[0];
 const stored=latest?.text||'';
 const characters=Array.from(stored);
 const preview=characters.length>96?characters.slice(0,96).join('')+'…':stored;
 const hasDraft=Object.hasOwn(summaryDrafts,c.id+':'+month);
 return `<div class="service-summary-cell" data-label="整体情况 / 卡点">
   <div class="service-summary-content">
     <p class="service-summary-text${preview?'':' muted'}">${latest?.resolved?pill('已解决','green')+' ':''}${esc(preview||'暂无卡点')}</p>
     <button class="link service-summary-action" data-action="edit-summary:${c.id}" aria-label="查看${esc(c.name)}沟通与卡点">${hasDraft?'继续编辑':preview?'更新卡点':'填写卡点'}</button>
   </div>
   ${followUpView(p.followUp)}
 </div>`;
}
function followUpView(next){
 if(!next||!(next.text||next.owner||next.due))return '';
 return `<div class="service-follow-up"><b>${next.done?'已完成':'下一步'}</b> ${esc(next.text||'待补充')}
  <small>${[next.owner&&esc(person(next.owner)),next.due&&'截止 '+formatDate(next.due)].filter(Boolean).join(' · ')}</small></div>`;
}

function serviceDragHandle(c,canReorder){
 return `<button type="button" class="service-drag-handle" data-service-drag="${c.id}" aria-label="拖动调整${esc(c.name)}顺序" title="${hasServiceAgreement(c)?'在同类客户内拖动排序，或按上下方向键':'拖动排序，或按上下方向键'}" aria-keyshortcuts="ArrowUp ArrowDown" ${canReorder?'':'disabled'}></button>`;
}
function servicePriorityPicker(c){
 const current=priorityClass(c);
 const choices=priorityClasses.map(value=>({value,label:value==='C'?'C 类':value+' 类'}));
 return `<select class="priority-pill-select" data-priority-class="${current}" data-service-priority="${esc(c.id)}" aria-label="${esc(c.name)}重点分类">${options(choices,current)}</select>`;
}
function servicePriorityStar(c){
 const current=priorityClass(c);
 return `<button type="button" class="service-priority-star" data-priority-star="${esc(c.id)}" data-priority-class="${current}" data-action="cycle-priority:${esc(c.id)}" aria-label="${esc(c.name)}重点分类 ${current} 类，点击切换" title="当前 ${current} 类，点击切换">${current==='C'?'☆':'★'}</button>`;
}
function setServicePriority(id,value){
 const c=client(id);
 if(!c||c.deletedAt||!hasServiceAgreement(c)||!priorityClasses.includes(value)||priorityClass(c)===value)return false;
 c.priorityClass=value;
 return true;
}
function updateServicePriority(input){
 const id=input.dataset.servicePriority;
 if(!setServicePriority(id,input.value)||!save({quiet:true}))return;
 if(input.dataset)input.dataset.priorityClass=input.value;
 const results=refreshServiceCustomerResults();
 const next=[...(results?.querySelectorAll?.('[data-priority-star]')??[])].find(el=>el.dataset.priorityStar===id);
 if(!input.closest?.('.drawer'))(next||$('[data-priority-only]'))?.focus({preventScroll:true});
 toast('已保存重点分类');
}
function cycleServicePriority(id){
 const c=client(id);
 if(c)updateServicePriority({dataset:{servicePriority:id},value:priorityClasses[(priorityClasses.indexOf(priorityClass(c))+1)%priorityClasses.length]});
}
function serviceLastTalk(c){
 return clientLogs(c).filter(l=>l.kind!=='sales-transfer').reduce((latest,l)=>l.time>latest?l.time:latest,'');
}
function serviceSilenceDays(c,day=today()){
 const last=formatDate(serviceLastTalk(c)).replaceAll('.','-');
 return last?Math.max(0,Math.round((Date.parse(day)-Date.parse(last))/86400000)):null;
}
function serviceDeliveryRate(c){
 const {done,target}=deliveryCounts(c);
 return target>0?done/target:null;
}
function compactDelivery(c){
 const {done,target}=deliveryCounts(c);
 if(!(target>0))return done>0?`<span>${done} 条</span>`:'—';
 const rate=done/target,tone=rate>=1?'done':rate>=0.5?'mid':rate>0?'low':'zero';
 return `<span>${done} / ${target} 条</span><span class="compact-delivery-bar ${tone}" role="progressbar" aria-label="交付进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100,Math.round(rate*100))}"><i style="width:${Math.min(100,rate*100)}%"></i></span>`;
}
function serviceMatrixRow(c,canReorder=true,noService=false,highlight=false){
 const p=period(c),showPriority=!noService&&hasServiceAgreement(c),id=esc(c.id),name=esc(c.name);
 const stopped=noService&&c.stage==='已停投',stopDate=stopped?lastServiceDate(c):'',reason=stopped?stopDetails(c).reason:'';
 const logs=noService&&!stopped?clientLogs(c):[];
 const recent=logs.reduce((latest,l)=>l.time>latest?l.time:latest,'');
 const planned=logs.filter(l=>l.followUpDate&&l.followUpDate>=today()).map(l=>l.followUpDate).sort()[0];
 const next=p.followUp?.done?planned:p.followUp?.due||planned;
 const latest=noService?null:serviceSummaryHistory(c,month,p)[0];
 const preview=Array.from(latest?.text||'');
 const stage=noService?'':compactServiceStage(c);
 const silence=noService?null:serviceSilenceDays(c),bill=noService?null:financePeriod(c);
 return `<tr class="service-client-row${highlight?' service-task-match':''}" data-service-client="${c.id}"${showPriority?` data-service-priority-class="${priorityClass(c)}"`:''}>
   <td class="compact-service-identity">
     <div class="service-client-title">
       ${serviceDragHandle(c,canReorder)}
       <div class="service-customer-name"><button class="link compact-service-name" data-action="detail:${id}:service" aria-label="查看${name}客户详情">${name}</button>${showPriority?servicePriorityStar(c):''}</div>
     </div>
     <div class="compact-service-owners">${customerOwners(c)}</div>
     ${!noService?serviceRowNotePreview(c):''}
   </td>
   ${stopped?`<td class="compact-service-date"><span class="compact-mobile-label">最后服务日期</span>${stopDate?`<time datetime="${esc(stopDate)}">${formatDate(stopDate)}</time>`:'待补填'}</td>
     <td class="compact-service-note stop-reason-cell"><span class="compact-mobile-label">停投原因 / 卡点</span><div><span class="stop-reason-text">${reason?esc(reason):'待补填'}</span><button class="link" data-action="stop-details:${id}" aria-label="编辑${name}停投信息">${stopDate&&reason?'编辑':'补填'}</button></div></td>`:
   noService?`<td>${pill(rebateRate(c)>0?'纯返点 · 返点 '+rebateRate(c)+'%':'纯返点代投','blue')}</td>
     <td class="compact-service-date"><span class="compact-mobile-label">最近跟进</span>${formatDate(recent)||'—'}</td>
     <td class="compact-service-note"><span class="compact-mobile-label">下次跟进</span>${next?`<time>${formatDate(next)}</time>`:'—'}${p.followUp&&!p.followUp.done&&p.followUp.text?`<small>${esc(p.followUp.text)}</small>`:''}</td>`:
    `<td>${stage}${preLaunchService(c)?`<small class="compact-launch">待补上线日</small>`:''}</td>
     <td class="compact-service-budget"><span class="compact-mobile-label">日预算</span>${p.dailyBudget==null?'<span class="compact-pending">待确认</span>':budgetDisplay(p)}</td>
     <td class="compact-service-date"><span class="compact-mobile-label">已交付</span>${compactDelivery(c)}</td>
     <td><span class="compact-mobile-label">沉默天数</span><span class="silence-days ${silence===null||silence<=3?'quiet':silence<=7?'watch':'late'}">${silence===null?'未沟通':silence+' 天'}</span></td>
     <td class="compact-monthly-fee"><span class="compact-mobile-label">月应收</span>${feeKnown(c,bill)?money(bill.fee):'<span class="compact-pending">待确认</span>'}</td>
     <td class="compact-service-note"><span class="compact-mobile-label">最新卡点</span><button type="button" class="link compact-blocker-link" data-action="edit-summary:${id}" aria-label="查看${name}沟通与卡点">${latest?.resolved?pill('已解决','green')+' ':''}${preview.length?esc(preview.length>44?preview.slice(0,44).join('')+'…':latest.text):'记卡点'}${Object.hasOwn(summaryDrafts,c.id+':'+month)?' '+pill('有草稿','blue'):''}</button></td>`}
 </tr>`;
}

const serviceCollapseKey='zl-service-groups-'+location.host;
const serviceGroupNames={new:'新客户',established:'已合作客户',stopped:'已停投客户',rebate:'纯返点代投'};
let serviceCollapsed={};
try{
 const stored=JSON.parse(localStorage.getItem(serviceCollapseKey));
 if(stored&&typeof stored==='object'&&!Array.isArray(stored))serviceCollapsed=stored;
}catch{}
document.addEventListener('toggle',e=>{
 if(e.target.dataset?.homeFold==='team-feed'&&e.target.isConnected){
  if(homeTeamFeedOpen!==e.target.open){
   homeTeamFeedOpen=e.target.open;
   try{localStorage.setItem(homeFeedFoldKey,homeTeamFeedOpen?'1':'0')}catch{}
  }
  return;
 }
 const group=e.target.dataset?.serviceGroup;
 if(!e.target.isConnected||!Object.hasOwn(serviceGroupNames,group)||serviceTaskFilter&&['new','established'].includes(group)||Boolean(serviceCollapsed[group])===!e.target.open)return;
 serviceCollapsed[group]=!e.target.open;
 try{localStorage.setItem(serviceCollapseKey,JSON.stringify(serviceCollapsed))}catch{}
},true);
const LIST_PAGE_SIZE=30;
let nonserviceStoppedPage=0,salesListPage=0,scriptsListPage=0;
function listPagerHtml(pageIndex,total,actionPrefix,unit='条'){
 const pages=Math.max(1,Math.ceil(total/LIST_PAGE_SIZE));
 if(pages<=1)return '';
 const cur=Math.min(pageIndex,pages-1);
 const start=cur*LIST_PAGE_SIZE+1,end=Math.min(total,(cur+1)*LIST_PAGE_SIZE);
 return `<footer class="crm-sheet-footer list-pager"><span>第 ${start}–${end} ${unit} · 共 ${total} ${unit}</span><div class="sheet-pages"><button type="button" class="btn small" data-action="${actionPrefix}:-1" ${cur===0?'disabled':''}>上一页</button><span>${cur+1} / ${pages}</span><button type="button" class="btn small" data-action="${actionPrefix}:1" ${cur>=pages-1?'disabled':''}>下一页</button></div></footer>`;
}
function serviceGroupView(customers,group){
 const title=serviceGroupNames[group],noService=group==='stopped'||group==='rebate';
 const columns=group==='stopped'?['客户 / 归属','最后服务日期','停投原因 / 卡点']:noService?['客户 / 归属','状态','最近跟进','下次跟进']:['客户 / 归属','当前环节','日预算','已交付','沉默天数','月应收','最新卡点'];
 const subtotal=noService?0:customers.reduce((sum,c)=>{const p=financePeriod(c);return sum+(feeKnown(c,p)?p.fee||0:0)},0);
 const sort=!noService&&serviceSort;
 const allRows=sort?sortServiceRows(customers,sort):customers;
 let rows=allRows,pagerHtml='';
 if(group==='stopped'&&allRows.length>LIST_PAGE_SIZE){
  const pages=Math.max(1,Math.ceil(allRows.length/LIST_PAGE_SIZE));
  nonserviceStoppedPage=Math.min(nonserviceStoppedPage,pages-1);
  const start=nonserviceStoppedPage*LIST_PAGE_SIZE;
  rows=allRows.slice(start,start+LIST_PAGE_SIZE);
  pagerHtml=listPagerHtml(nonserviceStoppedPage,allRows.length,'nonservice-stopped-page','家');
 }
 const classCounts=new Map();
 for(const c of customers)classCounts.set(priorityClass(c),(classCounts.get(priorityClass(c))??0)+1);
 return `<details class="service-group compact-service-group" data-service-group="${group}" ${serviceCollapsed[group]&&(noService||!serviceTaskFilter)?'':'open'}>
   <summary><span class="compact-group-name">${title}</span><span class="compact-group-count">${customers.length} 家</span>${noService?'':`<span class="compact-group-fee" title="当前组已确认的本月应收之和">月应收合计 ${money(subtotal)}</span>`}<span class="compact-group-toggle"><span class="when-open">折叠</span><span class="when-closed">展开</span>${ico('chevron')}</span></summary>
   <div class="compact-service-surface"><table class="compact-service-table${group==='stopped'?' stopped-service-table':noService?'':' with-daily-budget'}">
       <thead><tr>${columns.map((label,i)=>!noService&&(i===2||i===3)?serviceSortableHeader(label,i===2?'budget':'delivery',group):`<th scope="col">${label}</th>`).join('')}</tr></thead>
       <tbody>${rows.map(c=>serviceMatrixRow(c,!sort&&(noService?customers.length:classCounts.get(priorityClass(c)))>1,noService,!noService&&Boolean(serviceTaskFilter))).join('')||`<tr><td colspan="${columns.length}" class="empty">暂无符合条件的${title}。</td></tr>`}</tbody>
    </table>${pagerHtml}</div>
 </details>`;
}
function crmFilteredCustomers(pool){
 const archive=isCrmArchiveView(crmTab),trash=crmTab==='trash';
 const keyword=query.trim().normalize('NFKC').toLowerCase();
 const {sales,operations,intent,status}=crmFilters;
 const matches=(selected,value)=>!selected||(selected==='unassigned'?!value:selected===value);
 return pool.filter(c=>(archive||trash||filter==='全部'||c.stage===filter)&&
  matches(sales,c.owner)&&matches(operations,operationsOwner(c))&&matches(intent,c.intent)&&
  (!status||(archive&&status==='未启动服务'?hasServiceAgreement(c)&&!overlapsServiceMonth(c,month):archive&&status==='已成交客户'?c.stage==='已成交':status===(archive?archivePhase(c):c.stage)))&&
  [c.name,c.industry,c.contact].join(' ').normalize('NFKC').toLowerCase().includes(keyword));
}
function renderFilterChips(chips,clearAction){
 if(!chips.length)return '';
 return `<div class="active-filter-bar" aria-label="当前生效筛选"><span class="active-filter-label">已筛选</span>${chips.map(c=>`<button type="button" class="filter-chip" data-action="${esc(c.action)}" aria-label="移除筛选 ${esc(c.label)}">${esc(c.label)}<span aria-hidden="true">×</span></button>`).join('')}<button type="button" class="link filter-chip-clear" data-action="${esc(clearAction)}">清空全部</button></div>`;
}
function crmActiveChips(){
 const chips=[];
 if(crmTab==='presales'&&filter!=='全部')chips.push({label:`阶段：${filter}`,action:'chip-clear:presales-stage'});
 if(crmFilters.sales)chips.push({label:`销售：${crmFilters.sales==='unassigned'?'未分配':person(crmFilters.sales)}`,action:'chip-clear:crm-sales'});
 if(crmFilters.operations)chips.push({label:`运营：${crmFilters.operations==='unassigned'?'未分配':person(crmFilters.operations)}`,action:'chip-clear:crm-operations'});
 if(crmFilters.intent)chips.push({label:`意向：${crmFilters.intent==='unassigned'?'未填写':crmFilters.intent}`,action:'chip-clear:crm-intent'});
 if(crmFilters.status)chips.push({label:`状态：${crmFilters.status}`,action:'chip-clear:crm-status'});
 if(query.trim())chips.push({label:`关键词：${query.trim()}`,action:'chip-clear:crm-query'});
 if(crmTab==='sheet'&&crmSheetColumnFilters.size)chips.push({label:`表格列筛选：${crmSheetColumnFilters.size} 列`,action:'crm-sheet-filter-reset'});
 return renderFilterChips(chips,'chip-clear:crm-all');
}
function crmSearchRows(pool=crmCustomers()){
 if(crmTab==='presales')return salesSearchRows(pool);
 const archive=crmTab==='archive',trash=crmTab==='trash';
 const cs=crmFilteredCustomers(pool);
 if(trash)return `${cs.map(c=>`<tr data-trash-client="${c.id}"><td><strong>${esc(c.name)}</strong></td><td>${pill(c.stage)}</td><td><time datetime="${esc(c.deletedAt)}">${esc(formatDate(c.deletedAt,true))}</time></td><td><button class="link" aria-label="恢复 ${esc(c.name)}" data-action="restore-client:${c.id}">恢复</button></td></tr>`).join('')||`<tr><td colspan="4" class="empty">${pool.length?'没有匹配的客户，可调整筛选条件。 <button type="button" class="link" data-action="chip-clear:crm-all">清空筛选</button>':'回收站暂无客户。'}</td></tr>`}`;
 return `${cs.map(c=>{const handoff=archive?handoffStatus(c):'';return `<tr data-crm-client="${c.id}"><td>${clientName(c)}${customerNote(c)}</td><td>${esc(c.contact)||'—'}</td><td>${c.intent?pill(c.intent):'—'}</td><td><div class="ownership-text">${customerOwners(c)}</div></td><td>${archive?pill(archivePhase(c)):pill(c.stage)}${handoff.startsWith('待')?`<small class="archive-handoff">${handoff}</small>`:''}</td><td>${archive?(c.start?formatDate(c.start):c.stage==='已停投'||isRebateClient(c)?'—':'<span class="archive-missing">待补填</span>'):db.logs.filter(l=>l.client===c.id&&l.kind!=='service-summary').length+' 条'}</td><td><div class="actions"><button class="link" data-action="${handoff.startsWith('待')?'handoff-client':'edit-client'}:${c.id}">${handoff.startsWith('待')?'补齐交接':'编辑'}</button><details class="row-more-menu"><summary aria-label="更多操作 ${esc(c.name)}">⋯</summary><div class="row-more-popover"><button type="button" class="link" data-action="customer-billing:${c.id}">查看账单</button><button type="button" class="link danger-link" aria-label="删除 ${esc(c.name)}" data-action="delete-client:${c.id}">移入回收站</button></div></details></div></td></tr>`}).join('')||`<tr><td colspan="7" class="empty">${pool.length?'没有匹配的客户，可调整筛选条件。 <button type="button" class="link" data-action="chip-clear:crm-all">清空筛选</button>':archive?'暂无客户档案。':'暂无待跟进的售前客户。'}</td></tr>`}`;
}
function updateCrmCustomerSearch(input){
 if(query===input.value)return;
 query=input.value;
 refreshCrmCustomerResults();
}
function crmFilterSelect(label,key,choices,all){
 return `<label class="crm-filter"><span>${label}</span><select class="filter" data-crm-filter="${key}">
  ${options([{value:'',label:all},...choices],crmFilters[key])}
 </select></label>`;
}
function crmFilterControls(pool,search){
 const memberChoices=(role,assigned)=>[
  {value:'unassigned',label:'未分配'},
  ...db.people.filter(p=>ownerAllowed(p.id,role)||assigned.has(p.id)).map(p=>({value:p.id,label:p.name}))
 ];
 return `<div class="crm-filter-bar">
  ${crmFilterSelect('所属销售','sales',memberChoices('销售',new Set(pool.map(c=>c.owner))),'全部销售')}
  ${crmFilterSelect('所属运营','operations',memberChoices('运营',new Set(pool.map(operationsOwner))),'全部运营')}
  ${!isCrmArchiveView(crmTab)&&crmTab!=='trash'?crmFilterSelect('意向','intent',['高','中','低',{value:'unassigned',label:'未填写'}],'全部意向'):''}
  ${isCrmArchiveView(crmTab)?crmFilterSelect('合作情况','status',['已成交客户','未启动服务','已收款 · 待开始服务','待补上线日期','待上线','服务中 · 待上线','首月服务','已合作','已停投','纯返点代投'],'全部合作情况'):''}
  ${crmTab==='trash'?crmFilterSelect('原跟进阶段','status',stages,'全部阶段'):''}
  ${search}
 </div>`;
}
function clientsView(){
 if(crmTab==='presales')return salesView();
 if(crmTab==='archive')crmTab='sheet';
 const trash=crmTab==='trash',pool=crmCustomers();
 const search=`<input type="search" class="search" aria-label="搜索客户" placeholder="搜索公司、行业、电话或微信" value="${esc(query)}" id="search">`;
 const archiveCount=trash?crmCustomers('sheet').length:pool.length;
 const tabs=[{key:'sheet',label:'客户总表',count:crmSheetDrafts.size?`${crmSheetDrafts.size} 待修正`:archiveCount},{key:'trash',label:'回收站',count:crmCustomers('trash').length}];
 const tabBar=`<div class="crm-primary-tabs" role="tablist" aria-label="CRM客户分类">${tabs.map(t=>`<button type="button" role="tab" aria-selected="${crmTab===t.key}" class="${crmTab===t.key?'active':''}" data-action="crm-tab:${t.key}">${t.label}<span ${t.key==='sheet'?'id="crm-sheet-tab-count"':''} ${t.count===''?'hidden':''}>${t.count}</span></button>`).join('')}</div>`;
 const body=trash?trashView(pool,search):(crmFilterControls(pool,search)+`<div id="crm-active-chips">${crmActiveChips()}</div>`+crmSheetView(pool));
 return heading('','CRM管理','在线直编客户资料（修改自动保存），实时联动在服务客户、提成核算与财务账单。',monthInput()+btn(ico('plus')+'新增客户','new-client',true))+tabBar+body;
}
const crmSheetColumns=[
 {key:'name',label:'公司名称',width:176,max:60,sortable:true},
 {key:'industry',label:'所属行业',width:118,max:40},
 {key:'contact',label:'电话或微信',width:176,max:100},
 {key:'owner',label:'所属销售',width:120,role:'销售'},
 {key:'opsOwner',label:'所属运营',width:120,role:'运营',read:operationsOwner},
 {key:'phase',label:'合作情况',width:148,readOnly:true},
 {key:'cooperationMode',label:'合作模式',width:112,choices:[{value:'service',label:'代运营服务'},{value:'rebate',label:'纯返点代投'}],read:cooperationMode},
 {key:'price',label:'合作月费',width:128,numeric:true,sortable:true,read:c=>clientPriceKnown(c)?price(c):''},
 {key:'paymentDate',label:'签约打款日',width:144,date:true,sortable:true,read:c=>c.paymentDate||c.firstWonAt||''},
 {key:'start',label:'上线起算日',width:144,date:true,sortable:true},
 {key:'requiresFilming',label:'需要拍摄',width:106,choices:[{value:'yes',label:'需要'},{value:'no',label:'不需要'}],read:c=>requiresFilming(c)?'yes':'no'},
 {key:'actor',label:'演员',width:106,choices:['不需要','需要'],read:actorLabel},
 {key:'rebateRate',label:'返点',width:84,readOnly:true},
 {key:'otherNotes',label:'交接与备注',width:290,max:2000,multiline:true,read:mergedClientNoteText},
 {key:'detail',label:'档案 / 操作',width:128,readOnly:true}
];
const crmSheetDrafts=new Map(),crmSheetSelected=new Set(),crmSheetPageSize=30;
let crmSheetPage=0,crmSheetSort=null,crmSheetAutoSaveTimer=null,crmSheetLastSavedAt='';
function scheduleCrmSheetAutosave(){
 if(crmSheetAutoSaveTimer)clearTimeout(crmSheetAutoSaveTimer);
 crmSheetAutoSaveTimer=setTimeout(()=>{crmSheetAutoSaveTimer=null;if(crmSheetDrafts.size)saveCrmSheet({auto:true})},800);
}
function flushCrmSheetAutosave(){
 if(crmSheetAutoSaveTimer){clearTimeout(crmSheetAutoSaveTimer);crmSheetAutoSaveTimer=null}
 if(crmSheetDrafts.size)saveCrmSheet({auto:true});
}
const crmSheetColumnFilters=new Map();
let crmSheetFilterKey='',crmSheetFilterDraft=new Set();
function crmSheetValue(c,column){return String((column.read?column.read(c):c[column.key])??'')}
function crmSheetFilterValue(c,column){
 if(column.key==='name')return c.id;
 if(column.key==='phase')return archivePhase(c);
 if(column.key==='rebateRate')return String(rebateRate(c));
 return crmSheetValue(c,column).trim().replace(/\r\n?/g,'\n');
}
function crmSheetResults(pool=crmCustomers()){
 const filters=crmSheetColumns.filter(col=>crmSheetColumnFilters.has(col.key));
 const list=crmFilteredCustomers(pool).filter(c=>filters.every(col=>crmSheetColumnFilters.get(col.key).has(crmSheetFilterValue(c,col))));
 const column=crmSheetSort&&crmSheetColumns.find(c=>c.key===crmSheetSort.key);
 if(column){
  const direction=crmSheetSort.direction;
  list.sort((a,b)=>{
   const x=crmSheetValue(a,column),y=crmSheetValue(b,column);
   if(!x||!y)return Number(!x)-Number(!y);
   return direction*(column.numeric?Number(x)-Number(y):x.localeCompare(y,'zh-CN'));
  });
 }
 const count=list.length,pages=Math.max(1,Math.ceil(count/crmSheetPageSize));
 crmSheetPage=Math.min(crmSheetPage,pages-1);
 const start=crmSheetPage*crmSheetPageSize;
 return {rows:list.slice(start,start+crmSheetPageSize),count,pages,start,total:pool.length};
}
function crmSheetRows({rows,count,total}){
 return rows.map(c=>`<tr data-crm-client="${esc(c.id)}"${crmSheetSelected.has(c.id)?' class="sheet-row-selected"':''}><td class="sheet-check-col"><input type="checkbox" data-crm-sheet-check="${esc(c.id)}" aria-label="勾选 ${esc(c.name)}" ${crmSheetSelected.has(c.id)?'checked':''}></td>${crmSheetColumns.map(column=>crmSheetCell(c,column)).join('')}</tr>`).join('')||
  `<tr><td colspan="${crmSheetColumns.length+1}" class="empty">${total&&!count?'没有匹配的客户，可调整筛选条件。':'暂无客户档案。'}</td></tr>`;
}
function crmSheetCell(c,column){
 const {key,label,role,choices,multiline,max,numeric,date}=column;
 const name=esc(c.name),id=esc(c.id);
 const edit=`data-action="edit-client:${id}" aria-label="完整编辑 ${name} 的${label}"`;
 if(key==='phase')return `<td><button type="button" class="sheet-record-link" ${edit}>${pill(archivePhase(c))}</button></td>`;
 if(key==='rebateRate')return `<td><button type="button" class="sheet-record-link" ${edit}>${rebateRate(c)}%</button></td>`;
 if(key==='detail')return `<td class="sheet-detail-col"><div class="actions sheet-detail-ops"><button type="button" class="sheet-record-link" data-action="detail:${id}" aria-label="查看 ${name} 的档案">查看档案</button><details class="row-more-menu"><summary aria-label="更多操作 ${name}">⋯</summary><div class="row-more-popover"><button type="button" class="link" data-action="edit-client:${id}">完整编辑</button><button type="button" class="link" data-action="customer-billing:${id}">查看账单</button><button type="button" class="link danger-link" aria-label="删除 ${name}" data-action="delete-client:${id}">移入回收站</button></div></details></div></td>`;
 if(key==='serviceStartedOn'&&c.stage!=='已成交')return `<td class="sheet-readonly">${esc(c.serviceStartedOn)||'—'}</td>`;
 const draft=crmSheetDrafts.get(c.id)?.get(key),value=draft?.value??crmSheetValue(c,column);
 const attrs=`data-crm-cell="${key}" data-crm-sheet-client="${id}" aria-label="${name} ${label}"`;
 const control=role||choices?`<select ${attrs}>${role?memberOptions(value,role):options(choices,value)}</select>`:
  multiline?`<textarea ${attrs} rows="1" maxlength="${max}" placeholder="—">${esc(value)}</textarea>`:
  `<input ${attrs} type="${date?'date':'text'}" value="${esc(value)}" ${max?`maxlength="${max}"`:''} ${numeric?'inputmode="decimal" maxlength="24"':''} ${date?'':'placeholder="—"'}>`;
 if(key==='name')return `<td class="sheet-company ${draft?'sheet-dirty':''}"><div class="sheet-company-wrap"><button type="button" class="sheet-open-btn" data-action="detail:${id}" title="打开 ${name} 详情" aria-label="打开 ${name} 详情">↗</button>${control}</div></td>`;
 return `<td class="${draft?'sheet-dirty':''}">${control}</td>`;
}
function crmSheetHeader(pageRows=crmSheetResults().rows){
 const allChecked=pageRows.length>0&&pageRows.every(c=>crmSheetSelected.has(c.id));
 return `<tr><th scope="col" class="sheet-check-col"><input type="checkbox" data-crm-sheet-check-all aria-label="全选本页客户" ${allChecked?'checked':''}></th>${crmSheetColumns.map(col=>{
  const direction=crmSheetSort?.key===col.key?crmSheetSort.direction:0;
  const sort=col.sortable?`<button type="button" data-action="crm-sheet-sort:${col.key}" aria-label="按${col.label}排序"><span class="sheet-column-label">${col.label}</span><span aria-hidden="true">${direction===1?'↑':direction===-1?'↓':'↕'}</span></button>`:`<span class="sheet-column-label">${col.label}</span>`;
  const active=crmSheetColumnFilters.get(col.key)?.size;
  const title=`筛选${col.label}${active?`（已选 ${active} 项）`:''}`;
  const content=col.key==='detail'?sort:`<div class="sheet-column-heading">${sort}<button type="button" class="sheet-column-toggle${active?' is-filtered':''}" data-crm-sheet-filter="${col.key}" popovertarget="crm-sheet-filter-menu" aria-expanded="false" aria-haspopup="dialog" aria-controls="crm-sheet-filter-menu" aria-label="${title}" title="${title}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v5l-4 2v-7z"/></svg></button></div>`;
  const cls=col.key==='name'?' class="sheet-company-th"':col.key==='detail'?' class="sheet-detail-col"':'';
  return `<th scope="col"${cls} ${col.sortable?`aria-sort="${direction===1?'ascending':direction===-1?'descending':'none'}"`:''}>${content}</th>`;
 }).join('')}</tr>`;
}
function crmSheetFilterMenu(){
 return `<div class="crm-sheet-filter-menu" id="crm-sheet-filter-menu" popover="auto" role="dialog" aria-labelledby="crm-sheet-filter-title">
  <h3 id="crm-sheet-filter-title"></h3>
  <input id="crm-sheet-filter-search" type="search" placeholder="搜索选项" aria-label="搜索选项" autocomplete="off">
  <div id="crm-sheet-filter-options" class="sheet-filter-options" role="group" aria-label="筛选选项"></div>
  <div class="sheet-filter-menu-actions"><button type="button" class="btn" data-action="crm-sheet-filter-clear">清除本列</button><button type="button" class="btn primary" data-action="crm-sheet-filter-apply">应用筛选</button></div>
 </div>`;
}
function crmSheetFilterLabel(value,column){
 if(column.key==='name')return client(value)?.name||'已移除的客户';
 if(column.role)return person(value);
 if(column.key==='rebateRate')return value+'%';
 return column.choices?.find(item=>item.value===value)?.label??(value||'空白');
}
function refreshCrmSheetFilterOptions(search=''){
 const column=crmSheetColumns.find(col=>col.key===crmSheetFilterKey);
 if(!column)return;
 const keyword=search.trim().normalize('NFKC').toLowerCase();
 const values=new Set([...crmCustomers('archive').map(c=>crmSheetFilterValue(c,column)),...crmSheetFilterDraft]);
 const choices=[...values].map(value=>({value,label:crmSheetFilterLabel(value,column)})).filter(option=>option.label.normalize('NFKC').toLowerCase().includes(keyword));
 const numeric=column.numeric||column.key==='rebateRate';
 choices.sort((a,b)=>Number(!a.value)-Number(!b.value)||(numeric?Number(a.value)-Number(b.value):a.label.localeCompare(b.label,'zh-CN')));
 $('#crm-sheet-filter-options').innerHTML=choices.map(({value,label})=>`<label title="${esc(label)}"><input type="checkbox" data-crm-sheet-option value="${esc(value)}" ${crmSheetFilterDraft.has(value)?'checked':''}><span>${esc(label)}</span></label>`).join('')||'<p>没有匹配的选项</p>';
}
document.addEventListener('click',event=>{
 const toggle=event.target.closest?.('[data-crm-sheet-filter]');
 if(!toggle)return;
 const key=toggle.dataset.crmSheetFilter,menu=$('#crm-sheet-filter-menu');
 if(crmSheetFilterKey!==key&&menu.hasAttribute('data-sheet-filter-open'))menu.hidePopover();
 crmSheetFilterKey=key;
},true);
document.addEventListener('beforetoggle',event=>{
 const menu=event.target;
 if(menu.id!=='crm-sheet-filter-menu')return;
 const column=crmSheetColumns.find(col=>col.key===crmSheetFilterKey);
 const open=event.newState==='open',toggle=$(`[data-crm-sheet-filter="${crmSheetFilterKey}"]`);
 menu.toggleAttribute('data-sheet-filter-open',open);
 menu.removeAttribute('data-sheet-filter-positioned');
 toggle?.setAttribute('aria-expanded',String(open));
 if(!open||!column)return;
 const input=$('#crm-sheet-filter-search'),searchLabel=`搜索${column.label}`;
 $('#crm-sheet-filter-title').textContent=`筛选${column.label}`;
 input.placeholder=searchLabel;input.setAttribute('aria-label',searchLabel);input.value='';
 crmSheetFilterDraft=new Set(crmSheetColumnFilters.get(column.key));
 refreshCrmSheetFilterOptions();
 if(!toggle||window.matchMedia('(max-width: 720px)').matches)return;
 requestAnimationFrame(()=>{
  if(!menu.matches(':popover-open')||column.key!==crmSheetFilterKey)return;
  const anchor=toggle.getBoundingClientRect();
  const left=Math.max(8,Math.min(anchor.left,window.innerWidth-menu.offsetWidth-8));
  const top=anchor.bottom+5+menu.offsetHeight<=window.innerHeight-8?anchor.bottom+5:Math.max(8,anchor.top-menu.offsetHeight-5);
  menu.style.left=`${left}px`;menu.style.top=`${top}px`;
  menu.setAttribute('data-sheet-filter-positioned','');
  input.focus({preventScroll:true});
 });
},true);
function applyCrmSheetColumnFilter(clear=false){
 const key=crmSheetFilterKey;
 if(clear||!crmSheetFilterDraft.size)crmSheetColumnFilters.delete(key);
 else crmSheetColumnFilters.set(key,new Set(crmSheetFilterDraft));
 $('#crm-sheet-filter-menu')?.hidePopover();
 refreshCrmCustomerResults();
 $('#crm-sheet-header').innerHTML=crmSheetHeader();
 $(`[data-crm-sheet-filter="${key}"]`)?.focus({preventScroll:true});
}
function crmSheetFooter({count,pages,start,total,rows}){
 return `<div class="sheet-footer-info"><span>${count?`第 ${start+1}–${start+rows.length} 家 · `:''}${count===total?`共 ${total} 家`:`匹配 ${count} / ${total} 家`}</span>${crmSheetColumnFilters.size?'<button type="button" class="link" data-action="crm-sheet-filter-reset">清除全部列筛选</button>':''}</div>${pages>1?`<div class="sheet-pages"><button type="button" class="btn small" data-action="crm-sheet-page:-1" ${crmSheetPage===0?'disabled':''}>上一页</button><span>${crmSheetPage+1} / ${pages}</span><button type="button" class="btn small" data-action="crm-sheet-page:1" ${crmSheetPage===pages-1?'disabled':''}>下一页</button></div>`:''}`;
}
function crmSheetIdleLabel(){return crmSheetLastSavedAt?`✓ 已自动保存 ${crmSheetLastSavedAt}`:'✓ 自动保存已开启'}
function crmSheetBatchBarHtml(){
 const n=crmSheetSelected.size;
 const salesOpts=`<option value="">不改销售</option>`+db.people.filter(p=>ownerAllowed(p.id,'销售')).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
 const opsOpts=`<option value="">不改运营</option>`+db.people.filter(p=>ownerAllowed(p.id,'运营')).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
 return `<div id="crm-sheet-batch" class="crm-sheet-batch-bar"${n?'':' hidden'}>
  <span>已选 <strong id="crm-batch-count">${n}</strong> 家客户</span>
  <div class="crm-sheet-batch-controls">
   <select id="crm-batch-sales" class="filter" aria-label="批量修改所属销售">${salesOpts}</select>
   <select id="crm-batch-ops" class="filter" aria-label="批量修改所属运营">${opsOpts}</select>
   <button type="button" class="btn small primary" data-action="crm-sheet-batch-apply">应用分配</button>
   <button type="button" class="btn small" data-action="crm-sheet-batch-clear">取消选择</button>
  </div>
 </div>`;
}
function updateCrmSheetBatchBar(){
 const bar=$('#crm-sheet-batch');
 if(bar){
  bar.hidden=crmSheetSelected.size===0;
  const cnt=$('#crm-batch-count');
  if(cnt)cnt.textContent=String(crmSheetSelected.size);
 }
 const pageChecks=[...document.querySelectorAll('[data-crm-sheet-check]')];
 const allBox=$('[data-crm-sheet-check-all]');
 if(allBox)allBox.checked=pageChecks.length>0&&pageChecks.every(b=>b.checked);
}
function crmSheetView(pool){
 const result=crmSheetResults(pool),dirty=crmSheetDrafts.size;
 const totalWidth=42+crmSheetColumns.reduce((width,c)=>width+c.width,0);
 return `<section class="panel crm-sheet-panel" role="tabpanel" aria-label="客户总表">
  <header class="crm-sheet-bar"><div><h2>客户档案表</h2><p>直接修改单元格即自动保存。点公司左侧 ↗ 或右侧「查看档案」可随时打开客户详情。</p></div>
   <div class="crm-sheet-actions"><span id="crm-sheet-count" role="status">${dirty?`${dirty} 家待修正保存`:crmSheetIdleLabel()}</span><button type="button" class="btn" id="crm-sheet-discard" data-action="crm-sheet-discard" ${dirty?'':'hidden disabled'}>放弃修改</button><button type="button" class="btn primary" id="crm-sheet-save" data-action="crm-sheet-save" ${dirty?'':'hidden disabled'}>保存修改</button></div></header>
  ${crmSheetBatchBarHtml()}
  <p id="crm-sheet-error" class="crm-sheet-error" role="alert" hidden></p>
  <div class="mobile-wide-hint" role="note">窄屏可左右滑动查看完整客户总表；高频批量直编建议使用桌面端。</div>
  <div class="crm-sheet-scroll" tabindex="0" role="region" aria-label="客户档案表，可横向滚动"><table class="crm-sheet-table" aria-label="客户档案表" style="--sheet-width:${totalWidth}px"><colgroup><col style="width:42px">${crmSheetColumns.map(c=>`<col style="width:${c.width}px">`).join('')}</colgroup><thead id="crm-sheet-header">${crmSheetHeader(result.rows)}</thead><tbody id="crm-customer-results">${crmSheetRows(result)}</tbody></table></div>
  <footer id="crm-sheet-footer" class="crm-sheet-footer">${crmSheetFooter(result)}</footer>${crmSheetFilterMenu()}</section>`;
}
function refreshCrmCustomerResults(resetPage=true){
 const chips=$('#crm-active-chips');
 if(chips)chips.innerHTML=crmActiveChips();
 if(crmTab!=='sheet'){
  if(resetPage)salesListPage=0;
  $('#crm-customer-results').innerHTML=crmSearchRows();
  const sf=$('#sales-page-footer');
  if(sf&&crmTab==='presales')sf.innerHTML=salesListFooterHtml();
  return;
 }
 if(resetPage)crmSheetPage=0;
 const result=crmSheetResults();
 $('#crm-customer-results').innerHTML=crmSheetRows(result);
 $('#crm-sheet-header').innerHTML=crmSheetHeader(result.rows);
 $('#crm-sheet-footer').innerHTML=crmSheetFooter(result);
 updateCrmSheetBatchBar();
}
function setCrmSheetError(message=''){
 const el=$('#crm-sheet-error');
 if(el){el.textContent=message;el.hidden=!message}
}
function updateCrmSheetActions(){
 const dirty=crmSheetDrafts.size,tab=$('#crm-sheet-tab-count'),count=$('#crm-sheet-count');
 if(tab){tab.hidden=false;tab.textContent=dirty?`${dirty} 待修正`:String(crmCustomers('sheet').length)}
 if(count){
  count.textContent=dirty?`${dirty} 家待修正保存`:crmSheetIdleLabel();
  const saveBtn=$('#crm-sheet-save'),discBtn=$('#crm-sheet-discard');
  if(saveBtn){saveBtn.disabled=!dirty;saveBtn.hidden=!dirty}
  if(discBtn){discBtn.disabled=!dirty;discBtn.hidden=!dirty}
 }
}
function stageCrmSheetCell(input){
 const {crmSheetClient:id,crmCell:key}=input.dataset;
 const c=client(id),column=crmSheetColumns.find(col=>col.key===key);
 if(!c||c.deletedAt||!column||column.readOnly||input.validity?.badInput)return;
 const changes=crmSheetDrafts.get(id)??new Map();
 const base=changes.get(key)?.base??crmSheetValue(c,column);
 const value=input.value;
 if(value===base)changes.delete(key);
 else changes.set(key,{base,value});
 if(changes.size)crmSheetDrafts.set(id,changes);else crmSheetDrafts.delete(id);
 input.closest('td')?.classList.toggle('sheet-dirty',changes.has(key));
 setCrmSheetError();updateCrmSheetActions();
 if(crmSheetDrafts.size)scheduleCrmSheetAutosave();
 else if(crmSheetAutoSaveTimer){clearTimeout(crmSheetAutoSaveTimer);crmSheetAutoSaveTimer=null}
}
function crmSheetEdits(c,changes){
 const patch={};
 for(const [key,{base,value}] of changes){
  const column=crmSheetColumns.find(col=>col.key===key);
  const current=crmSheetValue(c,column);
  const text=value.trim();
  if(current!==base&&current!==text)throw Error(`${c.name}的「${column.label}」已被修改，请先用 Esc 撤销该格，再核对后重填。`);
  if(current===text)continue;
  if((key==='name'&&!text)||text.length>(column.max??2000))throw Error(`${c.name}的「${column.label}」填写不完整或超过长度限制。`);
  if(column.date&&text&&!validServiceDay(text))throw Error(`${c.name}的「${column.label}」日期无效。`);
  if(key==='serviceStartedOn'&&c.stage!=='已成交')throw Error(`${c.name}的合作情况已变更，请核对服务起始日。`);
  if(column.role&&(!ownerAllowed(text,column.role)||(!text&&base)))throw Error(`${c.name}请选择一位${column.label}。`);
  if(key==='contact'&&matchingSalesContacts(text,c.id).length)throw Error(`${c.name}的联系方式与已有客户重复，请在完整编辑中确认。`);
  if(key==='cooperationMode'&&!['service','rebate'].includes(text))throw Error(`${c.name}请选择有效的合作模式。`);
  if(key==='price'&&(!text||!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)||!Number.isFinite(Number(text))))throw Error(`${c.name}的合作月费须为不小于零的金额。`);
  patch[key]=key==='price'?Number(text):key==='requiresFilming'?text==='yes':text;
 }
 if(patch.cooperationMode==='service'&&c.stage==='已成交'){
  if(c.serviceBreaks?.at(-1)?.resumedOn==='')throw Error(`${c.name}存在未恢复的停服记录，请在完整编辑中填写恢复日期后再切回代运营服务。`);
  if(!(patch.serviceStartedOn??c.serviceStartedOn)){
   const launch=patch.start??c.start,firstBreak=c.serviceBreaks?.[0];
   let autoStart=patch.paymentDate||c.paymentDate||c.firstWonAt||today();
   if(!validServiceDay(autoStart)||autoStart>today())autoStart=today();
   if(launch&&validServiceDay(launch)&&autoStart>launch)autoStart=launch;
   if(firstBreak&&(firstBreak.pausedOn||firstBreak.resumedOn)&&autoStart>(firstBreak.pausedOn||firstBreak.resumedOn))autoStart=firstBreak.pausedOn||firstBreak.resumedOn;
   patch.serviceStartedOn=autoStart;
  }
 }
 if(Object.hasOwn(patch,'otherNotes')&&c.handoffNote)patch.handoffNote='';
 if(Object.hasOwn(patch,'paymentDate')&&patch.paymentDate&&c.stage==='已成交'&&!c.firstWonAt){
  patch.firstWonAt=patch.paymentDate;
  if(!c.firstWonBy&&(patch.owner||c.owner))patch.firstWonBy=patch.owner||c.owner;
 }
 if(Object.hasOwn(patch,'start')&&patch.start&&c.serviceStartedOn&&c.serviceStartedOn>patch.start){
  patch.serviceStartedOn=patch.start;
 }
 if(Object.hasOwn(patch,'start')||Object.hasOwn(patch,'serviceStartedOn')){
  const launch=patch.start??c.start,starts=patch.serviceStartedOn??c.serviceStartedOn,firstBreak=c.serviceBreaks?.[0];
  if(starts&&(starts>today()||launch&&starts>launch))throw Error(`${c.name}的服务起始日不能晚于今天或上线起算日。`);
  const firstService=starts||launch;
  if(firstBreak&&firstService&&firstService>(firstBreak.pausedOn||firstBreak.resumedOn))throw Error(`${c.name}的上线起算日不能晚于已有停服或恢复记录。`);
 }
 return patch;
}
function saveCrmSheet({auto=false}={}){
 if(crmSheetAutoSaveTimer){clearTimeout(crmSheetAutoSaveTimer);crmSheetAutoSaveTimer=null}
 if(!crmSheetDrafts.size)return;
 const pending=new Map(),newContacts=new Map(),errors=[];
 let scheduleCount=0;
 for(const [id,changes] of crmSheetDrafts){
  try{
   const c=client(id);
   if(!c||c.deletedAt||!isArchiveStage(c.stage))throw Error(`${c?.name||'该客户'}已离开客户档案，请核对后重新编辑。`);
   const patch=crmSheetEdits(c,changes);
   if(Object.hasOwn(patch,'contact'))for(const key of salesContactKeys(patch.contact)){
    if(newContacts.has(key))throw Error(`${c.name}和${newContacts.get(key)}的联系方式重复，请核对。`);
    newContacts.set(key,c.name);
   }
   if(patch.requiresFilming===false&&requiresFilming(c))scheduleCount+=pendingFilmingSchedules(c).length;
   pending.set(id,patch);
  }catch(error){errors.push(error.message)}
 }
 const hasRealPatch=[...pending.values()].some(p=>Object.keys(p).length>0);
 const modeChanges=[];
 for(const [id,patch] of pending){
  if(Object.hasOwn(patch,'cooperationMode')){
   const prev=client(id);
   if(prev&&cooperationMode(prev)!==patch.cooperationMode){
    modeChanges.push({id,name:prev.name,prevMode:cooperationMode(prev),nextMode:patch.cooperationMode});
   }
  }
 }
 const original=db,next={...db,clients:db.clients.map(c=>pending.has(c.id)&&Object.keys(pending.get(c.id)).length?{...c,...pending.get(c.id)}:c)};
 if(hasRealPatch&&window.ZL_PATCH){
  const operations=window.ZL_PATCH.diff(db,next);
  if(operations.length>800||new TextEncoder().encode(JSON.stringify({operations})).length>500000){setCrmSheetError('本次修改较多，请减少待保存的内容后分批处理。');return}
 }
 if(hasRealPatch){
  db=next;
  if(!save({quiet:true})){db=original;return}
 }
 for(const id of pending.keys()){
  crmSheetDrafts.delete(id);
  for(const td of document.querySelectorAll(`tr[data-crm-client="${CSS.escape(id)}"] td.sheet-dirty`))td.classList.remove('sheet-dirty');
 }
 if(hasRealPatch){
  const d=new Date();
  crmSheetLastSavedAt=`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
 }
 const errMsg=errors.length?(errors.length>1?`${errors[0]} 等 ${errors.length} 处`:errors[0]):'';
 setCrmSheetError(errMsg);updateCrmSheetActions();
 if(modeChanges.length){
  const m=modeChanges[0];
  toast(`已切换「${m.name}」为${m.nextMode==='rebate'?'纯返点代投（已移入无服务客户）':'代运营服务'}`,{
   duration:6000,
   undoLabel:'撤销',
   onUndo:()=>{
    for(const item of modeChanges){
     const cur=client(item.id);
     if(cur)cur.cooperationMode=item.prevMode;
    }
    if(save({quiet:true})){refreshCrmCustomerResults(false);toast('已撤销合作模式修改')}
   }
  });
 }else if(auto){
  if(scheduleCount)toast(`已自动保存，请核对 ${scheduleCount} 场已有排期`);
 }else{
  refreshCrmCustomerResults(false);
  const savedCount=[...pending.values()].filter(p=>Object.keys(p).length>0).length;
  if(savedCount)toast(`已保存 ${savedCount} 家客户档案${scheduleCount?`，请核对 ${scheduleCount} 场已有排期`:''}`);
 }
}
function changeCrmSheet(action,key){
 if(action==='crm-sheet-filter-clear'||action==='crm-sheet-filter-apply')return applyCrmSheetColumnFilter(action==='crm-sheet-filter-clear');
 if(action==='crm-sheet-filter-reset'){
  crmSheetColumnFilters.clear();refreshCrmCustomerResults();$('#crm-sheet-header').innerHTML=crmSheetHeader();
  $('[data-crm-sheet-filter="name"]')?.focus({preventScroll:true});return;
 }
 if(action==='crm-sheet-save')return saveCrmSheet();
 if(action==='crm-sheet-discard'){
  crmSheetDrafts.clear();setCrmSheetError();updateCrmSheetActions();refreshCrmCustomerResults(false);return;
 }
 if(action==='crm-sheet-sort'){
  if(!crmSheetColumns.some(col=>col.sortable&&col.key===key))return;
  crmSheetSort={key,direction:crmSheetSort?.key===key?-crmSheetSort.direction:1};
  $('#crm-sheet-header').innerHTML=crmSheetHeader();refreshCrmCustomerResults();
  $(`[data-action="crm-sheet-sort:${key}"]`)?.focus({preventScroll:true});return;
 }
 if(action==='crm-sheet-batch-clear'){
  crmSheetSelected.clear();
  for(const box of document.querySelectorAll('[data-crm-sheet-check]')){box.checked=false;box.closest('tr')?.classList.remove('sheet-row-selected')}
  updateCrmSheetBatchBar();return;
 }
 if(action==='crm-sheet-batch-apply'){
  const salesId=$('#crm-batch-sales')?.value||'';
  const opsId=$('#crm-batch-ops')?.value||'';
  if(!crmSheetSelected.size)return toast('请先勾选要修改的客户');
  if(!salesId&&!opsId)return toast('请至少选择要批量修改的销售或运营');
  let changed=0;
  for(const cid of crmSheetSelected){
   const c=client(cid);
   if(!c||c.deletedAt)continue;
   if(salesId&&ownerAllowed(salesId,'销售')&&c.owner!==salesId){c.owner=salesId;changed++}
   if(opsId&&ownerAllowed(opsId,'运营')&&operationsOwner(c)!==opsId){c.opsOwner=opsId;changed++}
  }
  if(!changed)return toast('所选客户的归属人未发生变化');
  if(save({quiet:true})){
   const totalSel=crmSheetSelected.size;
   crmSheetSelected.clear();
   refreshCrmCustomerResults(false);
   toast(`已批量更新 ${totalSel} 家客户归属人`);
  }
  return;
 }
 if(action==='crm-sheet-page'){
  crmSheetPage=Math.max(0,crmSheetPage+Number(key));refreshCrmCustomerResults(false);
  const scroller=$('.crm-sheet-scroll');scroller.scrollTop=0;scroller.focus({preventScroll:true});
 }
}
function handleCrmSheetKeys(event){
 if(page!=='clients'||crmTab!=='sheet'||$('.drawer')||event.isComposing||event.keyCode===229)return false;
 if($('#crm-sheet-filter-menu')?.hasAttribute?.('data-sheet-filter-open'))return true;
 if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
  event.preventDefault();saveCrmSheet();return true;
 }
 const input=event.target,{crmSheetClient:id,crmCell:key}=input.dataset||{};
 if(!key)return false;
 if(event.key==='Escape'){
  const c=client(id),column=crmSheetColumns.find(col=>col.key===key),changes=crmSheetDrafts.get(id);
  if(c)input.value=crmSheetValue(c,column);
  changes?.delete(key);if(!changes?.size)crmSheetDrafts.delete(id);
  input.closest('td')?.classList.remove('sheet-dirty');setCrmSheetError();updateCrmSheetActions();
  event.preventDefault();return true;
 }
 if((event.key==='Enter'&&input.type==='text')||((event.key==='ArrowDown'||event.key==='ArrowUp')&&(input.type==='text'||event.altKey))){
  const cell=input.closest('td'),row=cell?.parentElement;
  const up=event.key==='ArrowUp'||(event.key==='Enter'&&event.shiftKey);
  const next=up?row?.previousElementSibling:row?.nextElementSibling;
  next?.cells[cell.cellIndex]?.querySelector('[data-crm-cell]')?.focus();
  event.preventDefault();return true;
 }
 return false;
}
function hasAnyUnsavedEdits(){
 return crmSheetDrafts.size>0||prodSheetDrafts.size>0||prodDeletedIds.size>0||(scriptInlineEditing&&scriptInlineDirty);
}
window.addEventListener?.('beforeunload',event=>{if(hasAnyUnsavedEdits()){event.preventDefault();event.returnValue='当前页面仍有修改尚未保存'}});
function salesFollowUp(c,logs=clientLogs(c)){
 if(c.followUp)return c.followUp;
 const last=logs.filter(l=>l.kind!=='sales-transfer'&&l.followUpDate).sort((a,b)=>b.time.localeCompare(a.time))[0];
 return {date:last?.followUpDate||'',text:''};
}
let salesLastFilteredCount=0;
function salesListFooterHtml(){return listPagerHtml(salesListPage,salesLastFilteredCount,'sales-page','家')}
function salesSearchRows(pool=crmCustomers('presales')){
 const actor=currentActor(),day=today(),logsByClient=new Map();
 for(const l of db.logs){
  if(l.kind==='service-summary'||l.kind==='sales-transfer')continue;
  if(!logsByClient.has(l.client))logsByClient.set(l.client,[]);
  logsByClient.get(l.client).push(l);
 }
 const allRows=crmFilteredCustomers(pool).map(c=>{
  const logs=logsByClient.get(c.id)||[],next=salesFollowUp(c,logs);
  return {c,next,last:logs.reduce((date,l)=>l.time>date?l.time:date,'')};
 }).filter(({c,next})=>{
  if(salesScope==='unassigned')return !c.owner;
  if(salesScope==='all'||!actor)return true;
  return c.owner===actor&&(c.stage!=='暂不合作'||next.date||filter==='暂不合作');
 }).sort((a,b)=>(a.next.date||'9999').localeCompare(b.next.date||'9999')||b.last.localeCompare(a.last)||a.c.name.localeCompare(b.c.name,'zh-CN'));
 salesLastFilteredCount=allRows.length;
 const pages=Math.max(1,Math.ceil(allRows.length/LIST_PAGE_SIZE));
 salesListPage=Math.min(salesListPage,pages-1);
 const start=salesListPage*LIST_PAGE_SIZE;
 const rows=allRows.slice(start,start+LIST_PAGE_SIZE);
 return rows.map(({c,next,last})=>{
  const id=esc(c.id),state=next.date<day?'已逾期':next.date===day?'今天':'接下来';
  return `<tr data-sales-client="${id}"><td>${clientName(c)}${c.contact?`<small class="sales-contact">${esc(c.contact)}</small>`:''}${customerNote(c)}</td>
   <td>${esc(person(c.owner))}</td><td>${c.intent?pill(c.intent):'—'}</td>
   <td>${pill(c.stage)}${c.stage==='暂不合作'&&c.salesLossReason?`<small>${esc(c.salesLossReason)}</small>`:''}</td>
   <td>${formatDate(last)||'—'}${c.createdAt?`<small>录入 ${formatDate(c.createdAt.slice(0,10))}</small>`:''}</td><td>${next.date?`${pill(state,state==='已逾期'?'red':state==='今天'?'orange':'blue')} <time datetime="${esc(next.date)}">${formatDate(next.date)}</time>`:'未安排'}${next.text?`<small>${esc(next.text)}</small>`:''}</td>
   <td><div class="actions"><button class="link" data-action="detail:${id}:timeline">跟进</button><button class="link" data-action="edit-client:${id}">编辑</button><details class="row-more-menu"><summary aria-label="更多操作 ${esc(c.name)}">⋯</summary><div class="row-more-popover"><button type="button" class="link" data-action="customer-billing:${id}">查看账单</button><button type="button" class="link danger-link" aria-label="删除 ${esc(c.name)}" data-action="delete-client:${id}">移入回收站</button></div></details></div></td></tr>`;
 }).join('')||`<tr><td class="empty" colspan="7">${pool.length?'没有匹配的客户，可调整筛选条件。 <button type="button" class="link" data-action="chip-clear:sales-all">清空筛选</button>':'暂无待跟进的售前客户。'}</td></tr>`;
}
let salesBoardState=null,salesBoardLastFetch=0,salesBoardMonth='',salesIntakeRange=readUiPref('sales-intake-range')==='month'?'month':'7d';
function salesActiveBoardMonth(){
 return salesBoardMonth||salesBoardState?.month||today().slice(0,7);
}
function salesAvailableMonths(){
 const set=new Set([today().slice(0,7),month,salesActiveBoardMonth(),...(salesBoardState?.availableMonths||[])]);
 for(const c of visibleClients()){
  const m=String(c.createdAt||'').slice(0,7);
  if(/^\d{4}-\d{2}$/.test(m))set.add(m);
 }
 return [...set].filter(m=>/^\d{4}-\d{2}$/.test(m)).sort((a,b)=>b.localeCompare(a));
}
async function loadSalesBoard(force=false,targetMonth=salesBoardMonth){
 if(!force&&Date.now()-salesBoardLastFetch<8000)return;
 salesBoardLastFetch=Date.now();
 try{
  const q=targetMonth?'?month='+encodeURIComponent(targetMonth):'';
  const r=await fetch('/api/sales-board'+q,{cache:'no-store'});
  if(!r.ok)return;
  salesBoardState=await r.json();
  if((['home','sales'].includes(page)||(page==='clients'&&crmTab==='presales'))&&!$('.drawer')&&!syncDirtyForm())render();
 }catch{}
}
function homeSalesBoardCard(){
 if(!salesBoardState){
  return `<section class="panel home-sales-board"><div class="panel-head"><div><h2>🏆 本月销售新单榜</h2><small>按首次成交新单数实时排名</small></div><button class="link" data-action="go-sales-board">完整榜单 →</button></div><div class="empty">正在加载销售新单榜…</div></section>`;
 }
 const sb=salesBoardState;
 const medals=['🥇','🥈','🥉'];
 const top=sb.rankings.filter(r=>r.dealCount>0).slice(0,3);
 const list=top.length?top.map((r,i)=>`<button type="button" class="sales-mini-row" data-action="sales-board-person:${esc(r.salesId)}">
  <span class="sales-mini-rank">${medals[i]||'#'+(i+1)}</span>
  <b>${esc(r.salesName)}</b>
  <span class="sales-mini-pills"><span class="pill green">已核实 ${r.verifiedCount}</span>${r.pendingCount?`<span class="pill orange">待核 ${r.pendingCount}</span>`:''}</span>
  <strong class="sales-mini-count">${r.dealCount} 单</strong>
 </button>`).join(''):'<div class="empty">本月还没有新成交客户，把客户改为「已成交」即自动上榜！</div>';
 return `<section class="panel home-sales-board">
  <div class="panel-head"><div><h2>🏆 ${Number((sb.month||today().slice(0,7)).slice(5))} 月销售新单榜</h2><small>合计 ${sb.totalDeals} 单（已核实 ${sb.verifiedDeals} · 待财务核实 ${sb.pendingDeals}）</small></div><button class="link" data-action="go-sales-board">查看明细 →</button></div>
  <div class="sales-mini-list">${list}</div>
 </section>`;
}
function salesBoardPanel(){
 const sb=salesBoardState;
 const activeMonth=salesActiveBoardMonth();
 const months=salesAvailableMonths();
 const monthSel=`<select class="praise-month-select" data-sales-board-month aria-label="选择销售统计月份">${months.map(m=>`<option value="${esc(m)}" ${m===activeMonth?'selected':''}>${m.slice(0,4)} 年 ${Number(m.slice(5))} 月</option>`).join('')}</select>`;
 if(!sb||(salesBoardMonth&&sb.month!==salesBoardMonth)){
  return `<section class="panel sales-board-panel"><div class="panel-head"><div><h2>🏆 ${Number(activeMonth.slice(5))} 月销售新单排行榜</h2><small>按成单日期统计有效新单，提成以财务核实到账及满 30 天核算为准</small></div>${monthSel}</div><div class="empty">正在加载 ${Number(activeMonth.slice(5))} 月榜单…</div></section>`;
 }
 const medals=['🥇','🥈','🥉'];
 const rows=sb.rankings.map((r,idx)=>{
  const subText=r.dealCount
   ?`最近成单 ${formatDate(r.latestDealDate)} · 签约额 ${money(r.totalContractCents/100)}${r.otherDealCount?`（另含小单/返点 ${r.otherDealCount} 笔）`:''}`
   :(r.otherDealCount?`小单/返点 ${r.otherDealCount} 笔 · ${money(r.totalContractCents/100)}（不计底薪单量）`:'本月暂未开单');
  const badges=r.dealCount
   ?`<span class="pill green">已核实 ${r.verifiedCount}</span>${r.pendingCount?`<span class="pill orange">待核实 ${r.pendingCount}</span>`:''}`
   :(r.otherDealCount?`<span class="pill gray">小单/返点 ${r.otherDealCount}</span>`:'<span class="pill gray">0 单</span>');
  return `<button type="button" class="sales-board-row" data-action="sales-board-person:${esc(r.salesId)}">
   <span class="sales-board-rank">${medals[idx]||'#'+(idx+1)}</span>
   <div class="sales-board-who"><b>${esc(r.salesName)}</b><small>${subText}</small></div>
   <div class="sales-board-badges">${badges}</div>
   <div class="sales-board-num"><strong>${r.dealCount}</strong><span>单</span></div>
  </button>`;
 }).join('')||'<div class="empty">暂无销售人员数据</div>';
 return `<section class="panel sales-board-panel">
  <div class="panel-head"><div><h2>🏆 ${Number(activeMonth.slice(5))} 月销售新单排行榜</h2><small>按成单日期统计有效新单 ${sb.totalDeals} 单 · 已核实 ${sb.verifiedDeals} · 待核实 ${sb.pendingDeals}${sb.otherDeals?` · 另有小单/返点 ${sb.otherDeals} 笔`:''}</small></div>${monthSel}</div>
  <div class="sales-board-list">${rows}</div>
 </section>`;
}
function computeSalesIntakeStats(activeMonth){
 const todayStr=today(),yesterdayStr=shiftDay(todayStr,-1);
 const [yy,mm]=activeMonth.split('-').map(Number);
 const daysInMonth=new Date(yy,mm,0).getDate();
 const isCurrentMonth=activeMonth===todayStr.slice(0,7);
 const dayCols=[];
 if(salesIntakeRange==='month'){
  for(let d=1;d<=daysInMonth;d++){
   const iso=`${activeMonth}-${String(d).padStart(2,'0')}`;
   dayCols.push({iso,label:`${d}日`,isToday:iso===todayStr,isFuture:iso>todayStr});
  }
 }else{
  const endDay=isCurrentMonth?todayStr:`${activeMonth}-${String(daysInMonth).padStart(2,'0')}`;
  for(let offset=-6;offset<=0;offset++){
   const iso=shiftDay(endDay,offset);
   dayCols.push({iso,label:iso===todayStr?'今日':`${Number(iso.slice(5,7))}/${Number(iso.slice(8,10))}`,isToday:iso===todayStr,isFuture:iso>todayStr});
  }
 }
 const daySet=new Set(dayCols.map(d=>d.iso));
 const allClients=visibleClients();
 const rowMap=new Map();
 const ensureRow=(id,name,isUnassigned=false)=>{
  if(!rowMap.has(id))rowMap.set(id,{id,name,isUnassigned,todayList:[],yesterdayList:[],monthList:[],monthWonCount:0,byDay:Object.create(null)});
  return rowMap.get(id);
 };
 for(const p of db.people){
  if(p.status!=='离职'&&hasRole(p,'销售'))ensureRow(p.id,p.name,false);
 }
 for(const c of allClients){
  const d=String(c.createdAt||'').slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d))continue;
  const inMonth=d.startsWith(activeMonth);
  const inWindow=inMonth||d===todayStr||d===yesterdayStr||daySet.has(d);
  if(!inWindow)continue;
  const ownerPerson=c.owner?db.people.find(p=>p.id===c.owner):null;
  if(c.owner){
   if(!ownerPerson||!hasRole(ownerPerson,'销售'))continue;
  }else if(isArchiveStage(c.stage)){
   continue;
  }
  const ownerId=c.owner||'__unassigned__';
  const row=ownerId==='__unassigned__'
   ?ensureRow('__unassigned__','未分配',true)
   :ensureRow(ownerId,person(ownerId)||'未知销售',false);
  if(d===todayStr)row.todayList.push(c);
  if(d===yesterdayStr)row.yesterdayList.push(c);
  if(inMonth)row.monthList.push(c);
  if(daySet.has(d))(row.byDay[d]??=[]).push(c);
 }
 const rows=[...rowMap.values()].sort((a,b)=>{
  if(a.isUnassigned!==b.isUnassigned)return a.isUnassigned?1:-1;
  return b.monthList.length-a.monthList.length||b.todayList.length-a.todayList.length||b.yesterdayList.length-a.yesterdayList.length||a.name.localeCompare(b.name,'zh-CN');
 });
 const teamByDay=Object.create(null);
 for(const col of dayCols)teamByDay[col.iso]=[];
 let teamToday=0,teamYesterday=0,teamMonthTotal=0,teamMonthWon=0;
 for(const r of rows){
  teamToday+=r.todayList.length;
  teamYesterday+=r.yesterdayList.length;
  teamMonthTotal+=r.monthList.length;
  teamMonthWon+=r.monthWonCount;
  for(const col of dayCols){
   if(r.byDay[col.iso]?.length)teamByDay[col.iso].push(...r.byDay[col.iso]);
  }
 }
 return {activeMonth,todayStr,yesterdayStr,dayCols,rows,teamToday,teamYesterday,teamMonthTotal,teamMonthWon,teamByDay};
}
function salesIntakeNumCell(ownerKey,scopeKey,count,cls='',title=''){
 if(!count)return `<td class="intake-zero ${cls}">·</td>`;
 return `<td class="${cls}"><button type="button" class="intake-num-btn" data-action="sales-intake-detail:${esc(ownerKey)}:${esc(scopeKey)}"${title?` title="${esc(title)}"`:''}>${count}</button></td>`;
}
function salesIntakePanel(){
 const activeMonth=salesActiveBoardMonth();
 const stats=computeSalesIntakeStats(activeMonth);
 const months=salesAvailableMonths();
 const monthSel=`<select class="praise-month-select" data-sales-board-month aria-label="选择销售拓客统计月份">${months.map(m=>`<option value="${esc(m)}" ${m===activeMonth?'selected':''}>${m.slice(0,4)} 年 ${Number(m.slice(5))} 月</option>`).join('')}</select>`;
 const rangeToggle=`<div class="intake-range-tabs" role="group" aria-label="拓客时间范围">
  <button type="button" class="tab ${salesIntakeRange==='7d'?'on':''}" aria-pressed="${salesIntakeRange==='7d'}" data-action="sales-intake-range:7d">近 7 日</button>
  <button type="button" class="tab ${salesIntakeRange==='month'?'on':''}" aria-pressed="${salesIntakeRange==='month'}" data-action="sales-intake-range:month">整月逐日</button>
 </div>`;
 const headDays=stats.dayCols.map(d=>`<th scope="col" class="intake-day-col${d.isToday?' is-today':''}${d.isFuture?' is-future':''}">${esc(d.label)}</th>`).join('');
 const bodyRows=stats.rows.map(r=>`<tr>
  <th scope="row" class="intake-owner-cell">${esc(r.name)}</th>
  ${salesIntakeNumCell(r.id,'today',r.todayList.length,'intake-summary is-today',`${r.name} 今日新增`)}
  ${salesIntakeNumCell(r.id,'yesterday',r.yesterdayList.length,'intake-summary',`${r.name} 昨日新增`)}
  <td class="intake-summary is-month">${r.monthList.length?`<button type="button" class="intake-num-btn is-month" data-action="sales-intake-detail:${esc(r.id)}:month" title="${esc(r.name)} ${Number(activeMonth.slice(5))} 月新增">${r.monthList.length}</button>`:'<span class="intake-zero-txt">0</span>'}</td>
  ${stats.dayCols.map(d=>d.isFuture?'<td class="intake-future">-</td>':salesIntakeNumCell(r.id,d.iso,r.byDay[d.iso]?.length||0,d.isToday?'is-today-col':'',`${r.name} ${d.iso} 新增`)).join('')}
 </tr>`).join('')||`<tr><td class="empty" colspan="${4+stats.dayCols.length}">暂无销售人员数据</td></tr>`;
 const footRow=stats.rows.length?`<tfoot><tr>
  <th scope="row" class="intake-owner-cell">团队合计</th>
  ${salesIntakeNumCell('__all__','today',stats.teamToday,'intake-summary is-today','团队今日新增')}
  ${salesIntakeNumCell('__all__','yesterday',stats.teamYesterday,'intake-summary','团队昨日新增')}
  <td class="intake-summary is-month">${stats.teamMonthTotal?`<button type="button" class="intake-num-btn is-month" data-action="sales-intake-detail:__all__:month" title="团队 ${Number(activeMonth.slice(5))} 月新增">${stats.teamMonthTotal}</button>`:'<span class="intake-zero-txt">0</span>'}</td>
  ${stats.dayCols.map(d=>d.isFuture?'<td class="intake-future">-</td>':salesIntakeNumCell('__all__',d.iso,stats.teamByDay[d.iso]?.length||0,d.isToday?'is-today-col':'',`团队 ${d.iso} 新增`)).join('')}
 </tr></tfoot>`:'';
 return `<section class="panel sales-intake-panel">
  <div class="panel-head">
   <div><h2>📈 ${Number(activeMonth.slice(5))} 月销售拓客统计</h2><small>按录入日期统计每日新增客户 · 本月新增 ${stats.teamMonthTotal} 家 · 今日 +${stats.teamToday} · 昨日 +${stats.teamYesterday}（点击数字看名单）</small></div>
   <div class="sales-intake-controls">${rangeToggle}${monthSel}</div>
  </div>
  <div class="sales-intake-table-wrap"><table class="sales-intake-table"><thead><tr><th scope="col" class="intake-owner-col">销售</th><th scope="col" class="intake-summary is-today">今日</th><th scope="col" class="intake-summary">昨日</th><th scope="col" class="intake-summary is-month">本月累计</th>${headDays}</tr></thead><tbody>${bodyRows}</tbody>${footRow}</table></div>
 </section>`;
}
function openSalesIntakeDetail(ownerKey,scopeKey){
 const activeMonth=salesActiveBoardMonth(),todayStr=today(),yesterdayStr=shiftDay(todayStr,-1);
 const targetDate=scopeKey==='today'?todayStr:scopeKey==='yesterday'?yesterdayStr:(/^\d{4}-\d{2}-\d{2}$/.test(scopeKey)?scopeKey:'');
 const list=visibleClients().filter(c=>{
  const d=String(c.createdAt||'').slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;
  const ownerPerson=c.owner?db.people.find(p=>p.id===c.owner):null;
  if(c.owner){if(!ownerPerson||!hasRole(ownerPerson,'销售'))return false;}
  else if(isArchiveStage(c.stage))return false;
  if(ownerKey==='__unassigned__'&&c.owner)return false;
  if(ownerKey!=='__all__'&&ownerKey!=='__unassigned__'&&c.owner!==ownerKey)return false;
  if(scopeKey==='month')return d.startsWith(activeMonth);
  return targetDate?d===targetDate:false;
 }).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))||a.name.localeCompare(b.name,'zh-CN'));
 const who=ownerKey==='__all__'?'全团队':ownerKey==='__unassigned__'?'未分配':(person(ownerKey)||'销售');
 const when=scopeKey==='month'?`${activeMonth.slice(0,4)} 年 ${Number(activeMonth.slice(5))} 月`:(scopeKey==='today'?`今日 (${formatDate(todayStr)})`:scopeKey==='yesterday'?`昨日 (${formatDate(yesterdayStr)})`:formatDate(targetDate));
 const body=list.length?`<div class="sales-deal-list">${list.map(c=>`<div class="sales-deal-item">
  <div class="sales-deal-head"><strong>${esc(c.name)}</strong><div class="actions">${pill(c.stage,c.stage==='已成交'?'green':isArchiveStage(c.stage)||c.stage==='暂不合作'?'gray':'blue')}<button type="button" class="btn small" data-action="detail:${esc(c.id)}">查看客户</button></div></div>
  <div class="sales-deal-meta"><span>录入 ${formatDate((c.createdAt||'').slice(0,10))}</span><span>销售 ${esc(c.owner?person(c.owner):'未分配')}</span>${c.intent?`<span>意向 ${esc(c.intent)}</span>`:''}${c.contact?`<span>${esc(c.contact)}</span>`:''}</div>
 </div>`).join('')}</div>`:'<div class="empty">该时段暂无新增客户记录</div>';
 modal(`${who} · ${when} 新增客户（${list.length} 家）`,body,true,'','',{isSheet:true});
}
function openSalesPersonDeals(salesId){
 const sb=salesBoardState;
 const row=sb?.rankings?.find(r=>r.salesId===salesId);
 const name=row?.salesName||person(salesId);
 const deals=row?.deals||[];
 const body=deals.length?`<div class="sales-deal-list">${deals.map(d=>`<div class="sales-deal-item">
  <div class="sales-deal-head"><strong>${esc(d.clientName)}</strong><span class="pill ${d.verifyStatus==='已核实'?'green':'orange'}">${esc(d.verifyStatus)}</span></div>
  <div class="sales-deal-meta"><span>成单日 ${formatDate(d.dealDate)}</span><span>${esc(d.platform)} · ${esc(d.isRebate?'纯返点代投':(d.packageType==='纯返点投放'?'纯返点代投':d.packageType))}</span><span>金额 ${money((d.contractFeeCents||0)/100)}</span><span>${d.launchDate?`上线日 ${formatDate(d.launchDate)}`:'待上线'}</span></div>
 </div>`).join('')}</div>`:'<div class="empty">该月份暂无新成交记录</div>';
 modal(`${name} · ${sb?.month||today().slice(0,7)} 新单明细`,body,true,'','',{isSheet:true});
}
function salesView(){
 const pool=crmCustomers('presales'),mine=currentActor();
 const scopes=[['mine','我的待跟进'],['all','全部客户'],['unassigned','未分配']];
 const search=`<input type="search" class="search" aria-label="搜索客户" placeholder="搜索公司、行业、电话或微信" value="${esc(query)}" id="search">`;
 const rowsHtml=salesSearchRows(pool);
 return heading('','销售跟进','管理未成交客户，记录沟通并安排下一步。',monthInput()+`<button type="button" class="btn" data-action="crm-tab:trash" title="查看已删除的客户并恢复">回收站 <span class="tag-count">${crmCustomers('trash').length}</span></button>`+btn(ico('plus')+'新增客户','new-client',true))+
  `<div class="sales-dual-boards">${salesBoardPanel()}${salesIntakePanel()}</div>`+
  `<div class="service-quick-filters sales-scopes" role="group" aria-label="销售待办视图">${scopes.map(([value,label])=>`<button class="tab ${salesScope===value?'on':''}" aria-pressed="${salesScope===value}" data-action="sales-scope:${value}">${label}</button>`).join('')}</div>
   ${!mine&&salesScope==='mine'?`<div class="notice sales-actor-note">当前显示团队待跟进客户。<button class="link" data-action="choose-actor">选择操作人后查看我的客户</button></div>`:''}
   <div class="toolbar crm-toolbar"><div class="tabs" role="group" aria-label="跟进阶段">${['全部',...stages.filter(s=>!isArchiveStage(s))].map(s=>`<button class="tab ${filter===s?'on':''}" aria-pressed="${filter===s}" data-filter="${s}">${s}</button>`).join('')}</div></div>
   ${crmFilterControls(pool,search)}<div id="crm-active-chips">${crmActiveChips()}</div><section class="panel"><div class="table-wrap"><table class="crm-client-table sales-table"><thead><tr>${['客户 / 联系方式','所属销售','意向','跟进阶段','最近沟通','下次跟进','操作'].map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody id="crm-customer-results">${rowsHtml}</tbody></table></div><div id="sales-page-footer">${salesListFooterHtml()}</div></section>`;
}
function changeSalesScope(scope){
 if(!['mine','all','unassigned'].includes(scope))return;
 salesScope=scope;crmFilters.sales='';salesListPage=0;render();
 $(`[data-action="sales-scope:${scope}"]`)?.focus({preventScroll:true});
}
function salesContactKeys(value=''){
 return [...new Set(String(value).normalize('NFKC').toLowerCase()
  .replace(/\s*(?=(?:微信(?:号)?|电话|手机|wechat)\s*:)/g,'\n').split(/[\n,，、;；/|]+/)
  .map(part=>part.trim().replace(/^(?:微信(?:号)?|电话|手机|wechat)\s*:?\s*/,'')).filter(Boolean).map(part=>{
   if(/^\+?[\d ()-]+$/.test(part)){
    const digits=part.replace(/\D/g,'');
    if(digits.length>=7)return 'tel:'+(/^(?:86)(1\d{10})$/.exec(digits)?.[1]||digits);
   }
   return 'id:'+part;
  }))].sort();
}
function matchingSalesContacts(value,id){
 const keys=salesContactKeys(value),c=client(id);
 if(c&&keys.join('\n')===salesContactKeys(c.contact).join('\n'))return [];
 return keys.length?visibleClients().filter(other=>other.id!==id&&salesContactKeys(other.contact).some(key=>keys.includes(key))):[];
}
function refreshDuplicateContact(input){
 const notice=$('#sales-duplicate-contact');
 if(!notice)return;
 const matches=matchingSalesContacts(input.value,input.form?.dataset.form.split(':')[1]);
 const matchKey=matches.map(c=>c.id).join(':');
 if(notice.dataset.matches===matchKey)return;
 notice.dataset.matches=matchKey;notice.hidden=!matches.length;
 $('#sales-duplicate-names').textContent=matches.map(c=>c.name).join('、');
 $('#confirm-duplicate-contact').checked=false;
}
function salesPlanFields(next){
 return textField('下一步做什么','salesNextText',next.text,'maxlength="300" rows="2"')+
  field('下次跟进日期','salesNextDate',next.date,'date');
}
function salesPlan(data){
 const date=data.salesNextDate||'',text=(data.salesNextText||'').trim();
 return (date&&!validServiceDay(date)||text.length>300)?null:{date,text};
}
 function salesPlanForm(id){
  const c=client(id);
  if(!c||c.deletedAt||isArchiveStage(c.stage))return;
  const next=salesFollowUp(c);
  modal('安排下次跟进',`<p class="notice">${esc(c.name)} · 可清空日期和下一步来清除计划。</p>`+form(salesPlanFields({...next,date:next.date||today()}),`sales-plan:${id}`,'保存跟进计划'));
 }
function salesTransferForm(id){
 const c=client(id);
 if(!c||c.deletedAt||isArchiveStage(c.stage))return;
 modal('转交销售',`<p class="notice">${esc(c.name)} · 当前归属 ${esc(person(c.owner))}</p>`+
  form(selectField('转给谁','owner',memberOptions(c.owner,'销售'))+textField('交接备注（选填）','note','','maxlength="300" rows="2"'),`sales-transfer:${id}`,'确认转交'));
}
function recordSalesTransfer(c,previous,next,note=''){
 if((previous||'')===(next||''))return;
 db.logs.push({id:uid(),kind:'sales-transfer',client:c.id,person:currentActor(),time:new Date().toISOString(),
  text:`销售归属：${person(previous)} → ${person(next)}${note?'\n'+note:''}`});
}
function trashView(pool,search){
 return `<div class="toolbar crm-toolbar"><div class="sub">恢复后，客户及其关联记录会回到对应列表。</div></div>${crmFilterControls(pool,search)}
 <section class="panel" role="tabpanel" aria-label="回收站"><div class="table-wrap"><table class="crm-trash-table">
 <thead><tr><th>公司</th><th>原跟进阶段</th><th>删除时间</th><th>操作</th></tr></thead><tbody id="crm-customer-results">${crmSearchRows(pool)}</tbody></table></div></section>`;
}
function confirmClientRemoval(id){
 const c=client(id);
 if(!c||c.deletedAt)return;
 modal('删除客户',`<p class="notice">将 <strong>${esc(c.name)}</strong> 移入回收站？客户资料和关联记录可以一起恢复。</p>`+form('',`delete-client:${id}`,'移入回收站'));
}
function setClientRemoval(id,removed){
 const c=client(id);
 if(!c||Boolean(c.deletedAt)===removed)return;
 c.deletedAt=removed?new Date().toISOString():null;
 if(removed){
  for(const key of Object.keys(summaryDrafts))if(key.startsWith(id+':'))delete summaryDrafts[key];
 }
 if(save()){close({force:true});render();toast(removed?'已移入回收站':'已恢复客户');}
}
let collaborationOwner='',collaborationStage='',collaborationQuery='';
let collaborationPriorityOnly=false;
const serviceQuickFilters={projects:'all',nonservice:'all'};
let pendingServiceQuick;
function taskSummary(c){
 const p=period(c),tasks=clientTasks(c).slice(0,taskNames.length);
 const applicable=tasks.map((t,index)=>({...t,index})).filter(t=>(t.index!==1||requiresFilming(c))&&t.status!=='不需要');
 const total=applicable.length,done=applicable.filter(t=>t.status==='已完成').length;
 const working=applicable.filter(t=>t.status==='进行中'),pending=applicable.find(t=>t.status!=='已完成');
 return {p,tasks,applicable,total,done,current:working.length?working:pending?[pending]:[],percent:total?Math.round(done/total*100):100};
}
function shootSummary(c){const bs=visibleBatches().filter(b=>b.client===c.id&&b.month===month),pending=bs.filter(b=>!isBatchFilmed(b)).sort((a,b)=>(a.date||'9999').localeCompare(b.date||'9999')||(shootSlot(a)||'').localeCompare(shootSlot(b)||''));return pending.find(b=>b.date)||pending[0]||bs.filter(b=>b.date).sort((a,b)=>b.date.localeCompare(a.date))[0]||bs[0]||null}
function budgetDisplay(p){return p.dailyBudget===undefined||p.dailyBudget===null?'待确认':money(p.dailyBudget)}
function adjustDailyBudget(id,delta,control){
 const c=client(id);
 if(!c||c.deletedAt||![-100,100].includes(delta))return;
 const current=period(c).dailyBudget??0;
 const next=Math.max(0,Math.round((current+delta)*100)/100);
 if(next===current)return;
 const p=editPeriod(c);
 p.dailyBudget=next;
 p.dailyBudgetUpdatedAt=new Date().toISOString();
 if(!save({quiet:true}))return;
 const controls=control?.parentElement;
 const amount=controls?.querySelector('.matrix-budget-value,.daily-budget-value');
 const decrease=controls?.querySelector('[data-budget-delta="-100"]');
 if(decrease)decrease.disabled=next===0;
 if(!amount)return;
 amount.textContent=budgetDisplay(p);
 if(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
  amount.getAnimations?.().forEach(animation=>animation.cancel());
  amount.animate?.([{opacity:0.55,transform:`translateY(${delta>0?3:-3}px)`},{opacity:1,transform:'translateY(0)'}],{duration:170,easing:'ease-out'});
 }
}
function dailyBudgetField(p){return steppedField('日预算（元 / 天）','dailyBudget',p.dailyBudget,{required:false,placeholder:'待确认'})}

function updatedTask(tasks){return [...tasks].filter(t=>t.updatedAt).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]}
function clientSymbol(c){const label=c.industry||'';return /口腔|医疗/.test(label)?'tooth':/家居/.test(label)?'sofa':/餐饮|咖啡|零售/.test(label)?'coffee':/运动|健身/.test(label)?'dumbbell':/设计/.test(label)?'design':'brief'}
function matrixStatus(c,index){const t=clientTasks(c)[index],late=t.status==='进行中'&&t.deadline&&t.deadline<today();return {task:t,label:late?'已逾期':t.status,kind:late?'late':t.status==='已完成'?'done':t.status==='不需要'?'skipped':'active',icon:late?'late':t.status==='已完成'?'check':t.status==='不需要'?'minus':'active'}}
function matrixStage(c,index){
 if(index===1&&!requiresFilming(c)){
  const count=pendingFilmingSchedules(c).length;
  return `<li class="service-stage-step filming-skipped"><div class="service-stage-button">
   <span class="service-stage-icon" aria-hidden="true">${ico('minus')}</span>
   <span class="service-stage-name">拍摄排期</span><span class="service-stage-status">无需拍摄</span></div>
   ${count?`<button class="link schedule-check" data-action="filming-schedules:${esc(c.id)}">核对已有排期 · ${count} 场</button>`:''}</li>`;
 }
 const status=matrixStatus(c,index);
 const stage={0:'文案策划',1:'拍摄排期',2:'素材加工',4:'发布投放'}[index];
 const batch=index===1?shootSummary(c):null;
 return `<li class="service-stage-step ${status.kind}${status.kind==='skipped'?' filming-skipped':''}">
   <button class="service-stage-button" data-action="production-progress:${esc(c.id)}:${index}" aria-label="${esc(c.name)} ${taskNames[index]} ${esc(status.label)}">
     <span class="service-stage-icon">${ico(status.icon)}</span>
     <span class="service-stage-name">${stage}</span>
     <span class="service-stage-status">${esc(status.label)}</span>
   </button>
   ${index===1&&status.kind!=='skipped'&&(batch?.date||status.task.status!=='已完成')?`<div class="service-shoot-links"><button class="link" data-action="${batch?'edit-batch:'+batch.id:'new-batch:'+c.id}">${batch?.date?'已约 '+esc(shootWhen(batch)):'未排期 · 安排'}</button>${batchActor(batch,c)==='需要'?'<span class="actor-chip">需演员</span>':''}</div>`:''}
 </li>`;
}

function productionProgressForm(id,index){
 const c=client(id);
 if(!c||c.deletedAt)return;
 const p=period(c),tasks=clientTasks(c),filming=requiresFilming(c),batch=filming?shootSummary(c):null;
 const rows=productionStages.map(i=>{
  const name=taskNames[i],skipped=i===1&&!filming;
  const status=`<div class="field"><select id="f-stage-${i}" name="stage-${i}" aria-label="${name}状态">${options(taskStatuses,tasks[i]?.status)}</select></div>`;
  return `<div class="production-progress-row">
   <div><h3>${name}</h3><div class="sub">${skipped?'该客户无需拍摄':`${taskRole(i)}负责${i===1?' · '+(batch?.date?esc(shootWhen(batch)):'尚未安排拍摄日期'):''}`}</div></div>
   ${skipped?`<span class="pill">无需拍摄</span>`:status}
   ${i===1&&filming?selectField('演员','actor',options(['不需要','需要'],shootActor(c,tasks[i]??{}))):''}
  </div>`;
 }).join('');
 modal('编辑视频生产进度',`<div class="production-progress-context"><strong>${esc(c.name)}</strong><span>第 ${c.cycleNo||1} 周期 · 跨月不重置</span><button type="button" class="btn small" data-action="new-service-cycle:${esc(c.id)}">开启新周期</button></div>`+
  form(`<div class="production-progress-fields">${rows}</div>`,`production-progress:${esc(c.id)}:${month}`,'保存进度'));
 if(productionStages.includes(index))$(`#f-stage-${index}`)?.focus();
}

function updateProductionProgress(c,m,fields){
 if(!c||c.deletedAt)return false;
 const tasks=editClientTasks(c),updates=[];
 const changed=field=>field&&field.value!==([...field.options].find(option=>option.defaultSelected)??field.options[0])?.value;
 for(const index of productionStages){
  if(index===1&&!requiresFilming(c))continue;
  const field=fields.namedItem(`stage-${index}`),actor=index===1?fields.namedItem('actor'):null;
  const next={};
  if(changed(field)){
   if(!taskStatuses.includes(field.value))return false;
   if(field.value!==tasks[index]?.status)next.status=field.value;
  }
  if(changed(actor)){
   if(!['需要','不需要'].includes(actor.value))return false;
   if(actor.value!==shootActor(c,tasks[index]??{}))next.actor=actor.value;
  }
  if(Object.keys(next).length)updates.push([index,next]);
 }
 if(updates.length){
  const updatedAt=new Date().toISOString();
  for(const [index,next] of updates)tasks[index]={...tasks[index],...next,updatedAt};
 }
 return true;
}

function compactServiceStage(c){
 const states=productionStages.filter(i=>i!==1||requiresFilming(c)).map(i=>[i,matrixStatus(c,i)]);
 const current=states.find(([,s])=>s.kind==='late')||states.find(([,s])=>s.kind==='active')||states.find(([,s])=>s.kind==='pending');
 const [index,state]=current??[-1,{kind:'done',label:'已完成'}];
 const name=index===-1?(requiresFilming(c)?'四环节':'生产环节'):['文案策划','拍摄排期','素材加工','','发布投放'][index];
 const label=state.task?.status??state.label;
 return `<span class="compact-stage"><span class="compact-stage-label">${name}</span>${pill(label,label==='已完成'?'green':label==='进行中'?'blue':'')}${state.kind==='late'?'<small class="compact-pending">已逾期</small>':''}</span>`;
}
let serviceTaskFilter='',serviceSort=null;
function serviceSortableHeader(label,key,group){
 const direction=serviceSort?.key===key?serviceSort.direction:0;
 return `<th scope="col" aria-sort="${direction===1?'ascending':direction===-1?'descending':'none'}"><button type="button" class="service-sort-button" data-action="service-sort:${key}:${group}" title="${label}排序，第三次点击恢复默认">${label} <span aria-hidden="true">${direction===1?'↑':direction===-1?'↓':'↕'}</span></button></th>`;
}
function sortServiceRows(customers,sort){
 const read=sort.key==='budget'?c=>period(c).dailyBudget??null:serviceDeliveryRate;
 return customers.map(c=>({c,value:read(c)})).sort((a,b)=>a.value===null?Number(b.value!==null):b.value===null?-1:sort.direction*(a.value-b.value)).map(item=>item.c);
}
function cycleServiceSort(key,group){
 if(!['budget','delivery'].includes(key))return;
 serviceSort=serviceSort?.key===key?serviceSort.direction===-1?{key,direction:1}:null:{key,direction:-1};
 refreshServiceCustomerResults();
 $(`[data-action="service-sort:${key}:${group}"]`)?.focus({preventScroll:true});
}
function serviceTodayTasks(customers,day=today()){
 const ids=new Set(customers.map(c=>c.id)),renewals=reminders(day).filter(r=>ids.has(r.c.id));
 const row=(key,label,description,test)=>({key,label,description,ids:new Set(customers.filter(test).map(c=>c.id))});
 return [{key:'renewal',label:'到期续费',description:'提前 5 天提醒的续费期数，包含逾期；同一客户可能有多期。',count:renewals.length,ids:new Set(renewals.map(r=>r.c.id))},
  row('launch','待补上线日','已开始服务，尚未填写上线合作日。',c=>preLaunchService(c)&&!c.start),
  row('budget','日预算待确认','所选月份还没有登记日预算，已明确填写 0 元的客户不计。',c=>period(c).dailyBudget==null),
  row('silence','超 5 天未沟通','有沟通记录且距离最近一次沟通超过 5 天。',c=>serviceSilenceDays(c,day)>5),
  row('recorder','记录人未分配','有沟通记录缺少有效记录人，按客户计数。',c=>clientLogs(c).some(l=>l.kind!=='sales-transfer'&&!db.people.some(p=>p.id===l.person)))];
}
function serviceTodayBar(customers){
 const tasks=serviceTodayTasks(customers).filter(t=>(t.count??t.ids.size)>0);
 if(!tasks.length&&!serviceTaskFilter)return '';
 return `<section class="service-today-bar" aria-label="今日待办"><strong>今日待办</strong>${tasks.map(t=>`<button type="button" data-action="service-todo:${t.key}" aria-pressed="${serviceTaskFilter===t.key}" title="${t.description}">${t.label} <b>${t.count??t.ids.size}</b></button>`).join('')}${serviceTaskFilter?'<button type="button" class="service-todo-clear" data-action="service-todo:clear">清除筛选</button>':''}</section>`;
}
function visibleServiceRows(customers){
 const base=customers.filter(serviceCustomerFilter());
 if(!serviceTaskFilter)return base;
 const task=serviceTodayTasks(base).find(t=>t.key===serviceTaskFilter);
 return base.filter(c=>task?.ids.has(c.id));
}
function selectServiceTask(key){
 serviceTaskFilter=key==='clear'||key===serviceTaskFilter?'':key;
 refreshServiceCustomerResults();
 $(`[data-action="service-todo:${key}"]`)?.focus({preventScroll:true});
}
function serviceExecutionStrip(customers){
 const complete=customers.filter(c=>['已完成','不需要'].includes(clientTasks(c)[4].status)).length;
 const filming=customers.filter(c=>!['已完成','不需要'].includes(clientTasks(c)[4].status)&&requiresFilming(c)&&clientTasks(c)[1].status==='进行中').length;
 const stats=[['本月服务客户',customers.length,'所选业务月份与服务周期重叠的在服务客户总数，不受列表筛选影响。'],
  ['已完成投放',complete,'发布投放环节状态为已完成。'],['拍摄进行中',filming,'还未完成投放、需要拍摄，且拍摄排期环节为进行中。'],
  ['其他执行阶段',customers.length-complete-filming,'尚未完成投放且当前未在拍摄进行中。三类执行状态相加等于服务客户总数。'],
  ['待完善归属',customers.filter(c=>!c.owner||!operationsOwner(c)).length,'缺少所属销售或运营。独立统计，可能与执行状态重叠。']];
 return `<section class="service-execution-strip" aria-label="本月执行概况"><strong>本月执行概况</strong>${stats.map(([label,count,help])=>`<span title="${help}" aria-label="${label} ${count} 家。${help}">${label} <b>${count}</b> 家</span>`).join('')}</section>`;
}
function serviceNeedsAttention(c){
 const {p,applicable,current}=taskSummary(c),day=today();
 const latest=serviceSummaryHistory(c,month,p)[0];
 return Boolean(latest?.text?.trim()&&!latest.resolved||applicable.some(t=>t.status!=='已完成'&&t.deadline&&t.deadline<day)||
  p.followUp?.due&&p.followUp.due<day&&!p.followUp.done||current.some(t=>t.index===1)&&!shootSummary(c)?.date);
}
function serviceCustomerFilter(withStage=true){
 const query=collaborationQuery.trim().normalize('NFKC').toLowerCase();
 const quick=serviceQuickFilters[withStage?'projects':'nonservice'],actor=currentActor();
 return c=>{
   if(query&&!c.name.normalize('NFKC').toLowerCase().includes(query))return false;
   if(quick==='mine'&&(!actor||(c.owner!==actor&&operationsOwner(c)!==actor)))return false;
   if(quick==='needs'&&!serviceNeedsAttention(c))return false;
   if(quick==='stopped'&&c.stage!=='已停投'||quick==='rebate'&&!isRebateClient(c))return false;
   if(withStage&&collaborationPriorityOnly&&priorityClass(c)==='C')return false;
   const ownerMatches=!collaborationOwner||c.owner===collaborationOwner||operationsOwner(c)===collaborationOwner;
   if(!ownerMatches||!withStage||!collaborationStage)return ownerMatches;
   const summary=taskSummary(c);
   return collaborationStage==='done'?summary.done===summary.total:summary.current.some(t=>String(t.index)===collaborationStage);
 };
}
function rebateGroupView(customers){
 return serviceGroupView(customers,'rebate');
}
function serviceActiveChips(noService=false){
 const chips=[];
 const quick=serviceQuickFilters[noService?'nonservice':'projects'];
 const quickNames={mine:'我的客户',needs:'需要处理',stopped:'已停投',rebate:'纯返点代投'};
 if(quick!=='all')chips.push({label:`视图：${quickNames[quick]||quick}`,action:'service-quick:all'});
 if(collaborationOwner)chips.push({label:`归属：${person(collaborationOwner)}`,action:'chip-clear:service-owner'});
 if(!noService&&collaborationStage)chips.push({label:`环节：${collaborationStage==='done'?'本月全部完成':taskNames[Number(collaborationStage)]}`,action:'chip-clear:service-stage'});
 if(!noService&&collaborationPriorityOnly)chips.push({label:'仅看重点（A/B类）',action:'chip-clear:service-priority'});
 if(!noService&&serviceTaskFilter){
  const labels={renewal:'到期续费',launch:'待补上线日',budget:'日预算待确认',silence:'超 5 天未沟通',recorder:'记录人未分配'};
  chips.push({label:`待办：${labels[serviceTaskFilter]||serviceTaskFilter}`,action:'service-todo:clear'});
 }
 if(!noService&&serviceSort)chips.push({label:`排序：${serviceSort.key==='budget'?'日预算':'已交付'}${serviceSort.direction===1?' ↑':' ↓'}`,action:'chip-clear:service-sort'});
 if(collaborationQuery.trim())chips.push({label:`关键词：${collaborationQuery.trim()}`,action:'chip-clear:service-query'});
 return renderFilterChips(chips,'chip-clear:service-all');
}
function serviceKanbanBucket(c){
 const states=productionStages.filter(i=>i!==1||requiresFilming(c)).map(i=>[i,matrixStatus(c,i)]);
 const current=states.find(([,s])=>s.kind==='late')||states.find(([,s])=>s.kind==='active')||states.find(([,s])=>s.kind==='pending');
 return current?String(current[0]):'done';
}
function serviceKanbanView(customers){
 const cols=[
  {key:'0',title:'文案策划'},
  {key:'1',title:'拍摄排期'},
  {key:'2',title:'素材加工'},
  {key:'4',title:'发布投放'},
  {key:'done',title:'本月已完成'}
 ];
 const grouped=new Map(cols.map(col=>[col.key,[]]));
 const sorted=serviceSort?sortServiceRows(customers,serviceSort):customers;
 for(const c of sorted)grouped.get(serviceKanbanBucket(c)).push(c);
 return `<div class="service-kanban" role="region" aria-label="执行环节看板">${cols.map(col=>{
  const list=grouped.get(col.key);
  const feeSum=list.reduce((total,c)=>{const bill=financePeriod(c);return total+(feeKnown(c,bill)?bill.fee:0)},0);
  return `<section class="kanban-col"><header class="kanban-col-head"><b>${col.title}</b><span class="kanban-col-meta">${list.length&&feeSum>0?`<span class="kanban-col-fee">${money(feeSum)}</span>`:''}<span class="kanban-col-count">${list.length}</span></span></header>
   <div class="kanban-cards">${list.map(c=>{
    const p=period(c),prio=priorityClass(c),silence=serviceSilenceDays(c),latest=serviceSummaryHistory(c,month,p)[0];
    const bill=financePeriod(c),{done,target}=deliveryCounts(c),rate=target>0?done/target:0;
    const tone=rate>=1?'done':rate>=0.5?'mid':rate>0?'low':'zero';
    return `<article class="kanban-card" data-kanban-client="${esc(c.id)}" data-priority-class="${prio}">
     <div class="kanban-card-top"><button type="button" class="kanban-card-title" data-action="detail:${esc(c.id)}:service">${esc(c.name)}</button>${servicePriorityStar(c)}</div>
     <div class="kanban-card-meta">${customerOwners(c)}${isRenewalCustomer(c)?'':'<span class="pill blue">首月</span>'}</div>
     <div class="kanban-card-stats"><span>日预算 ${p.dailyBudget==null?'待确认':budgetDisplay(p)}</span><span>${target>0?`${done}/${target} 条`:'—'}</span></div>
     ${target>0?`<span class="compact-delivery-bar ${tone}"><i style="width:${Math.min(100,rate*100)}%"></i></span>`:''}
     ${latest?.text?`<div class="kanban-card-blocker"><span>${latest.resolved?'[已解决] ':''}${esc(latest.text)}</span></div>`:''}
     <div class="kanban-card-foot"><span class="silence-days ${silence===null||silence<=3?'quiet':silence<=7?'watch':'late'}">${silence===null?'未沟通':silence+' 天未沟通'}</span><span>${feeKnown(c,bill)?money(bill.fee):'应收待定'}</span><button type="button" class="link" data-action="production-progress:${esc(c.id)}">调进度</button></div>
    </article>`;
   }).join('')||'<div class="kanban-empty">暂无客户</div>'}</div></section>`;
 }).join('')}</div>`;
}
function serviceCustomerResults(all=active(),noService=false){
 const candidates=noService?[...stoppedClients(),...rebateClients()]:all;
 const customers=noService?candidates.filter(serviceCustomerFilter(false)):visibleServiceRows(all);
 if(!customers.length){
  return candidates.length
   ?'<div class="service-filter-empty"><span>没有符合条件的客户，可调整搜索关键词或筛选条件。</span><button type="button" class="link" data-action="chip-clear:service-all">清空筛选</button></div>'
   :`<div class="service-filter-empty">${noService?'当前暂无停投或返点客户。':'本月暂无在服务客户。'}</div>`;
 }
 const groups=serviceGroups(customers);
 if(noService){
  const quick=serviceQuickFilters.nonservice;
  return (quick==='rebate'?'':serviceGroupView(groups.stopped,'stopped'))+(quick==='stopped'?'':rebateGroupView(groups.rebate));
 }
 if(serviceViewMode==='kanban')return serviceKanbanView(customers);
 return serviceGroupView(groups.newClients,'new')+serviceGroupView(groups.established,'established');
}
function updateServiceCustomerSearch(input){
 if(input.id!=='service-customer-search'||collaborationQuery===input.value)return;
 collaborationQuery=input.value;
 refreshServiceCustomerResults();
}
function refreshServiceCustomerResults(){
 const results=$('#service-customer-results');
 if(!results)return;
 const all=active();
 const noService=page==='nonservice';
 results.innerHTML=serviceCustomerResults(all,noService);
 if(page==='projects')$('#service-today-results').innerHTML=serviceTodayBar(all.filter(serviceCustomerFilter()));
 const chips=$('#service-active-chips');
 if(chips)chips.innerHTML=serviceActiveChips(noService);
 syncActiveClientHighlight();
 return results;
}
function serviceFilterControls(noService=false){
 const ownerOptions=[{value:'',label:'全部销售 / 运营'},...db.people.filter(p=>hasRole(p,'运营')||hasRole(p,'销售')).map(p=>({value:p.id,label:p.name}))];
 const stageOptions=[{value:'',label:'全部环节'},...taskNames.map((label,i)=>({value:String(i),label})),{value:'done',label:'本月全部完成'}];
 const quick=serviceQuickFilters[noService?'nonservice':'projects'];
 const choices=noService?[['all','全部客户'],['mine','我的客户'],['stopped','已停投'],['rebate','纯返点代投']]:[['all','全部客户'],['mine','我的客户'],['needs','需要处理']];
 const viewSwitch=noService?'':`<div class="view-switch" role="group" aria-label="视图切换"><button type="button" data-action="service-view:list" aria-pressed="${serviceViewMode==='list'}">列表</button><button type="button" data-action="service-view:kanban" aria-pressed="${serviceViewMode==='kanban'}">看板</button></div>`;
 return `<div class="service-quick-filters" role="group" aria-label="快速筛选">${choices.map(([value,label])=>`<button type="button" class="tab ${quick===value?'on':''}" aria-pressed="${quick===value}" data-service-quick="${value}" data-action="service-quick:${value}">${label}</button>`).join('')}</div><div class="actions">
  ${viewSwitch}
  <select class="filter" aria-label="按客户归属筛选" data-collab-owner>${options(ownerOptions,collaborationOwner)}</select>
  <input type="search" class="search service-search" aria-label="${noService?'搜索无服务客户':'搜索服务客户'}" placeholder="搜索客户名称" value="${esc(collaborationQuery)}" id="service-customer-search">
  ${noService?'':`<select class="filter" aria-label="按当前环节筛选" data-collab-stage>${options(stageOptions,collaborationStage)}</select>
   <label class="priority-filter"><input type="checkbox" data-priority-only ${collaborationPriorityOnly?'checked':''}>仅看重点</label>`}
 </div>`;
}
function applyServiceQuickFilter(value){
 if(!Object.hasOwn(serviceQuickFilters,page))return;
 if(value==='mine'&&!currentActor()){pendingServiceQuick=page;return chooseActor()}
 serviceQuickFilters[page]=value;
 if(value==='mine'){
  collaborationOwner='';
  const owner=$('[data-collab-owner]');
  if(owner)owner.value='';
 }
 for(const button of $('#app').querySelectorAll?.('[data-service-quick]')??[]){
  const active=button.dataset.serviceQuick===value;
  button.classList.toggle('on',active);button.setAttribute('aria-pressed',String(active));
 }
 refreshServiceCustomerResults();
}
function noServiceView(){
 return `<div class="service-board">
  ${heading('','无服务客户','查看已停投及纯返点代投的已成交客户。',monthInput())}
  <div class="matrix-toolbar">${serviceFilterControls(true)}</div>
  <div id="service-active-chips">${serviceActiveChips(true)}</div>
  <div id="service-customer-results">${serviceCustomerResults(active(),true)}</div>
 </div>`;
}
function projectsView(){
 if(!productionScriptsState&&!productionScriptsLoading&&window.ZL_CLOUD)queueMicrotask(()=>void loadScripts(false));
 const all=active();
 return `<div class="service-board">
   ${heading('','在服务客户','查看待上线、首月服务和持续合作客户的执行进度。',monthInput()+btn(ico('plus')+'新增视频批次','new-batch',true))}
   ${serviceExecutionStrip(all)}
   <div id="service-today-results">${serviceTodayBar(all.filter(serviceCustomerFilter()))}</div>
   <div class="matrix-toolbar">
     ${serviceFilterControls()}
   </div>
   <div id="service-active-chips">${serviceActiveChips(false)}</div>
   <div id="service-customer-results">${serviceCustomerResults(all)}</div>
   <details class="service-overview">
     <summary>近期拍摄</summary>
     <div class="service-overview-content">
       ${matrixShoots(all)}
     </div>
   </details>
 </div>`;
}

function editSummary(id,m){
 const c=client(id);
 const sheet=$('.drawer.sheet');
 m=m||(sheet?.dataset?.clientSheet===id?sheet.dataset.followUpMonth:month)||month;
 if(!c||c.deletedAt||!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))return;
 if(sheet?.dataset?.clientSheet===id){
  sheet.dataset.followUpMonth=m;
  selectClientDetailTab(id,'timeline');
 }else detail(id,'timeline',page==='projects'||page==='nonservice',m);
 const editor=$('#sheet-blocker-editor');
 if(editor){editor.open=true;$('#f-summary')?.focus();}
}

function serviceBatches(id){
 const c=client(id);
 if(!c||c.deletedAt)return;
 modal('视频记录',`<p class="notice">${esc(c.name)} · ${month}</p>`+serviceBatchContent(c));
}
function serviceBatchContent(c,inSheet=false){
 const id=c.id,batches=visibleBatches().filter(batch=>batch.client===id&&batch.month===month);
 const bill=financePeriod(c);
 return `<div class="batch-strip">${requiresFilming(c)?`<button class="btn small" data-action="new-batch:${id}">新增视频批次</button>`:'<span>无需拍摄 · 已有视频记录保留</span>'}</div>
   <div class="batch-list">${batches.map(batch=>`<div class="batch-item">
     <div><b>${esc(batch.name)}</b><div class="sub">口播 ${batch.talk} 条${batch.mix?' / 混剪 '+batch.mix+' 条':''} · ${esc(shootWhen(batch))} · 演员${esc(batchActor(batch,c))}</div></div>
     ${requiresFilming(c)||batch.date?`<button class="link" data-action="edit-batch:${batch.id}">编辑</button>`:''}
   </div>`).join('')||'<div class="empty">尚未安排视频批次</div>'}</div>
   ${inSheet?'':`<div class="service-batch-context"><button class="link" data-action="customer-billing:${id}">服务费已收 / 应收 ${money(bill.received)} / ${money(bill.fee)}</button><button class="link" data-action="task:${id}:3">预算对接 · ${esc((clientTasks(c)[3]||{status:'进行中'}).status)}</button></div>`}`;
}
function matrixShoots(customers){const ids=new Set(customers.map(c=>c.id));const bs=visibleBatches().filter(b=>ids.has(b.client)&&b.date&&b.date>=today()&&b.date.slice(0,7)===month).sort((a,b)=>(a.date+shootSlot(a)).localeCompare(b.date+shootSlot(b))).slice(0,3);return `<section class="upcoming-shoots"><h2>${ico('camera')}近期拍摄</h2>${bs.map(b=>`<button data-action="edit-batch:${b.id}"><span class="shoot-when">${formatDate(b.date)} <small>${esc(shootSlot(b))}</small></span><b>${esc(client(b.client)?.name||'客户')}</b><span class="shoot-count">拍摄${shootCount(b)}条</span></button>`).join('')||'<div class="shoot-empty">本月暂无后续拍摄安排</div>'}<button class="calendar-link" data-nav="calendar">查看排期/考勤 日历 ${ico('arrow')}</button></section>`}

let summaryDrafts={};
function shootSlot(b){return b.slot!==undefined?b.slot:(b.from?(Number(b.from.slice(0,2))<12?'上午':'下午'):'')}
function shootWhen(b){return b?.date?formatDate(b.date)+' '+(shootSlot(b)||'时段待确认'):'待排期'}
function summaryEditor(c,current,m=month,inSheet=false){
 const latest=serviceSummaryHistory(c,m)[0];
 const key=c.id+':'+m,value=summaryDrafts[key]??current??latest?.text??'';
 const next=period(c,m).followUp??{};
 return form(textField('本月整体情况 / 卡点','summary',value,`rows="5" maxlength="3000" data-summary-client="${c.id}" data-summary-month="${m}"`)+
  selectField('卡点状态','blockerStatus',options(['跟进中','已解决'],latest?.resolved?'已解决':'跟进中'))+
  textField('下一步（选填）','followUpText',next.text,'maxlength="300" rows="2"')+
  selectField('跟进人（选填）','followUpOwner',memberOptions(next.owner??currentActor()),'summary-follow-up-owner')+
  field('截止日（选填）','followUpDue',next.due,'date')+
  selectField('下一步状态','followUpStatus',options(['待处理','已完成'],next.done?'已完成':'待处理')),
  `summary:${c.id}:${m}`,'保存卡点',inSheet?`detail-tab:${c.id}:timeline`:'close');
}

function taskForm(id,index){const c=client(id);if(index===1&&!requiresFilming(c))return toast('该客户无需拍摄');const t=clientTasks(c)[index];if(!t)return;modal('更新执行进度',`<div class="notice">${esc(c.name)} · 第 ${c.cycleNo||1} 周期<br>${taskNames[index]} · ${taskRole(index)}负责</div>`+form(selectField('当前进度','status',options(taskStatuses,t.status))+(index===1?selectField('演员','actor',options(['不需要','需要'],shootActor(c,t))):''),`task:${id}:${index}`,'保存进度'))}
let ledgerTab='service',ledgerQuery='';
const ledgerFilters={service:{sales:'',operations:'',status:''},ads:{operations:'',status:''}};
const serviceFeeStatuses=[
 {value:'outstanding',label:'未收齐（含部分到账）'},{value:'overdue',label:'逾期'},
 {value:'unpaid',label:'未收'},{value:'partial',label:'部分到账'},
 {value:'paid',label:'已收齐'},{value:'unknown',label:'应收待确认'},{value:'no-charge',label:'无应收'}
];
const adRechargeStatuses=[{value:'recorded',label:'已登记'},{value:'unrecorded',label:'未登记'}];
function feeKnown(c,p){return !p.feePendingLaunch&&!p.feeUnrecorded&&(clientPriceKnown(c)||Boolean(p.feeRecorded)||p.fee>0)}
function ledgerRecord(c,m=month,asOf=today()){
 const p=financePeriod(c,m);
 const known=feeKnown(c,p),balance=known?Math.max(0,Math.round((p.fee-p.received)*100)/100):null;
 const status=!known?'unknown':p.fee===0?'no-charge':balance===0?'paid':p.received>0?'partial':'unpaid';
 const proj=projectedBilling(c,m);
 const dueDates=Array.isArray(proj?.dueDates)?proj.dueDates:monthlyChargeDates(c,m);
 const overdue=balance>0&&Boolean(dueDates.length)&&dueDates.at(-1)<asOf;
 const recorded=Boolean(p.rechargeRecorded)||p.recharge>0;
 return {c,p,known,balance,status,dueDates,overdue,recorded};
}
function ledgerMatches(record,tab,criteria,keyword){
 const {c,status,overdue,balance,recorded}=record;
 if(!c.name.normalize('NFKC').toLowerCase().includes(keyword))return false;
 const matches=(id,owner)=>!id||(id==='unassigned'?!owner:owner===id);
 if(!matches(criteria.operations,operationsOwner(c)))return false;
 if(tab==='ads')return !criteria.status||(criteria.status==='recorded')===recorded;
 if(!matches(criteria.sales,c.owner))return false;
 if(criteria.status==='outstanding')return balance>0;
 if(criteria.status==='overdue')return overdue;
 return !criteria.status||criteria.status===status;
}
function ledgerFilter(label,key,choices,defaultLabel){
 return `<label class="ledger-filter"><span>${label}</span><select class="filter" data-ledger-filter="${key}">
  ${options([{value:'',label:defaultLabel},...choices],ledgerFilters[ledgerTab][key])}</select></label>`;
}
function ledgerMemberChoices(role){
 return [{value:'unassigned',label:'未分配'},...db.people.filter(p=>ownerAllowed(p.id,role)).map(p=>({value:p.id,label:p.name}))];
}
function financeView(){
 if(window.ZL_CLOUD&&!clientBillingCache.has(month))queueMicrotask(()=>void loadClientBilling(month,{force:false}));
 const service=ledgerTab==='service';
 return heading('','费用台账','按账目月份只读查看客户服务费对账与当月累计广告充值（资金流水由财务中心唯一入账）。',monthInput()+btn('导出数据备份','export'))+
  `<section class="panel ledger-controls">
   <div class="tabs" aria-label="费用分类" role="group">
    <button class="tab ${service?'on':''}" aria-pressed="${service}" data-action="ledger-tab:service">服务费收款</button>
    <button class="tab ${!service?'on':''}" aria-pressed="${!service}" data-action="ledger-tab:ads">广告充值</button>
   </div>
   <div class="ledger-filterbar">
    <label class="ledger-filter"><span>客户名称</span><input type="search" id="ledger-search" class="search" value="${esc(ledgerQuery)}" placeholder="搜索客户名称"></label>
    ${service?ledgerFilter('所属销售','sales',ledgerMemberChoices('销售'),'全部销售'):''}
    ${ledgerFilter('所属运营','operations',ledgerMemberChoices('运营'),'全部运营')}
    ${service?ledgerFilter('收款状态','status',serviceFeeStatuses,'全部状态'):ledgerFilter('充值状态','status',adRechargeStatuses,'全部状态')}
    ${service?`<button class="btn ledger-unpaid" aria-pressed="${ledgerFilters.service.status==='outstanding'}" data-action="ledger-unpaid">只看未收齐</button>`:''}
   </div>
  </section><div id="ledger-results">${ledgerResults()}</div>`;
}
function ledgerActiveChips(){
 const f=ledgerFilters[ledgerTab],chips=[];
 if(f.sales)chips.push({label:`销售：${f.sales==='unassigned'?'未分配':person(f.sales)}`,action:'chip-clear:ledger-sales'});
 if(f.operations)chips.push({label:`运营：${f.operations==='unassigned'?'未分配':person(f.operations)}`,action:'chip-clear:ledger-operations'});
 if(f.status){
  const list=ledgerTab==='service'?serviceFeeStatuses:adRechargeStatuses;
  chips.push({label:`状态：${list.find(i=>i.value===f.status)?.label||f.status}`,action:'chip-clear:ledger-status'});
 }
 if(ledgerQuery.trim())chips.push({label:`关键词：${ledgerQuery.trim()}`,action:'chip-clear:ledger-query'});
 return renderFilterChips(chips,'ledger-clear');
}
function ledgerResults(){
 const all=financeCustomers().map(c=>ledgerRecord(c));
 const keyword=ledgerQuery.trim().normalize('NFKC').toLowerCase();
 const records=all.filter(record=>ledgerMatches(record,ledgerTab,ledgerFilters[ledgerTab],keyword));
 const service=ledgerTab==='service';
 records.sort((a,b)=>service&&(Number(b.overdue)-Number(a.overdue)||(a.dueDates.at(-1)||'9999').localeCompare(b.dueDates.at(-1)||'9999'))||a.c.name.localeCompare(b.c.name,'zh-CN'));
 const filtered=`当前筛选 · ${records.length} 家`;
 const unknown=records.filter(r=>!r.known).length;
 const sum=read=>money(records.reduce((total,record)=>total+read(record),0));
 const stats=service?
  metric('服务费应收',sum(r=>r.known?r.p.fee:0),'',unknown?`${unknown} 家应收待确认`:filtered,'finance',true)+
  metric('服务费已收',sum(r=>r.p.received),'',filtered,'check')+
  metric('服务费待收',sum(r=>r.balance??0),'',unknown?'待确认金额未计入':filtered,'bell'):
  metric('当月累计充值',sum(r=>r.p.recharge),'',filtered,'finance',true)+
  metric('已登记充值',records.filter(r=>r.recorded).length,'家',filtered,'check');
 const labels=service?['客户 / 归属','应收','已收','待收','到期日','收款状态','操作']:['客户 / 运营','当月累计充值','登记状态','操作'];
 const empty=all.length?'没有符合当前筛选的客户。 <button type="button" class="link" data-action="ledger-clear">清空筛选</button>':'所选月份暂无客户账目。';
 return `${ledgerActiveChips()}<div class="metric-grid ledger-metrics">${stats}</div>
  <section class="panel"><div class="panel-head"><div><h2>${service?'服务费收款明细':'广告充值明细'}</h2><small>${month} · 显示 ${records.length} / ${all.length} 家</small></div></div>
   <div class="table-wrap ledger-table-wrap"><table class="ledger-table" role="table"><thead><tr>${labels.map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead>
   <tbody>${records.map(service?serviceLedgerRow:adsLedgerRow).join('')||`<tr><td class="empty" colspan="${labels.length}">${empty}</td></tr>`}</tbody></table></div>
  </section>`;
}
function ledgerCustomer(c,service){
 return `<td class="ledger-customer"><strong>${esc(c.name)}</strong><div class="ledger-owners">${service?customerOwners(c):`<span>运营：${esc(person(operationsOwner(c)))}</span>`}</div></td>`;
}
function serviceLedgerRow({c,p,known,balance,status,dueDates,overdue}){
 const state=serviceFeeStatuses.find(item=>item.value===status).label;
 return `<tr>${ledgerCustomer(c,true)}
  <td class="num" data-label="应收">${known?money(p.fee):'待确认'}</td>
  <td class="num" data-label="已收">${money(p.received)}</td>
  <td class="num ledger-balance${balance>0?' outstanding':''}" data-label="待收">${balance===null?'待确认':money(balance)}</td>
  <td class="ledger-due${overdue?' overdue':''}" data-label="到期日">${dueDates.map(d=>`<time datetime="${d}">${formatDate(d)}</time>`).join('')||'—'}</td>
  <td class="ledger-status" data-label="收款状态">${pill(state,status==='paid'?'green':status==='partial'?'orange':'')}${overdue?pill('逾期','red'):''}</td>
  <td class="ledger-actions">${authAccount()?.role==='editor'?`<a class="link" href="${esc(financeEntryHref(c))}" data-finance-link>去财务入账 →</a> `:''}<button class="link" data-action="customer-billing:${esc(c.id)}">查看账单</button></td></tr>`;
}
function adsLedgerRow({c,p,recorded}){
 return `<tr>${ledgerCustomer(c,false)}
  <td class="num" data-label="当月累计充值">${recorded?money(p.recharge):'—'}</td>
  <td class="ledger-status" data-label="登记状态">${pill(recorded?'已登记':'未登记',recorded?'green':'')}</td>
  <td class="ledger-actions">${authAccount()?.role==='editor'?`<a class="link" href="${esc(financeEntryHref(c))}" data-finance-link>去财务入账 →</a> `:''}<button class="link" data-action="customer-billing:${esc(c.id)}">查看账单</button></td></tr>`;
}
function customerMonthlyHistory(c){
 const months=new Map(),prefix=c.id+':';
 const getMonth=m=>{
  if(!months.has(m))months.set(m,{received:undefined,recharge:0,rechargeRecorded:false,shoots:[]});
  return months.get(m);
 };
 const cachedHistory=clientBillingHistoryCache.get(c.id)?.history;
 if(Array.isArray(cachedHistory)){
  for(const item of cachedHistory){
   if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(item.month))continue;
   const row=getMonth(item.month);
   row.received=Number((item.receivedCents/100).toFixed(2));
   row.recharge=Number((item.rechargeCents/100).toFixed(2));
   row.rechargeRecorded=Boolean(item.rechargeRecorded);
  }
 }else{
  for(const [key,p] of Object.entries(db.periods)){
   if(!key.startsWith(prefix))continue;
   const m=key.slice(prefix.length);
   if(/^\d{4}-(0[1-9]|1[0-2])$/.test(m)){
    const row=getMonth(m);
    row.received=p.received;
    row.recharge=Number(p.recharge||0);
    row.rechargeRecorded=Boolean(p.rechargeRecorded)||Number(p.recharge||0)>0;
   }
  }
 }
 for(const batch of visibleBatches()){
  if(batch.client===c.id&&batch.date)getMonth(batch.date.slice(0,7)).shoots.push(batch);
 }
 if(!months.size)return '<p class="sub">尚无月度收款或拍摄排期记录。</p>';
 const rows=[...months].sort(([a],[b])=>b.localeCompare(a)).map(([m,{received,recharge,rechargeRecorded,shoots}])=>{
  const scheduled=shoots.sort((a,b)=>a.date.localeCompare(b.date)||shootSlot(a).localeCompare(shootSlot(b)));
  return `<tr><th scope="row"><time datetime="${esc(m)}">${esc(formatDate(m))}</time></th>
   <td>${received===undefined?'未登记':money(received)}</td>
   <td>${rechargeRecorded?money(recharge):'—'}</td>
   <td>${scheduled.length?`${pill('有排期','blue')} <span>${scheduled.length} 场</span><small>${scheduled.map(b=>esc(shootWhen(b))).join('、')}</small>`:'无排期'}</td></tr>`;
 });
 return `<div class="table-wrap customer-monthly-table"><table><thead><tr><th scope="col">月份</th><th scope="col">已收服务费</th><th scope="col">累计广告充值</th><th scope="col">拍摄排期</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function customerBillingContent(c,m=month){
 const {p,known,balance,recorded,dueDates}=ledgerRecord(c,m);
 return `<div class="sheet-billing-block" id="sheet-billing-section">
  <div class="sheet-billing-head">
   <div><h3>${formatDate(m)} 账目</h3>${dueDates.length?`<span class="sub">到期 ${dueDates.map(d=>formatDate(d)).join('、')}</span>`:''}</div>
   <div class="actions">${authAccount()?.role==='editor'?`<a class="btn primary small" href="${esc(financeEntryHref(c))}" data-finance-link>去财务入账 →</a>`:'<span class="sub">由财务中心统一入账</span>'}</div>
  </div>
  <dl class="billing-kpi-strip">
   <div><dt>应收服务费</dt><dd>${known?money(p.fee):'待确认'}</dd></div>
   <div><dt>已收</dt><dd>${money(p.received)}</dd></div>
   <div><dt>待收</dt><dd class="${balance>0?'outstanding':''}">${balance===null?'待确认':money(balance)}</dd></div>
   <div><dt>本月充值</dt><dd>${recorded?money(p.recharge):'未登记'}</dd></div>
  </dl>
  <details class="sheet-monthly-history" open>
   <summary>月度收款与拍摄明细</summary>
   ${customerMonthlyHistory(c)}
  </details>
 </div>`;
}
function changeLedgerView(action,tab){
 if(action==='ledger-tab')ledgerTab=tab;
 if(action==='ledger-unpaid')ledgerFilters.service.status=ledgerFilters.service.status==='outstanding'?'':'outstanding';
 if(action==='ledger-clear'){
  ledgerQuery='';
  for(const key of Object.keys(ledgerFilters[ledgerTab]))ledgerFilters[ledgerTab][key]='';
 }
 render();
 const selector=action==='ledger-tab'? `[data-action="ledger-tab:${tab}"]`:`[data-action="${action}"]`;
 $(selector)?.focus();
}
function updateLedgerSearch(input){
 if(ledgerQuery===input.value)return;
 ledgerQuery=input.value;
 $('#ledger-results').innerHTML=ledgerResults();
}
db.feedback=db.feedback||[];
let feedbackFilter='全部';
const feedbackStates=['待处理','处理中','已解决'];
const imageTypes=['image/jpeg','image/png','image/webp'];
const imageLimit=20;
const attachmentMaxMb=20,attachmentMaxBytes=attachmentMaxMb*1024*1024;
const documentLimit=4;
const documentExtensions=['ppt','pptx','doc','docx','xls','xlsx','pdf','csv','txt','md','zip'];
const documentTypesLabel='PPT/PPTX、DOC/DOCX、XLS/XLSX、PDF、CSV、TXT、MD、ZIP';
let demoImageStore;
const demoImageUrls=new Map();
function openDemoImageStore(){
 if(!demoImageStore)demoImageStore=new Promise((resolve,reject)=>{
  const request=indexedDB.open('yh-work-images',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('images');
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(Error('当前浏览器无法保存图片'));
 });
 return demoImageStore;
}
async function demoImageRequest(mode,method,...args){
 const storage=await openDemoImageStore();
 return new Promise((resolve,reject)=>{
  const tx=storage.transaction('images',mode);
  const request=tx.objectStore('images')[method](...args);
  tx.oncomplete=()=>resolve(request.result);
  tx.onabort=()=>reject(Error('无法在当前浏览器读写图片'));
 });
}
function imageGallery(ids=[],editing=false,preview=false){
 if(!ids.length)return '';
 const images=ids.map((id,i)=>{
  const url=window.ZL_CLOUD?'/api/images?id='+encodeURIComponent(id):'';
  const source=url?`href="${url}"`:`data-demo-image="${esc(id)}"`;
  const title=`附件图片 ${i+1}`;
  const thumbnail=`<img ${url?`src="${url}"`:''} alt="${title}" loading="lazy">`;
  const image=preview?`<button type="button" class="image-preview-button" data-attachment-image="${esc(id)}" data-attachment-title="${title}" ${url?'':source} aria-label="预览${title}">${thumbnail}<span>查看大图</span></button>`:
   `<a ${source} target="_blank" rel="noopener">${thumbnail}</a>`;
  return `<div class="image-tile">${image}${editing?`<label><input type="checkbox" data-remove-image="${esc(id)}"> 移除第 ${i+1} 张</label>`:''}</div>`;
 });
 return `<div class="image-gallery">${images.join('')}</div>`;
}
function showDemoImages(root){
 if(window.ZL_CLOUD)return;
 for(const link of root?.querySelectorAll?.('[data-demo-image],[data-demo-document]')??[]){
  const id=link.dataset.demoImage||link.dataset.demoDocument;
  if(!demoImageUrls.has(id))demoImageUrls.set(id,demoImageRequest('readonly','get',id).then(file=>file?URL.createObjectURL(file):''));
  demoImageUrls.get(id).then(url=>{
   if(url&&link.isConnected){if(link.tagName==='A')link.href=url;if(link.dataset.demoImage)link.firstElementChild.src=url}
  }).catch(()=>{});
 }
}
function formatBytesLabel(size){return size<1024?`${size} B`:size<1024*1024?`${Math.ceil(size/1024)} KB`:`${(size/1024/1024).toFixed(1)} MB`}
function imageField(ids=[]){
 return `<div class="field full image-field"><label for="f-images">图片附件（选填）</label>
 ${imageGallery(ids,true)}
 <div class="file-dropzone" data-dropzone="image">
  <label class="file-dropzone-trigger" for="f-images">
   <input id="f-images" class="file-dropzone-input" type="file" data-image-files accept="image/jpeg,image/png,image/webp" multiple>
   <span class="file-dropzone-icon" aria-hidden="true">🖼️</span>
   <span class="file-dropzone-text"><strong>点击选择或拖拽图片到此处</strong><small>支持 Ctrl+V 粘贴截图 · 最多 ${imageLimit} 张，每张 ≤ ${attachmentMaxMb} MB（JPG / PNG / WebP）</small></span>
  </label>
  <div class="dropzone-previews" data-dropzone-preview></div>
 </div></div>`;
}
async function uploadImage(file){
 if(!window.ZL_CLOUD){
  const id=uid();
  await demoImageRequest('readwrite','put',file,id);
  return id;
 }
 const response=await fetch('/api/images',{method:'POST',headers:{'Content-Type':file.type,'X-YHWork-Edit':'public-workspace'},body:file});
 const result=await response.json();
 if(!response.ok||!result.id)throw Error(result.error||'图片上传失败，请重试');
 return result.id;
}
function documentDownloadSource(id){
 return window.ZL_CLOUD?`href="/api/documents?id=${encodeURIComponent(id)}"`:`data-demo-document="${esc(id)}"`;
}
function documentList(documents=[],editing=false,preview=false){
 if(!documents.length)return '';
 return `<ul class="document-list">${documents.map(({id,name,size})=>{
  const source=documentDownloadSource(id);
  const amount=formatBytesLabel(size);
  const previewButton=preview&&/\.pdf$/i.test(name)?`<button type="button" class="link" data-attachment-pdf="${esc(id)}" data-attachment-title="${esc(name)}" aria-label="预览 ${esc(name)}">预览 PDF</button>`:'';
  return `<li><span class="document-name">${esc(name)} <small>${amount}</small></span>${previewButton}<a ${source} download="${esc(name)}" aria-label="下载 ${esc(name)}">下载</a>${editing?`<label><input type="checkbox" data-remove-document="${esc(id)}"> 移除</label>`:''}</li>`;
 }).join('')}</ul>`;
}
function documentField(documents=[]){
 return `<div class="field full document-field"><label for="f-documents">文件附件（选填）</label>${documentList(documents,true)}
  <div class="file-dropzone" data-dropzone="document">
   <label class="file-dropzone-trigger" for="f-documents">
    <input id="f-documents" class="file-dropzone-input" type="file" data-document-files accept="${documentExtensions.map(extension=>'.'+extension).join(',')}" multiple>
    <span class="file-dropzone-icon" aria-hidden="true">📎</span>
    <span class="file-dropzone-text"><strong>点击选择或拖拽文件到此处</strong><small>最多 ${documentLimit} 个，每个 ≤ ${attachmentMaxMb} MB · 支持 ${documentTypesLabel}</small></span>
   </label>
   <div class="dropzone-previews" data-dropzone-preview></div>
  </div></div>`;
}
async function uploadDocument(file){
 if(!window.ZL_CLOUD){
  const id=uid();await demoImageRequest('readwrite','put',file,id);
  return {id,name:file.name,size:file.size};
 }
 const response=await fetch('/api/documents?name='+encodeURIComponent(file.name),{method:'POST',headers:{'X-YHWork-Edit':'public-workspace'},body:file});
 const result=await response.json();
 if(!response.ok||!result.id)throw Error(result.error||'文件上传失败，请重试');
 return result;
}
function saveWithAttachments(form,current,commit){
 const files=kind=>[...(form.querySelector?.(`[data-${kind}-files]`)?.files??[])];
 const removed=kind=>new Set(Array.from(form.querySelectorAll?.(`[data-remove-${kind}]:checked`)??[],input=>input.getAttribute(`data-remove-${kind}`)));
 const images=files('image'),documents=files('document'),removedImages=removed('image'),removedDocuments=removed('document');
 const keptImages=(current?.imageIds??[]).filter(id=>!removedImages.has(id));
 const keptDocuments=(current?.documents??[]).filter(file=>!removedDocuments.has(file.id));
 const finish=()=>commit({imageIds:keptImages,...(current?.documents||keptDocuments.length?{documents:keptDocuments}:{})});
 if(keptImages.length+images.length>imageLimit)return toast(`每条记录最多上传 ${imageLimit} 张图片`);
 if(keptDocuments.length+documents.length>documentLimit)return toast(`每条记录最多上传 ${documentLimit} 个文件`);
 if(images.some(file=>!imageTypes.includes(file.type)||!file.size||file.size>attachmentMaxBytes))return toast(`请选择不超过 ${attachmentMaxMb} MB 的 JPG、PNG 或 WebP 图片`);
 if(documents.some(file=>!documentExtensions.some(extension=>file.name.toLowerCase().endsWith('.'+extension))||file.name.length>180||!file.size||file.size>attachmentMaxBytes))return toast(`请选择不超过 ${attachmentMaxMb} MB 的 ${documentTypesLabel} 文件`);
 if(!images.length&&!documents.length)return finish();
 if(form.dataset.uploading)return;
 form.dataset.uploading='true';
 const submit=form.querySelector('[type="submit"]'),label=submit.textContent;
 submit.disabled=true;
 submit.textContent='正在上传附件…';
 (async()=>{
  for(const file of documents){if(!form.isConnected)return;keptDocuments.push(await uploadDocument(file))}
  for(const file of images){if(!form.isConnected)return;keptImages.push(await uploadImage(file))}
  if(form.isConnected)finish();
 })().catch(error=>{if(form.isConnected)toast(error.message||'附件上传失败，请重试')})
  .finally(()=>{delete form.dataset.uploading;submit.disabled=false;submit.textContent=label});
}
function findAnnouncement(id,knowledge=false){return visibleAnnouncements(knowledge).find(item=>item.id===id)}
function visibleAnnouncements(knowledge=false){
 return (db.announcements??[]).filter(item=>!item.deletedAt&&(item.kind==='knowledge')===knowledge).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
function announcementMeta(item){
 return `<div class="sub">${item.author?esc(person(item.author))+' · ':''}<time datetime="${esc(item.createdAt)}">${formatDate(item.createdAt,true)}</time></div>`;
}
function readingExcerpt(item,id){
 const text=String(item.content??'').replace(/^(?:#{1,2}|-)\s+/gm,'').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/\s+/g,' ').trim();
 const chars=Array.from(text);
 return `<span class="reading-excerpt" id="${esc(id)}">${esc(chars.length>180?chars.slice(0,180).join('')+'…':text)}</span>`;
}
function readingCardButton(item,action,label){
 const excerptId=`reading-excerpt-${action}`;
 return `<button type="button" class="reading-open" data-reading-trigger data-action="${esc(action)}" aria-haspopup="dialog" aria-label="${label} ${esc(item.title)}" aria-describedby="${esc(excerptId)}">
  <span class="reading-preview"><span class="reading-title">${esc(item.title)}</span>${readingExcerpt(item,excerptId)}</span>
  <span class="reading-open-label" aria-hidden="true">${label} →</span>
 </button>`;
}
function readingAttachmentCounts(item){
 const counts=[item.imageIds?.length?`${item.imageIds.length} 张图片`:'',item.documents?.length?`${item.documents.length} 个文件`:''].filter(Boolean);
 return counts.length?`<span class="reading-attachments-count">${counts.join(' · ')}</span>`:'';
}
function readingAttachments(item){
 if(!item.imageIds?.length&&!item.documents?.length)return '';
 return `<section class="reading-attachments"><h3>附件</h3>${imageGallery(item.imageIds,false,true)}${documentList(item.documents,false,true)}</section>`;
}
let pdfRenderer;
function loadPdfRenderer(){
 if(!pdfRenderer)pdfRenderer=(async()=>{
  const embedded=$('#embedded-pdf-renderer');
  const assets=embedded?JSON.parse(embedded.textContent):null;
  const scriptUrl=data=>URL.createObjectURL(new Blob([Uint8Array.from(atob(data),byte=>byte.charCodeAt(0))],{type:'text/javascript'}));
  const moduleUrl=assets?scriptUrl(assets.module):'/pdfjs/pdf.min.mjs';
  try{
   const lib=await import(moduleUrl);
   lib.GlobalWorkerOptions.workerSrc=assets?scriptUrl(assets.worker):'/pdfjs/pdf.worker.min.mjs';
   const source=assets?{}:{cMapUrl:'/pdfjs/cmaps/',standardFontDataUrl:'/pdfjs/standard_fonts/',wasmUrl:'/pdfjs/wasm/',iccUrl:'/pdfjs/iccs/'};
   return {lib,source};
  }finally{if(assets)URL.revokeObjectURL(moduleUrl);}
 })().catch(error=>{pdfRenderer=null;throw error;});
 return pdfRenderer;
}
async function renderAttachmentPdf(body,status,file,signal){
 const {lib,source}=await loadPdfRenderer();
 const data=new Uint8Array(await file.arrayBuffer());
 if(signal.aborted)return;
 const task=lib.getDocument({data,...source,disableWorkerRendering:true,enableXfa:false});
 signal.addEventListener('abort',()=>{void task.destroy().catch(()=>{});},{once:true});
 const pdf=await task.promise;
 if(signal.aborted)return;
 const viewer=document.createElement('div');
 viewer.className='pdf-page-viewer';
 viewer.innerHTML=`<div class="pdf-page-toolbar"><button type="button" class="btn" data-change-page="-1">上一页</button>
  <span role="status"></span><button type="button" class="btn" data-change-page="1">下一页</button></div>
  <div class="pdf-page-scroll" tabindex="0" aria-label="PDF 页面"><canvas role="img"></canvas></div>`;
 const scroll=viewer.querySelector('.pdf-page-scroll');
 const canvas=viewer.querySelector('canvas');
 const indicator=viewer.querySelector('[role="status"]');
 const buttons=[...viewer.querySelectorAll('[data-change-page]')];
 let current=1;
 async function showPage(number){
  buttons.forEach(button=>button.disabled=true);
  try{
   const page=await pdf.getPage(number);
   if(signal.aborted)return;
   const base=page.getViewport({scale:1});
   const viewport=page.getViewport({scale:Math.min(1600/base.width,2200/base.height)});
   canvas.width=Math.ceil(viewport.width);
   canvas.height=Math.ceil(viewport.height);
   await page.render({canvas,viewport}).promise;
   if(signal.aborted)return;
   current=number;
   canvas.setAttribute('aria-label',`第 ${number} 页`);
   indicator.textContent=`${number} / ${pdf.numPages} 页`;
   scroll.scrollTop=0;
  }catch(error){
   if(signal.aborted)return;
   if(!viewer.isConnected)throw error;
   indicator.textContent=`第 ${number} 页加载失败`;
  }finally{
   if(!signal.aborted){buttons[0].disabled=current===1;buttons[1].disabled=current===pdf.numPages;}
  }
 }
 buttons.forEach(button=>button.addEventListener('click',()=>{void showPage(current+Number(button.dataset.changePage));}));
 await showPage(1);
 if(!signal.aborted){status.remove();body.append(viewer);}
}
async function openAttachmentPreview(button){
 if($('#attachment-preview[open]'))return;
 const pdf=button.hasAttribute('data-attachment-pdf');
 const id=pdf?button.dataset.attachmentPdf:button.dataset.attachmentImage;
 const title=button.dataset.attachmentTitle;
 const preview=document.createElement('dialog');
 const controller=new AbortController();
 let objectUrl='';
 preview.id='attachment-preview';
 preview.className=`attachment-preview ${pdf?'attachment-preview-pdf':'attachment-preview-image'}`;
 preview.setAttribute('aria-labelledby','attachment-preview-title');
 preview.innerHTML=`<header class="attachment-preview-head"><h3 id="attachment-preview-title">${esc(title)}</h3>
  <div class="actions">${pdf?`<a class="btn" ${documentDownloadSource(id)} download="${esc(title)}">下载 PDF</a>`:''}<button type="button" class="btn attachment-preview-close" autofocus>返回正文</button></div></header>
  <div class="attachment-preview-body"><p role="status">正在加载预览…</p></div>`;
 const closePreview=preview.querySelector('.attachment-preview-close');
 closePreview.addEventListener('click',()=>preview.close());
 preview.addEventListener('close',()=>{
  controller.abort();
  preview.remove();
  if(objectUrl)URL.revokeObjectURL(objectUrl);
  if(button.isConnected)button.focus({preventScroll:true});
 },{once:true});
 button.closest('.reading-drawer').append(preview);
 preview.showModal();
 showDemoImages(preview);
 const body=preview.querySelector('.attachment-preview-body');
 const status=body.querySelector('[role="status"]');
 try{
  if(pdf){
   const response=window.ZL_CLOUD?await fetch('/api/documents?id='+encodeURIComponent(id),{signal:controller.signal}):null;
   if(response&&(!response.ok||response.headers.get('Content-Type')?.split(';')[0]!=='application/pdf'))throw Error('PDF 不可用');
   const file=response?await response.blob():await demoImageRequest('readonly','get',id);
   if(!file)throw Error('附件不存在');
   if(preview.open)await renderAttachmentPdf(body,status,file,controller.signal);
   return;
  }
  if(!window.ZL_CLOUD){
   const file=await demoImageRequest('readonly','get',id);
   if(!file)throw Error('附件不存在');
   if(controller.signal.aborted||!preview.open)return;
   objectUrl=URL.createObjectURL(file);
  }
  const content=document.createElement('img');
  content.alt=title;
  content.addEventListener('load',()=>status.remove(),{once:true});
  content.addEventListener('error',()=>{content.remove();status.textContent='图片加载失败，请关闭后重试。';},{once:true});
  content.src=objectUrl||'/api/images?id='+encodeURIComponent(id);
  body.append(content);
 }catch{
  if(!controller.signal.aborted)status.textContent=pdf?'PDF 加载失败，请重试或下载查看。':'图片加载失败，请关闭后重试。';
 }
}
function overviewAnnouncements(){
 const items=visibleAnnouncements().filter(item=>item.showOnOverview);
 if(!items.length)return '';
 return `<section class="overview-announcements" aria-label="总览公告">
  ${items.map(item=>{
   const plain=String(item.content??'').replace(/^(?:#{1,2}|-)\s+/gm,'').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/\s+/g,' ').trim();
   return `<div class="panel overview-ann-strip">
    <span class="overview-ann-badge">📌 置顶公告</span>
    <strong class="overview-ann-title">${esc(item.title)}</strong>
    ${plain?`<span class="overview-ann-excerpt">${esc(plain)}</span>`:''}
    <button type="button" class="link overview-ann-btn" data-action="view-announcement:${item.id}" aria-label="查看公告 ${esc(item.title)}">查看 →</button>
   </div>`;
  }).join('')}
 </section>`;
}
function viewAnnouncement(id,knowledge=false){
 const item=findAnnouncement(id,knowledge);
 if(!item)return;
 const sections=knowledge?[]:undefined,body=md(item.content,sections);
 const contents=sections?.length?`<nav class="reading-contents" aria-label="文章目录"><strong>目录</strong>
  ${sections.map(s=>`<button type="button" data-reader-target="${s.anchor}" class="reading-level-${s.level}">${esc(s.label)}</button>`).join('')}</nav>`:'';
 modal(item.title,`<div class="reading-layout${contents?' has-contents':''}">${contents}<article class="reading-article">
  ${announcementMeta(item)}<div class="announcement-content">${body}</div>${readingAttachments(item)}</article></div>`,false,'',knowledge?'knowledge':'announcement');
}
function toggleAnnouncementOverview(id){
 const item=findAnnouncement(id);
 if(!item)return;
 item.showOnOverview=!item.showOnOverview;
 if(save()){
  render();
  const buttons=$('#app').querySelectorAll?.('[data-announcement-overview]')??[];
  [...buttons].find(button=>button.dataset.announcementOverview===id)?.focus({preventScroll:true});
  toast(item.showOnOverview?'已显示在工作总览':'已从工作总览移除');
 }
}
let knowledgeQuery='';
function announcementCards(knowledge=false){
 const words=knowledgeQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
 const items=visibleAnnouncements(knowledge).filter(item=>!knowledge||words.every(word=>
  [item.title,item.content,...(item.documents??[]).map(doc=>doc.name)].some(value=>String(value??'').toLocaleLowerCase().includes(word))));
 const kind=knowledge?'knowledge':'announcement',label=knowledge?'知识条目':'公告';
 return items.map(item=>`<article class="announcement-item reading-item">
    ${readingCardButton(item,`view-${kind}:${item.id}`,'阅读全文')}
    <div class="reading-card-footer"><div class="reading-meta">${announcementMeta(item)}${readingAttachmentCounts(item)}</div><div class="feedback-actions">
     ${knowledge?'':`<button class="btn small announcement-overview-toggle ${item.showOnOverview?'is-visible':''}" data-announcement-overview="${esc(item.id)}" data-action="announcement-overview:${esc(item.id)}">${item.showOnOverview?'从工作总览移除':'显示在工作总览'}</button>`}
     <button class="link" data-action="edit-${kind}:${esc(item.id)}" aria-label="编辑${label} ${esc(item.title)}">编辑</button>
     <button class="link feedback-delete" data-action="delete-${kind}:${esc(item.id)}" aria-label="删除${label} ${esc(item.title)}">删除</button>
    </div></div>
  </article>`).join('')||`<div class="empty">${knowledge&&words.length?'没有匹配的知识条目。':`暂无${label}。`}</div>`;
}
function announcementsView(knowledge=false){
 const kind=knowledge?'knowledge':'announcement';
 return heading('',knowledge?'团队知识库':'公告栏',knowledge?'查找团队流程、操作方法和常用资料。':'通报项目和同步进度。',btn(ico('plus')+(knowledge?'新增知识条目':'发布公告'),`new-${kind}`,true))+
  (knowledge?`<div class="toolbar"><input id="knowledge-search" type="search" class="search knowledge-search" aria-label="搜索知识库" placeholder="搜索标题、正文或附件名称" value="${esc(knowledgeQuery)}" aria-controls="reading-results"></div>`:'')+
  `<section id="reading-results" class="reading-grid"${knowledge?' aria-live="polite"':''}>${announcementCards(knowledge)}</section>`;
}
function announcementForm(id,knowledge=false){
 const item=id?findAnnouncement(id,knowledge):{title:'',author:currentActor(),content:''};
 if(!item)return;
 const label=knowledge?'知识条目':'公告',kind=knowledge?'knowledge':'announcement';
 const fields=field('标题 *','title',item.title,'text','required maxlength="80"')+
  selectField('发布人（选填）','author',memberOptions(item.author))+
  textField(`${label}内容 *`,'content',item.content,'required maxlength="3000" placeholder="支持 **粗体**、# 标题、- 列表和可点击网址"')+imageField(item.imageIds)+documentField(item.documents);
 modal(id?`编辑${label}`:knowledge?'新增知识条目':'发布公告',form(fields,`${kind}:${id||''}`,id?'保存修改':'发布'));
}
function confirmAnnouncementRemoval(id,knowledge=false){
 const item=findAnnouncement(id,knowledge),label=knowledge?'知识条目':'公告';
 if(item)modal(`删除${label}`,`<p class="notice">删除${label}「<strong>${esc(item.title)}</strong>」？</p>`+
  form('',`${knowledge?'knowledge':'announcement'}-remove:${id}`,'确认删除'));
}
function findFeedback(id){return db.feedback.find(f=>f.id===id&&!f.deletedAt)}
function visibleReplies(f){return f.replies.filter(r=>!r.deletedAt)}
function feedbackActions(f,reply){
 const label=reply?'回复':'反馈';
 const kind=reply?'reply':'feedback';
 const target=reply?f.id+':'+reply.id:f.id;
 const context=reply?'':' '+esc(f.title);
 return `<button class="link" aria-label="编辑${label}${context}" data-action="edit-${kind}:${target}">编辑</button>
 <button class="link feedback-delete" aria-label="删除${label}${context}" data-action="delete-${kind}:${target}">删除</button>`;
}
function editFeedbackReply(id,replyId){
 const f=findFeedback(id);
 const reply=f&&visibleReplies(f).find(r=>r.id===replyId);
 if(!reply)return;
 modal('编辑回复',form(textField('回复内容 *','content',reply.content,'required'),`reply-edit:${id}:${replyId}`,'保存修改',`feedback-detail:${id}`));
}
function confirmFeedbackRemoval(id,replyId){
 const f=findFeedback(id);
 if(!f||replyId&&!visibleReplies(f).some(r=>r.id===replyId))return;
 const description=replyId?'删除这条回复？':`删除反馈「<strong>${esc(f.title)}</strong>」及其下的回复？`;
 modal(replyId?'删除回复':'删除反馈',`<p class="notice">${description}</p>`+
  form('',replyId?`reply-remove:${id}:${replyId}`:`feedback-remove:${id}`,'确认删除',replyId?`feedback-detail:${id}`:'close'));
}
function shootCount(b){return Number(b.shootCount??b.talk??0)}
function calendarBatches(m=month){return visibleBatches().filter(b=>b.date&&b.date.slice(0,7)===m)}
let calendarListRange='week';
function actorFeeBadgeHtml(b,c){
 const feeStatus=batchActorFeeStatus(b,c);
 const amt=Number(b.actorFeeCents||0);
 const amtText=amt>0?` ¥${(amt/100).toFixed(amt%100===0?0:2)}`:'';
 if(feeStatus==='已付')return `<span class="pill green">演员费已付${amtText}</span>`;
 if(feeStatus==='未付'){
  if(b.linkedReimbursementId)return `<span class="pill orange">已推报销·待打款${amtText}</span>`;
  return `<span class="pill red">演员费未付${amtText}</span>`;
 }
 return batchActor(b,c)==='需要'?'<span class="pill">无演员费</span>':'';
}
let attendanceState={key:'',records:[],locked:false,lockedMonths:[],workDays:21.75};
let attendanceLoading=false;
const ATTENDANCE_KINDS=['事假','病假','调休','外出','其他扣款'];
const ATTENDANCE_KIND_CLASS={'事假':'leave','病假':'sick','调休':'comp','外出':'out','其他扣款':'deduct'};
function isAttendanceAdmin(){const role=authAccount()?.role;return !window.ZL_CLOUD||!authAccount()||role==='editor';}
function isAttendanceReadOnly(){return authAccount()?.role==='viewer';}
function canEditAttendanceRecord(r){
 if(isAttendanceReadOnly())return false;
 const m=(r?.workDate||'').slice(0,7);
 if((attendanceState?.lockedMonths||[]).includes(m))return false;
 if(isAttendanceAdmin())return true;
 const myId=authPersonId();
 return Boolean(myId&&r?.personId===myId);
}
function attendanceApi(path,payload){
 return fetch('/api/attendance'+path,payload===undefined?{cache:'no-store'}:{
  method:'POST',
  headers:{'Content-Type':'application/json','X-YHWork-Edit':'public-workspace'},
  body:JSON.stringify(payload),
 }).then(async r=>{const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'请求失败');return d});
}
function desiredAttendanceQuery(){
 if(calendarViewMode==='week'){
  const days=calendarWeekDays();
  return {key:`week:${days[0].date}:${days[6].date}`,qs:`?from=${encodeURIComponent(days[0].date)}&to=${encodeURIComponent(days[6].date)}`};
 }
 return {key:`month:${month}`,qs:`?month=${encodeURIComponent(month)}`};
}
async function loadAttendance(force=false){
 if(!window.ZL_CLOUD)return;
 const {key,qs}=desiredAttendanceQuery();
 if(!force&&attendanceState.key===key)return;
 if(attendanceLoading)return;
 attendanceLoading=true;
 try{
  const data=await attendanceApi(qs);
  attendanceState={
   key,
   records:data.records||[],
   locked:Boolean(data.locked),
   lockedMonths:data.lockedMonths||[],
   workDays:Number(data.workDays||21.75),
  };
  if(page==='calendar'&&!$('.drawer'))render();
 }catch{}finally{attendanceLoading=false;}
}
function attendanceMatchesFilter(r){
 if(calendarOwnerFilter&&r.personId!==calendarOwnerFilter)return false;
 const kw=calendarSearchQuery.trim().normalize('NFKC').toLowerCase();
 if(kw&&![person(r.personId),r.kind,r.slot,r.note].join(' ').normalize('NFKC').toLowerCase().includes(kw))return false;
 return true;
}
function attendanceChipLabel(r){
 const who=person(r.personId);
 if(r.kind==='其他扣款'){
  const yuan=Number(r.deductOverrideCents||0)/100;
  return `扣款 · ${who}${yuan>0?` -¥${yuan%1===0?yuan.toFixed(0):yuan.toFixed(2)}`:''}`;
 }
 return `${r.kind} · ${who}${r.slot!=='全天'?`(${r.slot})`:''}`;
}
function calendarAttChips(date){
 const list=(attendanceState.records||[]).filter(r=>r.workDate===date&&attendanceMatchesFilter(r));
 if(!list.length)return '';
 return `<div class="calendar-att-list">${list.map(r=>{
  const cls=ATTENDANCE_KIND_CLASS[r.kind]||'leave';
  const title=`${r.workDate} · ${person(r.personId)} · ${r.kind}${r.kind==='其他扣款'?'':`（${r.slot}）`}${r.note?' · '+r.note:''}`;
  return `<button type="button" class="calendar-att-chip kind-${cls}" data-action="edit-attendance:${esc(r.id)}" title="${esc(title)}">${esc(attendanceChipLabel(r))}</button>`;
 }).join('')}</div>`;
}
function syncAttendanceModalFields(formEl){
 if(!formEl)return;
 const kind=formEl.elements.kind?.value||'事假';
 const isOther=kind==='其他扣款';
 const slotWrap=formEl.querySelector('[data-att-slot-wrap]');
 if(slotWrap)slotWrap.hidden=isOther;
 const overrideWrap=formEl.querySelector('[data-att-override-wrap]');
 const overrideInput=formEl.elements.deductOverrideYuan;
 const admin=isAttendanceAdmin();
 if(overrideWrap)overrideWrap.hidden=!isOther&&!admin;
 if(overrideInput)overrideInput.required=isOther;
 const hintEl=formEl.querySelector('[data-att-rule-hint]');
 if(hintEl){
  hintEl.textContent=isOther
   ?'直接填写需扣除金额（如迟到/违纪扣款），保存后计入当月工资条。'
   :(kind==='调休'||kind==='外出'
    ?'调休与外出仅在日历展示，默认不扣除工资。'
    :`按「员工当月底薪 ÷ ${attendanceState.workDays||21.75} 天 × 请假天数」自动折算扣款。`);
 }
}
function openAttendanceModal(defaultDate=today(),recordId=''){
 const existing=recordId?(attendanceState.records||[]).find(r=>r.id===recordId):null;
 if(recordId&&!existing)return toast('找不到该考勤记录');
 if(!existing&&isAttendanceReadOnly())return toast('只读账号不可登记考勤');
 const workDate=existing?.workDate||defaultDate||today();
 const targetMonth=workDate.slice(0,7);
 const monthLocked=(attendanceState.lockedMonths||[]).includes(targetMonth);
 const admin=isAttendanceAdmin();
 const canEdit=existing?canEditAttendanceRecord(existing):(!monthLocked&&!isAttendanceReadOnly());
 const myId=authPersonId();
 const defaultPid=existing?.personId||myId||currentActor()||db.people[0]?.id||'';
 if(!admin&&!myId)return toast('当前账号未绑定团队成员，无法登记考勤');
 const kind=existing?.kind||'事假';
 const slot=existing?.slot||'全天';
 const isOther=kind==='其他扣款';
 const overrideVal=existing?.deductOverrideCents!==null&&existing?.deductOverrideCents!==undefined
  ?(existing.deductOverrideCents/100).toFixed(existing.deductOverrideCents%100===0?0:2)
  :'';
 const peopleOpts=db.people.filter(p=>!p.deletedAt).map(p=>({value:p.id,label:`${p.name}（${p.role||'成员'}）`}));
 const personHtml=admin
  ?selectField('员工 *','personId',options(peopleOpts,defaultPid))
  :`<div class="field"><label>员工</label><input type="text" value="${esc(person(defaultPid))}" disabled><input type="hidden" name="personId" value="${esc(defaultPid)}"></div>`;
 const kindOpts=ATTENDANCE_KINDS.map(k=>({value:k,label:k==='其他扣款'?'其他扣款（手填金额）':(k==='调休'||k==='外出'?`${k}（不扣款）`:`${k}（按底薪折算）`)}));
 const slotOpts=[{value:'全天',label:'全天（1 天）'},{value:'上午',label:'上午（0.5 天）'},{value:'下午',label:'下午（0.5 天）'}];
 const fields=
  (monthLocked?'<p class="notice full">该月工资已锁账，考勤记录已锁定不可修改。</p>':'')+
  (!canEdit&&!monthLocked&&existing?'<p class="notice full">仅可查看，不可修改他人考勤记录。</p>':'')+
  personHtml+
  field('日期 *','workDate',workDate,'date','required')+
  `<div class="field"><label for="f-att-kind">类型 *</label><select id="f-att-kind" name="kind" data-att-kind>${options(kindOpts,kind)}</select></div>`+
  `<div class="field" data-att-slot-wrap ${isOther?'hidden':''}><label for="f-att-slot">时段</label><select id="f-att-slot" name="slot">${options(slotOpts,slot)}</select></div>`+
  `<div class="field full" data-att-override-wrap ${!isOther&&!admin?'hidden':''}><label for="f-att-override">${isOther?'扣款金额（元）*':'管理员指定扣款（元，留空按底薪自动算，填 0 为免扣）'}</label><input id="f-att-override" name="deductOverrideYuan" type="number" step="0.01" min="${isOther?'0.01':'0'}" value="${esc(overrideVal)}" ${isOther?'required':''} placeholder="${isOther?'必填，如：50':'留空自动按底薪折算'}"></div>`+
  `<p class="sub full" data-att-rule-hint></p>`+
  textField('备注（选填）','note',existing?.note||'','maxlength="300" rows="2" placeholder="如：家里有事 / 病假休息 / 调休一天"');
 const delBtn=existing&&canEdit?`<button type="button" class="btn danger" data-action="delete-attendance:${esc(existing.id)}">删除这条记录</button>`:'';
 const submitBtn=canEdit?`<button class="btn primary" type="submit">${existing?'保存修改':'确认登记'}</button>`:'';
 const bodyHtml=`<form data-form="attendance:${esc(existing?.id||'')}" id="att-modal-form"><div class="form-grid">${fields}</div><div class="form-actions">${delBtn}${btn('关闭','close')}${submitBtn}</div></form>`;
 modal(existing?'考勤 / 请假详情':'登记请假 / 考勤',bodyHtml);
 const formEl=$('#att-modal-form');
 if(formEl){
  if(!canEdit){for(const el of formEl.querySelectorAll('input,select,textarea'))el.disabled=true;}
  syncAttendanceModalFields(formEl);
 }
}
async function submitAttendanceModal(id,data){
 const kind=data.kind||'事假';
 const isOther=kind==='其他扣款';
 const admin=isAttendanceAdmin();
 let deductOverrideCents=null;
 const rawYuan=String(data.deductOverrideYuan??'').trim();
 if(isOther){
  const n=Number(rawYuan);
  if(!rawYuan||!Number.isFinite(n)||n<=0)return toast('请填写大于 0 的扣款金额');
  deductOverrideCents=Math.round(n*100);
 }else if(admin&&rawYuan!==''){
  const n=Number(rawYuan);
  if(!Number.isFinite(n)||n<0)return toast('指定扣款金额不能为负数');
  deductOverrideCents=Math.round(n*100);
 }
 try{
  await attendanceApi('',{
   id:id||undefined,
   workDate:data.workDate,
   personId:data.personId,
   kind,
   slot:isOther?'全天':(data.slot||'全天'),
   deductOverrideCents,
   note:(data.note||'').trim(),
  });
  close({force:true});
  toast(id?'已更新考勤记录':'已登记到日历');
  await loadAttendance(true);
  render();
 }catch(err){toast(err.message)}
}
async function deleteAttendanceAction(id){
 if(!id)return;
 try{
  await attendanceApi('/delete',{id});
  close({force:true});
  toast('已删除该考勤记录');
  await loadAttendance(true);
  render();
 }catch(err){toast(err.message)}
}
function confirmAttendanceRemoval(id){
 const r=(attendanceState.records||[]).find(x=>x.id===id);
 if(!r)return toast('该考勤记录不存在');
 modal('确认删除考勤记录',`<p class="notice">确定删除 <strong>${esc(r.personName||person(r.personId))} · ${esc(r.workDate)} · ${esc(r.kind)}</strong> 吗？删除后当月考勤扣款与工资条将立即重新核算。</p>`+
  form('',`delete-attendance:${esc(id)}`,'确认删除'),false);
}
function calendarList(bs,day=today()){
 const range=month===day.slice(0,7)?calendarListRange:'month';
 const weekday=(new Date(day+'T00:00:00Z').getUTCDay()+6)%7;
 const first=shiftDay(day,-weekday),last=shiftDay(first,6);
 const source=range==='week'?visibleBatches().filter(b=>b.date>=first&&b.date<=last):bs;
 const selected=source.filter(b=>range!=='today'||b.date===day)
  .sort((a,b)=>a.date.localeCompare(b.date)||['上午','下午',''].indexOf(shootSlot(a))-['上午','下午',''].indexOf(shootSlot(b)));
 const attList=(attendanceState.records||[]).filter(r=>{
  if(!attendanceMatchesFilter(r))return false;
  if(range==='today')return r.workDate===day;
  if(range==='week')return r.workDate>=first&&r.workDate<=last;
  return r.month===month;
 });
 const attHtml=attList.length?`<div class="calendar-list-att"><div class="calendar-list-att-head">上班 / 请假情况 (${attList.length})</div>${attList.map(r=>`<button type="button" class="calendar-att-chip kind-${ATTENDANCE_KIND_CLASS[r.kind]||'leave'}" data-action="edit-attendance:${esc(r.id)}">${esc(r.workDate.slice(5))} · ${esc(attendanceChipLabel(r))}</button>`).join('')}</div>`:'';
 return `<section class="panel calendar-list" aria-label="拍摄日程与考勤列表">
  <div class="tabs">${[['today','今天'],['week','本周'],['month','本月全部']].map(([key,label])=>`<button class="tab ${key===range?'on':''}" aria-pressed="${key===range}" data-action="calendar-list:${key}">${label}</button>`).join('')}</div>
  ${attHtml}
  ${selected.map(b=>{const c=b.client?client(b.client):null;const cname=batchClientName(b);return `<button class="calendar-list-entry" data-action="edit-batch:${esc(b.id)}">
   <time datetime="${esc(b.date)}">${esc(shootWhen(b))}</time><strong>${esc(cname)} · ${shootCount(b)} 条</strong>
   <span>${pill(b.status||'待拍摄')} 摄影 ${esc(person(batchShootOwner(b)))}${c?' · 运营 '+esc(person(operationsOwner(c))):''} ${actorFeeBadgeHtml(b,c)}</span>
  </button>`;}).join('')||`<div class="empty">这段时间没有拍摄安排<div class="empty-cta">${btn(ico('plus')+'新建排期','new-batch',true)}</div></div>`}
 </section>`;
}
function changeCalendarList(range){
 calendarListRange=range;
 if(range!=='month')month=monthNow();
 render();
}
function calendarCells(m=month){const [y,mo]=m.split('-').map(Number),first=new Date(y,mo-1,1),offset=(first.getDay()+6)%7,total=new Date(y,mo,0).getDate();return Array.from({length:Math.ceil((offset+total)/7)*7},(_,i)=>{const date=new Date(y,mo-1,i-offset+1);return {date:dateStr(date),day:date.getDate(),inMonth:date.getMonth()===mo-1}})}
function calendarMatchesFilter(b){
 const c=b.client?client(b.client):null;
 if(b.client&&!c)return false;
 if(calendarOwnerFilter){
  if(batchShootOwner(b)!==calendarOwnerFilter&&(!c||(operationsOwner(c)!==calendarOwnerFilter&&c.owner!==calendarOwnerFilter)))return false;
 }
 if(calendarActorFilter&&batchActor(b,c)!==calendarActorFilter)return false;
 const kw=calendarSearchQuery.trim().normalize('NFKC').toLowerCase();
 if(kw&&![c?.name||'',b.name||''].join(' ').normalize('NFKC').toLowerCase().includes(kw))return false;
 return true;
}
function calendarWeekDays(anchor=calendarWeekAnchor){
 const weekday=(new Date(anchor+'T00:00:00Z').getUTCDay()+6)%7;
 const monday=shiftDay(anchor,-weekday);
 const names=['周一','周二','周三','周四','周五','周六','周日'];
 return Array.from({length:7},(_,i)=>{const date=shiftDay(monday,i);return {date,day:Number(date.slice(8)),label:names[i]}});
}
function calendarWeekView(allVisible){
 const days=calendarWeekDays();
 const first=days[0].date,last=days[6].date;
 const weekBatches=allVisible.filter(b=>b.date>=first&&b.date<=last);
 return `<section class="panel calendar-panel"><div class="calendar-week-grid">${days.map(d=>{
  const dayBatches=weekBatches.filter(b=>b.date===d.date);
  return `<div class="week-day-col${d.date===today()?' today':''}">
   <div class="week-day-head"><b>${d.label} ${d.date.slice(5)}</b><div class="week-day-head-tools"><span>${d.date===today()?'今天':dayBatches.length?`${dayBatches.length} 场`:''}</span>${isAttendanceReadOnly()?'':`<button type="button" class="att-day-add" data-action="add-attendance:${d.date}" title="登记 ${d.date} 请假或考勤">+假</button>`}</div></div>
   ${calendarAttChips(d.date)}
   ${['上午','下午'].map(slot=>`<div class="week-slot-lane calendar-slot" data-calendar-date="${d.date}" data-calendar-slot="${slot}">
    <button class="slot-label" aria-label="${d.date} ${slot}新增排期" data-action="schedule-day:${d.date}:${slot}">${slot}<span>＋</span></button>
    ${dayBatches.filter(b=>shootSlot(b)===slot).map(b=>calendarEvent(b,slot,true)).join('')}
   </div>`).join('')}
   ${(()=>{const u=dayBatches.filter(b=>!shootSlot(b));return u.length?`<div class="week-unslotted">${u.map(b=>calendarEvent(b,'待确认',true)).join('')}</div>`:''})()}
  </div>`;
 }).join('')}</div></section>`;
}
function calendarResultsBody(){
 const bs=calendarBatches().filter(calendarMatchesFilter);
 const allFilteredVisible=visibleBatches().filter(b=>b.date&&calendarMatchesFilter(b));
 const pending=visibleBatches().filter(b=>(!b.client||requiresFilming(client(b.client)))&&b.month===month&&!b.date&&shootCount(b)>0&&!isBatchFilmed(b)&&calendarMatchesFilter(b));
 const undecided=bs.filter(b=>!shootSlot(b));
 const isWeek=calendarViewMode==='week';
 const weekDays=isWeek?calendarWeekDays():[];
 const captionTitle=isWeek?`${formatDate(weekDays[0].date)} – ${formatDate(weekDays[6].date)}`:`${Number(month.slice(0,4))}年${Number(month.slice(5))}月`;
 const activeWeekCount=isWeek?allFilteredVisible.filter(b=>b.date>=weekDays[0].date&&b.date<=weekDays[6].date):bs;
 const attVisibleCount=(attendanceState.records||[]).filter(attendanceMatchesFilter).length;
 return `<div class="calendar-caption"><div><b>${captionTitle}</b><span>${activeWeekCount.length} 场拍摄 · ${activeWeekCount.reduce((n,b)=>n+shootCount(b),0)} 条 · ${pending.length} 个批次待排期 · ${attVisibleCount} 条请假/考勤</span></div><div class="calendar-legend"><i></i>上午 <i class="pm"></i>下午 <i class="att"></i>请假/考勤</div></div>
  ${calendarList(bs)}
  ${!activeWeekCount.length?`<section class="panel calendar-empty-state desktop-only-empty"><div><strong>${isWeek?'本周':'本月'}还没有匹配的拍摄排期</strong><p>选客户和时段安排第一场拍摄，或调整上方筛选条件。</p></div>${btn(ico('plus')+'新建排期','new-batch',true)}</section>`:''}
  ${isWeek?calendarWeekView(allFilteredVisible):`<section class="panel calendar-panel"><div class="calendar-scroll"><div class="calendar-week">${['周一','周二','周三','周四','周五','周六','周日'].map(v=>`<span>${v}</span>`).join('')}</div><div class="calendar-grid">${calendarCells().map(cell=>`<div class="calendar-day ${cell.inMonth?'':'outside'} ${cell.date===today()?'today':''}"><div class="calendar-date"><b>${cell.day}</b>${cell.date===today()?'<small>今天</small>':''}${cell.inMonth&&!isAttendanceReadOnly()?`<button type="button" class="att-day-add" data-action="add-attendance:${cell.date}" title="登记 ${cell.date} 请假或考勤">+假</button>`:''}</div>${cell.inMonth?calendarAttChips(cell.date)+['上午','下午'].map(slot=>`<div class="calendar-slot" data-calendar-date="${cell.date}" data-calendar-slot="${slot}"><button class="slot-label" aria-label="${cell.date} ${slot}新增排期" data-action="schedule-day:${cell.date}:${slot}">${slot}<span>＋</span></button>${bs.filter(b=>b.date===cell.date&&shootSlot(b)===slot).map(b=>calendarEvent(b,slot)).join('')||'<span class="slot-empty"></span>'}</div>`).join('')+bs.filter(b=>b.date===cell.date&&!shootSlot(b)).map(b=>calendarEvent(b,'待确认')).join(''):''}</div>`).join('')}</div></div></section>`}
  ${undecided.length?'<div class="notice">有 '+undecided.length+' 个已定日期的批次尚未确定上午或下午，可点击日历中的“时段待确认”安排补充。</div>':''}
  <section class="panel"><div class="panel-head"><div><h2>待排期批次 <span class="tag-count">${pending.length}</span></h2><small>已建批次但未选择拍摄日期，点击即可补充排期。</small></div></div>${pending.map(b=>`<div class="calendar-pending"><div><b>${esc(batchClientName(b))}</b><span>${esc(b.name)} · 拍摄 ${shootCount(b)} 条</span></div><button class="link" data-action="edit-batch:${b.id}">安排拍摄 →</button></div>`).join('')||'<div class="empty">本月没有待排期批次</div>'}</section>
  <div class="notice">改期后按实际拍摄日期显示，视频记录仍归原业务月份。跨月改期可点开卡片选择日期。<br>排期保存后同步给团队。</div>${deletedScheduleView()}`;
}
function calendarView(){
 const {key:attKey}=desiredAttendanceQuery();
 if(window.ZL_CLOUD&&attendanceState.key!==attKey&&!attendanceLoading)queueMicrotask(()=>void loadAttendance(false));
 const unpaidActorBatches=visibleBatches().filter(b=>isBatchUnpaidActor(b)).sort((a,b)=>(b.date||'').localeCompare(a.date||''));
 const ownerChoices=[{value:'',label:'全部成员 / 负责人'},...db.people.filter(p=>!p.deletedAt).map(p=>({value:p.id,label:`${p.name}（${p.role||'成员'}）`}))];
 const isWeek=calendarViewMode==='week';
 const attBtn=isAttendanceReadOnly()?'':btn(ico('plus')+'请假 / 考勤','new-attendance');
 const navControls=isWeek?
  `<button class="btn" aria-label="上一周" data-action="calendar-week-prev">‹</button>${btn('本周','calendar-week-today')}<button class="btn" aria-label="下一周" data-action="calendar-week-next">›</button>${attBtn}${btn(ico('plus')+'新增排期','new-batch',true)}`:
  `<button class="btn" aria-label="上个月" data-action="calendar-prev">‹</button>${monthInput()}<button class="btn" aria-label="下个月" data-action="calendar-next">›</button>${btn('本月','calendar-today')}${attBtn}${btn(ico('plus')+'新增排期','new-batch',true)}`;
 const unpaidAlertHtml=unpaidActorBatches.length?`<section class="panel actor-unpaid-banner">
  <div class="actor-unpaid-head"><div><strong>⚠ ${unpaidActorBatches.length} 场外拍演员费待处理</strong><small>已拍摄且需付演员费的场次请及时核对金额并推送财务报销，打款后自动回写「已付」。</small></div></div>
  <div class="actor-unpaid-list">${unpaidActorBatches.map(b=>`<div class="actor-unpaid-row">
   <div><b>${esc(b.date||'未填日期')} · ${esc(batchClientName(b))}</b><span class="sub"> · 摄影 ${esc(person(batchShootOwner(b)))}${b.actorFeeCents?` · ¥${(b.actorFeeCents/100).toFixed(0)}`:' · 金额待补'}</span></div>
   <div class="actions">${b.linkedReimbursementId?'<span class="pill orange">已推报销 · 待财务打款</span>':`<button type="button" class="btn small primary" data-action="push-batch-reimburse:${esc(b.id)}">推送演员费报销</button>`}<button type="button" class="link" data-action="edit-batch:${esc(b.id)}">编辑排期</button></div>
  </div>`).join('')}</div>
 </section>`:'';
 return heading('','排期/考勤 日历','默认正常上班，有请假/调休/外出点当天「+假」直接登记（免审批），并自动计入当月工资条。',navControls)+
  unpaidAlertHtml+
  `<div class="calendar-toolbar-filters">
   <div class="view-switch" role="group" aria-label="排期视图">
    <button type="button" data-action="calendar-view:month" aria-pressed="${!isWeek}">月视图</button>
    <button type="button" data-action="calendar-view:week" aria-pressed="${isWeek}">周视图</button>
   </div>
   <div class="actions">
    <select class="filter" aria-label="按成员或负责人筛选" data-calendar-owner>${options(ownerChoices,calendarOwnerFilter)}</select>
    <select class="filter" aria-label="按演员需求筛选排期" data-calendar-actor>${options([{value:'',label:'演员需求：全部'},{value:'需要',label:'需要演员'},{value:'不需要',label:'无需演员'}],calendarActorFilter)}</select>
    <input type="search" id="calendar-search" class="search service-search" aria-label="搜索排期或成员" placeholder="搜索客户、批次或员工" value="${esc(calendarSearchQuery)}">
   </div>
  </div>
  <div id="calendar-results">${calendarResultsBody()}</div>`;
}
function calendarEvent(b,slot,rich=false){
 const c=b.client?client(b.client):null;
 const cname=batchClientName(b);
 const filmed=isBatchFilmed(b);
 const unpaid=isBatchUnpaidActor(b,c);
 const needsActor=batchActor(b,c)==='需要';
 return `<div class="calendar-entry">
  <button class="calendar-event ${slot==='下午'?'afternoon':''}${filmed?' is-filmed':''}${unpaid?' is-unpaid-actor':''}${rich?' week-event-card':''}" draggable="true" data-calendar-batch="${esc(b.id)}" data-action="edit-batch:${esc(b.id)}" title="${esc(b.name)} · 摄影 ${esc(person(batchShootOwner(b)))}" aria-label="${esc(b.date)} ${esc(slot)} ${esc(cname)} ${esc(b.status||'待拍摄')}"><b>${filmed?'✓ ':''}${esc(cname)}</b><span>${esc(b.status||'待拍摄')}${shootCount(b)?` · ${shootCount(b)} 条`:''}${slot==='待确认'?' · 时段待确认':''}</span>${unpaid?`<span class="actor-chip warn">演员费未付</span>`:(rich&&needsActor?'<span class="actor-chip">需演员</span>':'')}</button>
  <button class="calendar-remove" data-action="delete-batch:${esc(b.id)}" aria-label="删除排期 ${esc(cname)} ${esc(b.date)} ${esc(slot)}" title="删除排期">×</button>
 </div>`;
}
function deletedScheduleView(){
 const removed=db.batches.filter(b=>b.deletedAt&&batchCustomerVisible(b)&&(b.date?b.date.slice(0,7):b.month)===month)
  .sort((a,b)=>b.deletedAt.localeCompare(a.deletedAt));
 if(!removed.length)return '';
 return `<details class="panel deleted-schedule"><summary>已删除排期（${removed.length}）</summary>
  ${removed.map(b=>`<div class="calendar-pending"><div><b>${esc(batchClientName(b))}</b><span>${esc(shootWhen(b))} · 拍摄 ${shootCount(b)} 条</span></div><button class="link" aria-label="恢复排期 ${esc(batchClientName(b))} ${esc(shootWhen(b))}" data-action="restore-batch:${esc(b.id)}">恢复</button></div>`).join('')}
 </details>`;
}
function confirmScheduleRemoval(id){
 const b=visibleBatch(id);
 if(!b)return toast('该排期已删除');
 const cname=batchClientName(b);
 modal('删除拍摄排期',`<p class="notice">${esc(cname)} · ${esc(shootWhen(b))} · 拍摄 ${shootCount(b)} 条</p>
  <p class="sub">确认后，这条批次会从日历和视频记录移除。可在排期/考勤 日历对应月份的「已删除排期」中恢复。</p>`
  +form('',`delete-batch:${id}`,'确认删除'));
}
function setScheduleRemoved(b,removed){
 b.deletedAt=removed?new Date().toISOString():null;
 if(!save({quiet:true}))return;
 close({force:true});render();toast(removed?'排期已删除，可在「已删除排期」恢复':'排期已恢复');
}
function restoreSchedule(id){
 const b=db.batches.find(b=>b.id===id&&b.deletedAt&&batchCustomerVisible(b));
 if(b)setScheduleRemoved(b,false);
}
function scheduleError(c,date,slot){
 if(!validServiceDay(date))return '请选择有效的拍摄日期';
 if(!['上午','下午'].includes(slot))return '请选择拍摄时段';
 if(c&&serviceStart(c)&&date<serviceStart(c))return '拍摄日期不能早于上线起算日';
 return '';
}
function defaultBatchName(date,slot){return date.slice(5).replace('-','/')+' '+slot+' · 拍摄'}
function similarSchedules(id,customer,date,slot){
 return visibleBatches().filter(b=>b.id!==id&&b.client===customer&&b.date===date&&shootSlot(b)===slot);
}
function scheduleWarning(matches){
 return `<div class="notice schedule-warning"><strong>已有相似排期</strong>
  <p>${esc(client(matches[0].client).name)} · ${esc(shootWhen(matches[0]))} 已有 ${matches.length} 场拍摄，请核对后再继续。</p>
  ${matches.map(b=>`<span>${esc(b.name||'拍摄批次')} · ${shootCount(b)} 条 · 演员${esc(batchActor(b,client(b.client)))}</span>`).join('')}</div>`;
}
function clearScheduleWarning(input){
 const form=input.form;
 if(!form?.dataset.confirmedSchedule)return;
 delete form.dataset.confirmedSchedule;
 form.querySelector('[data-schedule-warning]').hidden=true;
 form.querySelector('[type="submit"]').textContent='保存';
}
function rescheduleBatch(id,date,slot,confirmed=false){
 const b=visibleBatch(id),c=client(b?.client);
 if(!canScheduleBatch(c,b))return toast('该批次当前无法改期');
 if(b.date===date&&shootSlot(b)===slot)return;
 const error=scheduleError(c,date,slot);
 if(error)return toast(error);
 const matches=similarSchedules(id,c.id,date,slot);
 if(matches.length&&!confirmed){
  modal('确认改期',scheduleWarning(matches)+form(
   `<input type="hidden" name="date" value="${esc(date)}"><input type="hidden" name="slot" value="${esc(slot)}">`,
   `confirm-reschedule:${id}`,'仍要改期'));
  return;
 }
 if(b.date&&b.name===defaultBatchName(b.date,shootSlot(b)))b.name=defaultBatchName(date,slot);
 Object.assign(b,{date,slot});
 if(save({quiet:true})){if(confirmed)close({force:true});render();toast(`排期已改至 ${formatDate(date)} ${slot}`)}
}
let calendarDrag;
function endCalendarDrag(){
 if(!calendarDrag)return;
 calendarDrag.button.removeAttribute('data-calendar-dragging');
 calendarDrag.slot?.removeAttribute('data-calendar-hover');
 calendarDrag=undefined;
}
document.addEventListener('dragstart',e=>{
 const button=e.target.closest?.('[data-calendar-batch]');
 if(!button||!e.dataTransfer)return;
 endCalendarDrag();
 calendarDrag={button};
 button.dataset.calendarDragging='true';
 e.dataTransfer.effectAllowed='move';
 e.dataTransfer.setData('text/plain',button.dataset.calendarBatch);
});
document.addEventListener('dragover',e=>{
 if(!calendarDrag)return;
 const slot=e.target.closest?.('[data-calendar-slot]');
 if(calendarDrag.slot!==slot)calendarDrag.slot?.removeAttribute('data-calendar-hover');
 calendarDrag.slot=slot;
 if(!slot)return;
 e.preventDefault();
 e.dataTransfer.dropEffect='move';
 slot.dataset.calendarHover='true';
});
document.addEventListener('dragleave',e=>{
 const slot=calendarDrag?.slot;
 if(slot&&slot.contains(e.target)&&!slot.contains(e.relatedTarget))slot.removeAttribute('data-calendar-hover');
});
document.addEventListener('dragend',endCalendarDrag);
document.addEventListener('drop',e=>{
 if(!calendarDrag)return;
 const id=calendarDrag.button.dataset.calendarBatch,slot=e.target.closest?.('[data-calendar-slot]');
 endCalendarDrag();
 if(!slot)return;
 e.preventDefault();
 rescheduleBatch(id,slot.dataset.calendarDate,slot.dataset.calendarSlot);
});

function feedbackStatus(f){return pill(f.status,f.status==='已解决'?'green':f.status==='处理中'?'orange':'')}
function feedbackMeta(f){
 const customer=f.client&&client(f.client);
 const name=customer?.deletedAt?'关联客户已移入回收站':customer?.name;
 return `${esc(person(f.author))} · ${formatDate(f.createdAt,true)}${name?' · '+esc(name):''}`;
}
function feedbackView(){
 const visible=db.feedback.filter(f=>!f.deletedAt);
 const list=visible.filter(f=>feedbackFilter==='全部'||f.status===feedbackFilter).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 const cards=list.map(f=>`<article class="feedback-item reading-item">
  ${readingCardButton(f,`feedback-detail:${f.id}`,'查看详情')}
  <div class="reading-card-footer"><div class="reading-meta">
   <div class="feedback-card-meta">${feedbackStatus(f)}${pill(f.category)}</div>
   <span>${feedbackMeta(f)}</span>
   <div class="feedback-card-meta"><span>处理人：${esc(person(f.owner))}</span><span>${visibleReplies(f).length} 条回复</span></div>
   ${readingAttachmentCounts(f)}
  </div>
  <div class="feedback-actions">${feedbackActions(f)}</div></div>
 </article>`).join('');
 return heading('','反馈箱','查看问题、处理进度和团队回复。',btn(ico('plus')+'提个问题','new-feedback',true))+
  `<div class="toolbar"><div class="tabs">${['全部',...feedbackStates].map(v=>`<button class="tab ${feedbackFilter===v?'on':''}" data-feedback-filter="${v}">${v} <span class="tag-count">${visible.filter(f=>v==='全部'||f.status===v).length}</span></button>`).join('')}</div></div>
  <section class="reading-grid">${cards||'<div class="empty">当前没有符合条件的反馈。</div>'}</section>`;
}
function feedbackForm(id){
 const f=id?findFeedback(id):{title:'',category:'协作问题',author:currentActor(),owner:currentActor(),client:'',content:''};
 if(!f)return;
 const customers=visibleClients().map(c=>({value:c.id,label:c.name}));
 if(f.client&&!customers.some(c=>c.value===f.client))customers.push({value:f.client,label:'原关联客户'});
 const fields=field('问题标题 *','title',f.title,'text','required maxlength="80"')+
  selectField('反馈类型','category',options(['协作问题','客户反馈','工作台建议','其他'],f.category))+
  selectField('提交人 *','author',memberOptions(f.author))+
  selectField('处理人','owner',memberOptions(f.owner))+
  selectField('关联客户','client',options([{value:'',label:'不关联客户'},...customers],f.client))+
  textField('问题描述 *','content',f.content,'required')+imageField(f.imageIds)+documentField(f.documents);
 modal(id?'编辑反馈':'提个问题',form(fields,id?'feedback:'+id:'feedback',id?'保存修改':'提交反馈'));
}
function feedbackDetail(id,latest=false){
 const f=findFeedback(id);
 if(!f)return;
 const replies=visibleReplies(f).sort((a,b)=>String(a.time??'').localeCompare(String(b.time??'')));
 modal(f.title,`<article class="reading-article">
  <div class="reading-meta"><span>${feedbackMeta(f)}</span>${feedbackStatus(f)}${pill(f.category)}<span>处理人：${esc(person(f.owner))}</span></div>
  <div class="feedback-content">${esc(f.content)}</div>${readingAttachments(f)}
  <div class="feedback-actions feedback-detail-actions">${feedbackActions(f)}<button type="button" class="link" data-reader-target="feedback-reply-heading">写回复 ↓</button></div>
  <details class="reading-progress"><summary>调整处理进度</summary>${form(selectField('处理状态','status',options(feedbackStates,f.status))+selectField('处理人','owner',memberOptions(f.owner)),`feedback-update:${id}`,'更新处理进度')}</details>
  <section class="reading-discussion"><h3>讨论 <span>${replies.length} 条</span></h3>
  ${replies.map((r,index)=>`<div class="log"${index===replies.length-1?' id="feedback-latest-reply" tabindex="-1"':''}><div class="feedback-reply-head"><small>${esc(person(r.author))} · ${formatDate(r.time,true)}</small><div class="feedback-actions">${feedbackActions(f,r)}</div></div><p>${esc(r.content)}</p></div>`).join('')||'<div class="sub">暂时没有回复。</div>'}</section>
  <h3 id="feedback-reply-heading" tabindex="-1">回复</h3>${form(selectField('回复人 *','author',memberOptions(currentActor()))+textField('回复内容 *','content',''),`feedback-reply:${id}`,'添加回复')}</article>`,false,'','feedback');
 if(latest)$('#feedback-latest-reply')?.focus();
}

let productionState=null,productionLoading=false,productionLastFetch=0;
let productionScriptsState=null,productionScriptsLoading=false,productionScriptsLastFetch=0;
let productionScriptsDetail=null,productionScriptsKey='',productionScriptsDetailLoading=false;
let productionMonth=today().slice(0,7),productionEditorFilter='',productionStatusFilter='';
let productionDraftDate=today(),productionSelectedClient='',productionHotIndustry='';
let productionSidebarQuery='',productionScriptSearch='',scriptBatchFilter='',scriptHotOnly=false;
let scriptTagFilter='',selectedScriptActiveId='',scriptInlineEditing=false,scriptInlineDirty=false,scriptSaveStatus='idle';
let scriptsSubTab='scripts';
let hotVideosState=null,hotVideosLoading=false,hotVideosFetched=0;
let hotVideoSearch='',hotVideoIndustry='',hotVideoTier='',hotVideoType='',hotVideoPerf='';
const selectedHotVideoIds=new Set(),selectedScriptIds=new Set();
const prodSheetDrafts=new Map();
let prodNewRows=[],prodDeletedIds=new Set(),prodActiveEditorId='',prodShowAllDays=true,prodAutoSaveTimer=null,prodSaveStatus='idle';
const prodRoundPts=v=>Math.round((Number(v)||0)*100)/100;
function productionApi(path,payload){
 return fetch('/api/production'+path,payload===undefined?{cache:'no-store'}:{
  method:'POST',
  headers:{'Content-Type':'application/json','X-YHWork-Edit':'public-workspace'},
  body:JSON.stringify(payload)
 }).then(async r=>{const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'请求失败');return d});
}
async function loadHotVideos(force=false){
 if(hotVideosLoading||!window.ZL_CLOUD)return;
 if(!force&&hotVideosState&&Date.now()-hotVideosFetched<20000)return;
 hotVideosLoading=true;
 try{
  const data=await productionApi('/hot-videos');
  hotVideosState=data;
  hotVideosFetched=Date.now();
  if((page==='scripts'&&scriptsSubTab==='hot'||page==='home')&&(force||!$('.drawer')||$('.modal-bg')?.classList?.contains('is-closing')))render();
 }catch(err){
  if(page==='scripts'&&scriptsSubTab==='hot')toast(err.message||'加载视频跑量库失败');
 }finally{
  hotVideosLoading=false;
 }
}
async function loadProduction(force=false,targetMonth=productionMonth){
 if(productionLoading)return;
 if(!force&&productionState&&productionState.month===targetMonth&&Date.now()-productionLastFetch<10000)return;
 productionLoading=true;
 try{
  const q=new URLSearchParams({month:targetMonth});
  const data=await productionApi('/logs?'+q.toString());
  productionState=data;
  productionMonth=data.month||targetMonth;
  productionLastFetch=Date.now();
  if(page==='production'&&!$('.drawer'))render();
 }catch(err){
  toast(err.message||'加载素材统计表失败');
 }finally{
  productionLoading=false;
 }
}
function selectedScriptKey(){
 const sel=productionSelectedClient;
 if(!sel)return '';
 if(sel==='__hot__')return 'hotOnly=1';
 if(sel.startsWith('project:'))return 'projectName='+encodeURIComponent(sel.slice(8));
 return 'clientId='+encodeURIComponent(sel.startsWith('client:')?sel.slice(7):sel);
}
async function loadScriptsSummary(force=false){
 if(productionScriptsLoading)return;
 if(!force&&productionScriptsState&&Date.now()-productionScriptsLastFetch<10000)return;
 productionScriptsLoading=true;
 try{
  const data=await productionApi('/scripts?summaryOnly=1');
  productionScriptsState=data;
  productionScriptsLastFetch=Date.now();
  if(page==='scripts'&&(force||!$('.drawer')||$('.modal-bg')?.classList?.contains('is-closing')))render();
 }catch(err){
  if(page==='scripts')toast(err.message||'加载文案库失败');
 }finally{
  productionScriptsLoading=false;
 }
}
async function loadScriptsForSelection(force=false){
 const key=selectedScriptKey();
 if(!key||productionScriptsDetailLoading)return;
 if(!force&&productionScriptsDetail&&productionScriptsKey===key)return;
 productionScriptsDetailLoading=true;
 try{
  const data=await productionApi('/scripts?'+key);
  productionScriptsDetail=data;
  productionScriptsKey=key;
  if(page==='scripts'&&(force||!$('.drawer')||$('.modal-bg')?.classList?.contains('is-closing')))render();
 }catch(err){
  toast(err.message||'加载客户文案失败');
 }finally{
  productionScriptsDetailLoading=false;
 }
}
async function loadScripts(force=false){
 await loadScriptsSummary(force);
 if(page==='scripts')await loadScriptsForSelection(force);
}
function productionTaskTypes(){
 return productionState?.rules?.editorTaskTypes||productionScriptsState?.rules?.editorTaskTypes||[
  {name:'口播（人设）情景剧',weight:1.5,countsDelivery:true},
  {name:'真人口播',weight:1.4,countsDelivery:true},
  {name:'上下页/贴片/价目表设计',weight:1.4,countsDelivery:false},
  {name:'小红书图文',weight:1.4,countsDelivery:true},
  {name:'AI数字人裂变',weight:1.3,countsDelivery:true},
  {name:'口播混剪',weight:1.2,countsDelivery:true},
  {name:'AI口播/数字人口播',weight:1.2,countsDelivery:true},
  {name:'文案混剪',weight:1.2,countsDelivery:true},
  {name:'普通混剪',weight:1.0,countsDelivery:true},
  {name:'大字报/空镜混剪',weight:1.0,countsDelivery:true},
  {name:'小贴片设计',weight:0.7,countsDelivery:false},
  {name:'切片/加字幕/加水印',weight:0.15,countsDelivery:false},
 ];
}
function productionEditorChoices(){
 const editors=db.people.filter(p=>hasRole(p,'剪辑'));
 return editors.length?editors:db.people;
}
function isProductionAdmin(){
 const role=authAccount()?.role;
 return Boolean(productionState?.canConfirm||productionScriptsState?.canConfirm)||!window.ZL_CLOUD||role==='editor';
}
function canEditProductionRow(row){
 if(productionState?.locked)return false;
 if(isProductionAdmin())return true;
 const myId=authPersonId()||currentActor();
 return Boolean(myId&&(row.editorId===myId||!row.editorId)&&row.status!=='已确认');
}
function parseBatchScriptsText(raw=''){
 const text=String(raw||'').replace(/\r\n/g,'\n').trim();
 if(!text)return [];
 const lines=text.split('\n');
 if(lines.some(l=>l.includes('\t'))){
  const rows=lines.map(l=>l.split('\t').map(c=>c.trim())).filter(cols=>cols.some(Boolean));
  if(!rows.length)return [];
  const head=rows[0].join(' ');
  const dataRows=/序号|标题|口播|文案|版式|场景|字幕/.test(head)?rows.slice(1):rows;
  return dataRows.map((cols,idx)=>{
   if(cols.length>=6){
    const off=/^\d+$/.test(cols[0])?0:(/^\d+$/.test(cols[1])?1:0);
    return {seqNo:Number(cols[off])||idx+1,tags:[cols[off+1],cols[off+2]].filter(Boolean).join(' · '),title:cols[off+3]||'',subtitleText:cols[off+4]||'',scriptBody:cols[off+5]||'',actionNotes:cols[off+6]||'',hotUrl:cols[off+8]||''};
   }
   return {seqNo:idx+1,title:cols[0]||'',scriptBody:cols[1]||cols[0]||'',subtitleText:cols[2]||'',actionNotes:cols[3]||''};
  }).filter(it=>it.title||it.scriptBody);
 }
 const blocks=text.split(/\n{2,}|(?=^\s*(?:第?\d+[、.．\):：\s]|#\d+\s*))/m).map(b=>b.trim()).filter(Boolean);
 return blocks.map((block,idx)=>{
  const ls=block.split('\n').map(s=>s.trim()).filter(Boolean);
  const first=(ls[0]||'').replace(/^(?:第?\d+[、.．\):：\s]|#\d+\s*)/,'').trim();
  const body=ls.length>1?ls.slice(1).join('\n'):first;
  return {seqNo:idx+1,title:first.slice(0,80),scriptBody:body};
 }).filter(it=>it.title||it.scriptBody);
}
function scriptFoldersList(){
 if(productionScriptsState?.folders?.length)return productionScriptsState.folders;
 return active().map(c=>({key:c.id,clientId:c.id,name:c.name,kind:'active',industry:c.industry||'',totalCount:0,canRename:true,canDelete:true}));
}
function folderKeyToTarget(key){
 if(!key)return {clientId:'',projectName:''};
 if(key.startsWith('project:'))return {clientId:'',projectName:key.slice(8)};
 const f=scriptFoldersList().find(x=>x.key===key);
 const cid=f?.clientId||key;
 const cli=client(cid)||(productionScriptsState?.clients||[]).find(x=>x.id===cid);
 return {clientId:cid,projectName:f?.name||cli?.name||''};
}
function isScriptsReadOnly(){return authAccount()?.role==='viewer'}
function guardDiscardInlineScript(proceed){
 if(!(scriptInlineEditing&&scriptInlineDirty))return proceed();
 window._pendingScriptDiscard=proceed;
 modal('文案有未保存修改',`<p class="notice">当前文案有未保存的编辑内容，确定放弃修改并继续吗？</p>
  <div class="actions" style="justify-content:flex-end;margin-top:16px">
   <button type="button" class="btn" data-action="close">继续编辑</button>
   <button type="button" class="btn danger" data-action="script-discard-proceed">放弃修改并继续</button>
  </div>`);
}
function toggleScriptClippedById(sid,rowEl=null){
 if(isScriptsReadOnly())return;
 const sc=(productionScriptsDetail?.scripts||[]).find(x=>x.id===sid);
 if(!sc)return;
 const next=!sc.isEdited;
 sc.isEdited=next;
 const sRow=rowEl||document.querySelector(`tr[data-script-row="${CSS.escape(sid)}"]`);
 if(sRow){
  sRow.classList.toggle('is-clipped',next);
  const badge=sRow.querySelector('[data-script-clip-badge]');
  if(badge)badge.hidden=!next;
  const clipBtn=sRow.querySelector('[data-script-clip-btn]');
  if(clipBtn){clipBtn.classList.toggle('is-clipped-btn',next);clipBtn.setAttribute('aria-pressed',String(next));clipBtn.textContent=next?'已剪 ✓':'标已剪'}
 }
 const cntEl=$('#script-clipped-count');
 if(cntEl)cntEl.textContent=String((productionScriptsDetail?.scripts||[]).filter(x=>x.isEdited).length);
 void productionApi('/scripts',{action:'update_meta',id:sc.id,isEdited:next}).catch(err=>{
  sc.isEdited=!next;
  if(sRow){
   sRow.classList.toggle('is-clipped',!next);
   const badge=sRow.querySelector('[data-script-clip-badge]');
   if(badge)badge.hidden=next;
   const clipBtn=sRow.querySelector('[data-script-clip-btn]');
   if(clipBtn){clipBtn.classList.toggle('is-clipped-btn',!next);clipBtn.setAttribute('aria-pressed',String(!next));clipBtn.textContent=!next?'已剪 ✓':'标已剪'}
  }
  if(cntEl)cntEl.textContent=String((productionScriptsDetail?.scripts||[]).filter(x=>x.isEdited).length);
  toast(err.message||'标记保存失败');
 });
}
const pendingScriptDeletes=new Map();
function scheduleScriptDeleteWithUndo(sid){
 const sc=(productionScriptsDetail?.scripts||[]).find(x=>x.id===sid);
 if(!sc||pendingScriptDeletes.has(sid))return;
 const row=document.querySelector(`tr[data-script-row="${CSS.escape(sid)}"]`);
 if(row)row.hidden=true;
 selectedScriptIds.delete(sid);
 const timer=setTimeout(()=>{
  pendingScriptDeletes.delete(sid);
  void productionApi('/scripts',{action:'delete',id:sid}).then(()=>loadScripts(true)).catch(err=>{
   if(row)row.hidden=false;
   toast(err.message||'删除文案失败');
  });
 },5500);
 pendingScriptDeletes.set(sid,{timer,row});
 toast(`已删除文案「${(sc.title||sc.scriptBody||'').slice(0,18)}」`,{
  duration:5500,
  undoLabel:'撤销',
  onUndo:()=>{
   const job=pendingScriptDeletes.get(sid);
   if(!job)return;
   clearTimeout(job.timer);
   pendingScriptDeletes.delete(sid);
   if(job.row)job.row.hidden=false;
   toast('已撤销删除');
  }
 });
}
function resetScriptReaderState(){
 scriptTagFilter='';selectedScriptActiveId='';scriptInlineEditing=false;scriptInlineDirty=false;
}
async function openScriptDetailDrawer(scriptId){
 let s=(productionScriptsDetail?.scripts||[]).find(x=>x.id===scriptId);
 if(!s){
  try{
   const res=await productionApi('/scripts?id='+encodeURIComponent(scriptId));
   s=(res.scripts||[])[0];
  }catch{}
 }
 if(!s)return toast('找不到该条文案');
 const curFolderKey=s.clientId?s.clientId:('project:'+s.projectName);
 page='scripts';scriptsSubTab='scripts';
 if(curFolderKey)productionSelectedClient=curFolderKey;
 selectedScriptActiveId=s.id;
 close({force:true});
 render();
 requestAnimationFrame(()=>{
  const row=document.querySelector(`tr[data-script-row="${CSS.escape(s.id)}"]`);
  row?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'center'});
  row?.querySelector('[data-script-cell="scriptBody"]')?.focus();
 });
}
function openBulkScriptsModal(folderKey){
 const tgt=folderKeyToTarget(folderKey);
 if(!tgt.clientId&&!tgt.projectName)return toast('请先选择客户文件夹');
 const fields=field('文案月份（可清空为未标月份）','batchLabel',today().slice(0,7),'month')+
  field('标签（选填）','tags','C端 · 竖屏','text','maxlength="120"')+
  textField('批量粘贴文案（支持 Excel 制表符整表粘贴，或空行 / 1. 编号分段）*','bulkText','','required rows="7" placeholder="1. 第一条标题\n第一条口播正文\n\n2. 第二条标题\n第二条口播正文"');
 modal(`批量粘贴文案 · ${tgt.projectName}`,form(fields,`script-bulk:${esc(folderKey)}`,'批量导入文案'),true);
}
function openNewScriptModal(folderKey){
 const tgt=folderKeyToTarget(folderKey);
 if(!tgt.clientId&&!tgt.projectName)return toast('请先选择客户文件夹');
 const fields=field('文案标题 *','title','','text','required maxlength="200"')+
  field('文案月份（可留空）','batchLabel',today().slice(0,7),'month')+
  field('标签（C/B端·版式·方言）','tags','','text','maxlength="120" placeholder="竖版 · 方言 · 口播"')+
  textField('口播文案正文 *','scriptBody','','required maxlength="8000" rows="6"')+
  `<details class="script-optional-details"><summary>展开选填项（重点字幕、画面 / 动作备注）</summary>${
   textField('重点字幕（选填）','subtitleText','','maxlength="1000" rows="2"')+
   textField('画面 / 动作备注（选填）','actionNotes','','maxlength="1000" rows="2"')
  }</details>`;
 modal(`新建文案 · ${tgt.projectName}`,form(fields,`script-new:${esc(folderKey)}`,'保存文案'),true);
}
function openScriptBatchMonthModal(){
 if(!selectedScriptIds.size)return toast('请先勾选要修改月份的文案');
 const fields=field('目标月份','batchLabel',today().slice(0,7),'month')+
  `<label class="script-check-all" style="margin-top:4px"><input type="checkbox" name="clearMonth" value="1"><span>清空为「未标月份」</span></label>`;
 modal(`批量修改 ${selectedScriptIds.size} 篇文案的月份`,form(fields,'script-batch-month','确认修改月份'));
}
function openScriptFolderNewModal(){
 const hidden=productionScriptsState?.hiddenClients||[];
 const restoreOpts=hidden.length?selectField('或恢复已移除的 CRM 客户（选填）','restoreClientId',options([{value:'',label:'— 不选，下面新建自定义名称 —'},...hidden.map(h=>({value:h.clientId,label:`${h.name}${h.industry?' · '+h.industry:''}`}))],'')):'';
 const fields=field('新客户 / 项目文件夹名称','name','','text','maxlength="120" placeholder="如：新意向样片 / 某餐饮客户"')+restoreOpts;
 modal('新建客户 / 项目栏',`<p class="notice">仅在文案库左侧新建或恢复目录，不影响 CRM 正式客户档案。</p>`+form(fields,'script-folder-new','确定创建'));
}
function openScriptFolderRenameModal(folderKey){
 const f=scriptFoldersList().find(x=>x.key===folderKey);
 if(!f)return toast('找不到该客户栏');
 const fields=field('新名称 *','newName',f.name,'text','required maxlength="120"');
 modal(`重命名 · ${f.name}`,`<p class="notice">仅修改文案库侧栏显示名称，不影响 CRM 客户档案。</p>`+form(fields,`script-folder-rename:${esc(folderKey)}`,'保存名称'));
}
function confirmScriptFolderDelete(folderKey){
 const f=scriptFoldersList().find(x=>x.key===folderKey);
 if(!f)return toast('找不到该客户栏');
 modal('确认移除客户栏',`<p class="notice">确定从文案库移除「<strong>${esc(f.name)}</strong>」并清空其名下 <strong>${f.totalCount||0} 篇</strong>文案吗？<br>此操作<strong>绝不会删除或修改 CRM 客户档案</strong>，也不会影响素材统计表已核算的工分。</p>`+form('',`script-folder-delete:${esc(folderKey)}`,'确认删除文件夹'));
}
function confirmScriptBatchDelete(){
 if(!selectedScriptIds.size)return toast('请先勾选要删除的文案');
 modal('批量删除文案',`<p class="notice">确定删除已勾选的 <strong>${selectedScriptIds.size} 篇</strong>文案吗？删除后仅解除关联，不影响素材统计表已算工分。</p>`+form('',`script-batch-delete`,'确认批量删除'));
}
function openScriptBatchMoveModal(){
 if(!selectedScriptIds.size)return toast('请先勾选要转移的文案');
 const folders=scriptFoldersList();
 const fields=selectField('转移到目标文件夹 *','targetFolder',options(folders.map(f=>({value:f.key,label:f.name})),productionSelectedClient));
 modal(`批量转移 ${selectedScriptIds.size} 篇文案`,form(fields,'script-batch-move','确认转移'));
}

function scriptsSidebarItemsHtml(){
 const folders=scriptFoldersList();
 const sq=productionSidebarQuery.trim().toLowerCase();
 const ro=isScriptsReadOnly();
 const list=folders.filter(f=>!sq||f.name.toLowerCase().includes(sq)||(f.industry||'').toLowerCase().includes(sq));
 return list.map(f=>{
  const isSel=productionSelectedClient===f.key;
  const tag=f.kind==='active'?(f.industry||'在服务客户'):f.kind==='custom'?'自定义文件夹':f.kind==='crm'?'CRM 客户':'历史导入';
  const ops=ro?'':`<div class="script-folder-ops">
    <button type="button" class="mini-icon-btn" title="重命名" aria-label="重命名 ${esc(f.name)}" data-action="script-folder-rename:${esc(f.key)}">✎</button>
    <button type="button" class="mini-icon-btn is-danger" title="移除文件夹" aria-label="移除 ${esc(f.name)}" data-action="script-folder-delete:${esc(f.key)}">×</button>
   </div>`;
  return `<div class="script-sidebar-row${isSel?' on':''}">
   <button type="button" class="script-sidebar-pick" data-action="prod-pick-client:${esc(f.key)}">
    <div><strong>${esc(f.name)}</strong><small>${esc(tag)}</small></div>
    <span class="pill ${f.totalCount>0?'blue':'gray'}">${f.totalCount} 篇</span>
   </button>
   ${ops}
  </div>`;
 }).join('')||'<div class="sub">无匹配客户栏，可点上方「+ 新建」</div>';
}
function splitScriptTags(raw){
 const parts=String(raw||'').split(/[·•,，/|、\s]+/).map(x=>x.trim()).filter(Boolean);
 return [...new Set(parts)];
}
function normalizeScriptMonthKey(raw){
 const s=String(raw||'').trim();
 if(!s||s==='历史导入'||s==='未分批'||s==='未标月份')return '';
 let m=s.match(/(20\d{2})\s*[-./年]\s*(1[0-2]|0?[1-9])/);
 if(m)return `${m[1]}-${String(Number(m[2])).padStart(2,'0')}`;
 m=s.match(/^(1[0-2]|0?[1-9])\s*月$/);
 if(m)return `${today().slice(0,4)}-${String(Number(m[1])).padStart(2,'0')}`;
 return s;
}
function scriptMonthDisplay(key,{short=false,multiYear=false}={}){
 if(!key)return short?'未标月':'未标月份';
 const m=key.match(/^(20\d{2})-(\d{2})$/);
 if(m){
  const y=m[1],mon=Number(m[2]);
  return short?(multiYear?`${y.slice(2)}年${mon}月`:`${mon}月`):`${y}年${mon}月`;
 }
 return key;
}
function compareScriptMonthKeys(a,b){
 if(a===b)return 0;
 if(!a)return 1;
 if(!b)return -1;
 const isYmA=/^\d{4}-\d{2}$/.test(a),isYmB=/^\d{4}-\d{2}$/.test(b);
 if(isYmA&&isYmB)return b.localeCompare(a);
 if(isYmA)return -1;
 if(isYmB)return 1;
 return a.localeCompare(b,'zh-CN');
}
function scriptMonthBuckets(scripts){
 const map=new Map(),years=new Set();
 for(const s of scripts||[]){
  const k=normalizeScriptMonthKey(s.batchLabel);
  if(/^\d{4}-\d{2}$/.test(k))years.add(k.slice(0,4));
  map.set(k,(map.get(k)||0)+1);
 }
 const multiYear=years.size>1;
 const buckets=[...map.entries()].sort((a,b)=>compareScriptMonthKeys(a[0],b[0])).map(([key,count])=>({
  key,
  filterVal:key||'__none__',
  label:scriptMonthDisplay(key,{short:true,multiYear}),
  fullLabel:scriptMonthDisplay(key,{short:false,multiYear}),
  count,
 }));
 return {buckets,multiYear};
}
function orderedClientScripts(scripts){
 return [...(scripts||[])].sort((a,b)=>{
  const ka=normalizeScriptMonthKey(a.batchLabel),kb=normalizeScriptMonthKey(b.batchLabel);
  const cmp=compareScriptMonthKeys(ka,kb);
  if(cmp!==0)return cmp;
  const sa=Number(a.seqNo)||0,sb=Number(b.seqNo)||0;
  if(sa!==sb)return sa-sb;
  return String(a.createdAt||'').localeCompare(String(b.createdAt||''));
 });
}
function matchesScriptMonthFilter(s){
 if(!scriptBatchFilter)return true;
 const k=normalizeScriptMonthKey(s.batchLabel);
 return scriptBatchFilter==='__none__'?k==='':k===scriptBatchFilter;
}
function topScriptTagCounts(scripts){
 const map=new Map();
 for(const s of scripts||[]){
  if(!matchesScriptMonthFilter(s))continue;
  for(const t of splitScriptTags(s.tags))map.set(t,(map.get(t)||0)+1);
 }
 return [...map.entries()].sort((a,b)=>b[1]-a[1]).slice(0,7).map(([tag,count])=>({tag,count}));
}
function filteredScriptsList(){
 const wantKey=selectedScriptKey();
 const allScripts=productionScriptsKey===wantKey?(productionScriptsDetail?.scripts||[]):[];
 const ordered=orderedClientScripts(allScripts);
 const bq=productionScriptSearch.trim().toLowerCase();
 return ordered.filter(s=>{
  if(!matchesScriptMonthFilter(s))return false;
  if(scriptTagFilter&&!splitScriptTags(s.tags).includes(scriptTagFilter))return false;
  if(bq&&![s.title,s.scriptBody,s.tags,s.batchLabel,scriptMonthDisplay(normalizeScriptMonthKey(s.batchLabel)),s.actionNotes,s.subtitleText,s.clientName].join(' ').toLowerCase().includes(bq))return false;
  return true;
 });
}
function resolveActiveScript(list){
 if(!list?.length){
  if(selectedScriptActiveId){selectedScriptActiveId='';scriptInlineEditing=false;scriptInlineDirty=false;}
  return null;
 }
 const found=list.find(x=>x.id===selectedScriptActiveId);
 if(found)return found;
 selectedScriptActiveId=list[0].id;
 scriptInlineEditing=false;
 scriptInlineDirty=false;
 return list[0];
}
function parseScriptHookAndRest(s){
 const norm=str=>String(str||'').replace(/^第?\d+[、.．\):：\s]+/,'').replace(/[\s\p{P}\p{S}]+/gu,'').toLowerCase();
 const title=String(s?.title||'').trim();
 const body=String(s?.scriptBody||'').trim();
 const nt=norm(title),nb=norm(body);
 const isDup=!title||(nt.length>=4&&nb.startsWith(nt.slice(0,Math.min(nt.length,20))));
 if(isDup){
  if(!body)return {isDup:true,hook:title||'未命名文案',rest:''};
  const head=body.slice(0,95);
  const nl=head.indexOf('\n');
  let cut=-1;
  if(nl>6)cut=nl;
  else{
   const m=head.match(/[。！？!?；;]/);
   if(m&&m.index>=6)cut=m.index+1;
  }
  if(cut>0&&cut<body.length){
   return {isDup:true,hook:body.slice(0,cut).trim(),rest:body.slice(cut).trim()};
  }
  return {isDup:true,hook:body,rest:''};
 }
 return {isDup:false,hook:title,rest:body};
}
function buildScriptCopyText(s){
 if(!s)return '';
 const parsed=parseScriptHookAndRest(s);
 if(parsed.isDup)return String(s.scriptBody||s.title||'').trim();
 return [s.title,s.scriptBody].filter(Boolean).join('\n\n').trim();
}
function deriveScriptTitleFromBody(body){
 const cleaned=String(body||'')
  .replace(/^[\s"“【\[]+/,'')
  .replace(/^(?:第?\d+[、.．\):：\s]|(?:\d+)(?=[\u4e00-\u9fa5]))/,'')
  .trim();
 const firstLine=cleaned.split(/\r?\n/)[0].trim();
 const sentence=firstLine.split(/[。！？!?]/)[0].trim()||firstLine;
 return sentence.slice(0,60)||cleaned.slice(0,60)||'未命名文案';
}
function autoSizeScriptTextarea(ta){
 if(!ta)return;
 ta.style.height='auto';
 ta.style.height=Math.max(42,ta.scrollHeight)+'px';
}
function autoSizeAllScriptTextareas(){
 for(const ta of document.querySelectorAll('textarea.script-xl-body,textarea.script-xl-note'))autoSizeScriptTextarea(ta);
}
function updateScriptSaveStatusEl(){
 const el=$('#script-save-status');
 if(!el)return;
 el.className='excel-save-status'+(scriptSaveStatus==='error'?' is-err':scriptSaveStatus==='saving'?' is-saving':'');
 el.textContent=scriptSaveStatus==='saving'?'正在自动保存…':scriptSaveStatus==='error'?'保存失败':'✓ 表格实时同步';
}
async function saveScriptInlineRow(tr,changedCell){
 if(!tr||isScriptsReadOnly())return;
 const rowId=tr.dataset.scriptRow||'';
 const isNew=rowId==='new';
 const monthInput=tr.querySelector('[data-script-cell="batchLabel"]');
 const tagsInput=tr.querySelector('[data-script-cell="tags"]');
 const bodyInput=tr.querySelector('[data-script-cell="scriptBody"]');
 const noteInput=tr.querySelector('[data-script-cell="actionNotes"]');
 const batchLabel=(monthInput?.value||'').trim();
 const tags=(tagsInput?.value||'').trim();
 const scriptBody=(bodyInput?.value||'').trim();
 const actionNotes=(noteInput?.value||'').trim();

 if(isNew){
  if(!scriptBody)return;
  const tgt=folderKeyToTarget(productionSelectedClient);
  if(!tgt.clientId&&!tgt.projectName)return toast('请先在左侧选择客户文件夹');
  scriptSaveStatus='saving';updateScriptSaveStatusEl();
  try{
   const title=deriveScriptTitleFromBody(scriptBody);
   await productionApi('/scripts',{
    action:'save',
    clientId:tgt.clientId,
    projectName:tgt.projectName,
    title,
    batchLabel,
    tags,
    scriptBody,
    actionNotes,
   });
   scriptSaveStatus='idle';updateScriptSaveStatusEl();
   toast('已新增文案');
   await loadScripts(true);
  }catch(err){
   scriptSaveStatus='error';updateScriptSaveStatusEl();
   toast(err.message||'新增文案失败');
  }
  return;
 }

 const sc=(productionScriptsDetail?.scripts||[]).find(x=>x.id===rowId);
 if(!sc)return;
 if(!scriptBody){
  if(bodyInput)bodyInput.value=sc.scriptBody||sc.title||'';
  autoSizeScriptTextarea(bodyInput);
  tr.classList.remove('is-dirty');
  return toast('口播文案正文不能为空');
 }
 const prevMonthKey=normalizeScriptMonthKey(sc.batchLabel);
 const prevMonthVal=/^\d{4}-\d{2}$/.test(prevMonthKey)?prevMonthKey:(sc.batchLabel||'');
 const prevTags=(sc.tags||'').trim();
 const prevBody=(sc.scriptBody||sc.title||'').trim();
 const prevNotes=(sc.actionNotes||'').trim();
 if(batchLabel===prevMonthVal&&tags===prevTags&&scriptBody===prevBody&&actionNotes===prevNotes){
  tr.classList.remove('is-dirty');
  return;
 }
 const parsed=parseScriptHookAndRest(sc);
 const nextTitle=(!sc.title||parsed.isDup)?deriveScriptTitleFromBody(scriptBody):sc.title;
 scriptSaveStatus='saving';updateScriptSaveStatusEl();
 try{
  await productionApi('/scripts',{
   action:'save',
   id:sc.id,
   clientId:sc.clientId,
   projectName:sc.projectName,
   title:nextTitle,
   batchLabel,
   tags,
   subtitleText:sc.subtitleText||'',
   scriptBody,
   actionNotes,
  });
  sc.batchLabel=batchLabel;
  sc.tags=tags;
  sc.scriptBody=scriptBody;
  sc.actionNotes=actionNotes;
  sc.title=nextTitle;
  tr.classList.remove('is-dirty');
  const charsEl=tr.querySelector('[data-script-chars]');
  if(charsEl)charsEl.textContent=scriptBody.replace(/\s+/g,'').length+'字';
  scriptSaveStatus='idle';updateScriptSaveStatusEl();
  if(changedCell===monthInput||changedCell===tagsInput){
   render();
  }
 }catch(err){
  scriptSaveStatus='error';updateScriptSaveStatusEl();
  toast(err.message||'自动保存失败');
 }
}
const SCRIPT_TAG_PRESETS=['竖版 · 方言 · 口播','横版 · 普通话 · 口播','竖版 · 普通话 · 口播','竖版 · 普通话 · 混剪','横版 · 混剪','C端 · 竖屏','B端 · 横屏','口播','混剪'];
let scriptGlobalQuery='',scriptGlobalData=null,scriptGlobalLoading=false,scriptGlobalPage=0,scriptGlobalTimer=null,scriptGlobalReqSeq=0;
async function runGlobalScriptSearch(pageIdx=0){
 const q=scriptGlobalQuery.trim();
 if(!q){scriptGlobalData=null;scriptGlobalLoading=false;scriptGlobalPage=0;const pane=$('#script-right-pane');if(pane)render();return}
 scriptGlobalPage=Math.max(0,pageIdx);
 scriptGlobalLoading=true;
 const seq=++scriptGlobalReqSeq;
 const pane=$('#script-right-pane');
 if(pane)pane.innerHTML=scriptsGlobalResultsHtml();
 try{
  const data=await productionApi('/scripts?q='+encodeURIComponent(q)+'&limit=30&offset='+(scriptGlobalPage*30));
  if(seq!==scriptGlobalReqSeq)return;
  scriptGlobalData=data;
 }catch(err){
  if(seq!==scriptGlobalReqSeq)return;
  toast(err.message||'全库检索文案失败');
 }finally{
  if(seq===scriptGlobalReqSeq){
   scriptGlobalLoading=false;
   const box=$('#script-right-pane');
   if(box)box.innerHTML=scriptsGlobalResultsHtml();
  }
 }
}
function scriptsGlobalResultsHtml(){
 const q=scriptGlobalQuery.trim();
 const list=scriptGlobalData?.scripts||[];
 const total=Number(scriptGlobalData?.totalMatched??list.length);
 const head=`<div class="panel-head script-xl-head">
  <div>
   <h2>全库文案检索「${esc(q)}」</h2>
   <small>${scriptGlobalLoading?'正在检索全库文案…':`跨全部客户共匹配 <strong>${total}</strong> 篇（第 ${scriptGlobalPage+1} 页）`}</small>
  </div>
  <div class="actions"><button type="button" class="btn small" data-action="script-global-clear">返回客户文件夹</button></div>
 </div>`;
 if(scriptGlobalLoading&&!list.length){
  return head+'<div class="empty">正在检索全库文案…</div>';
 }
 if(!list.length){
  return head+'<div class="empty">全库暂无匹配该关键词的文案，可尝试更短的关键词或换词重试。</div>';
 }
 const rows=list.map(s=>{
  const folderKey=s.clientId?s.clientId:('project:'+s.projectName);
  const bodyVal=s.scriptBody||s.title||'';
  const tags=splitScriptTags(s.tags);
  const mKey=normalizeScriptMonthKey(s.batchLabel);
  return `<div class="script-global-hit">
   <div class="script-global-hit-head">
    <div class="script-global-hit-meta">
     <button type="button" class="pill blue script-jump-pill" data-action="script-jump-folder:${esc(folderKey)}">${esc(s.clientName||s.projectName||'未归属')} →</button>
     ${mKey?`<span class="script-month-badge">${esc(mKey)}</span>`:''}
     ${tags.map(t=>`<span class="script-tag-mini">${esc(t)}</span>`).join('')}
     ${s.isEdited?'<span class="script-clipped-tag">✓ 已剪</span>':''}
    </div>
    <div class="actions">
     <button type="button" class="btn small" data-action="script-global-copy:${esc(s.id)}">复制</button>
     <button type="button" class="btn small" data-action="script-jump-folder:${esc(folderKey)}">进文件夹</button>
    </div>
   </div>
   <div class="script-global-hit-body">${esc(bodyVal.slice(0,260))}${bodyVal.length>260?'…':''}</div>
   ${s.actionNotes?`<div class="sub">备注：${esc(s.actionNotes.slice(0,120))}</div>`:''}
  </div>`;
 }).join('');
 return head+`<div class="script-global-list">${rows}</div><div id="scripts-global-pager">${listPagerHtml(scriptGlobalPage,total,'script-global-page','篇')}</div>`;
}
function scriptMonthSeqMap(){
 const map=new Map();
 let prevKey=undefined,seq=0;
 for(const s of orderedClientScripts()){
  const mk=normalizeScriptMonthKey(s.batchLabel);
  if(mk!==prevKey){prevKey=mk;seq=0}
  seq+=1;
  map.set(s.id,seq);
 }
 return map;
}
function scriptsExcelRowsHtml(){
 const wantKey=selectedScriptKey();
 if(!productionSelectedClient){
  return '<tr><td colspan="7" class="empty">请先在左侧选择或新建一个客户文件夹。</td></tr>';
 }
 if(productionScriptsDetailLoading&&productionScriptsKey!==wantKey){
  return '<tr><td colspan="7" class="empty">正在加载文案…</td></tr>';
 }
 const ro=isScriptsReadOnly();
 const allFiltered=filteredScriptsList();
 const pages=Math.max(1,Math.ceil(allFiltered.length/LIST_PAGE_SIZE));
 scriptsListPage=Math.min(scriptsListPage,pages-1);
 const startIdx=scriptsListPage*LIST_PAGE_SIZE;
 const list=allFiltered.slice(startIdx,startIdx+LIST_PAGE_SIZE);
 const defaultNewMonth=/^\d{4}-\d{2}$/.test(scriptBatchFilter)?scriptBatchFilter:today().slice(0,7);
 const newRowHtml=ro?'':`<tr class="script-xl-row is-new" data-script-row="new">
  <td class="chk-col"></td>
  <td class="script-xl-seq"><span class="pill blue">+ 新</span></td>
  <td><input type="month" class="hv-cell-input script-xl-month" data-script-cell="batchLabel" value="${esc(defaultNewMonth)}" aria-label="新增文案月份"></td>
  <td><input type="text" class="hv-cell-input script-xl-tags" data-script-cell="tags" list="script-tag-presets" placeholder="竖版 · 方言" value="${esc(scriptTagFilter||'')}" aria-label="新增文案标签"></td>
  <td><textarea class="hv-cell-input script-xl-body" data-script-cell="scriptBody" rows="2" placeholder="直接在此输入或粘贴新口播文案正文，写完移开光标自动入库…" aria-label="新增口播文案正文"></textarea></td>
  <td><textarea class="hv-cell-input script-xl-note" data-script-cell="actionNotes" rows="2" maxlength="1000" placeholder="自由填写备注…" aria-label="新增文案备注"></textarea></td>
  <td class="script-xl-ops-cell"><span class="sub">失焦即存</span></td>
 </tr>`;

 if(!list.length){
  const hasFilter=Boolean(productionScriptSearch.trim()||scriptTagFilter||scriptBatchFilter);
  const emptyRow=hasFilter
   ?'<tr><td colspan="7" class="empty">当前筛选条件下暂无匹配文案。<div style="margin-top:8px"><button type="button" class="btn small" data-action="script-reset-filters">清空筛选</button></div></td></tr>'
   :'<tr><td colspan="7" class="empty">当前文件夹暂无文案，直接在上方蓝色空白行打字或点「+ 批量粘贴」即可添加。</td></tr>';
  return newRowHtml+emptyRow;
 }

 const {buckets,multiYear}=scriptMonthBuckets(list);
 const showMonthHeaders=!scriptBatchFilter&&(buckets.length>1||(buckets.length===1&&Boolean(buckets[0].key)));
 const countByKey=new Map(buckets.map(b=>[b.key,b.count]));
 const seqMap=scriptMonthSeqMap();
 let lastMonthKey=undefined,monthSeq=0;

 const dataRows=list.map(s=>{
  const mKey=normalizeScriptMonthKey(s.batchLabel);
  let dividerHtml='';
  if(mKey!==lastMonthKey){
   lastMonthKey=mKey;
   monthSeq=0;
   if(showMonthHeaders){
    dividerHtml=`<tr class="script-xl-group-row"><td colspan="7"><div class="script-xl-group-inner"><span>📅 ${esc(scriptMonthDisplay(mKey,{short:false,multiYear}))}</span><span>${countByKey.get(mKey)||0} 篇</span></div></td></tr>`;
   }
  }
  monthSeq+=1;
  const seqLabel=String(seqMap.get(s.id)||monthSeq);
  const checked=selectedScriptIds.has(s.id)?'checked':'';
  const bodyVal=s.scriptBody||s.title||'';
  const chars=String(bodyVal).replace(/\s+/g,'').length;
  const monthInputVal=/^\d{4}-\d{2}$/.test(mKey)?mKey:'';
  const tags=splitScriptTags(s.tags);
  const clipped=Boolean(s.isEdited);
  const chkCell=ro?'<td class="chk-col"></td>':`<td class="chk-col"><input type="checkbox" data-script-check="${esc(s.id)}" aria-label="选择第 ${seqLabel} 条" ${checked}></td>`;
  const monthCell=ro
   ?`<td><span class="script-month-badge${mKey?'':' is-muted'}">${esc(scriptMonthDisplay(mKey,{short:true,multiYear}))}</span></td>`
   :`<td><input type="month" class="hv-cell-input script-xl-month" data-script-cell="batchLabel" value="${esc(monthInputVal)}" aria-label="第 ${seqLabel} 条月份"></td>`;
  const tagsCell=ro
   ?`<td><div class="hv-tags">${tags.map(t=>`<span class="script-tag-mini">${esc(t)}</span>`).join('')||'<span class="sub">—</span>'}</div></td>`
   :`<td><input type="text" class="hv-cell-input script-xl-tags" data-script-cell="tags" list="script-tag-presets" placeholder="添加标签" value="${esc(s.tags||'')}" aria-label="第 ${seqLabel} 条标签"></td>`;
  const bodyCell=ro
   ?`<td><div class="script-xl-readonly-body">${esc(bodyVal)}</div></td>`
   :`<td><textarea class="hv-cell-input script-xl-body" data-script-cell="scriptBody" rows="2" aria-label="第 ${seqLabel} 条口播文案正文">${esc(bodyVal)}</textarea></td>`;
  const noteCell=ro
   ?`<td><div class="script-xl-readonly-body">${esc(s.actionNotes||'')}</div></td>`
   :`<td><textarea class="hv-cell-input script-xl-note" data-script-cell="actionNotes" rows="2" maxlength="1000" placeholder="自由填写备注…" aria-label="第 ${seqLabel} 条备注">${esc(s.actionNotes||'')}</textarea></td>`;
  const opsCell=`<td class="script-xl-ops-cell"><div class="script-xl-ops">${ro?'':`<button type="button" class="btn small${clipped?' is-clipped-btn':''}" data-script-clip-btn data-action="script-toggle-clip:${esc(s.id)}" aria-pressed="${clipped}">${clipped?'已剪 ✓':'标已剪'}</button>`}<button type="button" class="btn small" data-action="script-copy:${esc(s.id)}">复制</button>${ro?'':`<button type="button" class="btn small danger" data-action="script-delete-inline:${esc(s.id)}" aria-label="删除第 ${seqLabel} 条">删</button>`}</div></td>`;
  return `${dividerHtml}<tr class="script-xl-row${clipped?' is-clipped':''}" data-script-row="${esc(s.id)}">${chkCell}<td class="script-xl-seq"><b>${seqLabel}</b><small data-script-chars>${chars}字</small><span class="script-clipped-tag" data-script-clip-badge${clipped?'':' hidden'}>✓ 已剪</span></td>${monthCell}${tagsCell}${bodyCell}${noteCell}${opsCell}</tr>`;
 }).join('');

 return newRowHtml+dataRows;
}

const HOT_VIDEO_PERF_PRESETS=['高消耗','高互动','高转化','低成本','强人设','自然流爆款'];
const HOT_VIDEO_TIER_PRESETS=['高端','中端','低端'];
const HOT_VIDEO_TYPE_PRESETS=['口播','混剪','口播混剪','情景剧','探店','数字人'];
let hotVideoSortKey='',hotVideoSortDir='custom',hotVideoSaveStatus='idle',hotVideoDragId=null;
function isHotVideosReadOnly(){return authAccount()?.role==='viewer'}
function extractClientSideVideoUrlAndTitle(rawInput){
 const raw=String(rawInput||'').trim();
 const m=raw.match(/https?:\/\/[^\s<>"'）】\]，。；;]+/i);
 const url=m?m[0].replace(/[。，,.;；)）】\]'"]+$/g,''):'';
 let title='';
 if(url&&raw.length>url.length){
  let s=raw.replace(url,' ');
  s=s.replace(/^\s*\d+(?:\.\d+)?\s+[A-Za-z0-9:/_-]{2,}\s*(?:\d{1,2}\/\d{1,2})?\s*/,'');
  s=s.replace(/(?:复制此链接|打开抖音|打开Dou音|长按复制|点击链接)[\s\S]*$/i,'');
  s=s.replace(/#[^\s#]+/g,' ').replace(/\s+/g,' ').trim();
  if(s&&!/^https?:\/\//i.test(s))title=s.slice(0,200);
 }
 return {url,title};
}
function filteredHotVideos(){
 const list=hotVideosState?.videos||[];
 const q=hotVideoSearch.trim().toLowerCase();
 return list.filter(v=>{
  if(hotVideoIndustry&&v.industry!==hotVideoIndustry)return false;
  if(hotVideoTier&&v.tier!==hotVideoTier)return false;
  if(hotVideoType&&v.videoType!==hotVideoType)return false;
  if(hotVideoPerf&&![...(v.perfTags||[]),...(v.customTags||[])].includes(hotVideoPerf))return false;
  if(q&&![v.clientName,v.title,v.videoUrl,v.industry,v.tier,v.videoType,...(v.perfTags||[]),...(v.customTags||[]),v.note].join(' ').toLowerCase().includes(q))return false;
  return true;
 });
}
function sortedHotVideos(){
 const list=[...filteredHotVideos()];
 if(!hotVideoSortKey||hotVideoSortDir==='custom')return list;
 const read=(v)=>{
  if(hotVideoSortKey==='perfTags')return [...(v.perfTags||[]),...(v.customTags||[])].join(',');
  if(hotVideoSortKey==='title')return v.title||v.videoUrl||'';
  return String(v[hotVideoSortKey]||'');
 };
 const mul=hotVideoSortDir==='asc'?1:-1;
 return list.sort((a,b)=>mul*read(a).localeCompare(read(b),'zh-CN'));
}
function hotVideoCanDragReorder(){
 return !isHotVideosReadOnly()&&hotVideoSortDir==='custom'&&!hotVideoSearch&&!hotVideoIndustry&&!hotVideoTier&&!hotVideoType&&!hotVideoPerf;
}
function updateHotVideoSaveStatusEl(){
 const el=$('#hv-save-status');
 if(!el)return;
 el.textContent=hotVideoSaveStatus==='saving'?'正在自动保存…':hotVideoSaveStatus==='error'?'保存失败，请检查链接':'✓ 表格实时同步';
 el.className='excel-save-status'+(hotVideoSaveStatus==='error'?' is-err':hotVideoSaveStatus==='saving'?' is-saving':'');
}
function readHotVideoRowPayload(tr){
 const getVal=k=>tr.querySelector(`[data-hv-cell="${k}"]`)?.value?.trim()||'';
 return {
  clientName:getVal('clientName'),
  title:getVal('title'),
  videoUrl:getVal('videoUrl'),
  industry:getVal('industry'),
  tier:getVal('tier'),
  videoType:getVal('videoType'),
  perfTags:getVal('perfTags'),
  note:getVal('note'),
 };
}
async function saveHotVideoInlineRow(tr,changedCell){
 if(!tr||isHotVideosReadOnly())return;
 const rowId=tr.dataset.hvRow||'';
 const isNew=rowId==='new';
 const urlInput=tr.querySelector('[data-hv-cell="videoUrl"]');
 const titleInput=tr.querySelector('[data-hv-cell="title"]');
 const clientInput=tr.querySelector('[data-hv-cell="clientName"]');
 const indInput=tr.querySelector('[data-hv-cell="industry"]');

 if(changedCell===clientInput&&clientInput?.value){
  const cli=(hotVideosState?.clients||visibleClients()).find(c=>c.name===clientInput.value.trim());
  if(cli?.industry&&indInput&&!indInput.value.trim())indInput.value=cli.industry;
 }
 if(changedCell===urlInput&&urlInput?.value){
  const ex=extractClientSideVideoUrlAndTitle(urlInput.value);
  if(ex.url){
   urlInput.value=ex.url;
   if(ex.title&&titleInput&&!titleInput.value.trim())titleInput.value=ex.title;
  }
 }
 const payload=readHotVideoRowPayload(tr);
 if(isNew){
  if(!payload.videoUrl||!/https?:\/\//i.test(payload.videoUrl))return;
  hotVideoSaveStatus='saving';updateHotVideoSaveStatusEl();
  try{
   await productionApi('/hot-videos',{action:'save',...payload,customTags:[]});
   hotVideoSaveStatus='idle';updateHotVideoSaveStatusEl();
   toast('已新增跑量案例');
   await loadHotVideos(true);
  }catch(err){
   hotVideoSaveStatus='error';updateHotVideoSaveStatusEl();
   toast(err.message||'新增失败');
  }
  return;
 }
 if(!payload.videoUrl){toast('视频链接不能为空');return}
 hotVideoSaveStatus='saving';updateHotVideoSaveStatusEl();
 tr.classList.add('is-dirty');
 try{
  const res=await productionApi('/hot-videos',{action:'save',id:rowId,...payload,customTags:[]});
  tr.classList.remove('is-dirty');
  hotVideoSaveStatus='idle';updateHotVideoSaveStatusEl();
  if(res?.video&&hotVideosState?.videos){
   const idx=hotVideosState.videos.findIndex(x=>x.id===rowId);
   if(idx!==-1)hotVideosState.videos[idx]=res.video;
   const jump=tr.querySelector('.hv-jump-btn');
   if(jump&&res.video.videoUrl)jump.href=res.video.videoUrl;
   if(urlInput&&res.video.videoUrl)urlInput.value=res.video.videoUrl;
   if(titleInput&&res.video.title&&!titleInput.value.trim())titleInput.value=res.video.title;
  }
 }catch(err){
  hotVideoSaveStatus='error';updateHotVideoSaveStatusEl();
  toast(err.message||'保存失败');
 }
}
function hotVideosRowsHtml(){
 if(hotVideosLoading&&!hotVideosState)return `<tr><td colspan="9" class="empty">正在加载视频跑量库…</td></tr>`;
 const list=sortedHotVideos();
 const ro=isHotVideosReadOnly();
 const canDrag=hotVideoCanDragReorder();
 const rows=list.map(v=>{
  const checked=selectedHotVideoIds.has(v.id)?'checked':'';
  const tagsStr=[...(v.perfTags||[]),...(v.customTags||[])].join('，');
  return `<tr class="hv-row" data-hv-row="${esc(v.id)}" ${canDrag?'draggable="true"':''}>
   <td class="chk-col">
    <div class="hv-row-ctrl">
     ${canDrag?'<span class="hv-drag-handle" title="上下拖动调整排序" aria-label="拖动排序">⋮⋮</span>':''}
     <input type="checkbox" data-hv-check="${esc(v.id)}" aria-label="勾选 ${esc(v.title||v.clientName||'案例')}" ${checked}>
    </div>
   </td>
   <td><input type="text" class="hv-cell-input" data-hv-cell="clientName" list="hv-client-list" value="${esc(v.clientName||'')}" placeholder="客户姓名" ${ro?'readonly':''}></td>
   <td>
    <div class="hv-link-cell">
     <div class="hv-link-top">
      <input type="text" class="hv-cell-input is-title" data-hv-cell="title" value="${esc(v.title||'')}" placeholder="案例标题（选填）" ${ro?'readonly':''}>
      <a class="hv-jump-btn" href="${esc(v.videoUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(v.videoUrl)}">打开 ↗</a>
     </div>
     <input type="text" class="hv-cell-input is-url" data-hv-cell="videoUrl" value="${esc(v.videoUrl||'')}" placeholder="https://... 视频链接" ${ro?'readonly':''}>
    </div>
   </td>
   <td><input type="text" class="hv-cell-input" data-hv-cell="industry" list="hv-ind-list" value="${esc(v.industry||'')}" placeholder="行业" ${ro?'readonly':''}></td>
   <td><input type="text" class="hv-cell-input" data-hv-cell="tier" list="hv-tier-list" value="${esc(v.tier||'')}" placeholder="档次" ${ro?'readonly':''}></td>
   <td><input type="text" class="hv-cell-input" data-hv-cell="videoType" list="hv-type-list" value="${esc(v.videoType||'')}" placeholder="类型" ${ro?'readonly':''}></td>
   <td><input type="text" class="hv-cell-input" data-hv-cell="perfTags" list="hv-perf-list" value="${esc(tagsStr)}" placeholder="高消耗,高互动" ${ro?'readonly':''}></td>
   <td><input type="text" class="hv-cell-input" data-hv-cell="note" value="${esc(v.note||'')}" placeholder="消耗/成本/看点" ${ro?'readonly':''}></td>
   <td><div class="actions">
    <button type="button" class="btn small" data-action="hot-video-copy:${esc(v.id)}" title="复制纯视频链接">复制</button>
    ${ro?'':`<button type="button" class="excel-row-del" title="删除此行" data-action="hot-video-delete:${esc(v.id)}">×</button>`}
   </div></td>
  </tr>`;
 }).join('');

 const blankRow=ro?'':`<tr class="hv-row is-new" data-hv-row="new">
  <td class="chk-col"><span class="sub" title="填写链接自动新增">+</span></td>
  <td><input type="text" class="hv-cell-input" data-hv-cell="clientName" list="hv-client-list" value="" placeholder="客户姓名"></td>
  <td>
   <div class="hv-link-cell">
    <input type="text" class="hv-cell-input is-title" data-hv-cell="title" value="" placeholder="标题（粘贴抖音口令自动提取）">
    <input type="text" class="hv-cell-input is-url" data-hv-cell="videoUrl" value="" placeholder="在此粘贴抖音分享口令或 https://... 自动新增">
   </div>
  </td>
  <td><input type="text" class="hv-cell-input" data-hv-cell="industry" list="hv-ind-list" value="" placeholder="行业"></td>
  <td><input type="text" class="hv-cell-input" data-hv-cell="tier" list="hv-tier-list" value="" placeholder="档次"></td>
  <td><input type="text" class="hv-cell-input" data-hv-cell="videoType" list="hv-type-list" value="" placeholder="类型"></td>
  <td><input type="text" class="hv-cell-input" data-hv-cell="perfTags" list="hv-perf-list" value="" placeholder="高消耗,高互动"></td>
  <td><input type="text" class="hv-cell-input" data-hv-cell="note" value="" placeholder="消耗/留资看点"></td>
  <td><span class="sub">失焦即存</span></td>
 </tr>`;

 return (rows||`<tr><td colspan="9" class="empty">暂无符合条件的跑量案例，可直接在下方空白行粘贴链接或点击「批量导入链接」。</td></tr>`)+blankRow;
}
function copyTextToClipboard(text,okMsg){
 const finish=()=>toast(okMsg);
 if(navigator.clipboard?.writeText){
  navigator.clipboard.writeText(text).then(finish).catch(()=>{
   const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';
   document.body.appendChild(ta);ta.select();try{document.execCommand('copy');finish()}finally{ta.remove()}
  });
 }else{
  const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';
  document.body.appendChild(ta);ta.select();try{document.execCommand('copy');finish()}finally{ta.remove()}
 }
}
function buildHotVideoShareText(items){
 return items.map(v=>{
  const tags=[v.industry,v.tier,v.videoType,...(v.perfTags||[]),...(v.customTags||[])].filter(Boolean).join(' / ');
  const headline=v.title||v.clientName||'参考案例';
  return [
   headline,
   v.note?`看点：${v.note}`:'',
   tags?`标签：${tags}`:'',
   v.videoUrl
  ].filter(Boolean).join('\n');
 }).join('\n\n');
}
function openHotVideoImportModal(){
 const facets=hotVideosState?.facets||{industries:[],tiers:HOT_VIDEO_TIER_PRESETS,videoTypes:HOT_VIDEO_TYPE_PRESETS};
 const fields=
  `<div class="field full"><label>方式一：上传 .csv 或 .xlsx 表格（支持含「客户姓名、视频链接、标题、行业、档次、视频类型、标签、备注」列）</label>
   <input type="file" id="hv-import-file" accept=".csv,.xlsx"></div>`+
  textField('方式二：直接粘贴 Excel/飞书多列，或每行一条抖音分享口令 / 纯链接','text','','rows="7" placeholder="示例1（多行分享口令或纯链接）：\nhttps://v.douyin.com/xxxx/\n\n示例2（从 Excel/飞书直接复制多列）：\n山岚老火锅\thttps://v.douyin.com/xxxx/\t餐饮美食\t中端\t口播\t高消耗,高互动\t日耗5000"')+
  field('默认行业（仅缺省时补齐，选填）','defaultIndustry','','text','list="hv-ind-list" maxlength="40"')+
  field('默认档次（仅缺省时补齐，选填）','defaultTier','','text','list="hv-tier-list" maxlength="40"')+
  field('默认视频类型（仅缺省时补齐，选填）','defaultVideoType','','text','list="hv-type-list" maxlength="40"')+
  field('默认效果标签（逗号分隔，选填）','defaultPerfTags','','text','maxlength="120" placeholder="如：高消耗，高互动"');
 modal('批量导入跑量视频链接',`<p class="notice">会自动识别链接与分享口令标题，匹配系统客户自动带出行业；已存在的重复链接会自动跳过。</p>`+form(fields,'hot-video-import','立即导入'),true);
}
function hotVideoSortBtn(key,label){
 const active=hotVideoSortKey===key&&hotVideoSortDir!=='custom';
 const icon=active?(hotVideoSortDir==='asc'?' ↑':' ↓'):' ⇅';
 return `<button type="button" class="hv-sort-btn${active?' is-on':''}" data-action="hv-sort:${key}">${label}${icon}</button>`;
}
function hotVideosView(){
 if(!hotVideosState&&!hotVideosLoading&&window.ZL_CLOUD)queueMicrotask(()=>void loadHotVideos(false));
 const facets=hotVideosState?.facets||{industries:[],tiers:HOT_VIDEO_TIER_PRESETS,videoTypes:HOT_VIDEO_TYPE_PRESETS,perfTags:HOT_VIDEO_PERF_PRESETS};
 const clients=hotVideosState?.clients||visibleClients();
 const list=sortedHotVideos();
 const ro=isHotVideosReadOnly();
 const allVisibleChecked=list.length>0&&list.every(v=>selectedHotVideoIds.has(v.id));
 const datalists=`<datalist id="hv-client-list">${clients.map(c=>`<option value="${esc(c.name)}">`).join('')}</datalist>`+
  `<datalist id="hv-ind-list">${(facets.industries||[]).map(i=>`<option value="${esc(i)}">`).join('')}</datalist>`+
  `<datalist id="hv-tier-list">${[...new Set([...HOT_VIDEO_TIER_PRESETS,...(facets.tiers||[])])].map(i=>`<option value="${esc(i)}">`).join('')}</datalist>`+
  `<datalist id="hv-type-list">${[...new Set([...HOT_VIDEO_TYPE_PRESETS,...(facets.videoTypes||[])])].map(i=>`<option value="${esc(i)}">`).join('')}</datalist>`+
  `<datalist id="hv-perf-list">${[...new Set([...HOT_VIDEO_PERF_PRESETS,...(facets.perfTags||[])])].map(i=>`<option value="${esc(i)}">`).join('')}</datalist>`;

 const filtersHtml=`<div class="hv-filter-bar">
  <input type="search" class="search" id="hot-video-search" placeholder="搜客户 / 标题 / 标签 / 备注 / 链接" value="${esc(hotVideoSearch)}">
  <select class="filter" data-hv-industry aria-label="按行业筛选">${options([{value:'',label:'全部行业'},...(facets.industries||[])],hotVideoIndustry)}</select>
  <select class="filter" data-hv-tier aria-label="按档次筛选">${options([{value:'',label:'全部档次'},...(facets.tiers||HOT_VIDEO_TIER_PRESETS)],hotVideoTier)}</select>
  <select class="filter" data-hv-type aria-label="按视频类型筛选">${options([{value:'',label:'全部类型'},...(facets.videoTypes||HOT_VIDEO_TYPE_PRESETS)],hotVideoType)}</select>
  <select class="filter" data-hv-perf aria-label="按效果亮点筛选">${options([{value:'',label:'全部效果标签'},...(facets.perfTags||HOT_VIDEO_PERF_PRESETS)],hotVideoPerf)}</select>
  ${(hotVideoSearch||hotVideoIndustry||hotVideoTier||hotVideoType||hotVideoPerf)?`<button type="button" class="btn small" data-action="hot-video-reset-filters">重置</button>`:''}
 </div>`;
 const batchBar=selectedHotVideoIds.size?`<div class="hv-batch-bar">
  <span>已选 <strong>${selectedHotVideoIds.size}</strong> 条案例</span>
  <div class="actions">
   <button type="button" class="btn small primary" data-action="hot-video-copy-batch">📋 一键复制发客案例</button>
   ${ro?'':`<button type="button" class="btn small danger" data-action="hot-video-batch-delete">批量删除</button>`}
   <button type="button" class="btn small" data-action="hot-video-clear-sel">取消勾选</button>
  </div>
 </div>`:'';
 const statusPill=`<span id="hv-save-status" class="excel-save-status${hotVideoSaveStatus==='error'?' is-err':hotVideoSaveStatus==='saving'?' is-saving':''}">${hotVideoSaveStatus==='saving'?'正在自动保存…':hotVideoSaveStatus==='error'?'保存失败':'✓ 表格实时同步'}</span>`;
 const headBtns=`${statusPill}${ro?'':`<button type="button" class="btn primary" data-action="hot-video-focus-new">+ 新增一行</button><button type="button" class="btn" data-action="hot-video-import">批量导入链接</button>`}<button type="button" class="btn" data-action="hot-videos-refresh">刷新</button>`;
 return `<section class="panel hv-panel">
  ${datalists}
  <div class="panel-head">
   <div><h2>🔥 视频跑量库</h2><small>像 Excel 一样直接改每格内容（失焦即存）、点表头排序或上下拖动调序 · 点「打开 ↗」外跳原视频（<span id="hv-count">${list.length}</span> 条）</small></div>
   <div class="actions">${headBtns}</div>
  </div>
  ${filtersHtml}
  ${batchBar}
  <div class="table-wrap"><table class="hv-table hv-excel-table"><thead><tr>
   <th class="chk-col"><input type="checkbox" data-hv-check-all aria-label="全选当前跑量视频" ${allVisibleChecked?'checked':''}></th>
   <th>${hotVideoSortBtn('clientName','客户姓名')}</th>
   <th>${hotVideoSortBtn('title','视频链接 / 标题')}</th>
   <th>${hotVideoSortBtn('industry','行业')}</th>
   <th>${hotVideoSortBtn('tier','档次')}</th>
   <th>${hotVideoSortBtn('videoType','视频类型')}</th>
   <th>${hotVideoSortBtn('perfTags','效果亮点')}</th>
   <th>${hotVideoSortBtn('note','案例看点 / 数据备注')}</th>
   <th>操作</th>
  </tr></thead><tbody id="hot-video-tbody">${hotVideosRowsHtml()}</tbody></table></div>
 </section>`;
}

function scriptsView(){
 const subTabs=`<div class="scripts-subtabs" role="tablist" aria-label="文案与跑量库切换">
  <button type="button" role="tab" aria-selected="${scriptsSubTab==='scripts'}" class="scripts-subtab${scriptsSubTab==='scripts'?' is-on':''}" data-action="scripts-subtab:scripts">📝 客户文案库</button>
  <button type="button" role="tab" aria-selected="${scriptsSubTab==='hot'}" class="scripts-subtab${scriptsSubTab==='hot'?' is-on':''}" data-action="scripts-subtab:hot">🔥 视频跑量库${hotVideosState?.videos?` <span class="pill ${scriptsSubTab==='hot'?'blue':'gray'}">${hotVideosState.videos.length}</span>`:''}</button>
 </div>`;
 const scriptsPageHeader=(desc,rightBtns='')=>`<div class="page-title"><div><div class="scripts-title-row"><h1>视频文案库</h1>${subTabs}</div><div class="sub">${desc}</div></div><div class="actions">${rightBtns}</div></div>`;

 if(scriptsSubTab==='hot'){
  return scriptsPageHeader('纯客户视频文案档案与独立视频跑量案例库，支持链接导入与销售快捷发客。')+hotVideosView();
 }

 if(!productionScriptsState&&!productionScriptsLoading&&window.ZL_CLOUD)queueMicrotask(()=>void loadScriptsSummary(false));
 const folders=scriptFoldersList();
 if(!productionSelectedClient||!folders.some(f=>f.key===productionSelectedClient)){
  productionSelectedClient=folders[0]?.key||'';
 }
 const wantKey=selectedScriptKey();
 if(wantKey&&productionScriptsKey!==wantKey&&!productionScriptsDetailLoading&&window.ZL_CLOUD){
  queueMicrotask(()=>void loadScriptsForSelection(false));
 }
 const curFolder=folders.find(f=>f.key===productionSelectedClient)||null;
 const allScripts=productionScriptsKey===wantKey?(productionScriptsDetail?.scripts||[]):[];
 const list=filteredScriptsList();
 const ro=isScriptsReadOnly();
 const allChecked=list.length>0&&list.every(s=>selectedScriptIds.has(s.id));

 const sidebar=`<aside class="panel script-sidebar">
  <div class="script-global-search-box">
   <input type="search" class="search" id="script-global-search" placeholder="🔍 全库秒搜口播正文 / 标签…" value="${esc(scriptGlobalQuery)}">
  </div>
  <div class="script-sidebar-head">
   <input type="search" class="search" id="script-sidebar-search" placeholder="搜索客户（${folders.length} 家）" value="${esc(productionSidebarQuery)}">
   ${ro?'':'<button type="button" class="btn small" data-action="script-folder-new">+ 新建</button>'}
  </div>
  <div id="script-sidebar-results" class="script-sidebar-results">${scriptsSidebarItemsHtml()}</div>
 </aside>`;

 const {buckets}=scriptMonthBuckets(allScripts);
 const monthChipHtml=`<div id="script-month-chips" class="script-mid-chips script-filter-row">
  <span class="script-filter-lbl">月份</span>
  <button type="button" class="chip${!scriptBatchFilter?' on':''}" data-action="script-month:">全部 <span class="cnt">${allScripts.length}</span></button>
  ${buckets.map(b=>`<button type="button" class="chip${scriptBatchFilter===b.filterVal?' on':''}" data-action="script-month:${esc(b.filterVal)}">${esc(b.label)} <span class="cnt">${b.count}</span></button>`).join('')}
 </div>`;

 const tagCounts=topScriptTagCounts(allScripts);
 const chipHtml=tagCounts.length?`<div id="script-mid-chips" class="script-mid-chips script-filter-row">
  <span class="script-filter-lbl">标签</span>
  <button type="button" class="chip${!scriptTagFilter?' on':''}" data-action="script-tag:">全部</button>
  ${tagCounts.map(t=>`<button type="button" class="chip${scriptTagFilter===t.tag?' on':''}" data-action="script-tag:${esc(t.tag)}">${esc(t.tag)} <span class="cnt">${t.count}</span></button>`).join('')}
 </div>`:'';

 const batchBar=selectedScriptIds.size&&!ro?`<div id="script-batch-bar" class="hv-batch-bar script-mid-batch-bar">
  <span>已选 <strong>${selectedScriptIds.size}</strong> 篇</span>
  <div class="actions">
   <button type="button" class="btn small primary" data-action="script-batch-month">改月份</button>
   <button type="button" class="btn small" data-action="script-batch-move">转移</button>
   <button type="button" class="btn small" data-action="script-batch-copy">复制</button>
   <button type="button" class="btn small danger" data-action="script-batch-delete">删除</button>
   <button type="button" class="btn small" data-action="script-clear-sel">取消</button>
  </div>
 </div>`:'';

 const statusPill=ro?'':`<span id="script-save-status" class="excel-save-status${scriptSaveStatus==='error'?' is-err':scriptSaveStatus==='saving'?' is-saving':''}">${scriptSaveStatus==='saving'?'正在自动保存…':scriptSaveStatus==='error'?'保存失败':'✓ 表格实时同步'}</span>`;
 const panelBtns=`${statusPill}${!ro&&curFolder?`<button type="button" class="btn primary" data-action="script-focus-new">+ 新增一行</button><button type="button" class="btn" data-action="script-bulk:${esc(curFolder.key)}">+ 批量粘贴</button>`:''}${list.length?`<button type="button" class="btn" data-action="script-copy-all">📋 复制当前全部</button>`:''}<button type="button" class="btn" data-action="scripts-refresh">刷新</button>`;

 const datalists=`<datalist id="script-tag-presets">${SCRIPT_TAG_PRESETS.map(t=>`<option value="${esc(t)}">`).join('')}</datalist>`;

 const clippedCount=allScripts.filter(s=>s.isEdited).length;
 const rightPanel=scriptGlobalQuery.trim()?`<section id="script-right-pane" class="panel script-xl-panel">${scriptsGlobalResultsHtml()}</section>`:`<section id="script-right-pane" class="panel script-xl-panel">
  ${datalists}
  <div class="panel-head script-xl-head">
   <div>
    <h2>${esc(curFolder?.name||'未选择客户')}</h2>
    <small>共 <strong>${allScripts.length}</strong> 篇（已剪 <strong id="script-clipped-count">${clippedCount}</strong> 篇） · 当前显示 <strong id="script-xl-count">${list.length}</strong> 篇</small>
   </div>
   <div class="actions">${panelBtns}</div>
  </div>
  <div class="script-xl-toolbar">
   <input type="search" class="search" id="script-body-search" placeholder="搜当前客户文案正文 / 标签 / 备注 / 月份" value="${esc(productionScriptSearch)}">
   ${monthChipHtml}
   ${chipHtml}
  </div>
  ${batchBar}
  <div class="table-wrap script-xl-wrap">
   <table class="hv-excel-table script-xl-table">
    <thead><tr>
     <th class="chk-col">${!ro&&list.length?`<input type="checkbox" data-script-check-all aria-label="全选当前文案" ${allChecked?'checked':''}>`:''}</th>
     <th class="col-seq">#</th>
     <th class="col-month">月份</th>
     <th class="col-tags">标签</th>
     <th class="col-body">口播文案正文（${ro?'只读直览':'单击编辑'}）</th>
     <th class="col-note">备注</th>
     <th class="col-ops">操作</th>
    </tr></thead>
    <tbody id="script-xl-tbody">${scriptsExcelRowsHtml()}</tbody>
   </table>
  </div>
  <div id="scripts-page-footer">${listPagerHtml(scriptsListPage,list.length,'scripts-page','篇')}</div>
 </section>`;

 return scriptsPageHeader('左选客户 · 右侧像 Excel 一样看全文、填备注（单击编辑失焦即存，双击切换「已剪」绿色标记）。')+
  `<div class="script-lib-layout is-excel-two-col">${sidebar}${rightPanel}</div>`;
}

const MATERIAL_TYPE_SUGGESTIONS=['口播','混剪','口播混剪','AI口播','AI口播混剪','数字人口播','AI数字人裂变','文案混剪','口播（人设）情景剧','上下页','设计','图文','大字报','直播贴片','小贴片','切片','加字幕','加水印'];
function inferClientMaterialWeight(rawType,projectName=''){
 const s=String(rawType||'').replace(/\s+/g,'').trim();
 const p=String(projectName||'').replace(/\s+/g,'').trim();
 if(!s)return 0;
 const combined=`${s}|${p}`;
 if(/切片|加字幕|水印/.test(s))return 0.15;
 if(/小贴片/.test(s))return 0.7;
 if(/直播贴片/.test(s))return 1.0;
 if(/上下页|上页设计|价目表|设计/.test(s)||(/贴片/.test(s)&&!/直播贴片/.test(s)))return 1.4;
 if(/情景剧/.test(s))return 1.5;
 if(/图文/.test(combined))return 1.4;
 if(/裂变|套模板|一套五/.test(s))return 1.3;
 if((/ai|数字人/i.test(s)&&/口播|混剪/.test(s))||/口播混剪|混剪口播|穿插空镜|文案混剪/.test(s))return 1.2;
 if(/口播|长（|长视频/.test(s))return 1.4;
 if(/混剪|大字报|空镜|视频号|短（|短视频/.test(s))return 1.0;
 return 1.0;
}
function activeProdEditorId(){
 const editors=productionEditorChoices();
 const selfId=authPersonId()||currentActor();
 if(prodActiveEditorId&&editors.some(e=>e.id===prodActiveEditorId))return prodActiveEditorId;
 if(selfId&&editors.some(e=>e.id===selfId))return selfId;
 return editors[0]?.id||'';
}
function getProdDraftOrRow(id){
 if(prodSheetDrafts.has(id))return prodSheetDrafts.get(id);
 const nr=prodNewRows.find(r=>r.id===id);
 if(nr)return nr;
 const row=(productionState?.logs||[]).find(l=>l.id===id);
 if(!row)return null;
 return {
  id:row.id,
  isNew:false,
  workDate:row.workDate,
  editorId:row.editorId||activeProdEditorId(),
  clientId:row.clientId||'',
  projectName:row.projectName||'',
  taskType:row.taskType||'',
  quantity:Number(row.quantity||0),
  weight:Number(row.weight||0),
  note:row.note||'',
  seqNo:Number(row.seqNo||0),
  isCompleted:Boolean(row.isCompleted),
  _manualWeight:Number(row.weight||0)>0&&Number(row.weight)!==inferClientMaterialWeight(row.taskType,row.projectName),
 };
}
function updateProdSheetStatusEl(){
 const el=$('#prod-save-status');
 if(el){
  el.textContent=prodSaveStatus==='saving'?'正在自动保存…':prodSaveStatus==='error'?'保存失败，请点右侧保存':(prodSheetDrafts.size||prodDeletedIds.size)?`有 ${prodSheetDrafts.size+prodDeletedIds.size} 处未保存`:'✓ 已同步';
  el.className='excel-save-status'+(prodSaveStatus==='error'?' is-err':prodSaveStatus==='saving'?' is-saving':'');
 }
 const btn=$('[data-action="prod-sheet-save-all"]');
 if(btn){
  const cnt=prodSheetDrafts.size+prodDeletedIds.size;
  btn.disabled=cnt===0;
  btn.classList.toggle('primary',cnt>0);
  btn.textContent=cnt?`保存 (${cnt})`:'已同步';
 }
}
function setTextWithPulse(el,nextText){
 if(!el)return;
 const v=String(nextText??'');
 if(el.textContent===v)return;
 el.textContent=v;
 el.classList.remove('is-updated');
 requestAnimationFrame(()=>el.classList.add('is-updated'));
}
function refreshProdSheetTotalsDom(){
 const table=$('.excel-sheet-table');
 if(!table)return;
 let sumQty=0,sumPts=0,itemCount=0;
 for(const tr of table.querySelectorAll('tbody tr[data-prod-row]')){
  const proj=tr.querySelector('[data-prod-cell="projectName"]')?.value?.trim()||'';
  const q=Number(tr.querySelector('[data-prod-cell="quantity"]')?.value||0)||0;
  const w=Number(tr.querySelector('[data-prod-cell="weight"]')?.value||0)||0;
  const sub=prodRoundPts(q*w);
  if(proj||q>0){itemCount+=1;sumQty=prodRoundPts(sumQty+q);sumPts=prodRoundPts(sumPts+sub)}
 }
 const targetPts=Number(productionState?.rules?.editorPointsTarget||(productionMonth<='2026-09'?250:200));
 const poolYuan=Number(productionState?.rules?.editorTargetBonusCents||100000)/100;
 const bonus=targetPts>0?((sumPts/targetPts)*poolYuan).toFixed(2):'0.00';
 const qtyEl=$('#excel-foot-qty'),ptsEl=$('#excel-foot-pts'),amtEl=$('#excel-foot-amt'),cntEl=$('#excel-foot-cnt');
 if(cntEl)cntEl.textContent=`共 ${itemCount} 项`;
 setTextWithPulse(qtyEl,sumQty||'0');
 setTextWithPulse(ptsEl,String(sumPts));
 setTextWithPulse(amtEl,`¥${bonus}`);
 const activeTabSmall=$(`.excel-sheet-tab[data-prod-editor-tab="${CSS.escape(activeProdEditorId())}"] small`);
 if(activeTabSmall)setTextWithPulse(activeTabSmall,`${sumPts} 分`);
}
function scheduleProdAutoSave(){
 clearTimeout(prodAutoSaveTimer);
 prodAutoSaveTimer=setTimeout(()=>void flushProdSheetAutoSave(true),750);
}
function stageProdSheetCell(el){
 if(productionState?.locked)return toast('本月已锁账，不可修改');
 const rowEl=el.closest('tr[data-prod-row]');
 let rowId=rowEl?.dataset?.prodRow;
 if(!rowId)return;
 let base;
 if(rowId.startsWith('blank:')){
  const workDate=rowId.slice(6);
  const newId='new:'+uid();
  base={
   id:newId,
   isNew:true,
   workDate,
   editorId:activeProdEditorId(),
   clientId:'',
   projectName:'',
   taskType:'',
   quantity:0,
   weight:0,
   note:'',
   seqNo:Date.now()%1000000,
   isCompleted:false,
   _manualWeight:false,
  };
  prodNewRows.push(base);
  rowEl.dataset.prodRow=newId;
  rowEl.classList.add('is-new');
  rowId=newId;
 }else{
  base=getProdDraftOrRow(rowId);
 }
 if(!base)return;
 const draft={...base};
 const field=el.dataset.prodCell;
 if(field==='workDate')draft.workDate=el.value;
 else if(field==='projectName')draft.projectName=el.value;
 else if(field==='quantity'){
  draft.quantity=el.value===''?0:Math.max(0,Number(el.value)||0);
 }else if(field==='taskType'){
  draft.taskType=el.value;
  if(!draft._manualWeight){
   const w=inferClientMaterialWeight(el.value,draft.projectName);
   draft.weight=w;
   const wInput=rowEl.querySelector('[data-prod-cell="weight"]');
   if(wInput)wInput.value=w?String(w):'';
  }
 }else if(field==='weight'){
  draft._manualWeight=el.value!=='';
  draft.weight=el.value===''?0:Math.max(0,Number(el.value)||0);
 }else if(field==='note')draft.note=el.value;

 prodSheetDrafts.set(rowId,draft);
 rowEl.classList.add('is-dirty');
 const pts=prodRoundPts((Number(draft.quantity)||0)*(Number(draft.weight)||0));
 const ptsCell=rowEl.querySelector('[data-prod-points-cell]');
 setTextWithPulse(ptsCell,pts>0?String(pts):(draft.projectName.trim()?'0':''));
 updateProdSheetStatusEl();
 refreshProdSheetTotalsDom();
 scheduleProdAutoSave();
}
function updateProdEditorTabsDom(){
 if(!productionState)return;
 const activeMonth=productionState.month||productionMonth;
 const logs=(productionState.logs||[]).filter(l=>l.month===activeMonth&&l.status!=='已驳回'&&l.status!=='文案定稿');
 for(const tabBtn of document.querySelectorAll('.excel-sheet-tab[data-prod-editor-tab]')){
  const eid=tabBtn.dataset.prodEditorTab;
  const pts=prodRoundPts(logs.filter(l=>l.editorId===eid).reduce((s,l)=>s+Number(l.points||0),0));
  const sm=tabBtn.querySelector('small');
  if(sm)setTextWithPulse(sm,`${pts} 分`);
 }
}
let prodSaveInFlight=null;
async function guardProdSheetFlush(fn){
 if(prodSaveInFlight)await prodSaveInFlight;
 if(prodSheetDrafts.size||prodDeletedIds.size){
  await flushProdSheetAutoSave(true);
 }
 if(prodSaveStatus==='error'){
  toast('素材统计表仍有未保存修改，请检查后再切换');
  return;
 }
 fn();
}
function addProdDayRow(workDate){
 if(productionState?.locked)return toast('本月已锁账，不可新增');
 const editorId=activeProdEditorId();
 if(!editorId)return toast('请先选择剪辑师');
 const newId='new:'+uid();
 const row={
  id:newId,
  isNew:true,
  workDate,
  editorId,
  clientId:'',
  projectName:'',
  taskType:'',
  quantity:0,
  weight:0,
  note:'',
  seqNo:Date.now()%1000000,
  isCompleted:false,
  _manualWeight:false,
 };
 prodNewRows.push(row);
 render();
 requestAnimationFrame(()=>document.querySelector(`tr[data-prod-row="${newId}"] [data-prod-cell="projectName"]`)?.focus());
}
async function flushProdSheetAutoSave(silent=false){
 if(prodSaveInFlight)await prodSaveInFlight;
 const run=(async()=>{
  clearTimeout(prodAutoSaveTimer);
  const readyDrafts=[...prodSheetDrafts.values()].filter(d=>String(d.projectName||'').trim().length>0);
  const delList=[...prodDeletedIds];
  if(!readyDrafts.length&&!delList.length){
   updateProdSheetStatusEl();
   return;
  }
  prodSaveStatus='saving';
  updateProdSheetStatusEl();
  try{
   const items=readyDrafts.map(d=>({
    id:d.isNew?'':d.id,
    clientTempId:d.isNew?d.id:'',
    workDate:d.workDate,
    editorId:d.editorId||activeProdEditorId(),
    clientId:d.clientId||'',
    projectName:d.projectName.trim(),
    taskType:(d.taskType||'').trim(),
    quantity:Number(d.quantity||0),
    weight:Number(d.weight||0),
    note:(d.note||'').trim(),
    seqNo:Number(d.seqNo||0),
    isCompleted:Boolean(d.isCompleted),
   }));
   const res=await productionApi('/logs',{
    action:'batch_save_sheet',
    editorId:activeProdEditorId(),
    items,
    deletedIds:delList,
   });
   const tempToSaved=new Map();
   for(const s of (res?.saved||[]))if(s.clientTempId&&s.id)tempToSaved.set(s.clientTempId,s.id);
   for(const d of readyDrafts){
    const curDraft=prodSheetDrafts.get(d.id);
    if(curDraft===d){
     prodSheetDrafts.delete(d.id);
    }else if(curDraft&&d.isNew&&tempToSaved.has(d.id)){
     const realId=tempToSaved.get(d.id);
     prodSheetDrafts.delete(d.id);
     prodSheetDrafts.set(realId,{...curDraft,id:realId,isNew:false});
    }
    if(d.isNew)prodNewRows=prodNewRows.filter(x=>x.id!==d.id);
   }
   for(const delId of delList)prodDeletedIds.delete(delId);
   prodSaveStatus='idle';
   if(!silent)toast('已保存素材统计表');
   const activeEl=document.activeElement;
   const editingSheet=Boolean(activeEl?.closest?.('.excel-sheet-table'));
   if(res?.saved?.length&&editingSheet){
    for(const s of res.saved){
     if(s.clientTempId){
      const tr=document.querySelector(`tr[data-prod-row="${s.clientTempId}"]`);
      if(tr){
       tr.dataset.prodRow=s.id;
       tr.classList.remove('is-new','is-dirty');
       const opsTd=tr.querySelector('.excel-ops-cell');
       if(opsTd&&!opsTd.querySelector('.excel-row-del')){
        opsTd.innerHTML=`<button type="button" class="excel-row-del" title="删除此行" data-action="prod-sheet-delete-row:${esc(s.id)}">×</button>`;
       }
      }
     }else{
      const tr=document.querySelector(`tr[data-prod-row="${s.id}"]`);
      if(tr)tr.classList.remove('is-dirty');
     }
    }
    refreshProdSheetTotalsDom();
    void loadProductionBackground(productionMonth);
   }else{
    await loadProduction(true,productionMonth);
   }
   if(prodSheetDrafts.size||prodDeletedIds.size)scheduleProdAutoSave();
   updateProdSheetStatusEl();
   void syncPoll();
  }catch(err){
   prodSaveStatus='error';
   updateProdSheetStatusEl();
   toast(err.message||'保存失败');
  }
 })().finally(()=>{if(prodSaveInFlight===run)prodSaveInFlight=null});
 prodSaveInFlight=run;
 return run;
}
async function loadProductionBackground(targetMonth){
 try{
  const data=await productionApi('/logs?'+new URLSearchParams({month:targetMonth}).toString());
  productionState=data;
  productionLastFetch=Date.now();
  updateProdEditorTabsDom();
 }catch{}
}
function armInlineDelete(btn, armedText, idleText, onConfirm){
 if(!btn){onConfirm();return}
 if(btn.dataset.armDelete==='1'){
  clearTimeout(Number(btn.dataset.armTimer||0));
  delete btn.dataset.armDelete;
  btn.classList.remove('is-armed');
  btn.textContent=idleText;
  onConfirm();
  return;
 }
 btn.dataset.armDelete='1';
 btn.classList.add('is-armed');
 btn.textContent=armedText;
 const timer=setTimeout(()=>{
  if(!btn.isConnected)return;
  delete btn.dataset.armDelete;
  btn.classList.remove('is-armed');
  btn.textContent=idleText;
 },3000);
 btn.dataset.armTimer=String(timer);
}
async function deleteProdSheetRow(id, triggerBtn){
 if(productionState?.locked)return toast('本月已锁账，不可删除');
 if(id.startsWith('blank:'))return;
 armInlineDelete(triggerBtn,'确认删?','×',async()=>{
  if(id.startsWith('new:')){
   prodSheetDrafts.delete(id);
   prodNewRows=prodNewRows.filter(x=>x.id!==id);
   render();
   return;
  }
  prodSheetDrafts.delete(id);
  prodDeletedIds.add(id);
  await flushProdSheetAutoSave(true);
 });
}
function parseExcelPasteText(text,fallbackDate){
 const lines=String(text||'').replace(/\r\n/g,'\n').split('\n').filter(l=>l.trim().length>0);
 const out=[];
 let curDate=fallbackDate;
 for(const line of lines){
  const cols=line.split('\t').map(s=>s.trim());
  if(!cols.length)continue;
  if(/^(?:日期|date)$/i.test(cols[0])&&/项目/.test(cols[1]||''))continue;
  let idx=0;
  if(/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(cols[0])){
   const parts=cols[0].replace(/[/.]/g,'-').split('-');
   curDate=`${parts[0]}-${parts[1].padStart(2,'0')}-${parts[2].padStart(2,'0')}`;
   idx=1;
  }else if(cols[0]===''&&cols.length>=2){
   idx=1;
  }
  const projectName=(cols[idx]||'').trim();
  if(!projectName)continue;
  const qty=Math.max(0,Number(String(cols[idx+1]||'').replace(/[^\d.]/g,''))||0);
  const taskType=(cols[idx+2]||'').trim();
  const rawW=cols[idx+3];
  const weight=rawW!==undefined&&rawW!==''&&Number.isFinite(Number(rawW))?Number(rawW):(qty>0&&taskType?inferClientMaterialWeight(taskType,projectName):0);
  out.push({workDate:curDate,projectName:projectName.slice(0,120),quantity:qty,taskType:taskType.slice(0,60),weight});
 }
 return out;
}
function openProdPasteModal(){
 const defaultDate=productionMonth===today().slice(0,7)?today():productionMonth+'-01';
 const edName=person(activeProdEditorId())||'剪辑师';
 modal(`粘贴 Excel 数据 → ${edName}`,`<p class="notice">直接从 Excel 复制多行（支持「日期 · 项目 · 数量 · 类型 · 基数」或「项目 · 数量 · 类型 · 基数」），粘贴到下方即可批量导入。</p>
  <form data-form="prod-paste:${esc(defaultDate)}">
   <div class="field full"><label for="f-paste-tsv">Excel 粘贴区</label><textarea id="f-paste-tsv" name="tsv" rows="8" required placeholder="2026-12-01&#9;木野全屋定制&#9;4&#9;混剪&#9;1&#10;&#9;青禾口腔&#9;2&#9;口播&#9;1.4"></textarea></div>
   <div class="form-actions">${btn('取消','close')}<button class="btn primary" type="submit">导入并保存</button></div>
  </form>`,true);
}
async function submitProdPaste(tsv,fallbackDate){
 const rows=parseExcelPasteText(tsv,fallbackDate);
 if(!rows.length)return toast('未识别到有效行，请确认从 Excel 复制了项目列');
 const edId=activeProdEditorId();
 if(!edId)return toast('请先选择剪辑师');
 try{
  await productionApi('/logs',{
   action:'batch_save_sheet',
   editorId:edId,
   items:rows.map((r,i)=>({...r,editorId:edId,seqNo:Date.now()%1000000+i})),
  });
  close({force:true});
  toast(`已从 Excel 导入 ${rows.length} 条记录`);
  await loadProduction(true,productionMonth);
  void syncPoll();
 }catch(err){toast(err.message)}
}
function exportProductionCsv(){
 const edId=activeProdEditorId();
 const activeMonth=productionState?.month||productionMonth;
 const logs=(productionState?.logs||[])
  .filter(l=>l.editorId===edId&&l.month===activeMonth&&l.status!=='已驳回'&&l.status!=='文案定稿')
  .sort((a,b)=>a.workDate.localeCompare(b.workDate)||a.seqNo-b.seqNo);
 if(!logs.length)return toast('本月没有可导出的记录');
 const targetPts=Number(productionState?.rules?.editorPointsTarget||(activeMonth<='2026-09'?250:200));
 const poolYuan=Number(productionState?.rules?.editorTargetBonusCents||100000)/100;
 const q=v=>`"${String(v??'').replace(/"/g,'""')}"`;
 const lines=[['日期','项目','数量','类型','基数','小计'].map(q).join(',')];
 let prevDate='',totalPts=0;
 for(const l of logs){
  const showDate=l.workDate===prevDate?'':l.workDate;
  prevDate=l.workDate;
  totalPts=prodRoundPts(totalPts+Number(l.points||0));
  lines.push([showDate,l.projectName,l.quantity||'',l.taskType||'',l.weight||'',l.points||0].map(q).join(','));
 }
 const bonus=targetPts>0?((totalPts/targetPts)*poolYuan).toFixed(2):'0.00';
 lines.push(['','','','总工分',`/${targetPts}*${poolYuan}=`,totalPts,bonus].map(q).join(','));
 const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
 const a=document.createElement('a');
 a.href=URL.createObjectURL(blob);
 a.download=`yh-work-production-${activeMonth}-${person(edId)||'全员'}.csv`;
 a.click();
 setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function productionView(){
 if(!productionState&&!productionLoading&&window.ZL_CLOUD)queueMicrotask(()=>void loadProduction(false));

 const admin=isProductionAdmin();
 const st=productionState;
 const activeMonth=st?.month||productionMonth;
 const months=[...new Set([today().slice(0,7),shiftMonth(today().slice(0,7),-1),activeMonth,...(st?.availableMonths||[])])].sort((a,b)=>b.localeCompare(a));
 const targetPts=Number(st?.rules?.editorPointsTarget||(activeMonth<='2026-09'?250:200));
 const poolYuan=Number(st?.rules?.editorTargetBonusCents||100000)/100;
 const locked=Boolean(st?.locked);
 const selfId=authPersonId()||currentActor();
 const editors=productionEditorChoices();
 const edId=activeProdEditorId();
 const canEditSheet=!locked&&(admin||!isStaffAuth()||(selfId&&selfId===edId));

 const allLogs=(st?.logs||[]).filter(l=>l.month===activeMonth&&l.status!=='已驳回'&&l.status!=='文案定稿');
 const sheetTabs=editors.map(ed=>{
  const pts=prodRoundPts(allLogs.filter(l=>l.editorId===ed.id).reduce((s,l)=>s+Number(l.points||0),0));
  const on=ed.id===edId;
  return `<button type="button" role="tab" aria-selected="${on}" class="excel-sheet-tab${on?' is-active':''}" data-prod-editor-tab="${esc(ed.id)}" data-action="prod-select-editor:${esc(ed.id)}"><span>📄 ${esc(ed.name)}</span><small>${pts} 分</small></button>`;
 }).join('');

 const edLogs=allLogs.filter(l=>l.editorId===edId&&!prodDeletedIds.has(l.id));
 const edNew=prodNewRows.filter(r=>r.editorId===edId&&String(r.workDate||'').startsWith(activeMonth));
 const byDate=new Map();
 for(const raw of [...edLogs,...edNew]){
  const d=prodSheetDrafts.get(raw.id)||raw;
  if(!byDate.has(d.workDate))byDate.set(d.workDate,[]);
  byDate.get(d.workDate).push(raw);
 }
 for(const arr of byDate.values()){
  arr.sort((a,b)=>(Number(a.seqNo||0)-Number(b.seqNo||0))||String(a.createdAt||'').localeCompare(String(b.createdAt||'')));
 }

 const [yy,mm]=activeMonth.split('-').map(Number);
 const daysInMonth=new Date(yy,mm,0).getDate();
 const dayKeys=[];
 if(prodShowAllDays){
  for(let day=1;day<=daysInMonth;day++)dayKeys.push(`${activeMonth}-${String(day).padStart(2,'0')}`);
  for(const k of byDate.keys())if(!dayKeys.includes(k))dayKeys.push(k);
  dayKeys.sort();
 }else{
  dayKeys.push(...[...byDate.keys()].sort());
 }

 let totalQty=0,totalPts=0,itemCount=0;
 const rowsChunks=[];
 const todayStr=today();
 for(const dayIso of dayKeys){
  const list=byDate.get(dayIso)||[];
  const dt=new Date(dayIso+'T00:00:00');
  const isWeekend=dt.getDay()===0||dt.getDay()===6;
  const isToday=dayIso===todayStr;
  const rowClsExtra=(isToday?' is-today':'')+(isWeekend?' is-weekend':'');

  if(!list.length){
   const blankId='blank:'+dayIso;
   rowsChunks.push(`<tr data-prod-row="${esc(blankId)}" class="excel-row excel-blank-row${rowClsExtra}">
    <td class="excel-date-cell"><span class="excel-date-txt">${esc(dayIso)}</span>${canEditSheet?`<button type="button" class="excel-row-add" title="在该日追加一行" data-action="prod-add-day-row:${esc(dayIso)}">+</button>`:''}</td>
    <td>${canEditSheet?`<input type="text" class="excel-cell-input" data-prod-cell="projectName" list="prod-clients-dl" placeholder="" maxlength="120">`:''}</td>
    <td>${canEditSheet?`<input type="number" class="excel-cell-input is-num" data-prod-cell="quantity" step="any" min="0" max="500" placeholder="">`:''}</td>
    <td>${canEditSheet?`<input type="text" class="excel-cell-input" data-prod-cell="taskType" list="prod-types-dl" placeholder="" maxlength="60">`:''}</td>
    <td>${canEditSheet?`<input type="number" class="excel-cell-input is-num" data-prod-cell="weight" step="0.05" min="0" max="10" placeholder="">`:''}</td>
    <td class="excel-sub-cell" data-prod-points-cell></td>
    <td class="excel-ops-cell"></td>
   </tr>`);
   continue;
  }

  list.forEach((raw,idx)=>{
   const d=prodSheetDrafts.get(raw.id)||raw;
   const dirty=prodSheetDrafts.has(raw.id);
   const isNew=Boolean(raw.isNew);
   const q=Number(d.quantity||0);
   const w=Number(d.weight||0);
   const pts=prodRoundPts(q*w);
   if(String(d.projectName||'').trim()||q>0){
    itemCount+=1;
    totalQty=prodRoundPts(totalQty+q);
    totalPts=prodRoundPts(totalPts+pts);
   }
   const isFirstOfDay=idx===0;
   const doneCls=d.isCompleted?' is-completed':'';
   rowsChunks.push(`<tr data-prod-row="${esc(raw.id)}" class="excel-row${isFirstOfDay?' is-day-start':' is-day-cont'}${rowClsExtra}${doneCls}${isNew?' is-new':''}${dirty?' is-dirty':''}">
    <td class="excel-date-cell">${isFirstOfDay?`<span class="excel-date-txt">${esc(dayIso)}</span>${canEditSheet?`<button type="button" class="excel-row-add" title="在该日追加一行" data-action="prod-add-day-row:${esc(dayIso)}">+</button>`:''}`:'<span class="excel-date-cont"></span>'}</td>
    <td class="excel-proj-cell">${canEditSheet?`<input type="text" class="excel-cell-input" data-prod-cell="projectName" list="prod-clients-dl" value="${esc(d.projectName||'')}" maxlength="120" title="单击编辑，双击标记已完成变绿">`:`<span>${esc(d.projectName||'')}</span>`}</td>
    <td>${canEditSheet?`<input type="number" class="excel-cell-input is-num" data-prod-cell="quantity" value="${q?String(q):''}" step="any" min="0" max="500">`:`<span class="excel-num-txt">${q||''}</span>`}</td>
    <td>${canEditSheet?`<input type="text" class="excel-cell-input" data-prod-cell="taskType" list="prod-types-dl" value="${esc(d.taskType||'')}" maxlength="60">`:`<span>${esc(d.taskType||'')}</span>`}</td>
    <td>${canEditSheet?`<input type="number" class="excel-cell-input is-num" data-prod-cell="weight" value="${w?String(w):''}" step="0.05" min="0" max="10">`:`<span class="excel-num-txt">${w||''}</span>`}</td>
    <td class="excel-sub-cell" data-prod-points-cell>${pts>0?pts:(String(d.projectName||'').trim()?'0':'')}</td>
    <td class="excel-ops-cell">${canEditSheet?`<button type="button" class="excel-row-del" title="删除此行" data-action="prod-sheet-delete-row:${esc(raw.id)}">×</button>`:''}</td>
   </tr>`);
  });
 }

 const bonusYuan=targetPts>0?((totalPts/targetPts)*poolYuan).toFixed(2):'0.00';
 const clientsList=visibleClients().filter(c=>c.stage==='已成交'||c.stage==='已停投').sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
 const clientsDl=`<datalist id="prod-clients-dl">${clientsList.map(c=>`<option value="${esc(c.name)}"></option>`).join('')}</datalist>`;
 const typesDl=`<datalist id="prod-types-dl">${MATERIAL_TYPE_SUGGESTIONS.map(t=>`<option value="${esc(t)}"></option>`).join('')}</datalist>`;
 const draftCnt=prodSheetDrafts.size+prodDeletedIds.size;

 return heading('','素材统计表',`与原 Excel 表格一致：按日填写「项目 · 数量 · 类型 · 基数」，自动汇总工分与当月奖金（/${targetPts}×${poolYuan}）。`,
  `<button type="button" class="btn" aria-label="上月" data-action="prod-month-prev">‹</button><select class="filter" data-prod-month aria-label="选择统计月份">${months.map(m=>`<option value="${esc(m)}" ${m===activeMonth?'selected':''}>${esc(m)}</option>`).join('')}</select><button type="button" class="btn" aria-label="下月" data-action="prod-month-next">›</button>`+
  `<button type="button" class="btn" data-action="prod-toggle-all-days">${prodShowAllDays?'仅看已填日期':'显示整月日期'}</button>`+
  `${canEditSheet?`<button type="button" class="btn" data-action="prod-paste-open">📋 粘贴 Excel</button>`:''}`+
  `<button type="button" class="btn" data-action="prod-export-csv">导出 CSV</button>`+
  `${canEditSheet?`<button type="button" class="btn ${draftCnt?'primary':''}" data-action="prod-sheet-save-all" ${draftCnt?'':'disabled'}>${draftCnt?`保存 (${draftCnt})`:'已同步'}</button>`:''}`+
  `<a class="btn" href="/my/">我的业绩 →</a>`)+
  `${clientsDl}${typesDl}`+
  `<section class="panel excel-sheet-panel">
   <div class="excel-sheet-bar">
    <div class="excel-sheet-tabs" role="tablist" aria-label="剪辑师工作表">${sheetTabs||'<span class="sub">暂无剪辑成员</span>'}</div>
    <span id="prod-save-status" class="excel-save-status">${locked?'本月已锁账（只读）':(canEditSheet?'✓ 自动保存已开启 · 双击「项目」名称可标记已完成变绿':'只读查看模式')}</span>
   </div>
   <div class="excel-sheet-wrap">
    <table class="excel-sheet-table">
     <thead>
      <tr>
       <th class="col-date">日期</th>
       <th class="col-proj">项目</th>
       <th class="col-qty">数量</th>
       <th class="col-type">类型</th>
       <th class="col-weight">基数</th>
       <th class="col-sub">小计</th>
       <th class="col-ops"></th>
      </tr>
     </thead>
     <tbody>${rowsChunks.join('')||`<tr><td colspan="7" class="empty">${canEditSheet?'本月暂无记录，点击上方「显示整月日期」或「📋 粘贴 Excel」开始填写。':'本月暂无素材统计记录（当前为只读/已锁账状态）。'}</td></tr>`}</tbody>
     <tfoot>
      <tr class="excel-summary-row">
       <td>本月汇总</td>
       <td id="excel-foot-cnt">共 ${itemCount} 项</td>
       <td id="excel-foot-qty" class="is-num">${totalQty||0}</td>
       <td class="excel-formula-label">/${targetPts}*${poolYuan}=</td>
       <td id="excel-foot-pts" class="excel-total-pts">${totalPts}</td>
       <td id="excel-foot-amt" class="excel-total-amt">¥${bonusYuan}</td>
       <td></td>
      </tr>
     </tfoot>
    </table>
   </div>
  </section>`;
}

const praiseTags=['🔥 救火大师','🎯 交付稳','🤝 神助攻','💡 好创意','⚡ 响应快','❤️ 超耐心'];
const praiseSeenKey='zl-praise-seen-'+location.host;
const celebrationTitles={won:'🎉 新签成交',receipt:'💰 服务费收齐',delivery:'🏆 月度交付 100%',blocker:'🛠️ 卡点攻克'};
const praiseCommentImageLimit=3;
let praiseState=null,praiseLastFetch=0,pendingFlowerTo=null,praiseBannerTimer=null;
let praiseMonth='',praiseWallTag='',praiseWallNoteOnly=false,praiseWallExpanded=false,praiseHistoryState=null;
const openFlowerComments=new Set();
const flowerCommentDrafts=new Map();
function praiseApi(path,payload){
 return fetch('/api/praise'+path,payload===undefined?{cache:'no-store'}:{
  method:'POST',
  headers:{'Content-Type':'application/json','X-YHWork-Edit':'public-workspace'},
  body:JSON.stringify(payload)
 }).then(async r=>{const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'请求失败');return d});
}
function getFlowerDraft(flowerId){
 let d=flowerCommentDrafts.get(flowerId);
 if(!d){d={text:'',files:[],submitting:false};flowerCommentDrafts.set(flowerId,d)}
 return d;
}
function canDeleteFlowerComment(c){
 const actor=currentActor();
 if(!isStaffAuth())return Boolean(actor||authAccount()?.role==='editor');
 return Boolean(actor&&c.authorId===actor);
}
function renderFlowerCommentImages(imageIds=[]){
 if(!imageIds.length)return '';
 return `<div class="flower-comment-images">${imageIds.map((id,i)=>{
  const url=window.ZL_CLOUD?'/api/images?id='+encodeURIComponent(id):'';
  const source=url?`href="${url}"`:`data-demo-image="${esc(id)}"`;
  return `<button type="button" class="flower-comment-thumb image-preview-button" data-attachment-image="${esc(id)}" data-attachment-title="评论配图 ${i+1}" ${url?'':source} aria-label="查看大图 ${i+1}"><img ${url?`src="${url}"`:''} alt="评论配图 ${i+1}" loading="lazy"></button>`;
 }).join('')}</div>`;
}
function renderFlowerCommentsBlock(flower){
 const comments=flower.comments||[];
 const isOpen=openFlowerComments.has(flower.id);
 if(!comments.length&&!isOpen)return '';
 const listHtml=comments.length?`<div class="flower-comments-list">${comments.map(c=>{
  const name=person(c.authorId);
  return `<div class="flower-comment-row" id="flower-comment-${esc(c.id)}">
   <span class="avatar mini">${esc(Array.from(name)[0]||'员')}</span>
   <div class="flower-comment-body">
    <div class="flower-comment-head"><b>${esc(name)}</b><time>${formatDate(c.createdAt,true)}</time>${canDeleteFlowerComment(c)?`<button type="button" class="link danger-link flower-comment-del" data-action="delete-flower-comment:${esc(c.id)}:${esc(flower.id)}">删除</button>`:''}</div>
    ${c.content?`<p class="flower-comment-text">${esc(c.content)}</p>`:''}
    ${renderFlowerCommentImages(c.imageIds)}
   </div>
  </div>`;
 }).join('')}</div>`:'';
 if(!isOpen)return `<div class="flower-comments-block">${listHtml}</div>`;
 const draft=getFlowerDraft(flower.id);
 const previewsHtml=draft.files.length?`<div class="dropzone-previews">${draft.files.map((file,idx)=>{
  const objUrl=file._previewUrl||(file._previewUrl=URL.createObjectURL(file));
  return `<div class="dropzone-preview-item"><img src="${objUrl}" alt="${esc(file.name)}"><span>${esc(file.name)}</span><button type="button" class="dropzone-preview-rm" data-comment-file-rm="${idx}" data-flower-id="${esc(flower.id)}" aria-label="移除图片">×</button></div>`;
 }).join('')}</div>`:'';
 const actor=currentActor();
 const actorLabel=actor?person(actor):'未选操作人';
 return `<div class="flower-comments-block">
  ${listHtml}
  <div class="flower-comment-composer" data-flower-comment-composer="${esc(flower.id)}">
   <div class="flower-comment-composer-head"><span>以 <b>${esc(actorLabel)}</b> 身份评论</span><small>最多 ${praiseCommentImageLimit} 张图 · 支持拖拽或 Ctrl+V 粘贴截图</small></div>
   <textarea class="flower-comment-textarea" data-comment-input="${esc(flower.id)}" rows="2" maxlength="300" placeholder="写句评论或祝贺…">${esc(draft.text)}</textarea>
   <div class="file-dropzone is-compact" data-dropzone="comment-image" data-flower-id="${esc(flower.id)}">
    <label class="file-dropzone-trigger">
     <input class="file-dropzone-input" type="file" data-comment-image-input="${esc(flower.id)}" accept="image/jpeg,image/png,image/webp" multiple>
     <span class="file-dropzone-icon" aria-hidden="true">📷</span>
     <span class="file-dropzone-text"><strong>点击选图或拖入图片</strong><small>支持 JPG / PNG / WebP（${draft.files.length}/${praiseCommentImageLimit}）</small></span>
    </label>
    ${previewsHtml}
   </div>
   <div class="flower-comment-composer-actions">
    <button type="button" class="btn small" data-action="toggle-flower-comment:${esc(flower.id)}">收起</button>
    <button type="button" class="btn small primary" data-action="submit-flower-comment:${esc(flower.id)}"${draft.submitting?' disabled':''}>${draft.submitting?'正在发送…':'发送评论'}</button>
   </div>
  </div>
 </div>`;
}
function toggleFlowerComment(flowerId){
 if(openFlowerComments.has(flowerId))openFlowerComments.delete(flowerId);
 else openFlowerComments.add(flowerId);
 if(praiseHistoryState&&$('.praise-history-hero'))renderPersonFlowersDrawer();
 else render();
 if(openFlowerComments.has(flowerId)){
  requestAnimationFrame(()=>$(`[data-comment-input="${CSS.escape(flowerId)}"]`)?.focus());
 }
}
function appendCommentImages(flowerId,rawFiles){
 const files=[...(rawFiles||[])].filter(Boolean);
 if(!files.length)return;
 const draft=getFlowerDraft(flowerId);
 for(const file of files){
  if(!imageTypes.includes(file.type)||!file.size||file.size>attachmentMaxBytes){
   toast(`图片「${file.name||'粘贴截图'}」须为不超过 ${attachmentMaxMb} MB 的 JPG/PNG/WebP`);
   continue;
  }
  if(draft.files.length>=praiseCommentImageLimit){
   toast(`每条评论最多配 ${praiseCommentImageLimit} 张图`);
   break;
  }
  draft.files.push(file);
 }
 if(praiseHistoryState&&$('.praise-history-hero'))renderPersonFlowersDrawer();
 else render();
}
async function submitFlowerCommentAction(flowerId){
 const actor=currentActor();
 if(!actor)return chooseActor();
 const draft=getFlowerDraft(flowerId);
 const text=String(draft.text||'').trim();
 if(!text&&!draft.files.length)return toast('请填写评论内容或上传至少 1 张图片');
 if(draft.submitting)return;
 draft.submitting=true;
 if(praiseHistoryState&&$('.praise-history-hero'))renderPersonFlowersDrawer();else render();
 try{
  const imageIds=[];
  for(const file of draft.files)imageIds.push(await uploadImage(file));
  const res=await praiseApi('/comment',{
   flowerId,
   authorId:actor,
   content:text,
   imageIds,
   viewMonth:praiseMonth||''
  });
  for(const f of draft.files)if(f._previewUrl)try{URL.revokeObjectURL(f._previewUrl)}catch{}
  flowerCommentDrafts.delete(flowerId);
  openFlowerComments.delete(flowerId);
  if(res?.summary)praiseState=res.summary;
  if(praiseHistoryState&&$('.praise-history-hero'))await openPersonFlowers(praiseHistoryState.personId,praiseHistoryState.selectedMonth);
  else render();
  toast('💬 评论已发送');
 }catch(error){
  draft.submitting=false;
  toast(error.message||'发送评论失败');
  if(praiseHistoryState&&$('.praise-history-hero'))renderPersonFlowersDrawer();else render();
 }
}
async function deleteFlowerCommentAction(commentId){
 const actor=currentActor();
 try{
  const res=await praiseApi('/comment/delete',{id:commentId,actorId:actor||'',viewMonth:praiseMonth||''});
  if(res?.summary)praiseState=res.summary;
  if(praiseHistoryState&&$('.praise-history-hero'))await openPersonFlowers(praiseHistoryState.personId,praiseHistoryState.selectedMonth);
  else render();
  toast('已删除评论');
 }catch(error){
  toast(error.message||'删除失败');
 }
}
async function redeemPraiseRewardAction(targetMonth,personId,redeemedMeals){
 try{
  const res=await praiseApi('/reward/redeem',{
   month:targetMonth,
   personId,
   redeemedMeals:Number(redeemedMeals),
   viewMonth:praiseMonth||praiseState?.month||targetMonth
  });
  if(res?.summary)praiseState=res.summary;
  render();
  toast(Number(redeemedMeals)>0?`🍽️ 已更新 ${person(personId)} 的兑现进度（${redeemedMeals}/${res.entitledMeals} 顿）`:`已将 ${person(personId)} 的奖励改回待兑现`);
 }catch(error){
  toast(error.message||'更新核销状态失败');
 }
}
function canRetractFlower(f){
 if(!f||!currentActor()||f.fromId!==currentActor())return false;
 const win=(praiseState?.retractWindowSeconds||300)*1000;
 return Date.now()-Date.parse(f.createdAt)<=win;
}
function checkIncomingFlowers(){
 const actor=currentActor();
 if(!actor||!praiseState?.flowers?.length)return;
 let seen;
 try{seen=JSON.parse(localStorage.getItem(praiseSeenKey)||'null')}catch{seen=null}
 if(!Array.isArray(seen)){
  const cutoff=Date.now()-24*60*60*1000;
  seen=praiseState.flowers.filter(f=>Date.parse(f.createdAt)<cutoff).map(f=>f.id);
 }
 const seenSet=new Set(seen);
 const unseen=praiseState.flowers.filter(f=>f.toId===actor&&!seenSet.has(f.id));
 if(!unseen.length)return;
 for(const f of unseen)seenSet.add(f.id);
 try{localStorage.setItem(praiseSeenKey,JSON.stringify([...seenSet].slice(-500)))}catch{}
 if(!window.ZLNotifications)showPraiseBanner(unseen[0]);
}
function dismissPraiseBanner(){
 const el=$('#praise-banner');
 if(!el||el.classList.contains('is-leaving'))return;
 clearTimeout(praiseBannerTimer);
 if(prefersReducedMotion()){el.remove();return}
 el.classList.add('is-leaving');
 let done=false;
 const finish=()=>{if(done)return;done=true;el.remove()};
 el.addEventListener('transitionend',finish,{once:true});
 setTimeout(finish,200);
}
function showPraiseBanner(f){
 $('#praise-banner')?.remove();
 clearTimeout(praiseBannerTimer);
 const el=document.createElement('aside');
 el.id='praise-banner';
 el.className='praise-banner';
 el.setAttribute('role','status');
 el.innerHTML=`<div class="praise-banner-icon" aria-hidden="true">🌸</div>
  <div class="praise-banner-body">
   <strong>收到 ${esc(person(f.fromId))} 送来的小红花 · ${esc(f.tag)}</strong>
   ${f.note?`<p class="praise-note-quote">「${esc(f.note)}」</p>`:'<p>好合作值得被团队看见！</p>'}
  </div>
  <div class="praise-banner-actions">
   <button type="button" class="link" data-action="praise-wall">去看看</button>
   <button type="button" class="praise-banner-close" data-praise-dismiss="1" aria-label="关闭提醒">×</button>
  </div>`;
 document.body.append(el);
 praiseBannerTimer=setTimeout(dismissPraiseBanner,8500);
}
async function loadPraise(force=false,targetMonth=praiseMonth){
 if(!force&&Date.now()-praiseLastFetch<8000)return;
 praiseLastFetch=Date.now();
 try{
  const q=targetMonth?'?month='+encodeURIComponent(targetMonth):'';
  praiseState=await praiseApi(q);
  checkIncomingFlowers();
  if(['home','team'].includes(page)&&!$('.drawer')&&!syncDirtyForm())render();
 }catch{}
}
async function openPersonFlowers(personId,selectedMonth='all'){
 try{
  const q=`?personId=${encodeURIComponent(personId)}${selectedMonth&&selectedMonth!=='all'?'&month='+encodeURIComponent(selectedMonth):''}`;
  const data=await praiseApi('/history'+q);
  praiseHistoryState={...data,limit:15};
  renderPersonFlowersDrawer();
 }catch(error){
  toast(error.message||'加载红花记录失败');
 }
}
function renderPersonFlowersDrawer(){
 const d=praiseHistoryState;
 if(!d)return;
 const member=db.people.find(p=>p.id===d.personId);
 const memberName=member?.name||person(d.personId);
 const role=member?.role||'';
 const isChamp=(praiseState?.prevChampions||[]).includes(d.personId);
 const actor=currentActor();
 const alreadySent=Boolean(actor&&praiseState?.todaySentByPerson?.[actor]);
 const canSend=Boolean(!actor||actor!==d.personId)&&!alreadySent;
 const topTag=d.tagStats?.[0]||null;
 const heroHtml=`<div class="praise-history-hero">
  <div class="praise-history-id">
   <span class="avatar">${esc(memberName.slice(-1))}</span>
   <div class="praise-history-title">
    <div class="team-card-name-row"><strong>${esc(memberName)}</strong>${role?`<span class="team-compact-role">${esc(role)}</span>`:''}${isChamp?'<span class="champion-badge">👑 上月之星</span>':''}</div>
    <small class="sub">按月统计收到的每一朵小红花与具体夸赞</small>
   </div>
   ${canSend?`<button type="button" class="btn small flower-send-btn" data-action="open-flower:${esc(d.personId)}">🌸 给 TA 送花</button>`:''}
  </div>
  <div class="praise-history-stats">
   <div class="praise-stat-box"><span>累计收到</span><strong>${d.totalCount} 朵</strong></div>
   <div class="praise-stat-box"><span>本月收到</span><strong>${d.thisMonthCount} 朵</strong></div>
   <div class="praise-stat-box"><span>高频标签</span><strong>${topTag?`${esc(topTag.tag)} <small>×${topTag.count}</small>`:'暂无'}</strong></div>
  </div>
 </div>`;

 const recentMonths=(d.monthlyStats||[]).slice(0,6).reverse();
 const maxMonthCount=Math.max(1,...recentMonths.map(m=>m.count));
 const barsHtml=recentMonths.length?`<div class="praise-month-bars" aria-label="近半年月度收花趋势">
  ${recentMonths.map(m=>`<button type="button" class="praise-month-bar-btn${d.selectedMonth===m.month?' is-active':''}" data-action="person-flowers-month:${esc(d.personId)}:${esc(m.month)}" title="${esc(m.month)} 收到 ${m.count} 朵">
   <span class="praise-month-bar-val">${m.count}</span>
   <span class="praise-month-bar-track"><i class="praise-month-bar-fill" style="height:${Math.max(16,Math.round(m.count/maxMonthCount*100))}%"></i></span>
   <span class="praise-month-bar-label">${Number(m.month.slice(5))}月</span>
  </button>`).join('')}
 </div>`:'';

 const tabsHtml=(d.monthlyStats||[]).length?`<div class="praise-month-tabs">
  <button type="button" class="praise-month-tab${d.selectedMonth==='all'?' is-active':''}" data-action="person-flowers-month:${esc(d.personId)}:all">全部 (${d.totalCount})</button>
  ${d.monthlyStats.map(m=>`<button type="button" class="praise-month-tab${d.selectedMonth===m.month?' is-active':''}" data-action="person-flowers-month:${esc(d.personId)}:${esc(m.month)}">${m.month.slice(0,4)}年${Number(m.month.slice(5))}月 (${m.count})</button>`).join('')}
 </div>`:'';

 const tagsHtml=d.tagStats?.length?`<div class="praise-history-tags">${d.tagStats.map(t=>`<span class="flower-count-pill">${esc(t.tag)} <b>×${t.count}</b></span>`).join('')}</div>`:'';

 const monthCountMap=new Map((d.monthlyStats||[]).map(m=>[m.month,m.count]));
 const visible=(d.flowers||[]).slice(0,d.limit||15);
 let lastGroup='';
 const listHtml=visible.length?visible.map(f=>{
  const groupHead=d.selectedMonth==='all'&&f.month!==lastGroup
   ?(lastGroup=f.month,`<div class="praise-history-group-head"><span>${f.month.slice(0,4)} 年 ${Number(f.month.slice(5))} 月</span><small>${monthCountMap.get(f.month)||0} 朵</small></div>`)
   :'';
  return groupHead+`<div class="praise-history-item" id="drawer-flower-item-${esc(f.id)}">
   <div class="praise-wall-head"><b>🌸 ${esc(person(f.fromId))}</b><span>送给 ${esc(memberName)}</span><span class="pill orange">${esc(f.tag)}</span><time>${formatDate(f.createdAt,true)}</time><button type="button" class="flower-comment-toggle-btn${openFlowerComments.has(f.id)?' is-active':''}" data-action="toggle-flower-comment:${esc(f.id)}">💬 评论${f.commentCount?` (${f.commentCount})`:''}</button>${canRetractFlower(f)?`<button type="button" class="link danger-link" data-action="retract-flower:${esc(f.id)}">撤回</button>`:''}</div>
   ${f.note?`<p class="praise-note-quote">「${esc(f.note)}」</p>`:''}
   ${renderFlowerCommentsBlock(f)}
  </div>`;
 }).join(''):'<div class="empty">这个月份还没有收到小红花记录</div>';

 const moreHtml=(d.flowers||[]).length>visible.length
  ? `<div class="praise-history-more"><button type="button" class="btn small" data-action="person-flowers-more">展开更多（还有 ${d.flowers.length-visible.length} 条）</button></div>`
  : '';

 modal(`${memberName} 的红花记录`,heroHtml+barsHtml+tabsHtml+tagsHtml+`<div class="praise-history-list">${listHtml}</div>`+moreHtml,true,'','',{isSheet:true});
}
async function postCelebration(cel){
 if(!celebrationTitles[cel.type])return;
 try{
  const res=await praiseApi('/celebration',{
   type:cel.type,
   eventKey:cel.key,
   month:month,
   clientId:cel.clientId||'',
   clientName:cel.clientName||'',
   actorId:cel.actorId||'',
   actorName:cel.actorId?person(cel.actorId):'',
   title:cel.title||celebrationTitles[cel.type],
   message:cel.message
  });
  if(res?.summary){
   praiseState=res.summary;
   if(['home','team'].includes(page)&&!$('.drawer'))render();
  }
 }catch{}
}
function openFlowerModal(presetToId=''){
 const actor=currentActor();
 if(!actor){pendingFlowerTo=presetToId||'';return chooseActor();}
 if(praiseState?.todaySentByPerson?.[actor])return toast('今天已经送出小红花啦，明天再来夸夸同事吧');
 const choices=db.people.filter(p=>p.id!==actor);
 if(!choices.length)return toast('暂无其他团队成员可送花');
 const target=choices.some(p=>p.id===presetToId)?presetToId:choices[0].id;
 const tags=praiseState?.tags||praiseTags;
 modal('🌸 送出一朵小红花',`<p class="notice">以 <b>${esc(person(actor))}</b> 身份送出。每人每天可送 1 朵，送出后 5 分钟内可撤回重送。</p>`+
  form(
   selectField('送给同事 *','toId',options(choices.map(p=>({value:p.id,label:`${p.name}（${p.role}）`})),target),'praise-to')+
   `<fieldset class="field full praise-tag-fieldset"><legend>选 1 个夸夸标签 *</legend><div class="praise-tag-chips">${tags.map((t,i)=>`<label class="praise-tag-chip"><input type="radio" name="tag" value="${esc(t)}" ${i===0?'checked':''}><span>${esc(t)}</span></label>`).join('')}</div></fieldset>`+
   field('写一句具体夸赞（选填，最多 60 字）','note','','text','maxlength="60" placeholder="例如：昨晚临时改片子救场太给力了！"', 'praise-note'),
   'praise-flower','送出小红花'
  ));
}
async function submitFlowerForm(data){
 const actor=currentActor();
 if(!actor)return toast('请先选择当前操作人');
 try{
  const res=await praiseApi('/flower',{fromId:actor,toId:data.toId,tag:data.tag,note:(data.note||'').trim()});
  praiseState=res.summary;
  close({force:true});
  render();
  toast(`🌸 小红花已送达 ${person(data.toId)}，好合作值得被看见`);
 }catch(error){
  toast(error.message);
 }
}
async function retractFlowerAction(id){
 const actor=currentActor();
 if(!actor)return toast('请先选择当前操作人');
 try{
  const res=await praiseApi('/flower/retract',{id,actorId:actor});
  praiseState=res.summary;
  render();
  if(praiseHistoryState&&$('.praise-history-hero'))void openPersonFlowers(praiseHistoryState.personId,praiseHistoryState.selectedMonth);
  toast('已撤回这朵小红花，可以重新选择送给谁啦');
 }catch(error){
  toast(error.message);
  void loadPraise(true);
 }
}
async function clapCelebrationAction(celebrationId){
 const actor=currentActor();
 if(!actor)return chooseActor();
 try{
  const res=await praiseApi('/clap',{celebrationId,actorId:actor});
  praiseState=res.summary;
  render();
  if(res.clapped)toast('👏 已为这条喜报鼓掌');
 }catch(error){
  toast(error.message);
 }
}
function homePraiseCard(){
 if(!praiseState){
  return `<section class="panel home-praise"><div class="panel-head"><div><h2>🌸 今日小红花</h2><small>每天 1 朵小红花，好合作值得被看见</small></div><button class="link" data-action="praise-wall">荣誉榜 →</button></div><div class="empty">正在加载今日小红花…</div></section>`;
 }
 const actor=currentActor();
 const sent=actor?praiseState.todaySentByPerson?.[actor]:null;
 const myCount=actor?(praiseState.monthCounts?.[actor]||0):0;
 const statusHtml=!actor
  ? `<button type="button" class="btn small primary" data-action="open-flower:">🌸 送出今日小红花</button><span class="sub">选定操作人即可每日夸夸 1 位同事</span>`
  : sent
   ? `<span class="praise-sent-pill">今日已送给 <b>${esc(person(sent.toId))}</b> · ${esc(sent.tag)}</span>${canRetractFlower(sent)?`<button type="button" class="link" data-action="retract-flower:${esc(sent.id)}">撤回重送</button>`:''}`
   : `<button type="button" class="btn small primary" data-action="open-flower:">🌸 送出今日小红花</button><span class="sub">今天这 1 朵还没送出去哦</span>`;

 const flowers=(praiseState.flowers||[]).slice(0,5).map(f=>`<div class="praise-feed-item">
  <div class="praise-feed-main">
   <div class="praise-feed-head"><b>🌸 ${esc(person(f.fromId))} →</b><button type="button" class="link praise-person-link" data-action="person-flowers:${esc(f.toId)}">${esc(person(f.toId))}</button><span class="pill orange">${esc(f.tag)}</span><time>${formatDate(f.createdAt,true)}</time><button type="button" class="flower-comment-toggle-btn" data-action="go-flower-comment:${esc(f.id)}">💬 ${f.commentCount?f.commentCount:'评论'}</button></div>
   ${f.note?`<p class="praise-note-quote">「${esc(f.note)}」</p>`:''}
  </div>
 </div>`);
 const feed=flowers.join('')||'<div class="empty">还没有小红花动态，快送出今天第一朵吧！</div>';
 const medals=['🥇','🥈','🥉'];
 const top3Rows=(praiseState.top3||[]).slice(0,3);
 const top3Strip=top3Rows.length?`<div class="praise-mini-top3"><span class="praise-mini-label">🏆 本月红花人气榜</span>${top3Rows.map((r,idx)=>{
  const rank=r.rank||(idx+1);
  const mealTag=rank===1?'<em>🍜×2</em>':rank===2?'<em>🧋×1</em>':'';
  return `<button type="button" class="praise-mini-chip${rank===1?' is-first':''}" data-action="person-flowers:${esc(r.personId)}" title="点击查看 ${esc(person(r.personId))} 的红花记录">${medals[rank-1]||'🌸'} <b>${esc(person(r.personId))}</b> <small>${r.count} 朵</small>${mealTag}</button>`;
 }).join('')}<button type="button" class="link praise-mini-more" data-action="praise-wall">完整榜单 →</button></div>`:'';

 return `<section class="panel home-praise">
  <div class="panel-head"><div><h2>🌸 今日小红花</h2><small>每天 1 朵小红花 · 榜 1 获 2 顿饭/奶茶 · 榜 2 获 1 顿饭/奶茶</small></div><button class="link" data-action="praise-wall">进入红花榜 →</button></div>
  ${top3Strip}
  <div class="praise-today-strip">${statusHtml}${actor?`<button type="button" class="flower-count-pill is-clickable" data-action="person-flowers:${esc(actor)}">本月收到 ${myCount} 朵</button>`:''}</div>
  <div class="praise-feed">${feed}</div>
 </section>`;
}
function rewardStatusPill(w){
 const meals=w.entitledMeals||w.rewardMeals||0;
 if(!meals)return '';
 if(!w.settled)return `<span class="praise-reward-pill">${meals===2?'🍜':'🧋'} 预计获 ${meals} 顿饭/奶茶</span>`;
 const done=Number(w.redeemedMeals||0);
 if(done>=meals)return `<span class="praise-reward-pill is-done">✅ 已兑现 ${done}/${meals} 顿</span>`;
 if(done>0)return `<span class="praise-reward-pill is-partial">🍽️ 已兑 ${done}/${meals} 顿</span>`;
 return `<span class="praise-reward-pill is-pending">⏳ 待兑现 ${meals} 顿</span>`;
}
function rewardAdminButtons(w,monthKey){
 if(isStaffAuth()||!w.settled||!w.entitledMeals)return '';
 const meals=w.entitledMeals,done=Number(w.redeemedMeals||0);
 if(meals===1){
  const next=done>=1?0:1;
  return `<button type="button" class="mini-btn" data-action="redeem-praise-reward:${esc(monthKey)}:${esc(w.personId)}:${next}">${done>=1?'改回待兑现':'标记已兑现'}</button>`;
 }
 return `${done<meals?`<button type="button" class="mini-btn" data-action="redeem-praise-reward:${esc(monthKey)}:${esc(w.personId)}:${done+1}">+1 顿已请</button>`:''}${done>0?`<button type="button" class="mini-btn" data-action="redeem-praise-reward:${esc(monthKey)}:${esc(w.personId)}:${done-1}">撤回 1 顿</button>`:''}`;
}
function teamHonorPanel(){
 const ps=praiseState;
 const activeMonth=ps?.month||today().slice(0,7);
 const monthNum=Number(activeMonth.slice(5));
 const yearPrefix=activeMonth.slice(0,4)===today().slice(0,4)?'':activeMonth.slice(0,4)+' 年 ';
 const podiumRows=ps?.podium||ps?.top3||[];
 const tieCountByRank={};
 for(const item of podiumRows){const rk=item.rank||1;tieCountByRank[rk]=(tieCountByRank[rk]||0)+1;}
 const podium=podiumRows.length
  ? `<div class="praise-top3">${podiumRows.map((item,i)=>{
   const rank=item.rank||(i+1);
   const medalIcon=rank===1?'🥇':rank===2?'🥈':rank===3?'🥉':'🌸';
   const rankText=tieCountByRank[rank]>1?`${medalIcon} 并列第 ${rank} 名`:`${medalIcon} 第 ${rank} 名`;
   const adminBtns=rewardAdminButtons(item,activeMonth);
   return `<div class="praise-rank-card rank-${Math.min(3,rank)}">
    <button type="button" class="praise-rank-main" data-action="person-flowers:${esc(item.personId)}">
     <span class="praise-medal">${rankText}</span>
     <b>${esc(person(item.personId))}</b>
     <div class="praise-rank-score">🌸 <strong>${item.count}</strong> 朵</div>
     ${rewardStatusPill(item)}
     <span class="praise-rank-hint">查看收花记录 →</span>
    </button>
    ${adminBtns?`<div class="praise-rank-admin"><span>兑现操作</span><div class="praise-rank-admin-btns">${adminBtns}</div></div>`:''}
   </div>`;
  }).join('')}</div>`
  : '<div class="empty">这个月份还没有小红花记录，点击下方团队名单的「🌸 送花」开启团队鼓励吧！</div>';

 const actor=currentActor();
 const myReceived=actor?(ps?.monthCounts?.[actor]||0):0;
 const mySentDays=actor?(ps?.sentDaysByPerson?.[actor]||0):0;
 const prevAwards=ps?.prevMonthAwards;
 const prevWinners=prevAwards?.winners||[];
 const prevChamps=(ps?.prevChampions||[]).map(person).filter(n=>n!=='未分配');
 const prevRewardsBar=prevWinners.length?`<div class="praise-prev-rewards">
  <div class="praise-prev-rewards-title">🎁 上月（${Number((prevAwards.month||'').slice(5))} 月）获奖与兑现进度</div>
  <div class="praise-prev-rewards-list">${prevWinners.map(w=>`<span class="praise-prev-winner-chip"><b>${w.rank===1?'🥇':'🥈'} ${esc(person(w.personId))}</b><span>${w.count} 朵 · 应得 ${w.entitledMeals} 顿</span>${rewardStatusPill(w)}${rewardAdminButtons(w,prevAwards.month)}</span>`).join('')}</div>
 </div>`:'';
 const months=ps?.availableMonths?.length?ps.availableMonths:[activeMonth];
 const monthSelect=`<select class="praise-month-select" data-praise-month aria-label="选择红花榜统计月份">${months.map(ym=>`<option value="${esc(ym)}" ${ym===activeMonth?'selected':''}>${ym.slice(0,4)} 年 ${Number(ym.slice(5))} 月</option>`).join('')}</select>`;
 const myAction=actor&&!ps?.todaySentByPerson?.[actor]?'<button type="button" class="btn small primary" data-action="open-flower:">🌸 送出今日小红花</button>':'';

 return `<section class="panel team-honor-panel">
  <div class="panel-head"><div><h2>🌸 ${yearPrefix}${monthNum} 月红花人气榜</h2><small>按月统计收花排名，同票并列同享奖励，点击卡片可查看该成员全部收花历史与评论</small></div><div class="praise-honor-actions">${monthSelect}${myAction}</div></div>
  <div class="praise-rule-banner"><span>🎁 <strong>月度奖励规则：</strong>榜 1 获得 <strong>2 顿饭/奶茶</strong> · 榜 2 获得 <strong>1 顿饭/奶茶</strong>（同票并列同享，次月 1 日起由管理员标记兑现）</span></div>
  ${podium}
  ${prevRewardsBar}
  <div class="praise-my-strip">
   ${actor?`<span>我的该月统计：<button type="button" class="link" data-action="person-flowers:${esc(actor)}">收到 <b>${myReceived}</b> 朵</button> · 已送出 <b>${mySentDays}</b> 天</span>`:'<span>选定操作人可查看个人收花进度并送出今日小红花</span>'}
   ${prevChamps.length?`<span class="champion-badge">👑 上月榜 1：${esc(prevChamps.join('、'))}</span>`:''}
  </div>
 </section>`;
}
function teamPraiseWall(){
 const ps=praiseState;
 const activeMonth=ps?.month||today().slice(0,7);
 const monthNum=Number(activeMonth.slice(5));
 const allFlowers=ps?.flowers||[];
 const tagsInWall=[...new Set(allFlowers.map(f=>f.tag).filter(Boolean))];
 if(praiseWallTag&&!tagsInWall.includes(praiseWallTag))praiseWallTag='';
 const noteCount=allFlowers.filter(f=>Boolean(f.note)).length;
 const filtered=allFlowers.filter(f=>(!praiseWallTag||f.tag===praiseWallTag)&&(!praiseWallNoteOnly||Boolean(f.note)));
 const limit=praiseWallExpanded?filtered.length:8;
 const visible=filtered.slice(0,limit);

 const filtersHtml=allFlowers.length?`<div class="praise-wall-filters">
  <button type="button" class="praise-filter-chip${!praiseWallTag?' is-active':''}" data-action="praise-wall-tag:">全部 (${allFlowers.length})</button>
  ${tagsInWall.map(t=>`<button type="button" class="praise-filter-chip${praiseWallTag===t?' is-active':''}" data-action="praise-wall-tag:${esc(t)}">${esc(t)}</button>`).join('')}
  <button type="button" class="praise-filter-chip${praiseWallNoteOnly?' is-active':''}" data-action="praise-wall-note-only">💬 仅看有留言 (${noteCount})</button>
 </div>`:'';

 const list=visible.map(f=>`<div class="praise-wall-item" id="flower-item-${esc(f.id)}">
  <div class="praise-wall-head"><b>🌸 ${esc(person(f.fromId))}</b><span>送给</span><button type="button" class="link praise-person-link" data-action="person-flowers:${esc(f.toId)}">${esc(person(f.toId))}</button><span class="pill orange">${esc(f.tag)}</span><time>${formatDate(f.createdAt,true)}</time><button type="button" class="flower-comment-toggle-btn${openFlowerComments.has(f.id)?' is-active':''}" data-action="toggle-flower-comment:${esc(f.id)}">💬 评论${f.commentCount?` (${f.commentCount})`:''}</button>${canRetractFlower(f)?`<button type="button" class="link danger-link" data-action="retract-flower:${esc(f.id)}">撤回</button>`:''}</div>
  ${f.note?`<p class="praise-note-quote">「${esc(f.note)}」</p>`:''}
  ${renderFlowerCommentsBlock(f)}
 </div>`).join('')||`<div class="empty">${allFlowers.length?'当前筛选条件下暂无夸赞记录，试试切换标签吧！':'本月夸夸墙暂时还是空的，把今日小红花送给帮助过你的同事吧！'}</div>`;

 const moreHtml=filtered.length>8
  ? `<div class="praise-wall-more"><button type="button" class="btn small" data-action="praise-wall-toggle">${praiseWallExpanded?'收起，只看最近 8 条':`展开全部 ${filtered.length} 条记录`}</button></div>`
  : '';

 return `<section class="panel" id="praise-wall"><div class="panel-head"><div><h2>${monthNum} 月夸夸墙</h2><small>共 ${filtered.length} 条记录${filtered.length!==allFlowers.length?`（共 ${allFlowers.length} 条）`:''}，点击姓名看 TA 的全部历史</small></div></div>${filtersHtml}<div class="praise-wall-list">${list}</div>${moreHtml}</section>`;
}
function teamView(){
 const ps=praiseState;
 const actor=currentActor();
 const alreadySent=Boolean(actor&&ps?.todaySentByPerson?.[actor]);
 const monthCounts=ps?.monthCounts||{};
 const totalCounts=ps?.totalCounts||{};
 const prevChamps=new Set(ps?.prevChampions||[]);
 const compactRows=db.people.map(p=>{
  const isChamp=prevChamps.has(p.id);
  const count=monthCounts[p.id]||0;
  const total=totalCounts[p.id]??count;
  const isSelf=actor===p.id;
  return `<div class="team-compact-row">
   <div class="team-compact-person">
    <button type="button" class="team-person-trigger" data-action="person-flowers:${esc(p.id)}" title="查看 ${esc(p.name)} 的红花历史记录">
     <span class="avatar small">${esc(p.name.slice(-1))}</span>
     <b>${esc(p.name)}</b>
    </button>
    <span class="team-compact-role">${esc(p.role)}</span>
    ${isChamp?'<span class="champion-badge">👑 上月之星</span>':''}
   </div>
   <div class="team-compact-right">
    <button type="button" class="flower-count-pill is-clickable" data-action="person-flowers:${esc(p.id)}" title="按月查看 ${esc(p.name)} 的收花记录">🌸 本月 ${count}${total>count?` · 累计 ${total}`:''} 朵</button>
    ${isSelf?'':`<button type="button" class="btn small flower-send-btn" data-action="open-flower:${esc(p.id)}"${alreadySent?' disabled title="今日已送出小红花"':''}>${alreadySent?'🌸 今日已送':'🌸 送花'}</button>`}
    <button type="button" class="link" data-action="edit-person:${p.id}">编辑</button>
   </div>
  </div>`;
 }).join('');
 return heading('','红花榜','每月 1 日重置当月计数，支持按月回看每个人的全部红花记录与留言。',btn(ico('plus')+'添加成员','new-person'))+
  teamHonorPanel()+
  teamPraiseWall()+
  `<section class="panel team-roster-panel">
   <div class="panel-head"><div><h2>团队名单</h2><small>共 ${db.people.length} 位成员 · 点击成员名字或花朵数查看历史记录</small></div>${btn(ico('plus')+'添加成员','new-person',true)}</div>
   <div class="team-compact-list">${compactRows}</div>
  </section>
  <details class="panel team-backup-details">
   <summary>数据备份导出</summary>
   <div class="team-backup-body"><small>可导出完整 JSON 备份。</small>${btn('导出数据备份','export')}</div>
  </details>`;
}
const milestoneLines={
 lead:['新机会入库，祝跟进顺利！','又多了一位意向客户，稳步推进中','新线索已建档，期待好消息'],
 handoff:['信息已对齐，交接顺畅，运营正式接棒！','交接完成，辛苦前后场配合，准备开干','资料齐活，项目顺利进入执行阶段'],
 setup:['账号基建全部就位，可以正式起航了','资质与账号已搭好，起步稳稳的','开户搭建完成，准备进入内容生产'],
 shoot:['拍摄档期已敲定，期待成片！','时间地点都落定了，提前祝拍摄顺利','排期落袋，拍摄筹备可以跑起来了'],
 delivery:['本月交付 100% 达成，太靠谱了！','全额按期交付完成，辛苦这段时间的打磨','本月任务圆满收官，给你点个大大的赞'],
 receipt:['本月服务费已全额到账，漂亮！','款项圆满收齐，辛苦跟进与交付的每一位','回款 100% 落袋，继续保持好势头！'],
 blocker:['卡点顺利打通，行动力满分！','问题已解决，项目重新全速前进','难关已过，辛苦沟通协调']
};
const milestoneStorage=KEY+'-milestones';
const savedToast='已保存';
function milestoneSeen(){
 try{const saved=JSON.parse(localStorage.getItem(milestoneStorage)||'[]');return Array.isArray(saved)?saved:[]}
 catch{return []}
}
function milestone(type,c,scope='',label=''){
 const key=[type,c.id,scope].join(':');
 if(milestoneSeen().includes(key))return null;
 const lines=milestoneLines[type];
 const seller=c.owner?db.people.find(p=>p.id===c.owner)?.name:'';
 const wonLines=seller
  ?[`漂亮！恭喜 ${seller} 成功签下新客户`,`喜报！${seller} 再下一城，辛苦了`,'签约达成，欢迎新客户加入！']
  :['漂亮！成功签下新客户','喜报！团队再下一城，辛苦了','签约达成，欢迎新客户加入！'];
 const line=type==='won'?wonLines[Math.floor(Math.random()*wonLines.length)]:lines[Math.floor(Math.random()*lines.length)];
 const actorId=type==='won'?(c.owner||currentActor()):(operationsOwner(c)||c.owner||currentActor());
 return {key,type,clientId:c.id,clientName:c.name,actorId,title:celebrationTitles[type]||'',message:[c.name,label,line].filter(Boolean).join(' · '),fireworks:type==='won'||type==='receipt'};
}
function updateOnboardingProgress(input){
 if(input.dataset.setupField!=='status'||!taskStatuses.includes(input.value))return;
 const c=client(input.dataset.setupClient);
 if(!c||c.deletedAt)return;
 const tasks=editOnboarding(c),step=tasks[Number(input.dataset.setupIndex)];
 if(!step)return;
 const isComplete=list=>{const req=list.filter(task=>task.status!=='不需要');return req.length>0&&req.every(task=>task.status==='已完成')};
 const wasComplete=isComplete(tasks);
 step.status=input.value;
 const celebration=!wasComplete&&isComplete(tasks)?milestone('setup',c):null;
 if(save({celebration})){
  const openSetup=input.closest?.('.new-customer-setup');
  if(openSetup?.closest('.drawer')){
   const index=input.dataset.setupIndex;
   const parent=openSetup.parentElement;
   openSetup.outerHTML=onboardingView(c);
   (parent.querySelector(`details[open] [data-setup-index="${index}"]`)||parent.querySelector('summary'))?.focus({preventScroll:true});
  }
  render();if(!celebration)toast('已更新首次开通，后续月份自动沿用');
 }
}
function showMilestone(celebration){
 const seen=milestoneSeen();
 if(seen.includes(celebration.key))return false;
 try{localStorage.setItem(milestoneStorage,JSON.stringify([...seen,celebration.key].slice(-500)))}catch{}
 toast(celebration.message,true);
 if(celebration.fireworks)playMilestoneFireworks();
 if(celebrationTitles[celebration.type])void postCelebration(celebration);
 return true;
}
function playMilestoneFireworks(){
 if(typeof window.matchMedia!=='function'||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 $('#milestone-fireworks')?.remove();
 const canvas=document.createElement('canvas');
 const ctx=canvas.getContext('2d');
 if(!ctx)return;
 canvas.id='milestone-fireworks';
 canvas.setAttribute('aria-hidden','true');
 document.body.append(canvas);
 const {width,height}=canvas.getBoundingClientRect();
 const scale=Math.min(window.devicePixelRatio||1,2);
 canvas.width=width*scale;
 canvas.height=height*scale;
 ctx.scale(scale,scale);
 ctx.lineCap='round';

 const radius=Math.min(height*.36,width*.21,170);
 const shells=[
  {x:.24,y:.43,delay:0,color:'#ffc45d',drift:.045},
  {x:.70,y:.47,delay:200,color:'#ff78ba',drift:-.045},
  {x:.48,y:.35,delay:460,color:'#8bdcff',drift:.025}
 ].map(shell=>({...shell,sparks:Array.from({length:54},(_,i)=>{
  const angle=i*Math.PI*2/54+(Math.random()-.5)*.09;
  const speed=radius*(.48+Math.random()*.66);
  return {vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed,life:.8+Math.random()*.58,white:i%6===0};
 })}));
 const launchTime=530,start=performance.now();
 function draw(now){
  if(!canvas.isConnected)return;
  const elapsed=now-start;
  if(elapsed>=2450){canvas.remove();return}
  ctx.clearRect(0,0,width,height);
  for(const shell of shells){
   const age=elapsed-shell.delay;
   if(age<0)continue;
   const x=width*shell.x,y=height*shell.y;
   ctx.strokeStyle=shell.color;
   ctx.fillStyle=shell.color;
   ctx.shadowColor=shell.color;
   if(age<launchTime){
    const t=age/launchTime,tail=Math.max(0,t-.14);
    const position=u=>[x+width*shell.drift*(1-u),y+(height-y)*(1-u)**1.2];
    const head=position(t);
    ctx.globalAlpha=.9;
    ctx.shadowBlur=12;
    ctx.lineWidth=2.1;
    ctx.beginPath();
    ctx.moveTo(...position(tail));
    ctx.lineTo(...head);
    ctx.stroke();
    ctx.fillStyle='#fff9e9';
    ctx.beginPath();
    ctx.arc(...head,2.5,0,Math.PI*2);
    ctx.fill();
    continue;
   }
   const t=(age-launchTime)/1000;
   const expansion=u=>1-Math.exp(-2.4*u);
   const gravity=radius*.20;
   ctx.shadowBlur=8;
   for(const spark of shell.sparks){
    if(t>=spark.life)continue;
    const tail=Math.max(0,t-.12);
    const headX=x+spark.vx*expansion(t),headY=y+spark.vy*expansion(t)+gravity*t*t;
    ctx.globalAlpha=(1-t/spark.life)**1.15;
    ctx.strokeStyle=spark.white?'#fff8df':shell.color;
    ctx.lineWidth=spark.white?2.1:1.45;
    ctx.beginPath();
    ctx.moveTo(x+spark.vx*expansion(tail),y+spark.vy*expansion(tail)+gravity*tail*tail);
    ctx.lineTo(headX,headY);
    ctx.stroke();
   }
   if(t<.18){
    ctx.globalAlpha=(1-t/.18)*.72;
    ctx.fillStyle='#fff9e9';
    ctx.beginPath();
    ctx.arc(x,y,2+10*t/.18,0,Math.PI*2);
    ctx.fill();
   }
  }
  requestAnimationFrame(draw);
 }
 requestAnimationFrame(draw);
}
function toast(t,celebration=false){
 const opts=celebration&&typeof celebration==='object'?celebration:null;
 const milestone=celebration===true;
 if(!milestone&&!opts?.onUndo&&syncQueue.length&&(t===savedToast||t.startsWith('已')))t='修改已暂存，正在同步…';
 const tone=milestone?'toast-milestone':typeof celebration==='string'?`toast-${celebration}`:/失败|冲突|无法|不能|错误|已被|超出|最多|须在|须为|无效/.test(t)?'toast-error':/^请|暂存|正在同步|尚未|暂无|已移入回收站|无需拍摄|核对/.test(t)?'toast-warn':/^已|完成|恢复|成功/.test(t)?'toast-ok':'';
 const el=$('#toast');
 if(!el)return;
 const wasVisible=el.classList.contains('is-visible');
 el.className=`${tone} is-visible${opts?.onUndo?' has-action':''}`;
 if(opts?.onUndo){
  window._toastUndoFn=opts.onUndo;
  el.innerHTML=`<span>${esc(t)}</span><button type="button" class="toast-undo-btn" data-toast-undo="1">${esc(opts.undoLabel||'撤销')}</button>`;
 }else{
  window._toastUndoFn=null;
  el.textContent=t;
 }
 try{if(el.hasAttribute('popover')&&!el.matches(':popover-open'))el.showPopover()}catch{}
 if(wasVisible&&!prefersReducedMotion()){
  el.classList.remove('is-bump');
  requestAnimationFrame(()=>el.classList.add('is-bump'));
 }
 clearTimeout(window.toastTimer);
 const dur=opts?.duration||(milestone?5600:4200);
 window.toastTimer=setTimeout(()=>{el.classList.remove('is-visible','is-bump','has-action');window._toastUndoFn=null;try{if(el.hasAttribute('popover')&&el.matches(':popover-open'))el.hidePopover()}catch{}},dur);
}
let returnFocus,returnToClientDetail,modalCloseTimer=0,drawerWideMqBound=false;
function ensureDrawerViewportSync(){
 if(drawerWideMqBound||!window.matchMedia)return;
 drawerWideMqBound=true;
 window.matchMedia('(min-width: 1200px)').addEventListener('change',e=>{
  const bg=$('#overlay .modal-bg.side-docked');
  const drawer=$('#overlay .drawer');
  if(!bg||!drawer)return;
  if(!e.matches){
   document.body.style.overflow='hidden';
   drawer.setAttribute('aria-modal','true');
  }else{
   document.body.style.overflow='';
   drawer.setAttribute('aria-modal','false');
  }
 });
}
function modal(title,body,wide=false,foot='',reader='',{sideDocked=false,stepperHtml='',isSheet=false}={}){
 clearTimeout(modalCloseTimer);
 modalCloseTimer=0;
 ensureDrawerViewportSync();
 const activeElement=document.activeElement;
 const previous=$('.drawer');
 if(!previous?.contains?.(activeElement))returnFocus=activeElement;
 if(previous?.dataset?.clientSheet&&!isSheet){
  returnToClientDetail={id:previous.dataset.clientSheet,tab:clientDetailTab,fromService:Boolean(previous.dataset.serviceSheet),fromSales:Boolean(previous.dataset.salesSheet),followUpMonth:previous.dataset.followUpMonth,scrollTop:$('.drawer.sheet > .drawer-body')?.scrollTop||0};
 }
 const returnLabel=page==='home'?'返回总览':'返回列表';
 const closeButton=reader?`<button class="btn reading-back" type="button" data-action="close"><span aria-hidden="true">‹</span> ${returnLabel}</button>`:
  '<button class="close" type="button" aria-label="关闭窗口" data-action="close">×</button>';
 const head=`<div class="drawer-head"><h2>${isSheet||foot||reader?esc(title):title}</h2><div class="drawer-head-tools">${stepperHtml}${closeButton}</div></div>`;
 const hasSheet=isSheet||Boolean(foot);
 const content=hasSheet?head+`<div class="drawer-body">${body}</div><div class="drawer-foot"${foot?'':' hidden'}>${foot}</div>`:head+body;
 const docked=sideDocked&&window.innerWidth>=1200;
 $('#overlay').innerHTML=`<div class="modal-bg${docked?' side-docked':''}"><section class="drawer ${wide?'wide':''}${hasSheet?' sheet':''}${reader?` reading-drawer reading-${reader}`:''}" role="dialog" aria-modal="${docked?'false':'true'}" aria-label="${esc(title)}" tabindex="-1">${content}</section></div>`;
 document.body.style.overflow=docked?'':'hidden';
 showDemoImages($('#overlay'));
 syncActiveClientHighlight();
 $('.drawer').focus();
 if(reader){
  const height=$('.reading-drawer .drawer-head')?.offsetHeight;
  if(height) $('.reading-drawer').style.setProperty('--reading-header',`${height}px`);
 }
}
function close(opts={}){
 const dirtyForm=$('.drawer form[data-form-dirty="1"]');
 const existingGuard=$('#drawer-dirty-guard');
 if(!opts?.force&&dirtyForm){
  if(!existingGuard){
   const drawer=$('.drawer');
   const bar=document.createElement('div');
   bar.id='drawer-dirty-guard';
   bar.className='drawer-dirty-guard';
   bar.setAttribute('role','alert');
   bar.innerHTML=`<span>表单还有未保存的内容，再次点关闭 / Esc 将放弃修改</span><div class="actions"><button type="button" class="btn small" data-action="dismiss-dirty-guard">继续编辑</button><button type="button" class="btn small danger" data-action="force-close">放弃并关闭</button></div>`;
   const targetBody=$('.drawer.sheet > .drawer-body')||drawer;
   const head=$('.drawer > .drawer-head');
   if(drawer.classList.contains('sheet')&&targetBody){
    targetBody.prepend(bar);
    targetBody.scrollTop=0;
   }else if(head){
    head.insertAdjacentElement('afterend',bar);
   }else{
    drawer?.prepend(bar);
   }
   return;
  }
 }
 const back=returnToClientDetail,trigger=returnFocus;
 returnToClientDetail=null;
 pendingServiceQuick=null;
 pendingFlowerTo=null;
 composerExpanded=false;
 const finish=()=>{
  clearTimeout(modalCloseTimer);
  modalCloseTimer=0;
  $('#overlay').replaceChildren();document.body.style.overflow='';
  syncActiveClientHighlight();
  const customer=back&&client(back.id);
  if(customer&&!customer.deletedAt&&(!back.fromSales||!isArchiveStage(customer.stage))){
   detail(back.id,back.tab,back.fromService,back.followUpMonth);
   if(back.scrollTop){const body=$('.drawer.sheet > .drawer-body');if(body)body.scrollTop=back.scrollTop;}
   returnFocus=trigger;return;
  }
  const action=trigger?.dataset?.action;
  const replacement=action?[...($('#app').querySelectorAll?.('.compact-service-name,.kanban-card-title,.customer-billing-link,[data-sales-client] [data-action],[data-reading-trigger],[data-action^="edit-summary:"]')??[])].find(el=>el.dataset.action===action):null;
  (trigger?.isConnected?trigger:replacement)?.focus({preventScroll:true});
 };
 const bg=$('#overlay .modal-bg');
 if(!bg||opts?.instant||prefersReducedMotion()||(back&&client(back.id))){
  finish();
  return;
 }
 if(bg.classList.contains('is-closing'))return;
 bg.classList.add('is-closing');
 modalCloseTimer=setTimeout(finish,175);
}
function field(label,name,value='',type='text',extra=''){return `<div class="field"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" value="${esc(value)}" type="${type}" ${extra}></div>`}
function selectField(label,name,opts,id=name){return `<div class="field"><label for="f-${id}">${label}</label><select id="f-${id}" name="${name}">${opts}</select></div>`}
function textField(label,name,value='',attrs=''){return `<div class="field full"><label for="f-${name}">${label}</label><textarea id="f-${name}" name="${name}" ${attrs}>${esc(value)}</textarea></div>`}
function steppedField(label,name,value,{min=0,step=100,required=true,placeholder='',after=''}={}){
 return `<div class="field"><label for="f-${name}">${label}</label><div class="step-editor">
  <button type="button" class="btn small" data-field-step="-${step}" aria-label="${label}减少${step}">−${step}</button>
  <input id="f-${name}" name="${name}" type="number" min="${min}" step="any" value="${esc(value)}" placeholder="${esc(placeholder)}" ${required?'required':''} data-step-input="${step}">
  <button type="button" class="btn small" data-field-step="${step}" aria-label="${label}增加${step}">＋${step}</button>
 </div>${after}</div>`;
}
function adjustFieldStep(input,delta){
 const value=input.valueAsNumber;
 const amount=Number.isFinite(value)?value:0;
 input.value=Math.max(Number(input.min),Number((amount+delta).toPrecision(15)));
 input.dispatchEvent(new Event('input',{bubbles:true}));
}
function form(body,action,label='保存',cancelAction='close'){return `<form data-form="${action}"><div class="form-grid">${body}</div><div class="form-actions">${btn('取消',cancelAction)}<button class="btn primary" type="submit">${label}</button></div></form>`}
function clientRouteLabel(stageOrClient,mode){
 const subject=typeof stageOrClient==='object'&&stageOrClient
  ?{...stageOrClient,...(mode?{cooperationMode:mode}:{})}
  :{stage:stageOrClient,cooperationMode:mode||'service'};
 return LC.classifyClient(subject,{asOf:today()}).routeLabel;
}
function clientForm(id){
 const actor=currentActor(),member=db.people.find(p=>p.id===actor);
 const c=id?client(id):{name:'',industry:'',contact:'',intent:'中',owner:hasRole(member,'销售')?actor:'',opsOwner:hasRole(member,'运营')?actor:'',stage:page==='clients'?'已成交':'初步接触',cooperationMode:'service',price:3800,start:'',actor:'不需要'};
 if(!c||c.deletedAt)return;
 const initMode=cooperationMode(c);
 const oldLoss=c.stage==='暂不合作';
 const hasPrice=clientPriceKnown(c);
 const existingSchedules=id?pendingFilmingSchedules(c).length:0;
 const allowedStages=stages.filter(stage=>stage!=='已停投'||page!=='sales');
 const pricePresets=`<div class="actions">${[2000,3800,5800].map(v=>`<button type="button" class="btn small" data-price="${v}">¥${v}</button>`).join('')}</div>`;
 const stageBar=`<div class="client-stage-bar" role="group" aria-label="跟进阶段快选">${allowedStages.map(st=>{
  const on=c.stage===st;
  const cls=on?(st==='已成交'?'is-won':(st==='已停投'||st==='暂不合作'?'is-loss':'is-on')):'';
  return `<button type="button" class="client-stage-pill ${cls}" data-stage-pill="${esc(st)}" aria-pressed="${on}">${esc(st)}</button>`;
 }).join('')}<select id="f-stage" name="stage" hidden>${options(allowedStages,c.stage)}</select></div>`;
 const keepDeliveryOpen=Boolean(id&&(operationsOwner(c)||c.paymentDate||c.start||c.serviceStartedOn||rebateRate(c)>0||initMode==='rebate'||!requiresFilming(c)));
 const showDelivery=c.stage==='已成交'||c.stage==='已停投'||keepDeliveryOpen;
 const initPayDate=c.paymentDate||c.firstWonAt||(!id&&c.stage==='已成交'?today():'');
 const coreFields=
  field('公司名称 *','name',c.name,'text','required maxlength="60"')+
  field('电话或微信','contact',c.contact,'text','maxlength="100"')+
  `<div class="field full notice sales-duplicate" id="sales-duplicate-contact" role="status" hidden><span>联系方式也出现在 <b id="sales-duplicate-names"></b>，请核对是否已有负责销售。</span><label><input id="confirm-duplicate-contact" name="confirmDuplicateContact" type="checkbox" value="yes"> 确认继续保存</label></div>`+
  field('所属行业','industry',c.industry,'text','maxlength="40"')+
  selectField(id&&c.owner?'所属销售 *':'所属销售（选填）','owner',memberOptions(c.owner,'销售'))+
  `<div class="field" id="presales-intent-field" ${isArchiveStage(c.stage)?'hidden':''}><label for="f-intent">意向等级</label><select id="f-intent" name="intent">${options([{value:'',label:'待补'},'高','中','低'],c.intent||'')}</select></div>`+
  selectField('合作模式','cooperationMode',options([{value:'service',label:'代运营服务'},{value:'rebate',label:'纯返点代投'}],initMode))+
  steppedField('合作月费（元 / 月）'+(hasPrice&&initMode!=='rebate'?' *':''),'price',hasPrice?price(c):(initMode==='rebate'?0:''),{required:hasPrice&&initMode!=='rebate',placeholder:hasPrice?'':'待补',after:pricePresets})+
  `<div class="field full sales-loss-fields" id="sales-loss-fields" ${oldLoss?'':'hidden'}>${textField('暂不合作原因','salesLossReason',c.salesLossReason??'','maxlength="300" rows="2"')}${field('下次回访日期（选填）','salesRevisitDate',oldLoss?salesFollowUp(c).date:'','date')}</div>`+
  `<div class="field full sales-loss-fields" id="stop-details-fields" ${c.stage==='已停投'?'':'hidden'}>${stopDetailsFields(c.stage==='已停投'?c:null)}</div>`+
  serviceTransitionFields(id?c:null);
 const deliveryFields=`<div class="field full client-delivery-grid" id="client-delivery-fields" data-keep-open="${keepDeliveryOpen?'1':'0'}" ${showDelivery?'':'hidden'}>
  <div class="field full client-delivery-divider"><span>签约与运营交接</span></div>
  ${selectField(id&&operationsOwner(c)?'所属运营 *':'所属运营（选填）','opsOwner',memberOptions(operationsOwner(c),'运营'))}
  ${selectField('需要拍摄','requiresFilming',options([{value:'yes',label:'需要'},{value:'no',label:'不需要'}],requiresFilming(c)?'yes':'no'))}
  <div class="field" id="actor-field" ${c.stage==='已成交'&&requiresFilming(c)?'':'hidden'}><label for="f-actor">演员</label><select id="f-actor" name="actor">${options(['不需要','需要'],actorLabel(c))}</select></div>
  ${existingSchedules?`<div class="field full notice" id="filming-review-note" ${requiresFilming(c)?'hidden':''}>已有 ${existingSchedules} 场拍摄排期会保留，保存后请核对是否需要取消。</div>`:''}
  <div class="field full deal-won-grid" id="deal-won-fields" ${c.stage==='已成交'?'':'hidden'}>
   ${selectField('投放平台 *','platform',options(['本地推','小红书','高德'],c.platform||'本地推'))}
   ${selectField('服务套餐','packageType',options(['自定义','15口播+15混剪','25口播+25混剪','15混剪',{value:'纯返点投放',label:'纯返点代投'}],c.packageType||'自定义'))}
  </div>
  ${field('返点比例（给客户 %，选填）','rebateRate',rebateRate(c),'number','min="0" max="50" step="any" placeholder="0"')}
  ${field('签约打款日','paymentDate',initPayDate,'date')}
  ${field('上线起算日（选填 · 算30天提成与续费）','start',c.start,'date')}
 </div>`;
 const bottomNote=textField('交接与备注（选填）','otherNotes',mergedClientNoteText(c),'maxlength="2000" rows="2" placeholder="如已承诺的拍摄方向、交付数量或特殊注意事项"');
 const bodyHtml=`<div class="sub client-form-hint">顶部点选阶段即可；标记「已成交」自动进入在服务客户并推送财务复核。</div>
  <form data-form="client:${id||''}">${stageBar}<div class="form-grid client-flat-grid">${coreFields}${deliveryFields}${bottomNote}</div>
  <div class="form-actions is-sticky"><span class="client-route-preview">保存后归入：<b id="client-route-hint">${esc(clientRouteLabel(c,initMode))}</b>${id?` · <button type="button" class="link danger-link" data-action="delete-client:${esc(id)}">移入回收站</button>`:''}</span><div class="actions">${btn('取消','close')}<button class="btn primary" type="submit">保存客户</button></div></div></form>`;
 modal(id?'编辑客户':'新增客户',bodyHtml,true);
}
function syncNewClientWonDates(formEl,won){
 const df=formEl?.dataset?.form||'';
 if(!df.startsWith('client:'))return;
 const existingId=df.slice(7);
 const existing=existingId?client(existingId):null;
 if(existing&&isArchiveStage(existing.stage))return;
 const input=formEl.elements?.paymentDate;
 if(!input||input.readOnly)return;
 if(won){
  if(!input.value){input.value=today();input.dataset.autoToday='1';}
 }else if(input.dataset.autoToday==='1'){
  input.value='';
  delete input.dataset.autoToday;
 }
}
const timelineLabels={talk:'沟通',stage:'服务',pay:'收款',shoot:'排期'};
const logCategories=['沟通','排期','收款','问题'];
let clientDetailTab='overview';
function clientLogs(c){
 return db.logs.filter(l=>l.client===c.id&&l.kind!=='service-summary');
}
function clientTimeline(c){
 const rows=clientLogs(c).map(l=>({id:l.id,type:'talk',label:l.kind==='sales-transfer'?'销售交接':logCategories.includes(l.category)?l.category:'沟通',time:l.time,who:l.person?person(l.person):'',text:l.text,followUp:l.followUpDate,owner:l.followUpOwner,nextText:l.salesNextText}));
 const blockers=db.logs.filter(l=>l.client===c.id&&l.kind==='service-summary').reverse();
 for(const [key,p] of Object.entries(db.periods)){
  if(key.startsWith(c.id+':')&&p.summary?.trim())blockers.push({month:key.slice(c.id.length+1),text:p.summary,time:p.summaryUpdatedAt});
 }
 for(const record of blockers){
  rows.push({id:record.id,type:'blocker',label:'卡点',month:record.month,time:record.time||record.month,
   who:record.person?person(record.person):'',text:record.text||'已清空卡点',status:record.resolved?'已解决':record.text?'跟进中':''});
 }
 for(const [time,text] of [[serviceStart(c),'开始服务'],[c.start,'账号上线']]){
  if(time&&!rows.some(r=>r.type==='stage'&&r.time===time))rows.push({type:'stage',time,who:'',text:time===c.start&&time===serviceStart(c)?'开始服务并上线':text});
 }
 for(const gap of c.serviceBreaks??[]){
  if(gap.pausedOn)rows.push({type:'stage',time:gap.pausedOn,who:'',text:'暂停服务'});
  if(gap.resumedOn)rows.push({type:'stage',time:gap.resumedOn,who:'',text:'恢复服务'});
 }
 const bill=financePeriod(c);
 if(bill.received>0){
  const time=c.paymentDate?.slice(0,7)===month?c.paymentDate:month;
  rows.push({type:'pay',time,who:'',text:'本月累计已收 '+money(bill.received)});
 }
 for(const b of visibleBatches().filter(b=>b.client===c.id&&b.date)){
  rows.push({type:'shoot',time:b.date,who:operationsOwner(c)?person(operationsOwner(c)):'',text:`${shootSlot(b)||'时段待确认'} · 拍摄 ${shootCount(b)} 条`});
 }
 return rows.sort((a,b)=>String(b.time).localeCompare(String(a.time)));
}
function clientTimelineView(c,highlight=''){
 const rows=clientTimeline(c);
 const index=highlight?rows.findIndex(r=>r.id===highlight):-1;
 if(index>0)rows.unshift(rows.splice(index,1)[0]);
 return rows.length?`<ol class="client-timeline">${rows.map(r=>`<li class="timeline-${r.type}${r.id===highlight?' timeline-new':''}">
  <div class="timeline-meta"><b>${r.label||timelineLabels[r.type]}</b>${r.month?`<span>归属 ${esc(formatDate(r.month))}</span>`:''}${r.who?`<span>${esc(r.who)}</span>`:''}<time>${esc(formatDate(r.time,true))}</time>${r.status?pill(r.status,r.status==='已解决'?'green':'orange'):''}</div>
  <p>${esc(r.text)}</p>${r.followUp||r.owner||r.nextText?`<small>下一步 ${esc(formatDate(r.followUp)||'日期待定')}${r.nextText?' · '+esc(r.nextText):''}${r.owner?' · '+esc(person(r.owner)):''}</small>`:''}
 </li>`).join('')}</ol>`:'<p class="empty">暂无跟进记录</p>';
}
function clientBlockerPanel(c,m){
 const p=period(c,m),latest=serviceSummaryHistory(c,m,p)[0];
 return `<section class="client-service-card sheet-blocker" aria-label="当月卡点">
  <div class="client-service-card-head"><h3>${esc(formatDate(m))} 卡点</h3>${latest?.text?pill(latest.resolved?'已解决':'跟进中',latest.resolved?'green':'orange'):''}</div>
  <p class="sheet-blocker-current">${esc(latest?.text||'暂无卡点')}</p>
  ${followUpView(p.followUp)}
  <details class="sheet-blocker-editor" id="sheet-blocker-editor"><summary>更新卡点与下一步</summary>${summaryEditor(c,latest?.text,m,true)}</details>
 </section>`;
}
function logComposer(id){
 const actor=currentActor(),c=client(id),sales=page==='sales'&&c&&!isArchiveStage(c.stage),canSwitch=!(isStaffAuth()&&authPersonId());
 return `<form class="log-composer" data-form="log:${esc(id)}">
  <div class="composer-identity"><span>记录人 <b id="sheet-actor-name">${esc(person(actor))}</b></span>
   ${canSwitch?`<button type="button" class="link" id="sheet-actor-switch" data-action="choose-actor:${esc(id)}">切换</button>`:''}</div>
  ${canSwitch?`<div id="sheet-actors" class="actor-choices" hidden>${db.people.map(p=>`<button type="button" class="actor-choice" data-action="set-actor:${esc(p.id)}:${esc(id)}"><strong>${esc(p.name)}</strong><span>${esc(p.role)}</span></button>`).join('')||'<div class="empty">暂无团队成员</div>'}</div>`:''}
  <div class="composer-row"><textarea id="sheet-log-text" name="text" rows="1" required aria-label="沟通内容" placeholder="记一笔…（Enter 发送，Shift+Enter 换行）"></textarea><button class="btn primary" type="submit">发送</button></div>
  <details class="composer-options"><summary>${sales?'安排下一步':'沟通类型'}</summary><div class="form-grid"><fieldset class="field full"><legend>类型</legend><div class="composer-chips">${logCategories.map((label,index)=>`<label><input type="radio" name="category" value="${label}" ${index===0?'checked':''}>${label}</label>`).join('')}</div></fieldset>
  ${sales?salesPlanFields(salesFollowUp(c)):''}</div></details>
 </form>`;
}
function renderClientDetailTab(c,highlight=''){
 const tabs=$('#client-sheet-tabs'),panel=$('#client-sheet-panel');
 if(!tabs||!panel)return;
 const hasService=isArchiveStage(c.stage);
 const counts={timeline:clientLogs(c).length};
 const sheet=$('.drawer.sheet')?.dataset;
 const labels=hasService?{service:'服务执行',timeline:'沟通与卡点',overview:'资料与账单'}:{timeline:`沟通与卡点 ${counts.timeline}`,overview:'资料与账单'};
 if(!Object.hasOwn(labels,clientDetailTab))clientDetailTab=hasService?'service':'timeline';
 tabs.innerHTML=Object.entries(labels).map(([key,label])=>`<button type="button" class="tab ${key===clientDetailTab?'on':''}" id="client-tab-${key}" role="tab" tabindex="${key===clientDetailTab?0:-1}" aria-controls="client-sheet-panel" aria-selected="${key===clientDetailTab}" data-action="detail-tab:${c.id}:${key}">${label}</button>`).join('');
 panel.setAttribute?.('aria-labelledby','client-tab-'+clientDetailTab);
 if(clientDetailTab==='service'){panel.innerHTML=serviceDetailContent(c);return}
 if(clientDetailTab==='timeline'){
  const blockerPanel=hasService?clientBlockerPanel(c,sheet?.followUpMonth||month):'';
  panel.innerHTML=blockerPanel+clientTimelineView(c,highlight);
  return;
 }
 if(window.ZL_CLOUD){
  queueMicrotask(()=>{
   void loadClientBilling(month,{force:false});
   void loadClientBilling(month,{force:false,clientId:c.id});
  });
 }
 const launched=c.start;
 const facts=[['电话或微信',esc(c.contact)||'未填写'],['行业',esc(c.industry)||'未填写'],
  ['合作模式',LC.cooperationModeLabel(c)],
  ['合作月费（元 / 月）',clientPriceKnown(c)?money(price(c)):'待补'],['返点',rebateRate(c)+'%'],
  ['签约打款日',formatDate(c.paymentDate||c.firstWonAt)||'未填写'],['演员',c.stage==='已成交'?actorLabel(c):'成交时确认'],
  ['上线起算日',formatDate(launched)||'尚未上线']];
 panel.innerHTML=`<div class="detail-grid">${facts.map(([label,value])=>`<div><small>${label}</small><b>${value}</b></div>`).join('')}</div>
 ${customerNote(c)}${handoffNote(c)}${serviceHistory(c)}
 ${customerBillingContent(c)}`;
}
function serviceDetailContent(c){
 const id=esc(c.id),name=esc(c.name),p=period(c),rebate=cooperationMode(c)==='rebate',stopped=c.stage==='已停投';
 const end=stopped?lastServiceDate(c):'',reason=stopped?stopDetails(c).reason:'';
 const batches=visibleBatches().filter(batch=>batch.client===c.id&&batch.month===month);
 return `<div class="client-service-detail">
  ${stopped?`<section class="client-service-card stop-detail-card"><div class="client-service-card-head"><h3>停投信息</h3><button class="link" data-action="stop-details:${id}">${end&&reason?'编辑':'补填'}</button></div><dl><div><dt>最后服务日期</dt><dd>${formatDate(end)||'待补填'}</dd></div><div><dt>停投原因 / 卡点</dt><dd>${esc(reason||'待补填')}</dd></div></dl></section><details class="stopped-service-history"><summary>查看历史服务情况</summary>`:''}
  ${!rebate?`<section class="client-service-card"><div class="client-service-card-head"><h3>视频生产进度 <span class="pill blue">第 ${c.cycleNo||1} 周期</span></h3>
   <div class="actions"><button class="link" data-action="open-client-scripts:${id}">查看客户文案库 →</button><button class="link" data-action="new-service-cycle:${id}">开启新周期</button><button class="link" data-action="production-progress:${id}" aria-label="编辑${name}全部进度">编辑进度 →</button></div></div>
   <ol class="service-stage-track">${productionStages.map(index=>matrixStage(c,index)).join('')}</ol>
   ${(c.cycleHistory||[]).length?`<details class="stopped-service-history" style="margin-top:8px"><summary>往期执行周期（${c.cycleHistory.length}）</summary>${c.cycleHistory.slice().reverse().map(h=>`<div class="sub" style="padding:4px 0">第 ${h.cycleNo||'?'} 周期 · 结束于 ${formatDate(h.closedAt?.slice(0,10)||'')}（${esc(h.reason||'手动开启新周期')}）：${(h.tasks||[]).map((t,i)=>taskNames[i]?`${taskNames[i]}:${t.status}`:'').filter(Boolean).join(' / ')}</div>`).join('')}</details>`:''}
   <div class="client-service-amounts"><div><small>日预算（元 / 天）</small><div class="matrix-budget">
    <button aria-label="${name}日预算减少100元" data-budget-client="${id}" data-budget-delta="-100" ${(p.dailyBudget??0)<=0?'disabled':''}>${ico('minus')}</button>
    <button class="matrix-budget-value" data-action="daily-budget:${id}">${budgetDisplay(p)}</button>
    <button aria-label="${name}日预算增加100元" data-budget-client="${id}" data-budget-delta="100">${ico('plus')}</button>
   </div></div></div></section>`:''}
  <section class="client-service-card"><div class="client-service-card-head"><h3>本月拍摄批次 ${batches.length?`(${batches.length})`:''}</h3>${requiresFilming(c)?`<button class="btn small" data-action="new-batch:${id}">＋ 新增批次</button>`:''}</div>
   ${serviceBatchContent(c,true).replace(/<div class="batch-strip">.*?<\/div>/s,'')}
  </section>
  ${stopped?'</details>':''}
  ${hasServiceAgreement(c)?onboardingView(c):''}
 </div>`;
}
function drawerFootContent(id){
 return clientDetailTab==='timeline'?logComposer(id):'';
}
function renderClientDetailFoot(id){
 const foot=$('.drawer.sheet > .drawer-foot');
 if(!foot)return;
 const html=drawerFootContent(id);
 foot.innerHTML=html;
 foot.hidden=!html;
}
function currentPageClientIds(){
 if(page==='projects')return visibleServiceRows(active()).map(c=>c.id);
 if(page==='nonservice')return [...stoppedClients(),...rebateClients()].filter(serviceCustomerFilter(false)).map(c=>c.id);
 if(page==='clients')return crmFilteredCustomers(crmCustomers()).map(c=>c.id);
 if(page==='sales')return crmFilteredCustomers(crmCustomers('presales')).map(c=>c.id);
 return [];
}
function stepClientDetail(delta){
 const sheet=$('.drawer.sheet');
 const id=sheet?.dataset?.clientSheet;
 if(!id||!drawerClientList.length)return;
 const idx=drawerClientList.indexOf(id);
 if(idx===-1)return;
 const nextId=drawerClientList[(idx+delta+drawerClientList.length)%drawerClientList.length];
 if(!nextId||nextId===id)return;
 detail(nextId,clientDetailTab,Boolean(sheet.dataset.serviceSheet),sheet.dataset.followUpMonth||month);
}
function detail(id,tab='overview',fromService=tab==='service',followUpMonth=month){
 const c=client(id);
 if(!c||c.deletedAt)return;
 const list=currentPageClientIds();
 if(list.includes(id))drawerClientList=list;
 else if(!drawerClientList.includes(id))drawerClientList=[id];
 const scrollToBilling=tab==='billing';
 const hasService=isArchiveStage(c.stage);
 let normalizedTab=tab==='billing'||tab==='batches'?(tab==='batches'&&hasService?'service':'overview'):tab;
 if(!hasService&&normalizedTab==='service')normalizedTab='timeline';
 if(!['overview','timeline','service'].includes(normalizedTab))normalizedTab=hasService?'service':'timeline';
 clientDetailTab=normalizedTab;
 composerExpanded=clientDetailTab==='timeline';
 const idx=drawerClientList.indexOf(id),total=drawerClientList.length;
 const stepperHtml=total>1?`<div class="drawer-stepper" aria-label="连续切换客户"><button type="button" data-action="detail-step:-1" aria-label="上一位客户" title="上一位客户">‹</button><span>${idx+1} / ${total}</span><button type="button" data-action="detail-step:1" aria-label="下一位客户" title="下一位客户">›</button></div>`:'';
 const sales=page==='sales'&&!isArchiveStage(c.stage);
 const days=serviceSilenceDays(c),billingStart=currentBillingStart(c);
 const renewal=displayRenewalState(renewalPeriod(c,month,billingStart).renewal);
 const lastTalk=days===null?'还没有记录':days===0?'今天':`${days} 天前`;
 const canDock=['projects','nonservice','clients','sales'].includes(page);
 const n=deliveryCounts(c);
 const bodyHtml=`<div class="sheet-customer-meta">${customerOwners(c)}</div>
 <div class="actions">${pill(c.stage)}${c.intent?pill(c.intent+'意向',c.intent==='高'?'green':''):''}${hasServiceAgreement(c)?servicePriorityPicker(c):''}${sales?`<button class="link" data-action="sales-stage:${esc(id)}">改阶段</button><button class="link" data-action="sales-plan:${esc(id)}">定下次跟进</button><button class="link" data-action="sales-transfer:${esc(id)}">转交销售</button>`:`<button class="link" data-action="edit-client:${id}">编辑客户 →</button>`}</div>
 <div class="sheet-metrics compact-strip"><button type="button" class="strip-item strip-delivery" data-action="delivery:${esc(id)}" aria-label="${esc(c.name)} 本月已交付 ${n.done}/${n.target}"><span>本月已交付</span><b>${n.done} / ${n.target}</b></button>${hasServiceAgreement(c)?`<button type="button" class="strip-item strip-renewal" data-action="renew:${esc(id)}:${esc(month)}" aria-label="更新 ${esc(c.name)} 续费状态，当前 ${esc(renewal)}"><span>续费状态</span><b>${esc(renewal)}</b></button>`:`<div class="strip-item"><span>续费状态</span><b>${esc(renewal)}</b></div>`}<div class="strip-item"><span>上次沟通</span><b id="sheet-last-talk">${lastTalk}</b></div></div>
 <div class="tabs" id="client-sheet-tabs" role="tablist" aria-label="客户档案页签"></div><section id="client-sheet-panel" role="tabpanel"></section>`;
 const footHtml=drawerFootContent(id);
 const existingBg=$('#overlay .modal-bg');
 const existingSheet=$('#overlay .drawer.sheet');
 if(existingSheet&&existingBg&&!existingBg.classList.contains('is-closing')&&!returnToClientDetail){
  const h2=existingSheet.querySelector('.drawer-head h2');
  const tools=existingSheet.querySelector('.drawer-head-tools');
  const bodyEl=existingSheet.querySelector('.drawer-body');
  const footEl=existingSheet.querySelector('.drawer-foot');
  if(h2)h2.textContent=c.name;
  if(tools)tools.innerHTML=`${stepperHtml}<button class="close" type="button" aria-label="关闭窗口" data-action="close">×</button>`;
  if(bodyEl){
   bodyEl.innerHTML=bodyHtml;
   bodyEl.scrollTop=0;
   if(!prefersReducedMotion()){
    bodyEl.classList.remove('is-swapping');
    requestAnimationFrame(()=>bodyEl.classList.add('is-swapping'));
   }
  }
  if(footEl){footEl.innerHTML=footHtml;footEl.hidden=!footHtml;}
  existingSheet.setAttribute('aria-label',c.name);
 }else{
  modal(c.name,bodyHtml,true,footHtml,'',{sideDocked:canDock,stepperHtml,isSheet:true});
 }
 const sheetEl=$('.drawer.sheet');
 if(sheetEl){
  sheetEl.setAttribute('data-client-sheet',id);
  sheetEl.setAttribute('data-follow-up-month',followUpMonth);
  if(fromService||hasService)sheetEl.setAttribute('data-service-sheet',id);else sheetEl.removeAttribute('data-service-sheet');
  if(sales)sheetEl.setAttribute('data-sales-sheet',id);else sheetEl.removeAttribute('data-sales-sheet');
 }
 syncActiveClientHighlight();
 renderClientDetailTab(c);
 if(scrollToBilling)requestAnimationFrame(()=>$('#sheet-billing-section')?.scrollIntoView({block:'start'}));
}
function selectClientDetailTab(id,tab){
 const c=client(id);
 const sheet=$('.drawer.sheet')?.dataset;
 const hasService=isArchiveStage(c?.stage);
 if(!c||sheet?.clientSheet!==id||!['overview','timeline','service'].includes(tab)||(tab==='service'&&!hasService))return;
 clientDetailTab=tab;
 composerExpanded=tab==='timeline';
 renderClientDetailTab(c);
 const panel=$('#client-sheet-panel');
 if(panel&&!prefersReducedMotion()){
  panel.classList.remove('is-swapping');
  requestAnimationFrame(()=>panel.classList.add('is-swapping'));
 }
 renderClientDetailFoot(id);
 $('#client-tab-'+tab)?.focus();
}
function saveClientLog(id,data,composer){
 const c=client(id);
 if(!c||c.deletedAt)return;
 const actor=composer?currentActor():data.person,text=(data.text||'').trim();
 if(!db.people.some(p=>p.id===actor)){
  if(composer&&$('#sheet-actors')?.hidden)chooseActor(id);
  return toast('请先选择记录人');
 }
 if(!text)return toast('请填写沟通内容');
 const category=logCategories.includes(data.category)&&data.category!=='沟通'?data.category:'';
 if(data.followUpDate&&!validServiceDay(data.followUpDate))return toast('请填写有效的跟进日期');
 if(data.followUpOwner&&!db.people.some(p=>p.id===data.followUpOwner))return toast('请选择有效的负责人');
 const planned=data.salesNextText!==undefined&&!isArchiveStage(c.stage)?salesPlan(data):undefined;
 if(planned===null)return toast('请核对下一步和跟进日期');
 const prior=planned?salesFollowUp(c):null;
 const changed=planned&&(planned.date!==prior.date||planned.text!==prior.text);
 if(changed)c.followUp=planned;
 const followUpOwner=data.followUpOwner&&(data.followUpDate||data.followUpOwner!==actor)?data.followUpOwner:'';
 const log={id:uid(),client:id,person:actor,text,time:new Date().toISOString(),
  ...(category?{category}:{}),...(data.followUpDate?{followUpDate:data.followUpDate}:{}),
  ...(changed&&planned.date?{followUpDate:planned.date}:{}),...(changed&&planned.text?{salesNextText:planned.text}:{}),
  ...(followUpOwner?{followUpOwner}:{})};
 db.logs.push(log);
 if(!save())return;
 if(!composer){render();detail(id,'timeline');return toast('已添加沟通记录')}
 composer.reset();
 if(changed){const date=$('#f-salesNextDate'),text=$('#f-salesNextText');date.defaultValue=date.value=planned.date;text.defaultValue=text.value=planned.text}
 clientDetailTab='timeline';
 renderClientDetailTab(c,log.id);
 if(page==='sales')$('#crm-customer-results').innerHTML=salesSearchRows();
 const lastTalk=$('#sheet-last-talk');
 if(lastTalk)lastTalk.textContent='今天';
 const body=$('.drawer.sheet .drawer-body');
 if(body)body.scrollTop=0;
 const highlighted=$('#client-sheet-panel .timeline-new');
 if(highlighted)setTimeout(()=>highlighted.classList.remove('timeline-new'),1500);
 $('#sheet-log-text')?.focus();
 toast('已添加沟通记录');
}
function canScheduleBatch(c,previous){
 if(!c||c.deletedAt)return false;
 const existing=previous?.client===c.id;
 return (requiresFilming(c)||existing&&Boolean(previous.date))&&
  (hasServiceAgreement(c)||c.stage==='已停投'||existing&&(c.stage==='暂不合作'||isRebateClient(c)));
}
function refreshFilmingForm(){
 const needsFilming=$('#f-requiresFilming')?.value!=='no';
 $('#actor-field').hidden=$('#f-stage').value!=='已成交'||!needsFilming;
 const warning=$('#filming-review-note');
 if(warning)warning.hidden=needsFilming;
}
function syncBatchActorFields({autoFill=false}={}){
 const actorVal=$('#f-actor')?.value;
 if(actorVal===undefined)return;
 const needsActor=actorVal==='需要';
 if($('#batch-actor-fee-status-wrap'))$('#batch-actor-fee-status-wrap').hidden=!needsActor;
 if($('#batch-actor-fee-wrap'))$('#batch-actor-fee-wrap').hidden=!needsActor;
 if($('#batch-push-reimburse-wrap'))$('#batch-push-reimburse-wrap').hidden=!needsActor;
 if(needsActor&&autoFill&&$('#f-actorFeeStatus')?.value==='无演员费'){
  $('#f-actorFeeStatus').value='未付';
 }else if(!needsActor&&$('#f-actorFeeStatus')){
  $('#f-actorFeeStatus').value='无演员费';
 }
}
function batchForm(id,clientId,preset={}){
 const choices=[...active(),...stoppedClients()].filter(requiresFilming);
 const b=id?visibleBatch(id):{client:clientId||choices[0]?.id||'',talk:0,date:'',slot:'',status:'待拍摄',shootOwner:defaultShootOwnerId(),actor:'不需要',actorFeeStatus:'无演员费',actorFeeCents:0,...preset};
 const current=b?.client?client(b.client):null;
 const allowUnlinked=Boolean(id&&b&&!b.client);
 if(!allowUnlinked&&!canScheduleBatch(current,id?b:null)){toast(!id&&current&&!requiresFilming(current)?'该客户无需拍摄':'当前没有可新增拍摄的客户');return}
 if(current&&!choices.some(c=>c.id===current.id))choices.unshift(current);
 const shootChoices=[{value:'',label:'未指定摄影'},...db.people.filter(p=>hasRole(p,'摄影')||hasRole(p,'运营')).map(p=>({value:p.id,label:`${p.name}（${p.role}）`}))];
 const clientOpts=choices.map(c=>({value:c.id,label:c.name}));
 if(allowUnlinked)clientOpts.unshift({value:'',label:`未关联CRM客户（${b.name||'外拍项目'}）`});
 const feeYuan=b.actorFeeCents?String(Number((b.actorFeeCents/100).toFixed(2))):'';
 const curActor=batchActor(b,current);
 const needsActor=curActor==='需要';
 const clientFilterField=clientOpts.length>8?`<div class="field full batch-client-filter-wrap"><label for="f-client-filter">快速筛选客户（共 ${clientOpts.length} 家）</label><input id="f-client-filter" type="search" class="batch-client-filter" placeholder="输入客户名称关键词…" autocomplete="off"></div>`:'';
 const fields=clientFilterField+selectField('客户 *','client',options(clientOpts,b.client||''))+
  (allowUnlinked?field('项目名称','batchName',b.name||'','text','maxlength="80"'):'')+
  steppedField('口播数','talk',b.talk||1,{min:1,step:1})+
  field('拍摄日期 *','date',b.date,'date','required data-batch-date')+
  selectField('拍摄时段 *','slot',options([{value:'',label:'请选择'},'上午','下午'],shootSlot(b)))+
  selectField('拍摄状态','status',options(batchStatuses,b.status||'待拍摄'))+
  selectField('摄影师','shootOwner',options(shootChoices,batchShootOwner(b)))+
  selectField('演员','actor',options(['不需要','需要'],curActor))+
  `<div class="field" id="batch-actor-fee-status-wrap" ${needsActor?'':'hidden'}><label for="f-actorFeeStatus">演员费状态</label><select id="f-actorFeeStatus" name="actorFeeStatus">${options(['无演员费','未付','已付'],batchActorFeeStatus(b,current))}</select></div>`+
  `<div class="field" id="batch-actor-fee-wrap" ${needsActor?'':'hidden'}><label for="f-actorFee">演员费金额（元，选填）</label><input id="f-actorFee" name="actorFee" value="${esc(feeYuan)}" type="number" min="0" step="1" placeholder="例如 300"></div>`;
 const quickActions=id?`<div class="actions batch-quick-actions">${b.status==='待拍摄'?btn('🎬 标记已拍摄','mark-batch-filmed:'+esc(id)):''}<span id="batch-push-reimburse-wrap" ${needsActor?'':'hidden'}>${b.linkedReimbursementId?`<span class="pill ${b.actorFeeStatus==='已付'?'green':'orange'}">${b.actorFeeStatus==='已付'?'演员费财务已打款':'已推送财务报销 · 待打款'}</span>`:btn('💸 推送演员费报销','push-batch-reimburse:'+esc(id))}</span></div>`:'';
 const remove=id?`<details class="schedule-form-remove"><summary>更多操作</summary><button class="link danger-link" data-action="delete-batch:${esc(id)}">删除排期</button></details>`:'';
 modal(id?'编辑视频批次':'新增视频批次',quickActions+form(fields+'<div class="field full" data-schedule-warning role="status" hidden></div>',`batch:${id||''}`)+remove);
 const fClientSel=$('#f-client');
 if(fClientSel)fClientSel._allClientOpts=clientOpts;
 syncBatchActorFields();
}
function markBatchFilmedAction(id){
 const b=visibleBatch(id);
 if(!b)return toast('该排期不存在');
 b.status='已拍摄';
 if(!b.shootOwner&&defaultShootOwnerId())b.shootOwner=defaultShootOwnerId();
 if(!save({quiet:true}))return;
 close({force:true});render();toast(`已标记「${batchClientName(b)}」已拍摄`);
}
function openPushActorReimburseModal(id){
 const b=visibleBatch(id);
 if(!b)return toast('该排期不存在');
 if(b.linkedReimbursementId)return toast('该排期已推送过演员费报销单');
 const cname=batchClientName(b);
 const presetYuan=b.actorFeeCents?String(Number((b.actorFeeCents/100).toFixed(2))):'';
 const shootId=batchShootOwner(b);
 const defaultApplicant=person(currentActor()||shootId);
 const fields=field('报销人 *','applicant',defaultApplicant==='未分配'?(authAccount()?.name||'摄影'):defaultApplicant,'text','required maxlength="40"')+
  field('演员费金额（元） *','actorFee',presetYuan,'number','required min="1" step="0.01" placeholder="请输入实付演员费金额"')+
  textField('备注说明（选填）','note',`外拍演员费 · ${cname}（${b.date||month}）`,'maxlength="400"');
 modal('推送演员费到财务报销',`<p class="notice">${esc(cname)} · ${esc(b.date||'未填日期')}<br>提交后将在财务中心「报销管理」生成待审核报销单；财务标记「已打款」后，本排期将自动更新为「演员费已付」。</p>`+
  form(fields,`batch-actor-reimburse:${esc(id)}`,'推送财务报销'));
}
async function submitPushActorReimburse(id,data){
 const yuan=Number(data.actorFee);
 if(!Number.isFinite(yuan)||yuan<=0)return toast('请填写大于 0 的演员费金额');
 const actorFeeCents=Math.round(yuan*100);
 try{
  const res=await productionApi('/batch-actor-reimburse',{
   batchId:id,
   actorFeeCents,
   applicant:(data.applicant||'').trim(),
   note:(data.note||'').trim(),
  });
  const b=visibleBatch(id);
  if(b){
   b.actor='需要';
   b.actorFeeCents=res.actorFeeCents;
   b.actorFeeStatus=res.actorFeeStatus;
   b.linkedReimbursementId=res.reimbursementId;
  }
  close({force:true});render();void syncPoll();
  toast('已推送到财务中心「报销管理」，等待财务打款');
 }catch(err){toast(err.message)}
}
function renewForm(id,m){
 const c=client(id),start=currentBillingStart(c),p=renewalPeriod(c,m,start),due=dueDate(start,m);
 const ren=displayRenewalState(p.renewal);
 const isFinEditor=authAccount()?.role==='editor';
 if(ren==='已续费'){
  modal('月度续费状态',`<div class="notice">${esc(c.name)} · ${m}<br>本期续费日：${formatDate(due)||'—'}<br>本期已由财务中心确认续费（已收 ${money(p.received)} / 应收 ${money(p.fee)}）。</div>`+
   form(`<input type="hidden" name="renewal" value="已续费">`+textField('续费备注','note',p.note),`renew:${id}:${m}`,'保存备注'));
  return;
 }
 modal('月度续费跟进',`<div class="notice">${esc(c.name)} · ${m}<br>本期续费日：${formatDate(due)||'—'}<br>「已续费」与实收金额由财务中心录入确认后自动同步；如客户确定停止合作，可选择「不续费」移入无服务客户。</div>
 ${isFinEditor?`<div class="renew-receipt"><a class="btn primary small" href="${esc(financeEntryHref(c))}" data-finance-link>去财务登记续费 →</a></div>`:''}`+
 form(selectField('续费状态','renewal',options(renewalStates,ren))+textField('续费备注','note',p.note),`renew:${id}:${m}`));
}
function dailyBudgetForm(id,m=month){
 const c=client(id);
 if(!c||c.deletedAt)return;
 modal('调整日预算',`<div class="notice">${esc(c.name)} · ${formatDate(m)}</div>`+form(dailyBudgetField(period(c,m)),`daily-budget:${id}:${m}`));
}
function personForm(id){const p=db.people.find(x=>x.id===id)||{name:'',role:''};modal(id?'编辑成员':'添加成员',form(field('成员姓名 *','name',p.name,'text','required maxlength="20"')+selectField('岗位','role',options([...new Set(['销售','运营','剪辑','摄影','财务',...(p.role?[p.role]:[])])],p.role||'运营')),`person:${id||''}`))}
function exportData(){const blob=new Blob([JSON.stringify(db,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`yh-work-backup-${today()}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('已导出当前工作台的完整数据备份')}
let cmdItems=[],cmdActiveIndex=0;
function initCommandPaletteDialog(){
 const host=$('#cmd-palette');
 if(!host||host.dataset.cmdBound)return;
 host.dataset.cmdBound='1';
 host.addEventListener('close',()=>{
  host.replaceChildren();
  cmdItems=[];
 });
 if(!('closedBy' in HTMLDialogElement.prototype)){
  const outside=(e)=>{const r=host.getBoundingClientRect();return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom};
  let pressedOutside=false;
  host.addEventListener('pointerdown',e=>{pressedOutside=outside(e)});
  host.addEventListener('pointerup',e=>{if(pressedOutside&&outside(e))host.close()});
 }
}
function openCommandPalette(){
 const host=$('#cmd-palette');
 if(!host)return;
 initCommandPaletteDialog();
 if(host.open){closeCommandPalette();return}
 host.innerHTML=`<div class="cmd-head"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
   <input id="cmd-input" type="search" placeholder="搜索客户、文档、页面或操作…" autocomplete="off" aria-label="快速查找" autofocus>
   <kbd>Esc</kbd></div>
  <div class="cmd-body" id="cmd-results"></div>
  <div class="cmd-foot"><span>↑↓ 选择</span><span>Enter 打开</span><span>Esc 关闭</span></div>`;
 renderCommandResults('');
 host.showModal();
}
function closeCommandPalette(){
 const host=$('#cmd-palette');
 if(!host||!host.open)return;
 host.close();
}
function guardLeaveWorkspace(go){
 flushCrmSheetAutosave();
 const afterCrm=()=>{
  if(prodSheetDrafts.size||prodDeletedIds.size)return void guardProdSheetFlush(go);
  if(scriptInlineEditing&&scriptInlineDirty)return guardDiscardInlineScript(go);
  go();
 };
 if(hasUnsavedCrmSheet())return guardUnsavedCrmSheet(afterCrm);
 afterCrm();
}
function renderCommandResults(raw=''){
 const leaveTo=href=>guardLeaveWorkspace(()=>{location.href=href});
 const container=$('#cmd-results');
 if(!container)return;
 const kw=raw.trim().normalize('NFKC').toLowerCase();
 const groups=[];
 const clients=visibleClients().filter(c=>!kw||[c.name,c.industry,c.contact].join(' ').normalize('NFKC').toLowerCase().includes(kw)).slice(0,8);
 if(clients.length)groups.push({title:'客户档案',items:clients.map(c=>({label:c.name,sub:[c.stage,person(c.owner)].join(' · '),run:()=>detail(c.id,hasServiceAgreement(c)?'service':'overview',hasServiceAgreement(c))}))});
 const docs=(db.announcements??[]).filter(a=>!a.deletedAt&&(!kw||[a.title,a.content,...(a.documents??[]).map(d=>d.name)].join(' ').normalize('NFKC').toLowerCase().includes(kw))).slice(0,6);
 if(docs.length)groups.push({title:'知识库与公告',items:docs.map(d=>({label:d.title,sub:d.kind==='knowledge'?'团队知识库':'公告栏',run:()=>viewAnnouncement(d.id,d.kind==='knowledge')}))});
 const pages=[...Object.entries(names).map(([k,v])=>({label:v,sub:'页面导航',run:()=>nav(k)})),...(isStaffAuth()?[]:[{label:'财务中心',sub:'独立财务台账',run:()=>leaveTo('/finance/')}]),{label:'我的业绩',sub:'个人新单与提成明细',run:()=>leaveTo('/my/')}]
  .filter(item=>!kw||item.label.normalize('NFKC').toLowerCase().includes(kw));
 if(pages.length)groups.push({title:'页面导航',items:pages});
 const people=(db.people||[]).filter(p=>kw&&String(p.name||'').normalize('NFKC').toLowerCase().includes(kw)).slice(0,6);
 if(people.length)groups.push({title:'团队成员',items:people.map(p=>({label:p.name,sub:(p.role||'成员')+(isStaffAuth()?' · 红花榜':' · 查看业绩'),run:()=>isStaffAuth()?nav('team'):leaveTo(`/my/?personId=${encodeURIComponent(p.id)}`)}))});
 if(!isStaffAuth()){
  const finTabs=[['ledger','财务流水'],['fixed','固定支出'],['reimburse','报销管理'],['commission','新单与提成'],['accounts','员工账号'],['audit','操作记录']]
   .filter(([k,l])=>!kw||l.includes(kw)||(kw==='提成'&&k==='commission')||(kw==='工资'&&k==='commission'));
  if(finTabs.length&&(kw||true))groups.push({title:'财务中心',items:finTabs.map(([k,l])=>({label:l,sub:'财务中心',run:()=>leaveTo(`/finance/?tab=${k}`)}))});
 }
 const quick=[
  {label:'新增客户',sub:'快捷操作',run:()=>clientForm()},
  {label:'新增视频批次',sub:'快捷操作',run:()=>batchForm()},
  {label:'查看续费提醒',sub:'快捷操作',run:()=>openRenewalReminders()},
  ...(authAccount()?[{label:'当前账号与退出登录',sub:'账号设置',run:()=>openAccountMenu()}]:[]),
  ...(isStaffAuth()&&authPersonId()?[]:[{label:'切换当前操作人',sub:'快捷操作',run:()=>chooseActor()}]),
  {label:'导出数据备份',sub:'快捷操作',run:()=>exportData()}
 ].filter(item=>!kw||item.label.toLowerCase().includes(kw)||item.sub.includes(kw));
 if(quick.length)groups.push({title:'快捷操作',items:quick});
 cmdItems=[];
 const html=groups.map(g=>{
  const rows=g.items.map(item=>{
   const idx=cmdItems.length;
   cmdItems.push(item);
   return `<button type="button" class="cmd-item${idx===0?' is-active':''}" data-cmd-index="${idx}"><span class="cmd-item-main"><b>${esc(item.label)}</b></span><span class="cmd-item-sub">${esc(item.sub)}</span></button>`;
  }).join('');
  return `<div class="cmd-group"><div class="cmd-group-title">${g.title}</div>${rows}</div>`;
 }).join('');
 cmdActiveIndex=0;
 container.innerHTML=html||'<div class="cmd-empty">没有找到匹配的结果</div>';
}
function moveCommandActive(delta){
 if(!cmdItems.length)return;
 cmdActiveIndex=(cmdActiveIndex+delta+cmdItems.length)%cmdItems.length;
 for(const el of $('#cmd-results')?.querySelectorAll('.cmd-item')??[]){
  const active=Number(el.dataset.cmdIndex)===cmdActiveIndex;
  el.classList.toggle('is-active',active);
  if(active)el.scrollIntoView({block:'nearest'});
 }
}
function clearChipAction(key){
 if(key==='presales-stage'){filter='全部';render();return}
 if(key==='crm-sales'){crmFilters.sales='';render();return}
 if(key==='crm-operations'){crmFilters.operations='';render();return}
 if(key==='crm-intent'){crmFilters.intent='';render();return}
 if(key==='crm-status'){crmFilters.status='';render();return}
 if(key==='crm-query'){query='';render();return}
 if(key==='crm-all'){resetCrmFilters();crmSheetColumnFilters.clear();render();return}
 if(key==='sales-all'){salesScope='all';resetCrmFilters();render();return}
 if(key==='service-owner'){collaborationOwner='';render();return}
 if(key==='service-stage'){collaborationStage='';render();return}
 if(key==='service-priority'){collaborationPriorityOnly=false;render();return}
 if(key==='service-sort'){serviceSort=null;render();return}
 if(key==='service-query'){collaborationQuery='';render();return}
 if(key==='service-all'){
  serviceQuickFilters[page==='nonservice'?'nonservice':'projects']='all';
  collaborationOwner='';collaborationStage='';collaborationQuery='';collaborationPriorityOnly=false;serviceTaskFilter='';serviceSort=null;render();return;
 }
 if(key==='ledger-sales'){ledgerFilters[ledgerTab].sales='';render();return}
 if(key==='ledger-operations'){ledgerFilters[ledgerTab].operations='';render();return}
 if(key==='ledger-status'){ledgerFilters[ledgerTab].status='';render();return}
 if(key==='ledger-query'){ledgerQuery='';render();return}
}
function confirmScriptRemoval(id){
 const cur=(productionScriptsDetail?.scripts||[]).find(x=>x.id===id);
 modal('删除视频文案',`<p class="notice">确定删除文案「<strong>${esc(cur?.title||'该条文案')}</strong>」吗？删除后不可恢复。</p>`+form('',`delete-script:${esc(id)}`,'确认删除'));
}
function confirmNewServiceCycle(id){
 const c=client(id);
 if(!c||c.deletedAt)return;
 modal('开启新一轮执行周期',`<p class="notice">确定为「<strong>${esc(c.name)}</strong>」开启新一轮 4 步执行进度？当前第 ${c.cycleNo||1} 周期进度将归档到往期周期。</p>`+form('',`new-service-cycle:${esc(id)}`,'确认开启新周期'));
}
function action(s,triggerEl){if(s==='sync-status')return syncConflictModal();if(s==='sync-use-remote')return syncResolve(false);if(s==='sync-keep-local')return syncResolve(true);if(s==='toggle-sidebar')return toggleSidebar();if(s==='command-palette')return openCommandPalette();if(s==='account-menu')return openAccountMenu();if(s==='account-password')return openAccountPasswordModal();if(s==='account-logout')return void logoutWorkspaceAccount();if(s==='dismiss-dirty-guard'){$('#drawer-dirty-guard')?.remove();return}if(s==='force-close')return close({force:true});if(s==='go-my-perf'||s==='go-finance-center'){const target=s==='go-my-perf'?'/my/':'/finance/';close({force:true});return guardLeaveWorkspace(()=>{location.href=target})}if(s==='script-discard-proceed'){const fn=window._pendingScriptDiscard;window._pendingScriptDiscard=null;scriptInlineEditing=false;scriptInlineDirty=false;close({force:true});fn?.();return}if(s==='sheet-leave-discard'){const fn=window._pendingSheetLeave;window._pendingSheetLeave=null;crmSheetDrafts.clear();close({force:true});fn?.();return}if(s==='sheet-leave-save'){const fn=window._pendingSheetLeave;window._pendingSheetLeave=null;saveCrmSheet();if(!crmSheetDrafts.size){close({force:true});fn?.()}return}const [a,id,m,x]=s.split(':');if(a==='script-global-clear'){scriptGlobalQuery='';scriptGlobalData=null;scriptGlobalPage=0;return render()}if(a==='script-global-page'){void runGlobalScriptSearch(Number(id)||0);return}if(a==='script-jump-folder'){const fk=s.slice('script-jump-folder:'.length);scriptGlobalQuery='';scriptGlobalData=null;scriptGlobalPage=0;productionSelectedClient=fk;scriptsListPage=0;selectedScriptIds.clear();productionScriptsKey='';void loadScriptsForSelection(true);return render()}if(a==='script-global-copy'){const hit=(scriptGlobalData?.scripts||[]).find(x=>x.id===id);if(hit&&navigator.clipboard?.writeText){navigator.clipboard.writeText(buildScriptCopyText(hit)).then(()=>toast('已复制文案正文')).catch(()=>toast('复制失败，请手动选中复制'))}return}if(a==='open-flower')return openFlowerModal(id||'');if(a==='retract-flower')return void retractFlowerAction(id);if(a==='toggle-flower-comment')return toggleFlowerComment(id);if(a==='submit-flower-comment')return void submitFlowerCommentAction(id);if(a==='delete-flower-comment'){armInlineDelete(triggerEl,'确认删?','删除',()=>void deleteFlowerCommentAction(id));return}if(a==='redeem-praise-reward')return void redeemPraiseRewardAction(id,m,x);if(a==='go-flower-comment'){openFlowerComments.add(id);if(!(praiseState?.flowers||[]).slice(0,8).some(f=>f.id===id))praiseWallExpanded=true;nav('team');requestAnimationFrame(()=>document.getElementById('flower-item-'+id)?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'center'}));return}if(a==='sales-board-person')return openSalesPersonDeals(id);if(a==='sales-intake-range'){salesIntakeRange=id==='month'?'month':'7d';writeUiPref('sales-intake-range',salesIntakeRange);render();return}if(a==='sales-intake-detail')return openSalesIntakeDetail(id,m);if(a==='go-sales-board')return nav('sales');if(a==='person-flowers')return void openPersonFlowers(id,'all');if(a==='person-flowers-month')return void openPersonFlowers(id,m||'all');if(a==='person-flowers-more'){if(praiseHistoryState){praiseHistoryState.limit+=20;renderPersonFlowersDrawer()}return}if(a==='praise-wall-tag'){praiseWallTag=s.slice('praise-wall-tag:'.length);praiseWallExpanded=false;render();return}if(a==='praise-wall-note-only'){praiseWallNoteOnly=!praiseWallNoteOnly;praiseWallExpanded=false;render();return}if(a==='praise-wall-toggle'){praiseWallExpanded=!praiseWallExpanded;render();return}if(a==='praise-clap')return void clapCelebrationAction(id);if(a==='praise-wall'){dismissPraiseBanner();nav('team');requestAnimationFrame(()=>$('#praise-wall')?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'start'}));return}if(a==='home-work-filter'){homeWorkFilter=id;render();return}if(a==='team-feed-cat'){homeFeedCategory=id||'all';render();return}if(a==='team-feed-toggle'){homeFeedExpanded=!homeFeedExpanded;render();return}if(a==='go-calendar-date'){if(/^\d{4}-\d{2}-\d{2}$/.test(id))month=id.slice(0,7);nav('calendar');return}if(a==='go-hot-videos'){scriptsSubTab='hot';nav('scripts');void loadHotVideos(false);return}if(a==='service-view'){serviceViewMode=id==='kanban'?'kanban':'list';writeUiPref('service-view',serviceViewMode);render();return}if(a==='calendar-view'){calendarViewMode=id==='week'?'week':'month';writeUiPref('calendar-view',calendarViewMode);render();return}if(a==='calendar-week-prev'){calendarWeekAnchor=shiftDay(calendarWeekAnchor,-7);render();return}if(a==='calendar-week-next'){calendarWeekAnchor=shiftDay(calendarWeekAnchor,7);render();return}if(a==='calendar-week-today'){calendarWeekAnchor=today();render();return}if(a==='detail-step')return stepClientDetail(Number(id));if(a==='expand-composer'){composerExpanded=true;const sheetId=$('.drawer.sheet')?.dataset?.clientSheet;if(sheetId){renderClientDetailFoot(sheetId);$('#sheet-log-text')?.focus();}return}if(a==='chip-clear')return clearChipAction(id);if(a.startsWith('crm-sheet-')&&page==='clients'&&crmTab==='sheet')return changeCrmSheet(a,id);if(a==='service-todo')return selectServiceTask(id);if(a==='service-sort')return cycleServiceSort(id,m);if(a==='cycle-priority')return cycleServicePriority(id);if(a==='confirm-renewed'||a==='confirm-no-renewal')return confirmRenewalStatus(id,m,a==='confirm-renewed'?'已续费':'不续费');if(a==='stop-details')return stopDetailsForm(id);if(a==='sales-scope')return changeSalesScope(id);if(a==='sales-plan')return salesPlanForm(id);if(a==='sales-transfer')return salesTransferForm(id);if(a==='sales-stage'){clientForm(id);$('#f-stage')?.focus();return}if(a==='service-quick')return applyServiceQuickFilter(id);if(a==='home-delivery')return openHomeDeliveries();if(a==='home-alert')return openHomeAlert(id);if(a==='choose-actor')return chooseActor(id);if(a==='set-actor')return setActor(id,m);if((a==='ledger-tab'&&Object.hasOwn(ledgerFilters,id))||a==='ledger-unpaid'||a==='ledger-clear')return changeLedgerView(a,id);if(a==='service-start-today')return startServiceNow();if(a==='fill-launch')return fillLaunch(id);if(a==='edit-summary')return editSummary(id,m);if(a==='service-batches')return serviceBatches(id);if(a==='filming-schedules')return filmingSchedules(id);if(a==='delete-client')return confirmClientRemoval(id);if(a==='restore-client')return setClientRemoval(id,false);if(client(id)?.deletedAt&&['detail','edit-client','ownership','delivery','task','renew','new-batch'].includes(a))return;if(a==='crm-tab'){const goTab=()=>{if(id==='presales')return nav('sales');const nextId=id==='archive'?'sheet':id;if(!['sheet','trash'].includes(nextId))return;if(!isCrmArchiveView(crmTab)||!isCrmArchiveView(nextId))resetCrmFilters();page='clients';crmTab=nextId;render()};if(crmTab==='sheet'&&id!=='sheet'){flushCrmSheetAutosave();if(hasUnsavedCrmSheet())return guardUnsavedCrmSheet(goTab)}return goTab()}if(a==='delete-batch')return confirmScheduleRemoval(id);if(a==='restore-batch')return restoreSchedule(id);if(a==='mark-batch-filmed')return markBatchFilmedAction(id);if(a==='push-batch-reimburse')return openPushActorReimburseModal(id);if(a==='scripts-subtab'){scriptsSubTab=id==='hot'?'hot':'scripts';if(scriptsSubTab==='hot')void loadHotVideos(false);render();return}if(a==='scripts-refresh'){void loadScripts(true);return}if(a==='hot-videos-refresh'){void loadHotVideos(true);return}if(a==='hot-video-focus-new'){const inp=$('tr[data-hv-row="new"] [data-hv-cell="videoUrl"]');if(inp){inp.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'center'});inp.focus()}return}if(a==='hv-sort'){if(hotVideoSortKey===id){hotVideoSortDir=hotVideoSortDir==='asc'?'desc':(hotVideoSortDir==='desc'?'custom':'asc')}else{hotVideoSortKey=id;hotVideoSortDir='asc'}render();return}if(a==='hot-video-import')return openHotVideoImportModal();if(a==='hot-video-copy'){const v=(hotVideosState?.videos||[]).find(x=>x.id===id);if(v)copyTextToClipboard(v.videoUrl,'已复制视频链接');return}if(a==='hot-video-delete'){armInlineDelete(triggerEl,'确认删?','×',()=>void productionApi('/hot-videos',{action:'delete',id}).then(()=>{selectedHotVideoIds.delete(id);toast('已删除跑量案例');return loadHotVideos(true)}).catch(e=>toast(e.message)));return}if(a==='hot-video-copy-batch'){const items=(hotVideosState?.videos||[]).filter(x=>selectedHotVideoIds.has(x.id));if(!items.length)return toast('请先勾选案例');copyTextToClipboard(buildHotVideoShareText(items),`已复制 ${items.length} 条发客案例`);return}if(a==='hot-video-batch-delete'){if(!selectedHotVideoIds.size)return toast('请先勾选要删除的案例');modal('批量删除跑量案例',`<p class="notice">确定删除已勾选的 <strong>${selectedHotVideoIds.size} 条</strong>跑量案例吗？</p>`+form('','hot-video-batch-delete','确认批量删除'));return}if(a==='hot-video-clear-sel'){selectedHotVideoIds.clear();render();return}if(a==='hot-video-reset-filters'){hotVideoSearch='';hotVideoIndustry='';hotVideoTier='';hotVideoType='';hotVideoPerf='';render();return}if(a==='prod-refresh'){void guardProdSheetFlush(()=>{prodSheetDrafts.clear();prodNewRows=[];prodDeletedIds.clear();void loadProduction(true,productionMonth)});return}if(a==='prod-month-prev'){void guardProdSheetFlush(()=>{prodSheetDrafts.clear();prodNewRows=[];prodDeletedIds.clear();productionMonth=shiftMonth(productionMonth,-1);void loadProduction(true,productionMonth)});return}if(a==='prod-month-next'){void guardProdSheetFlush(()=>{prodSheetDrafts.clear();prodNewRows=[];prodDeletedIds.clear();productionMonth=shiftMonth(productionMonth,1);void loadProduction(true,productionMonth)});return}if(a==='prod-select-editor'){prodActiveEditorId=id;render();return}if(a==='prod-toggle-all-days'){prodShowAllDays=!prodShowAllDays;render();return}if(a==='prod-add-day-row'){addProdDayRow(id);return}if(a==='prod-paste-open'){openProdPasteModal();return}if(a==='prod-export-csv'){exportProductionCsv();return}if(a==='prod-sheet-save-all'){void flushProdSheetAutoSave(false);return}if(a==='prod-sheet-delete-row'){void deleteProdSheetRow(id,triggerEl);return}if(a==='nonservice-stopped-page'){nonserviceStoppedPage=Math.max(0,nonserviceStoppedPage+Number(id));refreshServiceCustomerResults();return}if(a==='sales-page'){salesListPage=Math.max(0,salesListPage+Number(id));refreshCrmCustomerResults(false);return}if(a==='scripts-page'){scriptsListPage=Math.max(0,scriptsListPage+Number(id));const tbody=$('#script-xl-tbody');if(tbody){tbody.innerHTML=scriptsExcelRowsHtml();const pf=$('#scripts-page-footer');if(pf)pf.innerHTML=listPagerHtml(scriptsListPage,filteredScriptsList().length,'scripts-page','篇');requestAnimationFrame(autoSizeAllScriptTextareas)}else render();return}if(a==='script-toggle-clip'){toggleScriptClippedById(s.slice('script-toggle-clip:'.length));return}if(a==='prod-pick-client'){return guardDiscardInlineScript(()=>{productionSelectedClient=s.slice('prod-pick-client:'.length);selectedScriptIds.clear();scriptBatchFilter='';productionScriptSearch='';scriptsListPage=0;resetScriptReaderState();render()})}if(a==='open-client-scripts'){return guardDiscardInlineScript(()=>{page='scripts';scriptsSubTab='scripts';productionSelectedClient=id||'';selectedScriptIds.clear();scriptBatchFilter='';scriptsListPage=0;resetScriptReaderState();close({force:true});void loadScripts(true);render()})}if(a==='script-view')return void openScriptDetailDrawer(id);if(a==='script-select'){return guardDiscardInlineScript(()=>{selectedScriptActiveId=s.slice('script-select:'.length);scriptInlineEditing=false;scriptInlineDirty=false;const mid=$('#script-mid-results'),rp=$('#script-reader-pane');if(mid&&rp){mid.innerHTML=scriptsMidListHtml();rp.innerHTML=scriptReaderPaneHtml()}else render();if(window.innerWidth<=960)$('#script-reader-pane')?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'start'})})}if(a==='script-step'){return guardDiscardInlineScript(()=>{const list=filteredScriptsList();if(!list.length)return;const delta=Number(id)||0,curIdx=Math.max(0,list.findIndex(x=>x.id===selectedScriptActiveId)),nextIdx=Math.max(0,Math.min(list.length-1,curIdx+delta));selectedScriptActiveId=list[nextIdx].id;scriptInlineEditing=false;scriptInlineDirty=false;const mid=$('#script-mid-results'),rp=$('#script-reader-pane');if(mid&&rp){mid.innerHTML=scriptsMidListHtml();rp.innerHTML=scriptReaderPaneHtml()}else render();const activeEl=document.querySelector(`[data-script-item="${CSS.escape(selectedScriptActiveId)}"]`);activeEl?.scrollIntoView({block:'nearest'})})}if(a==='script-month'){return guardDiscardInlineScript(()=>{const mVal=s.slice('script-month:'.length);scriptBatchFilter=scriptBatchFilter===mVal?'':mVal;scriptsListPage=0;render()})}if(a==='script-tag'){return guardDiscardInlineScript(()=>{const t=s.slice('script-tag:'.length);scriptTagFilter=scriptTagFilter===t?'':t;scriptsListPage=0;render()})}if(a==='script-reset-filters'){return guardDiscardInlineScript(()=>{productionScriptSearch='';scriptTagFilter='';scriptBatchFilter='';scriptsListPage=0;render()})}if(a==='script-copy'){const sid=s.slice('script-copy:'.length);const sc=(productionScriptsDetail?.scripts||[]).find(x=>x.id===sid);if(sc)copyTextToClipboard(buildScriptCopyText(sc),'已复制全文');return}if(a==='script-copy-all'){const items=filteredScriptsList();if(!items.length)return toast('当前列表暂无可复制的文案');const sm=scriptMonthSeqMap();const txt=items.map((x,i)=>`【#${sm.get(x.id)||i+1} · ${scriptMonthDisplay(normalizeScriptMonthKey(x.batchLabel))}】\n${buildScriptCopyText(x)}`).join('\n\n---\n\n');copyTextToClipboard(txt,`已复制当前筛选的 ${items.length} 篇文案`);return}if(a==='script-focus-new'){const ta=$('tr[data-script-row="new"] [data-script-cell="scriptBody"]');if(ta){ta.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'center'});ta.focus()}return}if(a==='script-delete-inline'){scheduleScriptDeleteWithUndo(s.slice('script-delete-inline:'.length));return}if(a==='script-batch-copy'){const items=filteredScriptsList().filter(x=>selectedScriptIds.has(x.id));if(!items.length)return toast('请先勾选文案');const sm=scriptMonthSeqMap();const txt=items.map((x,i)=>`【#${sm.get(x.id)||i+1}】\n${buildScriptCopyText(x)}`).join('\n\n---\n\n');copyTextToClipboard(txt,`已批量复制 ${items.length} 篇文案`);return}if(a==='script-edit-toggle'){if(isScriptsReadOnly())return;selectedScriptActiveId=s.slice('script-edit-toggle:'.length);scriptInlineEditing=true;scriptInlineDirty=false;const rp=$('#script-reader-pane');if(rp)rp.innerHTML=scriptReaderPaneHtml();else render();requestAnimationFrame(()=>$('#script-reader-pane textarea[name="scriptBody"]')?.focus());return}if(a==='script-edit-cancel'){return guardDiscardInlineScript(()=>{scriptInlineEditing=false;scriptInlineDirty=false;const rp=$('#script-reader-pane');if(rp)rp.innerHTML=scriptReaderPaneHtml();else render()})}if(a==='script-bulk')return openBulkScriptsModal(s.slice('script-bulk:'.length));if(a==='script-new')return openNewScriptModal(s.slice('script-new:'.length));if(a==='script-folder-new')return openScriptFolderNewModal();if(a==='script-folder-rename')return openScriptFolderRenameModal(s.slice('script-folder-rename:'.length));if(a==='script-folder-delete')return confirmScriptFolderDelete(s.slice('script-folder-delete:'.length));if(a==='script-batch-month')return openScriptBatchMonthModal();if(a==='script-batch-delete')return confirmScriptBatchDelete();if(a==='script-batch-move')return openScriptBatchMoveModal();if(a==='script-clear-sel'){selectedScriptIds.clear();render();return}if(a==='script-delete')return confirmScriptRemoval(id);if(a==='calendar-list')return changeCalendarList(id);if(a==='calendar-prev'){month=shiftMonth(month,-1);render();return}if(a==='calendar-next'){month=shiftMonth(month,1);render();return}if(a==='calendar-today'){month=monthNow();render();return}if(a==='schedule-day')return batchForm(null,null,{date:id,slot:m});if(a==='new-attendance')return openAttendanceModal(today(),'');if(a==='add-attendance')return openAttendanceModal(id, '');if(a==='edit-attendance')return openAttendanceModal('',id);if(a==='delete-attendance')return confirmAttendanceRemoval(id);if(a==='view-knowledge')return viewAnnouncement(id,true);if(a==='new-knowledge')return announcementForm('',true);if(a==='edit-knowledge')return announcementForm(id,true);if(a==='delete-knowledge')return confirmAnnouncementRemoval(id,true);if(a==='view-announcement')return viewAnnouncement(id);if(a==='announcement-overview')return toggleAnnouncementOverview(id);if(a==='new-announcement')return announcementForm();if(a==='edit-announcement')return announcementForm(id);if(a==='delete-announcement')return confirmAnnouncementRemoval(id);if(a==='new-feedback')return feedbackForm();if(a==='edit-feedback')return feedbackForm(id);if(a==='edit-reply')return editFeedbackReply(id,m);if(a==='delete-feedback'||a==='delete-reply')return confirmFeedbackRemoval(id,m);if(a==='feedback-detail')return feedbackDetail(id);if(a==='close')return close();if(a==='new-client')return clientForm();if(a==='handoff-client')return editHandoff(id);if(a==='edit-client')return clientForm(id);if(a==='detail-tab')return selectClientDetailTab(id,m);if(a==='detail')return detail(id,m);if(a==='customer-billing')return detail(id,'billing',isArchiveStage(client(id)?.stage));if(a==='daily-budget')return dailyBudgetForm(id);if(a==='new-batch')return batchForm(null,id);if(a==='edit-batch')return batchForm(id);if(a==='ownership')return ownershipForm(id);if(a==='delivery')return deliveryForm(id);if(a==='new-service-cycle')return confirmNewServiceCycle(id);
if(a==='production-progress')return productionProgressForm(id,Number(m));if(a==='task')return taskForm(id,Number(m));if(a==='renew')return renewForm(id,m);if(a==='new-person')return personForm();if(a==='edit-person')return personForm(id);if(a==='export')return exportData();if(a==='reminders')return openRenewalReminders()}
function positionRowMoreMenu(menu){
 const summary=menu.querySelector('summary'),pop=menu.querySelector('.row-more-popover');
 if(!summary||!pop)return;
 if(!menu.open){pop.style.top='';pop.style.bottom='';pop.style.right='';delete pop.dataset.flip;return}
 for(const other of document.querySelectorAll('.row-more-menu[open]'))if(other!==menu)other.open=false;
 const r=summary.getBoundingClientRect();
 const popHeight=pop.offsetHeight||96;
 const flipUp=window.innerHeight-r.bottom<popHeight+16&&r.top>popHeight+16;
 pop.style.right=Math.max(8,window.innerWidth-r.right)+'px';
 pop.dataset.flip=flipUp?'up':'down';
 if(flipUp){pop.style.bottom=(window.innerHeight-r.top+4)+'px';pop.style.top='auto'}
 else{pop.style.top=(r.bottom+4)+'px';pop.style.bottom='auto'}
}
document.addEventListener('toggle',e=>{if(e.target.classList?.contains('row-more-menu'))positionRowMoreMenu(e.target)},true);
document.addEventListener('scroll',()=>{for(const m of document.querySelectorAll('.row-more-menu[open]'))m.open=false},true);
document.addEventListener('dblclick',e=>{
 const sRow=e.target.closest?.('tr.script-xl-row:not(.is-new)');
 if(sRow&&!isScriptsReadOnly()&&!e.target.closest('button,.chk-col,input[type="checkbox"],input[type="month"]')){
  const sid=sRow.dataset.scriptRow||'';
  if(typeof e.target.selectionEnd==='number'){try{e.target.setSelectionRange(e.target.selectionEnd,e.target.selectionEnd)}catch{}}
  window.getSelection?.()?.removeAllRanges?.();
  toggleScriptClippedById(sid,sRow);
  return;
 }
 const projCell=e.target.closest?.('[data-prod-cell="projectName"],.excel-proj-cell');
 if(projCell){
  if(productionState?.locked)return toast('本月已锁账，不可修改');
  const pRow=projCell.closest('tr[data-prod-row]');
  const rowId=pRow?.dataset?.prodRow||'';
  if(!rowId||rowId.startsWith('blank:'))return;
  const projInp=pRow.querySelector('[data-prod-cell="projectName"]');
  if(!projInp||!projInp.value.trim())return;
  if(typeof projInp.selectionEnd==='number'){try{projInp.setSelectionRange(projInp.selectionEnd,projInp.selectionEnd)}catch{}}
  window.getSelection?.()?.removeAllRanges?.();
  const next=!pRow.classList.contains('is-completed');
  pRow.classList.toggle('is-completed',next);
  const logObj=(productionState?.logs||[]).find(x=>x.id===rowId);
  if(logObj)logObj.isCompleted=next;
  const nr=prodNewRows.find(x=>x.id===rowId);
  if(nr)nr.isCompleted=next;
  if(prodSheetDrafts.has(rowId))prodSheetDrafts.get(rowId).isCompleted=next;
  if(rowId.startsWith('new:')){
   const base=getProdDraftOrRow(rowId);
   if(base){prodSheetDrafts.set(rowId,{...base,isCompleted:next});void flushProdSheetAutoSave(true)}
   return;
  }
  void productionApi('/logs',{action:'toggle_complete',id:rowId,isCompleted:next}).catch(err=>{
   pRow.classList.toggle('is-completed',!next);
   if(logObj)logObj.isCompleted=!next;
   if(prodSheetDrafts.has(rowId))prodSheetDrafts.get(rowId).isCompleted=!next;
   toast(err.message||'完成标记保存失败');
  });
 }
});
document.addEventListener('click',e=>{
 for(const menu of document.querySelectorAll('.row-more-menu[open]'))if(!menu.contains(e.target))menu.open=false;
 const toastUndo=e.target.closest?.('[data-toast-undo]');
 if(toastUndo){const fn=window._toastUndoFn;window._toastUndoFn=null;clearTimeout(window.toastTimer);$('#toast')?.classList.remove('is-visible','is-bump','has-action');fn?.();return}
 if(e.target.closest?.('[data-praise-dismiss]')){dismissPraiseBanner();return}
 const finLink=e.target.closest?.('a[data-finance-link]');
 if(finLink){if(hasAnyUnsavedEdits()){e.preventDefault();guardLeaveWorkspace(()=>{location.href=finLink.getAttribute('href')||'/finance/'});return}flushCrmSheetAutosave()}
 const cmdItem=e.target.closest?.('[data-cmd-index]');
 if(cmdItem){const item=cmdItems[Number(cmdItem.dataset.cmdIndex)];closeCommandPalette();item?.run?.();return}
 if(e.target.matches?.('input[data-batch-date]')&&e.target.showPicker){try{e.target.showPicker()}catch{}return}
 const b=e.target.closest('button');
 if(b){
  if(b.closest('.row-more-popover'))for(const m of document.querySelectorAll('.row-more-menu[open]'))m.open=false;
  if(b.dataset.feedbackFilter){feedbackFilter=b.dataset.feedbackFilter;render();return}
  if(b.dataset.fieldStep){adjustFieldStep(b.parentElement.querySelector('[data-step-input]'),Number(b.dataset.fieldStep));return}
  if(b.dataset.budgetDelta){adjustDailyBudget(b.dataset.budgetClient,Number(b.dataset.budgetDelta),b);return}
  if(b.dataset.price){const p=$('#f-price');if(p){p.value=b.dataset.price;p.dispatchEvent(new Event('input',{bubbles:true}));const fa=$('#f-firstAmount');if(fa&&!fa.dataset.manual)fa.value=b.dataset.price}return}
  if(b.dataset.nav)nav(b.dataset.nav);
  else if(b.dataset.action)action(b.dataset.action,b);
  else if(b.dataset.filter){filter=b.dataset.filter;render()}
  else if(b.dataset.stageFilter){page=isArchiveStage(b.dataset.stageFilter)?'clients':'sales';resetCrmFilters();if(page==='sales')salesScope='all';crmTab=page==='clients'?'sheet':'presales';filter=page==='clients'?'全部':b.dataset.stageFilter;render()}
  return;
 }
 if(e.target.classList.contains('modal-bg'))close();
 else if(!e.target.closest('a,button,input,select,textarea,label,summary,details:not(.service-group),.service-priority')&&!window.getSelection?.()?.toString()){
  const trigger=e.target.closest('.compact-service-table [data-service-client]')?.querySelector('.compact-service-name')||e.target.closest('[data-kanban-client]')?.querySelector('.kanban-card-title');
  if(trigger){trigger.focus({preventScroll:true});action(trigger.dataset.action);return}
  const crmRow=e.target.closest('tr[data-crm-client]');
  if(crmRow&&!crmRow.closest('.crm-sheet-table')){const c=client(crmRow.dataset.crmClient);if(c)detail(c.id,isArchiveStage(c.stage)?'overview':'timeline');return}
  const salesRow=e.target.closest('tr[data-sales-client]');
  if(salesRow){detail(salesRow.dataset.salesClient,'timeline');}
 }
});
document.addEventListener('change',e=>{const t=e.target;if(t.matches?.('[data-image-files],[data-document-files]')){renderDropzonePreviews(t.closest('.file-dropzone'));return}if(t.hasAttribute?.('data-comment-image-input')){appendCommentImages(t.dataset.commentImageInput,t.files);t.value='';return}clearScheduleWarning(t);const drawerForm=t.closest?.('.drawer form:not(.log-composer)');if(drawerForm&&!isWorkspaceSearch(t)){drawerForm.dataset.formDirty='1';$('#drawer-dirty-guard')?.remove()}if(t.hasAttribute?.('data-crm-sheet-check-all')){for(const box of document.querySelectorAll('[data-crm-sheet-check]')){box.checked=t.checked;const cid=box.dataset.crmSheetCheck;if(t.checked)crmSheetSelected.add(cid);else crmSheetSelected.delete(cid);box.closest('tr')?.classList.toggle('sheet-row-selected',t.checked)}updateCrmSheetBatchBar();return}if(t.hasAttribute?.('data-crm-sheet-check')){const cid=t.dataset.crmSheetCheck;if(t.checked)crmSheetSelected.add(cid);else crmSheetSelected.delete(cid);t.closest('tr')?.classList.toggle('sheet-row-selected',t.checked);updateCrmSheetBatchBar();return}if(t.hasAttribute?.('data-crm-sheet-option')){if(t.checked)crmSheetFilterDraft.add(t.value);else crmSheetFilterDraft.delete(t.value);return}if(t.dataset.crmCell){stageCrmSheetCell(t);flushCrmSheetAutosave();return}if(Object.hasOwn(ledgerFilters[ledgerTab],t.dataset.ledgerFilter)){ledgerFilters[ledgerTab][t.dataset.ledgerFilter]=t.value;$('[data-action="ledger-unpaid"]')?.setAttribute('aria-pressed',String(ledgerFilters.service.status==='outstanding'));$('#ledger-results').innerHTML=ledgerResults()}else if(t.dataset.workOwner!==undefined){workOwnerFilter=t.value;render();$('[data-work-owner]').focus()}else if(Object.hasOwn(crmFilters,t.dataset.crmFilter)){crmFilters[t.dataset.crmFilter]=t.value;refreshCrmCustomerResults()}else if(t.hasAttribute('data-service-priority')){updateServicePriority(t)}else if(t.hasAttribute('data-priority-only')){collaborationPriorityOnly=t.checked;refreshServiceCustomerResults()}else if(t.hasAttribute('data-collab-owner')){collaborationOwner=t.value;if(t.value&&serviceQuickFilters[page]==='mine')serviceQuickFilters[page]='all';render();$('[data-collab-owner]')?.focus({preventScroll:true})}else if(t.hasAttribute('data-collab-stage')){collaborationStage=t.value;render()}else if(t.hasAttribute('data-calendar-owner')){calendarOwnerFilter=t.value;render();$('[data-calendar-owner]')?.focus({preventScroll:true})}else if(t.hasAttribute('data-calendar-actor')){calendarActorFilter=t.value;render();$('[data-calendar-actor]')?.focus({preventScroll:true})}else if(t.id==='f-paymentDate'||t.id==='f-start'){delete t.dataset.autoToday}else if(t.id==='f-stage'){const won=t.value==='已成交';refreshFilmingForm();if($('#handoff-field'))$('#handoff-field').hidden=!won;const intentBox=$('#presales-intent-field');if(intentBox)intentBox.hidden=isArchiveStage(t.value);const loss=$('#sales-loss-fields');if(loss)loss.hidden=t.value!=='暂不合作';if(t.value==='暂不合作'&&$('#f-salesRevisitDate')&&!$('#f-salesRevisitDate').value)$('#f-salesRevisitDate').value=today();const stop=$('#stop-details-fields');if(stop)stop.hidden=t.value!=='已停投';if($('#service-start-fields'))$('#service-start-fields').hidden=!won;if(won&&$('#f-paymentDate')&&!$('#f-paymentDate').value)$('#f-paymentDate').value=today();const dealBox=$('#deal-won-fields');if(dealBox)dealBox.hidden=!won;$('#f-actor').required=false;syncNewClientWonDates(t.form,won);refreshClientServiceTransition();
  const delBox=$('#client-delivery-fields');if(delBox)delBox.hidden=!(won||t.value==='已停投'||delBox.dataset.keepOpen==='1');
  const routeHint=$('#client-route-hint');if(routeHint){const df=t.form?.dataset?.form||'';const exId=df.startsWith('client:')?df.slice(7):'';const base=exId?client(exId):null;routeHint.textContent=clientRouteLabel(base?{...base,stage:t.value}:t.value,$('#f-cooperationMode')?.value)}
  for(const pillBtn of document.querySelectorAll('[data-stage-pill]')){
   const st=pillBtn.dataset.stagePill,on=st===t.value;
   pillBtn.setAttribute('aria-pressed',String(on));
   pillBtn.className='client-stage-pill '+(on?(st==='已成交'?'is-won':(st==='已停投'||st==='暂不合作'?'is-loss':'is-on')):'');
  }}else if(t.id==='f-cooperationMode'||t.id==='f-packageType'){
  if(t.id==='f-packageType'&&t.value==='纯返点投放'){const modeSel=$('#f-cooperationMode');if(modeSel)modeSel.value='rebate'}
  const modeVal=$('#f-cooperationMode')?.value||'service';
  const priceInp=$('#f-price');
  if(priceInp){priceInp.required=modeVal!=='rebate'&&priceInp.placeholder==='';if(modeVal==='rebate'&&priceInp.value==='')priceInp.value='0'}
  const routeHint=$('#client-route-hint');if(routeHint){const df=t.form?.dataset?.form||'';const exId=df.startsWith('client:')?df.slice(7):'';const base=exId?client(exId):null;const st=$('#f-stage')?.value||(base?.stage||'初步接触');routeHint.textContent=clientRouteLabel(base?{...base,stage:st}:st,modeVal)}
  refreshClientServiceTransition();
 }else if(t.id==='f-actor'){syncBatchActorFields({autoFill:true})}else if(t.id==='f-requiresFilming'){refreshFilmingForm()}else if(t.hasAttribute('data-month')){if(t.value){month=t.value;void loadClientBilling(month,{force:true});render()}}else if(t.hasAttribute('data-sales-board-month')){salesBoardMonth=t.value;render();void loadSalesBoard(true,salesBoardMonth)}else if(t.hasAttribute('data-praise-month')){praiseMonth=t.value;praiseWallTag='';praiseWallExpanded=false;void loadPraise(true,praiseMonth)}else if(t.dataset.prodCell){stageProdSheetCell(t);return}else if(t.hasAttribute('data-prod-month')){const nextMonth=t.value;void guardProdSheetFlush(()=>{prodSheetDrafts.clear();prodNewRows=[];prodDeletedIds.clear();productionMonth=nextMonth;void loadProduction(true,productionMonth)})}else if(t.hasAttribute('data-prod-editor')){productionEditorFilter=t.value;render()}else if(t.hasAttribute('data-prod-status')){productionStatusFilter=t.value;render()}else if(t.hasAttribute('data-hot-industry')){productionHotIndustry=t.value;render()}else if(t.hasAttribute('data-script-batch')){scriptBatchFilter=t.value;render()}else if(t.hasAttribute('data-hv-industry')){hotVideoIndustry=t.value;render()}else if(t.hasAttribute('data-hv-tier')){hotVideoTier=t.value;render()}else if(t.hasAttribute('data-hv-type')){hotVideoType=t.value;render()}else if(t.hasAttribute('data-hv-perf')){hotVideoPerf=t.value;render()}else if(t.hasAttribute('data-hv-check')){const vid=t.dataset.hvCheck;if(t.checked)selectedHotVideoIds.add(vid);else selectedHotVideoIds.delete(vid);render()}else if(t.hasAttribute('data-hv-check-all')){for(const v of filteredHotVideos()){if(t.checked)selectedHotVideoIds.add(v.id);else selectedHotVideoIds.delete(v.id)}render()}else if(t.hasAttribute('data-script-check')){const sid=t.dataset.scriptCheck;if(t.checked)selectedScriptIds.add(sid);else selectedScriptIds.delete(sid);render()}else if(t.hasAttribute('data-script-check-all')){for(const s of filteredScriptsList()){if(t.checked)selectedScriptIds.add(s.id);else selectedScriptIds.delete(s.id)}render()}else if(t.dataset.scriptCell){void saveScriptInlineRow(t.closest('tr[data-script-row]'),t);return}else if(t.dataset.hvCell){void saveHotVideoInlineRow(t.closest('tr[data-hv-row]'),t);return}else if(t.form?.dataset?.form?.startsWith('hot-video:')){if(t.name==='clientName'){const cli=(hotVideosState?.clients||visibleClients()).find(c=>c.name===t.value.trim());if(cli?.industry&&t.form.industry&&!t.form.industry.value.trim())t.form.industry.value=cli.industry}else if(t.name==='videoUrl'){const ex=extractClientSideVideoUrlAndTitle(t.value);if(ex.url){t.value=ex.url;if(ex.title&&t.form.title&&!t.form.title.value.trim())t.form.title.value=ex.title}}}else if(t.hasAttribute('data-att-kind')){syncAttendanceModalFields(t.form)}else if(t.dataset.setupClient){updateOnboardingProgress(t)}else if(t.dataset.taskClient){if(t.dataset.taskField==='owner'&&!ownerAllowed(t.value,taskRole(t.dataset.taskIndex))){toast('请按岗位分配负责人');render();return}editClientTasks(client(t.dataset.taskClient))[+t.dataset.taskIndex][t.dataset.taskField]=t.value;save();toast('已更新执行环节')}});
function isCustomerSearch(input){return ['search','service-customer-search','ledger-search','calendar-search'].includes(input.id)}
function updateCustomerSearch(input){
 if(input.id==='search')updateCrmCustomerSearch(input);
 else if(input.id==='ledger-search')updateLedgerSearch(input);
 else if(input.id==='calendar-search'){if(calendarSearchQuery!==input.value){calendarSearchQuery=input.value;const box=$('#calendar-results');if(box)box.innerHTML=calendarResultsBody();else render()}}
 else updateServiceCustomerSearch(input);
}
function isWorkspaceSearch(input){return input.id==='knowledge-search'||input.id==='crm-sheet-filter-search'||input.id==='cmd-input'||input.id==='script-global-search'||input.id==='script-sidebar-search'||input.id==='script-body-search'||input.id==='hot-video-search'||input.id==='f-client-filter'||isCustomerSearch(input)}
function updateWorkspaceSearch(input){
 if(input.id==='f-client-filter'){
  const sel=$('#f-client');
  if(!sel||!Array.isArray(sel._allClientOpts))return;
  const kw=input.value.trim().normalize('NFKC').toLowerCase();
  const cur=sel.value;
  const filtered=kw?sel._allClientOpts.filter(o=>String(o.label||'').normalize('NFKC').toLowerCase().includes(kw)):sel._allClientOpts;
  const list=filtered.length?filtered:[{value:'',label:'无匹配客户'}];
  sel.innerHTML=options(list,list.some(o=>o.value===cur)?cur:list[0].value);
  return;
 }
 if(input.id==='cmd-input')return renderCommandResults(input.value);
 if(input.id==='crm-sheet-filter-search')return refreshCrmSheetFilterOptions(input.value);
 if(input.id==='script-global-search'){scriptGlobalQuery=input.value;clearTimeout(scriptGlobalTimer);if(!scriptGlobalQuery.trim()){scriptGlobalData=null;scriptGlobalPage=0;render();const el=$('#script-global-search');if(el)el.focus();return}scriptGlobalTimer=setTimeout(()=>void runGlobalScriptSearch(0),220);return}
 if(input.id==='script-sidebar-search'){productionSidebarQuery=input.value;const box=$('#script-sidebar-results');if(box)box.innerHTML=scriptsSidebarItemsHtml();else render();return}
 if(input.id==='script-body-search'){productionScriptSearch=input.value;scriptsListPage=0;const tbody=$('#script-xl-tbody');if(tbody){tbody.innerHTML=scriptsExcelRowsHtml();const cnt=$('#script-xl-count');const total=filteredScriptsList().length;if(cnt)cnt.textContent=String(total);const pf=$('#scripts-page-footer');if(pf)pf.innerHTML=listPagerHtml(scriptsListPage,total,'scripts-page','篇');requestAnimationFrame(autoSizeAllScriptTextareas)}else render();return}
 if(input.id==='hot-video-search'){hotVideoSearch=input.value;const box=$('#hot-video-tbody');if(box){box.innerHTML=hotVideosRowsHtml();const cnt=$('#hv-count');if(cnt)cnt.textContent=String(filteredHotVideos().length)}else render();return}
 if(input.id!=='knowledge-search')return updateCustomerSearch(input);
 knowledgeQuery=input.value;
 $('#reading-results').innerHTML=announcementCards(true);
}
document.addEventListener('compositionstart',e=>{if(isWorkspaceSearch(e.target)||e.target.dataset.crmCell||e.target.dataset.prodCell)e.target.dataset.composing='true'});
document.addEventListener('compositionend',e=>{
 if(e.target.dataset.crmCell){delete e.target.dataset.composing;stageCrmSheetCell(e.target);return}
 if(e.target.dataset.prodCell){delete e.target.dataset.composing;stageProdSheetCell(e.target);return}
 if(!isWorkspaceSearch(e.target))return;
 delete e.target.dataset.composing;
 updateWorkspaceSearch(e.target);
});
document.addEventListener('paste',e=>{
 if(e.target?.dataset?.hvCell){
  const txt=e.clipboardData?.getData('text/plain')||'';
  if(txt.includes('\t')||txt.includes('\n')){
   e.preventDefault();
   void productionApi('/hot-videos',{action:'batch_import',text:txt}).then(res=>{
    toast(`已粘贴导入 ${res.created} 条${res.skippedDuplicates?`，跳过重复 ${res.skippedDuplicates} 条`:''}`);
    return loadHotVideos(true);
   }).catch(err=>toast(err.message||'粘贴导入失败'));
  }
  return;
 }
 if(!e.target?.dataset?.prodCell)return;
 const txt=e.clipboardData?.getData('text/plain')||'';
 if(!txt.includes('\t')&&!txt.includes('\n'))return;
 e.preventDefault();
 const tr=e.target.closest('tr[data-prod-row]');
 const rawId=tr?.dataset?.prodRow||'';
 const fallbackDate=rawId.startsWith('blank:')?rawId.slice(6):(getProdDraftOrRow(rawId)?.workDate||today());
 void submitProdPaste(txt,fallbackDate);
});
document.addEventListener('dragstart',e=>{
 const tr=e.target.closest?.('tr.hv-row[draggable="true"]');
 if(!tr||e.target.matches?.('input,button,a'))return;
 hotVideoDragId=tr.dataset.hvRow||null;
 tr.classList.add('is-dragging');
 if(e.dataTransfer){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',hotVideoDragId||'')}
});
document.addEventListener('dragover',e=>{
 if(!hotVideoDragId)return;
 const tr=e.target.closest?.('tr.hv-row[data-hv-row]');
 if(!tr||tr.dataset.hvRow==='new'||tr.dataset.hvRow===hotVideoDragId)return;
 e.preventDefault();
 for(const x of document.querySelectorAll('tr.hv-row.is-dragover'))if(x!==tr)x.classList.remove('is-dragover');
 tr.classList.add('is-dragover');
});
document.addEventListener('dragleave',e=>{
 const tr=e.target.closest?.('tr.hv-row.is-dragover');
 if(tr&&!tr.contains(e.relatedTarget))tr.classList.remove('is-dragover');
});
document.addEventListener('drop',e=>{
 if(!hotVideoDragId)return;
 const tr=e.target.closest?.('tr.hv-row[data-hv-row]');
 for(const x of document.querySelectorAll('tr.hv-row.is-dragover,tr.hv-row.is-dragging'))x.classList.remove('is-dragover','is-dragging');
 const fromId=hotVideoDragId;
 hotVideoDragId=null;
 if(!tr||tr.dataset.hvRow==='new'||tr.dataset.hvRow===fromId||!hotVideosState?.videos)return;
 e.preventDefault();
 const toId=tr.dataset.hvRow;
 const list=[...hotVideosState.videos];
 const fromIdx=list.findIndex(x=>x.id===fromId),toIdx=list.findIndex(x=>x.id===toId);
 if(fromIdx===-1||toIdx===-1)return;
 const [moved]=list.splice(fromIdx,1);
 list.splice(toIdx,0,moved);
 hotVideosState.videos=list;
 render();
 void productionApi('/hot-videos',{action:'reorder',orderedIds:list.map(x=>x.id)})
  .then(()=>toast('已保存排序'))
  .catch(err=>{toast(err.message||'排序保存失败');void loadHotVideos(true)});
});
document.addEventListener('dragend',()=>{
 hotVideoDragId=null;
 for(const x of document.querySelectorAll('tr.hv-row.is-dragover,tr.hv-row.is-dragging'))x.classList.remove('is-dragover','is-dragging');
});
document.addEventListener('input',e=>{
 clearScheduleWarning(e.target);
 if(e.target.dataset?.scriptCell){
  const tr=e.target.closest('tr[data-script-row]');
  if(tr&&!tr.classList.contains('is-new'))tr.classList.add('is-dirty');
  if(e.target.tagName==='TEXTAREA')autoSizeScriptTextarea(e.target);
 }
 if(e.target.closest?.('.script-inline-form'))scriptInlineDirty=true;
 const drawerForm=e.target.closest?.('.drawer form:not(.log-composer)');
 if(drawerForm&&!isWorkspaceSearch(e.target)){drawerForm.dataset.formDirty='1';$('#drawer-dirty-guard')?.remove()}
 if(e.target.id==='f-firstAmount'){e.target.dataset.manual='1'}
 if(e.target.hasAttribute?.('data-comment-input')){getFlowerDraft(e.target.dataset.commentInput).text=e.target.value;return}
 if(e.target.dataset.crmCell){
  if(!e.isComposing&&!e.target.dataset.composing&&!e.target.validity?.badInput)stageCrmSheetCell(e.target);
 }else if(isWorkspaceSearch(e.target)){
  if(!e.isComposing&&!e.target.dataset.composing)updateWorkspaceSearch(e.target);
 }else if(e.target.id==='f-contact'){refreshDuplicateContact(e.target)}else if(e.target.id==='f-rebateRate'){refreshClientServiceTransition()}else if(e.target.hasAttribute('data-shoot-count')){e.target.dataset.auto='false'}else if(e.target.id==='f-talk'){const count=$('#f-shootCount');if(count?.dataset.auto==='true')count.value=e.target.value}else if(e.target.dataset.summaryClient){summaryDrafts[e.target.dataset.summaryClient+':'+e.target.dataset.summaryMonth]=e.target.value}else if(e.target.dataset.prodCell&&!e.isComposing&&!e.target.dataset.composing){stageProdSheetCell(e.target)}
});
function renderDropzonePreviews(zone){
 const box=zone?.querySelector('[data-dropzone-preview]');
 const input=zone?.querySelector('input[type="file"]');
 if(!box||!input)return;
 const files=[...(input.files||[])];
 const isImg=zone.dataset.dropzone==='image';
 box.innerHTML=files.map((file,idx)=>{
  const thumb=isImg&&imageTypes.includes(file.type)?`<img src="${URL.createObjectURL(file)}" alt="${esc(file.name)}">`:'<span>📄</span>';
  return `<div class="dropzone-preview-item">${thumb}<span>${esc(file.name)} (${formatBytesLabel(file.size)})</span><button type="button" class="dropzone-preview-rm" data-dropzone-rm="${idx}" aria-label="移除文件">×</button></div>`;
 }).join('');
}
function mergeDropzoneFiles(input,incoming){
 const files=[...(incoming||[])].filter(Boolean);
 if(!files.length||typeof DataTransfer==='undefined')return;
 const dt=new DataTransfer();
 for(const f of input.files||[])dt.items.add(f);
 for(const f of files)dt.items.add(f);
 input.files=dt.files;
 renderDropzonePreviews(input.closest('.file-dropzone'));
}
function removeDropzoneFile(zone,index){
 const input=zone?.querySelector('input[type="file"]');
 if(!input||typeof DataTransfer==='undefined')return;
 const dt=new DataTransfer();
 const list=[...(input.files||[])];
 list.forEach((f,i)=>{if(i!==index)dt.items.add(f)});
 input.files=dt.files;
 renderDropzonePreviews(zone);
}
document.addEventListener('dragover',e=>{
 if(!e.dataTransfer?.types?.includes('Files'))return;
 const zone=e.target.closest?.('.file-dropzone');
 if(!zone)return;
 e.preventDefault();
 e.dataTransfer.dropEffect='copy';
 zone.classList.add('is-dragover');
});
document.addEventListener('dragleave',e=>{
 const zone=e.target.closest?.('.file-dropzone');
 if(!zone)return;
 if(e.relatedTarget&&zone.contains(e.relatedTarget))return;
 zone.classList.remove('is-dragover');
});
document.addEventListener('drop',e=>{
 if(!e.dataTransfer?.types?.includes('Files'))return;
 const zone=e.target.closest?.('.file-dropzone');
 if(!zone)return;
 e.preventDefault();
 zone.classList.remove('is-dragover');
 if(zone.dataset.dropzone==='comment-image'){
  appendCommentImages(zone.dataset.flowerId,e.dataTransfer.files);
  return;
 }
 const input=zone.querySelector('input[type="file"]');
 if(input)mergeDropzoneFiles(input,e.dataTransfer.files);
});
document.addEventListener('paste',e=>{
 const items=[...(e.clipboardData?.items||[])];
 const imgFiles=[];
 for(const item of items){
  if(item.kind==='file'){
   const f=item.getAsFile();
   if(f&&imageTypes.includes(f.type))imgFiles.push(f);
  }
 }
 if(!imgFiles.length)return;
 const composer=e.target.closest?.('[data-flower-comment-composer]');
 if(composer){
  e.preventDefault();
  appendCommentImages(composer.dataset.flowerCommentComposer,imgFiles);
  toast('已粘贴截图');
  return;
 }
 const formDropzone=e.target.closest?.('form')?.querySelector?.('[data-dropzone="image"]')||$('.drawer form [data-dropzone="image"]');
 const input=formDropzone?.querySelector('input[type="file"]');
 if(input){
  e.preventDefault();
  mergeDropzoneFiles(input,imgFiles);
  toast('已粘贴截图');
 }
});
document.addEventListener('click',e=>{
 const rmCommentImg=e.target.closest?.('[data-comment-file-rm]');
 if(rmCommentImg){
  const fid=rmCommentImg.dataset.flowerId,idx=Number(rmCommentImg.dataset.commentFileRm);
  const draft=getFlowerDraft(fid);
  const removed=draft.files.splice(idx,1);
  if(removed[0]?._previewUrl)try{URL.revokeObjectURL(removed[0]._previewUrl)}catch{}
  if(praiseHistoryState&&$('.praise-history-hero'))renderPersonFlowersDrawer();else render();
  return;
 }
 const rmZoneFile=e.target.closest?.('[data-dropzone-rm]');
 if(rmZoneFile){
  removeDropzoneFile(rmZoneFile.closest('.file-dropzone'),Number(rmZoneFile.dataset.dropzoneRm));
  return;
 }
 const attachment=e.target.closest?.('[data-attachment-image],[data-attachment-pdf]');
 if(attachment){void openAttachmentPreview(attachment);return;}
 const jump=e.target.closest?.('[data-reader-target]');
 if(!jump)return;
 const target=document.getElementById(jump.dataset.readerTarget);
 if(!target)return;
 target.scrollIntoView({block:'start'});
 target.focus({preventScroll:true});
});
document.addEventListener('pointerdown',startServiceDrag);
document.addEventListener('pointermove',trackServiceDrag);
for(const type of ['pointerup','pointercancel','lostpointercapture'])document.addEventListener(type,endServiceDrag);
document.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openCommandPalette();return}
 if($('#cmd-palette')?.open){
  if(e.key==='ArrowDown'){e.preventDefault();moveCommandActive(1);return}
  if(e.key==='ArrowUp'){e.preventDefault();moveCommandActive(-1);return}
  if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();const item=cmdItems[cmdActiveIndex];closeCommandPalette();item?.run?.();return}
  return;
 }
 if($('#attachment-preview[open]')?.open)return;
 if(page==='scripts'&&scriptsSubTab==='scripts'&&!$('.drawer')){
  if(e.key==='Escape'&&scriptInlineEditing){e.preventDefault();action('script-edit-cancel');return}
  if((e.key==='ArrowUp'||e.key==='ArrowDown')&&!scriptInlineEditing&&!e.target.matches?.('input,textarea,select,[contenteditable]')&&!e.altKey&&!e.ctrlKey&&!e.metaKey){
   e.preventDefault();
   action('script-step:'+(e.key==='ArrowUp'?-1:1));
   return;
  }
 }
 if(handleCrmSheetKeys(e))return;
 if(e.target.dataset.prodCell&&!e.isComposing&&e.keyCode!==229){
  const col=e.target.dataset.prodCell,tr=e.target.closest('tr[data-prod-row]');
  if(e.key==='ArrowUp'||e.key==='ArrowDown'){
   e.preventDefault();
   const sibling=e.key==='ArrowUp'?tr?.previousElementSibling:tr?.nextElementSibling;
   sibling?.querySelector(`[data-prod-cell="${col}"]`)?.focus();
   return;
  }
  if(e.key==='Enter'){
   e.preventDefault();
   void flushProdSheetAutoSave(true);
   const nextTr=tr?.nextElementSibling;
   if(nextTr)nextTr.querySelector(`[data-prod-cell="${col}"]`)?.focus();
   return;
  }
 }
 if(e.target.closest?.('#client-sheet-tabs')&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
  const tabs=[...$('#client-sheet-tabs').querySelectorAll('[role="tab"]')],index=tabs.indexOf(e.target);
  const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(index+tabs.length+(e.key==='ArrowLeft'?-1:1))%tabs.length;
  e.preventDefault();action(tabs[next].dataset.action);return;
 }
 if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229&&e.target.id==='sheet-log-text'){
  e.preventDefault();e.target.form.requestSubmit();return;
 }
 if(e.key==='Escape'&&$('#sheet-actors')&&!$('#sheet-actors').hidden){
  $('#sheet-actors').hidden=true;$('#sheet-actor-switch').focus();return;
 }
 if(e.key==='Escape'&&serviceDrag){endServiceDrag();return}
 if((e.key==='ArrowUp'||e.key==='ArrowDown')&&e.target.matches?.('[data-service-drag]')){
  e.preventDefault();moveServiceOrderByKeyboard(e.target,e.key==='ArrowUp'?-1:1);return;
 }
 if((e.key==='ArrowUp'||e.key==='ArrowDown')&&e.target.matches?.('[data-step-input]')){
  e.preventDefault();
  const step=Number(e.target.dataset.stepInput);
  adjustFieldStep(e.target,e.key==='ArrowUp'?step:-step);
  return;
 }
 if(e.key==='Escape')close();const modalDrawer=$('.drawer[aria-modal="true"]');if(e.key==='Tab'&&modalDrawer){const focusable=[...modalDrawer.querySelectorAll('button,input,select,textarea,summary,a[href],[tabindex="0"]')].filter(x=>!x.disabled&&x.tabIndex>=0&&x.getClientRects().length),first=focusable[0],last=focusable.at(-1);if(e.shiftKey&&(document.activeElement===first||document.activeElement===modalDrawer)){e.preventDefault();last?.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}}});
document.addEventListener('submit',e=>{if(!e.target.dataset.form)return;e.preventDefault();const [kind,id,m]=e.target.dataset.form.split(':'),data=Object.fromEntries(new FormData(e.target));let celebration;if(kind==='delete-client')return setClientRemoval(id,true);if(kind==='delete-attendance')return void deleteAttendanceAction(id);if(kind==='delete-script'){void productionApi('/scripts',{action:'delete',id}).then(()=>{selectedScriptIds.delete(id);if(selectedScriptActiveId===id){selectedScriptActiveId='';scriptInlineEditing=false;scriptInlineDirty=false;}close({force:true});toast('已删除文案');return loadScripts(true)}).catch(err=>toast(err.message));return}if(kind==='new-service-cycle'){const c=client(id);if(!c||c.deletedAt)return;startNewServiceCycle(c,'手动开启新周期');if(save()){close({force:true});render();detail(id,'service',true);toast('已开启新一轮 4 步进度')}return}if(id&&client(id)?.deletedAt&&['client','log','ownership','delivery','summary','task','renew'].includes(kind))return toast('该客户已移入回收站');if(kind==='client'){
 const previous=id?client(id):null;
 if(id&&!previous)return;
 data.name=data.name.trim();
 if(!data.name){$('#f-name')?.focus();return toast('请填写公司名称')}
 if(matchingSalesContacts(data.contact,id).length&&data.confirmDuplicateContact!=='yes'){
  const input=$('#f-contact');if(input?.form)refreshDuplicateContact(input);
  $('#confirm-duplicate-contact')?.focus();return toast('请核对重复的电话或微信');
 }
 delete data.confirmDuplicateContact;
 if((data.owner||previous?.owner)&&(!data.owner||!ownerAllowed(data.owner,'销售'))){$('#f-owner')?.focus();return toast('请选择一位所属销售')}
 if((data.opsOwner||previous&&operationsOwner(previous))&&(!data.opsOwner||!ownerAllowed(data.opsOwner,'运营'))){const del=$('#client-delivery-fields');if(del)del.hidden=false;$('#f-opsOwner')?.focus();return toast('请选择一位所属运营')}
 data.actor=data.actor||(previous?actorLabel(previous):'不需要');
 if(!['需要','不需要'].includes(data.actor)){const del=$('#client-delivery-fields');if(del)del.hidden=false;$('#f-actor')?.focus();return toast('请选择有效的演员设置')}
 if(data.requiresFilming!==undefined){
  if(!['yes','no'].includes(data.requiresFilming)){const del=$('#client-delivery-fields');if(del)del.hidden=false;$('#f-requiresFilming')?.focus();return toast('请选择是否需要拍摄')}
  if(data.requiresFilming==='no'||previous?.requiresFilming===false)data.requiresFilming=data.requiresFilming==='yes';
  else delete data.requiresFilming;
 }
 const rawMode=data.cooperationMode||(previous?cooperationMode(previous):'service');
 if(!['service','rebate'].includes(rawMode)){$('#f-cooperationMode')?.focus();return toast('请选择有效的合作模式')}
 data.cooperationMode=data.packageType==='纯返点投放'?'rebate':rawMode;
 const rate=data.rebateRate===undefined?(previous?rebateRate(previous):0):Number(data.rebateRate);
 if(!Number.isFinite(rate)||rate<0||rate>50){const del=$('#client-delivery-fields');if(del)del.hidden=false;$('#f-rebateRate')?.focus();return toast('返点须在 0% 到 50% 之间')}
 data.rebateRate=rate;
 if(data.cooperationMode==='rebate'&&(data.price===''||data.price===undefined)){
  data.price=0;
 }else if(previous&&!clientPriceKnown(previous)&&(data.price===''||data.price===undefined)){
  delete data.price;
 }else{
  if(data.price===''){ $('#f-price')?.focus();return toast('请填写合作月费')}
  data.price=data.price===undefined?(previous?price(previous):plans[data.plan]?.fee||0):Number(data.price);
  if(!Number.isFinite(data.price)||data.price<0){$('#f-price')?.focus();return toast('合作月费须为不小于零的金额')}
 }
 const prevRealWin=Boolean(previous?.firstWonAt&&isArchiveStage(previous.stage));
 const isFirstWin=!prevRealWin&&!isArchiveStage(previous?.stage)&&data.stage==='已成交';
 const rawPayDate=(data.paymentDate||'').trim();
 if(rawPayDate&&!validServiceDay(rawPayDate)){const del=$('#client-delivery-fields');if(del)del.hidden=false;$('#f-paymentDate')?.focus();return toast('请选择有效的签约打款日')}
 if(isFirstWin){
  if(!data.owner||!ownerAllowed(data.owner,'销售')){$('#f-owner')?.focus();return toast('首次标记「已成交」须选择所属销售，以计入新单榜与提成')}
  if(data.cooperationMode!=='rebate'&&!(Number(data.price||0)>0)){$('#f-price')?.focus();return toast('代运营服务首次标记「已成交」须填写大于 0 的合作月费，纯返点客户请切换合作模式为「纯返点代投」')}
  const wonDate=rawPayDate||data.firstWonAt||today();
  if(!validServiceDay(wonDate)){$('#f-paymentDate')?.focus();return toast('请选择有效的签约打款日')}
  data.firstWonAt=wonDate;
  data.paymentDate=wonDate;
  data.firstWonBy=data.owner;
 }else if(prevRealWin){
  data.firstWonAt=previous.firstWonAt;
  data.firstWonBy=previous.firstWonBy||previous.owner||'';
 }else if(data.stage==='已成交'&&(rawPayDate||data.firstWonAt)){
  const wonDate=rawPayDate||data.firstWonAt;
  if(!validServiceDay(wonDate)){$('#f-paymentDate')?.focus();return toast('请选择有效的签约打款日')}
  data.firstWonAt=wonDate;
  data.firstWonBy=previous?.firstWonBy||data.owner||'';
 }else{
  delete data.firstWonAt;
  delete data.firstWonBy;
 }
 if(data.stage==='已成交'){
  if(data.platform&&!['本地推','小红书','高德'].includes(data.platform))data.platform='本地推';
  if(previous?.firstAmount!==undefined)data.firstAmount=previous.firstAmount;
  else delete data.firstAmount;
 }else{
  delete data.platform;delete data.packageType;delete data.platformRebateRate;delete data.firstAmount;
 }
 if(data.otherNotes!==undefined){
  data.otherNotes=data.otherNotes.trim();
  if(data.otherNotes.length>2000){$('#f-otherNotes')?.focus();return toast('交接与备注最多填写2000字')}
  if(previous?.handoffNote)data.handoffNote='';
 }
 if(data.stage==='暂不合作'&&data.salesLossReason!==undefined){
  data.salesLossReason=data.salesLossReason.trim();
  if(data.salesLossReason.length>300||!data.salesLossReason&&previous?.stage!=='暂不合作'){$('#f-salesLossReason')?.focus();return toast('请填写暂不合作原因（最多 300 字）')}
  const date=data.salesRevisitDate||'';
  if(date&&!validServiceDay(date)){$('#f-salesRevisitDate')?.focus();return toast('请选择有效的回访日期')}
  const next=previous?salesFollowUp(previous):{date:'',text:''};
  if(previous?.stage!=='暂不合作'||date!==next.date)data.followUp={date,text:date?'回访客户':''};
 }else delete data.salesLossReason;
 delete data.salesRevisitDate;
 const reportedStop=data.stage==='已停投'&&data.stopReason!==undefined?readStopDetails(data):undefined;
 if(reportedStop===null){($('#f-stopLastDate')||$('#f-stopReason'))?.focus();return toast('请核对最后服务日期和停投原因（最多 1000 字）')}
 delete data.stopLastDate;delete data.stopReason;
 if(data.serviceStartedOn&&(!validServiceDay(data.serviceStartedOn)||data.serviceStartedOn>today())){$('#f-serviceStartedOn')?.focus();return toast('请选择有效的服务起始日')}
 if(data.serviceStartedOn===''&&!previous?.serviceStartedOn)delete data.serviceStartedOn;
 const operation=serviceTransition(previous,data.stage,data.cooperationMode);
 if(operation){
  const draft={...previous,cooperationMode:'service',
   stage:operation==='resume-service'?'已停投':previous.stage};
  const error=applyServiceLifecycle(draft,operation,data.serviceDate,data.priorPause);
  if(error)return toast(error);
  data.serviceBreaks=draft.serviceBreaks;
  if(operation==='resume-service'&&previous.stopDetails)data.stopDetails=null;
  if(!data.serviceStartedOn&&draft.serviceStartedOn&&(previous.serviceStartedOn||!(data.start??previous.start))){
   data.serviceStartedOn=draft.serviceStartedOn;
  }
 }
 if(reportedStop&&(reportedStop.lastServiceDate||reportedStop.reason||previous?.stage==='已停投')){
  const draft={...previous,...data};
  updateStopDetails(draft,reportedStop);
  if(openServiceBreak(draft))data.serviceBreaks=draft.serviceBreaks;
  else data.stopDetails=draft.stopDetails;
 }
 delete data.serviceDate;
 delete data.priorPause;
 const firstBreak=(data.serviceBreaks??previous?.serviceBreaks)?.[0];
 const launched=data.start??previous?.start;
 const isPureRebateDeal=data.cooperationMode==='rebate';
 if(data.stage==='已成交'&&!isPureRebateDeal){
  const curStarted=data.serviceStartedOn??previous?.serviceStartedOn;
  if(!curStarted){
   let autoStart=data.paymentDate||data.firstWonAt||today();
   if(!validServiceDay(autoStart)||autoStart>today())autoStart=today();
   if(launched&&validServiceDay(launched)&&autoStart>launched)autoStart=launched;
   if(firstBreak&&(firstBreak.pausedOn||firstBreak.resumedOn)&&autoStart>(firstBreak.pausedOn||firstBreak.resumedOn))autoStart=firstBreak.pausedOn||firstBreak.resumedOn;
   data.serviceStartedOn=autoStart;
  }else if(launched&&validServiceDay(launched)&&curStarted>launched){
   data.serviceStartedOn=launched;
  }
 }
 const started=data.serviceStartedOn??previous?.serviceStartedOn;
 if(started&&launched&&started>launched)return toast('服务起始日不能晚于上线起算日');
 const firstService=started||launched;
 if(firstBreak&&firstService&&firstService>(firstBreak.pausedOn||firstBreak.resumedOn))return toast('上线起算日不能晚于已有停服或恢复记录');
 const sourceTab=previous&&(isArchiveStage(previous.stage)?'sheet':'presales');
 const targetTab=isArchiveStage(data.stage)?'sheet':'presales';
 const wasStopped=previous?.stage==='已停投',wasWon=previous?.stage==='已成交',wasReady=previous&&handoffStatus(previous)==='可交接';
 let message=data.stage==='已成交'?(isPureRebateDeal?'已成交，纯返点客户已进入无服务客户':'已成交，客户已进入客户档案'):savedToast;
 let savedClient=previous;
 const rawCreated=String(data.createdAt||'').trim().slice(0,10);
 const fallbackCreated=previous?(previous.createdAt?String(previous.createdAt).slice(0,10):''):today();
 const nextCreated=rawCreated||fallbackCreated;
 if(nextCreated){
  if(!validServiceDay(nextCreated)){$('#f-createdAt')?.focus();return toast('请选择有效的录入日期')}
  data.createdAt=nextCreated;
 }else{
  delete data.createdAt;
 }
 if(data.stage==='已成交'&&!previous?.currentTasks){
  data.currentTasks=taskNames.map(()=>({owner:'',status:'进行中'}));
  data.cycleNo=previous?.cycleNo||1;
  data.cycleHistory=previous?.cycleHistory||[];
 }
 if(previous){
  const reviewCount=requiresFilming(previous)&&data.requiresFilming===false?pendingFilmingSchedules(previous).length:0;
  if(sourceTab==='presales'&&previous.owner!==data.owner)recordSalesTransfer(previous,previous.owner,data.owner);
  Object.assign(previous,data);
  if(!nextCreated)delete previous.createdAt;
  if(!isArchiveStage(data.stage)){delete previous.firstWonAt;delete previous.firstWonBy;}
  message=savedToast;
  if(['clients','sales'].includes(page)&&sourceTab!==targetTab){
   message=targetTab==='sheet'?'客户已移至「CRM客户总表」':'客户已移至「销售跟进」';
  }else if(['clients','sales'].includes(page)&&crmTab===targetTab&&!crmFilteredCustomers([previous]).length){
   message='客户已保存，当前筛选下不再显示';
  }
  if(reviewCount)message+=`，请核对 ${reviewCount} 场已有排期`;
 }else{
  savedClient={id:uid(),...data};
  db.clients.push(savedClient);
  if(page==='clients'&&targetTab==='presales'){page='sales';crmTab='presales';resetCrmFilters()}
 }
 const celebration=!wasWon&&!wasStopped&&savedClient.stage==='已成交'?milestone('won',savedClient,'',previous&&['sales','clients'].includes(page)?message:''):
  !previous&&['sales','clients'].includes(page)&&targetTab==='presales'?milestone('lead',savedClient):
  !wasReady&&handoffStatus(savedClient)==='可交接'?milestone('handoff',savedClient):null;
 if(save({quiet:Boolean(previous)&&message!==savedToast,celebration})){close({force:true});render();if(savedClient.stage==='已成交')setTimeout(()=>void loadSalesBoard(true),500);if(!celebration)toast(message)}
 return;
}
 else if(kind==='log')return saveClientLog(id,data,e.target.classList?.contains('log-composer')?e.target:null);
 else if(kind==='stop-details'){
  const c=client(id),details=readStopDetails(data);
  if(!c||c.deletedAt||c.stage!=='已停投')return toast('该客户已离开停投列表');
  if(!details)return toast('请核对最后服务日期和停投原因（最多 1000 字）');
  updateStopDetails(c,details);
  if(save()){close({force:true});render();toast('已保存停投信息')}
  return;
 }
 else if(kind==='sales-plan'||kind==='sales-transfer'){
  const c=client(id);
  if(!c||c.deletedAt||isArchiveStage(c.stage))return toast('客户已离开销售跟进');
  if(kind==='sales-plan'){
   const next=salesPlan(data);
   if(!next)return toast('请核对下一步和跟进日期');
   c.followUp=next;
  }else{
   const note=(data.note||'').trim();
   if(!data.owner||!ownerAllowed(data.owner,'销售')||data.owner===c.owner)return toast('请选择另一位销售');
   if(note.length>300)return toast('交接备注最多 300 字');
   recordSalesTransfer(c,c.owner,data.owner,note);c.owner=data.owner;
  }
  if(save()){close({force:true});render();toast(kind==='sales-plan'?'已保存跟进计划':`已转交给 ${person(c.owner)}`)}
  return;
 }
 else if(kind==='delete-batch'){
 const b=visibleBatch(id);
 if(b)setScheduleRemoved(b,true);
 return;
 }
 else if(kind==='confirm-reschedule'){
  return rescheduleBatch(id,data.date,data.slot,true);
 }
 else if(kind==='batch'){
 const previous=id?visibleBatch(id):null,c=data.client?client(data.client):null;
 if(id&&!previous)return toast('该排期已删除或客户已移入回收站');
 const allowUnlinked=Boolean(previous&&!data.client);
 if(!allowUnlinked&&!canScheduleBatch(c,previous))return toast('请选择可安排批次的客户');
 const talk=Number(data.talk||0);
 if(!Number.isSafeInteger(talk)||talk<(allowUnlinked?0:1))return toast(allowUnlinked?'口播数须为不小于零的整数':'口播数须为大于零的整数');
 const {date,slot}=data,error=scheduleError(c,date,slot);
 if(error)return toast(error);
 let actorFeeStatus=['无演员费','未付','已付'].includes(data.actorFeeStatus)?data.actorFeeStatus:'无演员费';
 let actor=data.actor??(previous?batchActor(previous,c):'不需要');
 if(!['需要','不需要'].includes(actor))return toast('请选择演员需求');
 if(actorFeeStatus!=='无演员费')actor='需要';
 else if(actor==='需要'&&data.actorFeeStatus===undefined)actorFeeStatus='未付';
 const feeNum=data.actorFee===''||data.actorFee===undefined?0:Number(data.actorFee);
 if(!Number.isFinite(feeNum)||feeNum<0)return toast('演员费金额须为不小于零的数字');
 const actorFeeCents=Math.round(feeNum*100);
 const status=batchStatuses.includes(data.status)?data.status:(previous?.status||'待拍摄');
 const shootOwner=data.shootOwner??(previous?.shootOwner||defaultShootOwnerId());
 if(c&&(!previous||previous.client!==c.id||previous.date!==date||shootSlot(previous)!==slot)){
  const matches=similarSchedules(id,c.id,date,slot);
  const signature=JSON.stringify([c.id,date,slot,talk,actor,matches.map(b=>b.id)]);
  if(matches.length&&e.target.dataset.confirmedSchedule!==signature){
   e.target.dataset.confirmedSchedule=signature;
   const warning=e.target.querySelector('[data-schedule-warning]');
   warning.hidden=false;
   warning.innerHTML=scheduleWarning(matches);
   e.target.querySelector('[type="submit"]').textContent='仍要保存';
   warning.scrollIntoView({block:'nearest'});
   return;
  }
 }
 const next={client:c?.id||'',talk,date,slot,shootCount:talk,actor,actorFeeStatus,actorFeeCents,status,shootOwner};
 if(allowUnlinked&&(data.batchName||'').trim())next.name=data.batchName.trim().slice(0,80);
 const firstSchedule=c&&!db.batches.some(b=>b.client===c.id&&b.date);
 if(previous){
  if(!allowUnlinked&&previous.date&&previous.name===defaultBatchName(previous.date,shootSlot(previous)))next.name=defaultBatchName(date,slot);
  Object.assign(previous,next);
 }else db.batches.push({id:uid(),month,name:defaultBatchName(date,slot),mix:0,owner:c?operationsOwner(c):'',...next});
 if(page==='calendar')month=date.slice(0,7);
 if(firstSchedule&&c)celebration=milestone('shoot',c,'',shootWhen(next));
 }
 else if(kind==='ownership'){
  const c=client(id);
  if((data.owner||c.owner)&&(!data.owner||!ownerAllowed(data.owner,'销售')))return toast('请选择一位所属销售');
  if((data.opsOwner||operationsOwner(c))&&(!data.opsOwner||!ownerAllowed(data.opsOwner,'运营')))return toast('请选择一位所属运营');
  const wasReady=handoffStatus(c)==='可交接';
  Object.assign(c,{owner:data.owner,opsOwner:data.opsOwner});
  if(!wasReady&&handoffStatus(c)==='可交接')celebration=milestone('handoff',c);
 }
 else if(kind==='delivery'){
  const c=client(id),done=Number(data.deliveredCount),target=Number(data.deliveryTarget);
  if(!Number.isSafeInteger(done)||!Number.isSafeInteger(target)||done<0||target<0)return toast('交付条数须为不小于零的整数');
  const previous=deliveryCounts(c);
  Object.assign(editPeriod(c),{deliveredCount:done,deliveryTarget:target});
  if(target>0&&previous.done<target&&done>=target&&done>previous.done&&
    (previous.target===null||previous.target===0||previous.done<previous.target)){
   celebration=milestone('delivery',c,month,`${done}/${target}`);
  }
 }

else if(kind==='summary'){
  const c=client(id);
  if(!c||!/^\d{4}-(0[1-9]|1[0-2])$/.test(m))return;
  const value=String(data.summary||'').trim();
  if(value.length>3000)return toast('整体情况 / 卡点最多填写3000字');
  const latest=serviceSummaryHistory(c,m)[0],priorText=latest?.text??'';
  const resolved=Boolean(value&&(data.blockerStatus===undefined?latest?.resolved:data.blockerStatus==='已解决'));
  if(data.followUpText!==undefined){
   const next={text:data.followUpText.trim(),owner:data.followUpOwner||'',due:data.followUpDue||'',done:data.followUpStatus==='已完成'};
   if(next.text.length>300||next.owner&&!db.people.some(p=>p.id===next.owner)||next.due&&!validServiceDay(next.due))return toast('请核对下一步、跟进人和截止日');
   const stored=period(c,m).followUp;
   if(stored||next.text||next.due||next.owner&&next.owner!==currentActor()){
    if(!next.text&&!next.owner&&!next.due)next.done=false;
    if(JSON.stringify(next)!==JSON.stringify(stored))editPeriod(c,m).followUp=next;
   }
  }
  let entryId;
  if(value!==priorText||resolved!==Boolean(latest?.resolved)){
   const recorder=currentActor();
   entryId=uid();
   db.logs.push({id:entryId,kind:'service-summary',client:id,month:m,time:new Date().toISOString(),text:value,...(recorder?{person:recorder}:{}),...(resolved?{resolved:true}:{})});
  }
  if(resolved&&!latest?.resolved&&priorText===value)celebration=milestone('blocker',c,m+':'+(latest.id||'legacy'));
  if(save({celebration})){
   delete summaryDrafts[id+':'+m];
   const inline=e.target.closest?.('#sheet-blocker-editor');
   if(!inline)close({force:true});
   render();
   if(inline){
    renderClientDetailTab(c,entryId);
    const body=$('.drawer.sheet .drawer-body');
    if(body)body.scrollTop=0;
    $('#sheet-blocker-editor > summary')?.focus({preventScroll:true});
   }
   if(!celebration)toast(savedToast);
  }
  return;
 }
 else if(kind==='task'){if(Number(m)===1&&!requiresFilming(client(id)))return toast('该客户无需拍摄');if(!taskStatuses.includes(data.status))return toast('请选择有效进度');const t=editClientTasks(client(id))[Number(m)];if(!t)return;const next={status:data.status,updatedAt:new Date().toISOString()};if(Number(m)===1&&data.actor!==undefined){const actor=data.actor||'不需要';if(!['需要','不需要'].includes(actor))return toast('请选择有效的演员设置');next.actor=actor}Object.assign(t,next)}
 else if(kind==='production-progress'){
  const c=client(id);
  if(!c||c.deletedAt)return toast('该客户已移入回收站');
  if(!updateProductionProgress(c,m,e.target.elements))return toast('请选择有效的进度和演员设置');
 }
 else if(kind==='renew-quick'){
  const item=reminders().find(r=>r.c.id===id&&r.m===m);
  if(!item||data.renewal!=='不续费')return toast('这期续费提醒已处理或已失效');
  const {c}=item,start=currentBillingStart(c);
  const reason=String(data.stopReason||'').trim();
  if(reason.length>1000)return toast('停投原因最多填写 1000 字');
  if(serviceAction(c)==='pause-service'){
   const err=applyServiceLifecycle(c,'pause-service',data.pauseDate||defaultNoRenewalPauseDate(item.due));
   if(err)return toast(err);
  }
  if(reason)updateStopDetails(c,{lastServiceDate:'',reason});
  const p=editPeriod(c,m);
  if(start===c.start)p.renewal='不续费';
  else {
   const records=p.serviceRenewals??={};
   records[start]={...records[start],renewal:'不续费',note:records[start]?.note??''};
  }
  if(save()){render();openRenewalReminders();toast('已标记「不续费」，客户已移入「无服务客户」')}
  return;
 }
 else if(kind==='renew'){
 const c=client(id),start=currentBillingStart(c);
 if(!start)return toast('客户当前没有进行中的服务周期');
 const priorRen=renewalPeriod(c,m,start).renewal;
 if(!['待续费','不续费'].includes(data.renewal)&&!(priorRen==='已续费'&&data.renewal==='已续费'))return toast('「已续费」请由财务中心录入确认');
 let movedToNonservice=false;
 if(data.renewal==='不续费'){
  const due=dueDate(start,m);
  if(serviceAction(c)==='pause-service'){
   const err=applyServiceLifecycle(c,'pause-service',defaultNoRenewalPauseDate(due));
   if(err)return toast(err);
   movedToNonservice=true;
  }
  const reason=String(data.note||'').trim().slice(0,1000);
  if(reason)updateStopDetails(c,{lastServiceDate:'',reason});
 }
 const p=editPeriod(c,m);
 if(data.renewal==='已续费'){
  if(start===c.start)p.note=data.note;
  else (p.serviceRenewals??={})[start]={...p.serviceRenewals?.[start],note:data.note};
 }else if(start===c.start){
  Object.assign(p,data);
 }else{
  (p.serviceRenewals??={})[start]={renewal:data.renewal,note:data.note};
 }
 if(movedToNonservice){
  if(save({celebration})){close({force:true});render();toast('已标记「不续费」，客户已移入「无服务客户」')}
  return;
 }
 }
 else if(kind==='daily-budget'){
  const c=client(id),daily=data.dailyBudget===''?null:Number(data.dailyBudget);
  if(!c||c.deletedAt||!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)||daily!==null&&(!Number.isFinite(daily)||daily<0||daily%100!==0))return toast('日预算请填写不小于零、以100元为单位的金额');
  const p=editPeriod(c,m);p.dailyBudget=daily;p.dailyBudgetUpdatedAt=new Date().toISOString();
 }
 else if(kind==='announcement'||kind==='knowledge'){
 const knowledge=kind==='knowledge',label=knowledge?'知识条目':'公告';
 const item=id?findAnnouncement(id,knowledge):null;
 if(id&&!item)return toast(`这条${label}已删除`);
 const title=data.title.trim(),content=data.content.trim();
 if(!title||title.length>80||!content||content.length>3000)return toast('请填写标题和内容，标题最多 80 字，内容最多 3000 字');
 if(data.author&&!db.people.some(p=>p.id===data.author))return toast('请选择有效的发布人');
 return saveWithAttachments(e.target,item,attachments=>{
  const now=new Date().toISOString(),fields={title,content,author:data.author,updatedAt:now,...attachments};
  if(item)Object.assign(item,fields);
  else (db.announcements??=[]).push({id:uid(),createdAt:now,...(knowledge?{kind}:{}),...fields});
  if(save()){close({force:true});render();toast(item?`已保存${label}修改`:`已发布${label}`)}
 });
 }
 else if(kind==='announcement-remove'||kind==='knowledge-remove'){
 const item=findAnnouncement(id,kind==='knowledge-remove');
 if(!item)return;
 item.deletedAt=new Date().toISOString();
 }
 else if(kind==='feedback'){
 const f=id?findFeedback(id):null;
 if(id&&!f)return toast('这条反馈已删除');
 const title=data.title.trim(),content=data.content.trim();
 if(!title||!content)return toast('请填写问题标题和描述');
 if(title.length>80)return toast('问题标题最多填写80字');
 if(!db.people.some(p=>p.id===data.author))return toast('请选择提交人');
 if(data.owner&&!db.people.some(p=>p.id===data.owner))return toast('请选择有效的处理人');
 return saveWithAttachments(e.target,f,attachments=>{
  const now=new Date().toISOString();
  const fields={title,content,category:data.category,author:data.author,owner:data.owner,client:data.client,updatedAt:now,...attachments};
  if(f){
   Object.assign(f,fields);
   if(save()){render();feedbackDetail(id);toast('已保存反馈修改')}
   return;
  }
  db.feedback.push({id:uid(),...fields,status:'待处理',createdAt:now,replies:[]});
  if(save()){close({force:true});render();toast('已提交反馈')}
 });
 }
 else if(kind==='feedback-update'){
 const f=findFeedback(id);if(!f)return toast('这条反馈已删除');
 if(!feedbackStates.includes(data.status))return toast('请选择有效的处理状态');
 if(data.owner&&!db.people.some(p=>p.id===data.owner))return toast('请选择有效的处理人');
 Object.assign(f,{status:data.status,owner:data.owner,updatedAt:new Date().toISOString()});if(save()){render();feedbackDetail(id);toast('已更新处理进度')}return;
 }
 else if(kind==='feedback-reply'){
 const f=findFeedback(id);if(!f)return toast('这条反馈已删除');
 if(!db.people.some(p=>p.id===data.author))return toast('请选择回复人');
 if(!data.content.trim())return toast('请填写回复内容');
 const now=new Date().toISOString();f.replies.push({id:uid(),author:data.author,content:data.content.trim(),time:now});f.updatedAt=now;if(save()){render();feedbackDetail(id,true);toast('已添加回复')}return;
 }
 else if(kind==='feedback-remove'||kind==='reply-edit'||kind==='reply-remove'){
 const f=findFeedback(id);
 if(!f)return toast('这条反馈已删除');
 const record=kind==='feedback-remove'?f:visibleReplies(f).find(r=>r.id===m);
 if(!record)return toast('这条回复已删除');
 const now=new Date().toISOString();
 if(kind==='reply-edit'){
  const content=data.content.trim();
  if(!content)return toast('请填写回复内容');
  record.content=content;
 }else record.deletedAt=now;
 f.updatedAt=now;
 if(save()){
  close({force:true});render();
  if(record!==f)feedbackDetail(id);
  toast(kind==='reply-edit'?'已保存回复修改':record===f?'已删除反馈':'已删除回复');
 }
 return;
 }
 else if(kind==='batch-actor-reimburse'){void submitPushActorReimburse(id,data);return}
 else if(kind==='attendance'){void submitAttendanceModal(id,data);return}
 else if(kind==='prod-paste'){void submitProdPaste(data.tsv||'',id);return}
 else if(kind==='script-edit'){const tgt=folderKeyToTarget(data.targetFolder);void productionApi('/scripts',{action:'save',id,clientId:tgt.clientId,projectName:tgt.projectName,title:(data.title||'').trim(),batchLabel:(data.batchLabel||'').trim(),tags:(data.tags||'').trim(),subtitleText:(data.subtitleText||'').trim(),scriptBody:(data.scriptBody||'').trim(),actionNotes:(data.actionNotes||'').trim()}).then(()=>{if(data.targetFolder)productionSelectedClient=data.targetFolder;selectedScriptActiveId=id;scriptInlineEditing=false;scriptInlineDirty=false;close({force:true});toast('已保存文案修改');return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-bulk'){const items=parseBatchScriptsText(data.bulkText||'');if(!items.length)return toast('请粘贴至少 1 条有效文案');const tgt=folderKeyToTarget(e.target.dataset.form.slice('script-bulk:'.length));void productionApi('/scripts',{action:'batch_create',clientId:tgt.clientId,projectName:tgt.projectName,batchLabel:(data.batchLabel||'').trim(),tags:(data.tags||'').trim(),items}).then(r=>{close({force:true});toast(`已导入 ${r.created} 条文案`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-new'){const tgt=folderKeyToTarget(e.target.dataset.form.slice('script-new:'.length));void productionApi('/scripts',{action:'save',clientId:tgt.clientId,projectName:tgt.projectName,title:(data.title||'').trim(),tags:(data.tags||'').trim(),batchLabel:(data.batchLabel||'').trim(),subtitleText:(data.subtitleText||'').trim(),scriptBody:(data.scriptBody||'').trim(),actionNotes:(data.actionNotes||'').trim()}).then(res=>{if(res?.id)selectedScriptActiveId=res.id;scriptInlineEditing=false;scriptInlineDirty=false;close({force:true});toast('已新建文案');return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-folder-new'){const rcid=(data.restoreClientId||'').trim(),nm=(data.name||'').trim();if(!rcid&&!nm)return toast('请输入文件夹名称或选择要恢复的客户');void productionApi('/scripts',{action:'folder_create',clientId:rcid,name:nm}).then(res=>{productionSelectedClient=res.key;selectedScriptIds.clear();resetScriptReaderState();close({force:true});toast(`已创建客户栏「${res.name}」`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-folder-rename'){const fk=e.target.dataset.form.slice('script-folder-rename:'.length);const tgt=folderKeyToTarget(fk);void productionApi('/scripts',{action:'folder_rename',clientId:tgt.clientId,oldName:tgt.projectName,newName:(data.newName||'').trim()}).then(res=>{if(productionSelectedClient===fk)productionSelectedClient=res.key;close({force:true});toast(`已重命名为「${res.name}」`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-folder-delete'){const fk=e.target.dataset.form.slice('script-folder-delete:'.length);const tgt=folderKeyToTarget(fk);void productionApi('/scripts',{action:'folder_delete',clientId:tgt.clientId,projectName:tgt.projectName}).then(r=>{if(productionSelectedClient===fk)productionSelectedClient='';selectedScriptIds.clear();resetScriptReaderState();close({force:true});toast(`已从文案库移除，清空 ${r.deletedScripts||0} 篇文案`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-batch-delete'){const ids=[...selectedScriptIds];void productionApi('/scripts',{action:'batch_delete',ids}).then(r=>{selectedScriptIds.clear();if(ids.includes(selectedScriptActiveId)){selectedScriptActiveId='';scriptInlineEditing=false;scriptInlineDirty=false;}close({force:true});toast(`已批量删除 ${r.deleted||ids.length} 篇文案`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-batch-month'){const ids=[...selectedScriptIds];const batchLabel=data.clearMonth?'':(data.batchLabel||'').trim();void productionApi('/scripts',{action:'batch_set_month',ids,batchLabel}).then(r=>{selectedScriptIds.clear();close({force:true});toast(`已更新 ${r.updated||ids.length} 篇文案月份`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='script-batch-move'){const ids=[...selectedScriptIds];const tgt=folderKeyToTarget(data.targetFolder);void productionApi('/scripts',{action:'batch_move',ids,clientId:tgt.clientId,projectName:tgt.projectName}).then(r=>{selectedScriptIds.clear();productionSelectedClient=data.targetFolder;resetScriptReaderState();close({force:true});toast(`已转移 ${r.moved||ids.length} 篇文案`);return loadScripts(true)}).catch(e=>toast(e.message));return}
 else if(kind==='hot-video'){const perfTags=[...e.target.querySelectorAll('input[name="perfTagOpt"]:checked')].map(x=>x.value);void productionApi('/hot-videos',{action:'save',id:id||undefined,videoUrl:(data.videoUrl||'').trim(),title:(data.title||'').trim(),clientName:(data.clientName||'').trim(),industry:(data.industry||'').trim(),tier:(data.tier||'').trim(),videoType:(data.videoType||'').trim(),perfTags,customTags:(data.customTags||'').trim(),note:(data.note||'').trim()}).then(()=>{close({force:true});toast(id?'已保存案例修改':'已添加到视频跑量库');return loadHotVideos(true)}).catch(e=>toast(e.message));return}
 else if(kind==='hot-video-import'){const fileEl=$('#hv-import-file'),file=fileEl?.files?.[0];(async()=>{try{let payload={action:'batch_import',text:data.text||'',defaultIndustry:(data.defaultIndustry||'').trim(),defaultTier:(data.defaultTier||'').trim(),defaultVideoType:(data.defaultVideoType||'').trim(),defaultPerfTags:(data.defaultPerfTags||'').trim()};if(file){const ext=file.name.split('.').pop().toLowerCase();if(!['csv','xlsx'].includes(ext))throw Error('仅支持 .csv 或 .xlsx 文件');const bytes=new Uint8Array(await file.arrayBuffer());let bin='';const chunk=0x8000;for(let i=0;i<bytes.length;i+=chunk)bin+=String.fromCharCode(...bytes.subarray(i,i+chunk));payload.fileBase64=btoa(bin);payload.format=ext}const res=await productionApi('/hot-videos',payload);close({force:true});toast(`导入成功 ${res.created} 条${res.skippedDuplicates?`，跳过重复 ${res.skippedDuplicates} 条`:''}${res.invalidRows?`，忽略无效 ${res.invalidRows} 行`:''}`);await loadHotVideos(true)}catch(err){toast(err.message||'导入失败')}})();return}
 else if(kind==='hot-video-batch-delete'){const ids=[...selectedHotVideoIds];void productionApi('/hot-videos',{action:'batch_delete',ids}).then(r=>{selectedHotVideoIds.clear();close({force:true});toast(`已删除 ${r.deleted||ids.length} 条案例`);return loadHotVideos(true)}).catch(e=>toast(e.message));return}
 else if(kind==='praise-flower'){void submitFlowerForm(data);return}
 else if(kind==='account-password'){void submitAccountPasswordForm(data);return}
 else if(kind==='person'){data.name=data.name.trim();if(!data.name)return toast('请填写成员姓名');if(id)Object.assign(db.people.find(p=>p.id===id),data);else db.people.push({id:uid(),...data})}
 if(save({celebration})){close({force:true});render();if(!celebration)toast(savedToast)}});
function handleWorkspaceNotifNav(item){
 const type=item?.targetType||'',id=item?.targetId||'';
 if(type==='reminders'){openRenewalReminders();return true}
 if(type==='client_timeline'&&id){detail(id,'timeline',isArchiveStage(client(id)?.stage));return true}
 if(type==='client_overview'&&id){detail(id,'overview',isArchiveStage(client(id)?.stage));return true}
 if(type==='client_service'&&id){detail(id,'service',true);return true}
 if(type==='client_billing'&&id){detail(id,'billing',isArchiveStage(client(id)?.stage));return true}
 if(type==='flower'){nav('team');if(id){openFlowerComments.add(id);requestAnimationFrame(()=>document.getElementById('flower-item-'+id)?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'center'}))}else requestAnimationFrame(()=>$('#praise-wall')?.scrollIntoView({behavior:prefersReducedMotion()?'auto':'smooth',block:'start'}));return true}
 if(type==='celebration'){homeFeedCategory='celebration';nav('home');return true}
 if(type==='announcement'){if(id)viewAnnouncement(id);else nav('announcements');return true}
 if(type==='feedback'){if(id)feedbackDetail(id);else nav('feedback');return true}
 if(type==='calendar'){if(/^\d{4}-\d{2}-\d{2}$/.test(id)){month=id.slice(0,7);nav('calendar')}else{nav('calendar');if(id)batchForm(id)}return true}
 if(type==='production'){nav('production');return true}
 return false;
}
function mountWorkspaceNotifications(){
 const slot=$('#topbar-notifications');
 if(!slot||!window.ZLNotifications)return;
 const key=`${authAccount()?.username||''}:${currentActor()||''}`;
 if(slot.dataset.mountedKey===key&&slot.querySelector('#zl-notif-open-btn'))return;
 slot.dataset.mountedKey=key;
 window.ZLNotifications.mount(slot,{account:authAccount(),personId:currentActor(),onNavigate:handleWorkspaceNotifNav});
}
document.addEventListener('click',e=>{
 const pill=e.target.closest?.('[data-stage-pill]');
 if(pill){
  const sel=$('#f-stage');
  if(sel){sel.value=pill.dataset.stagePill;sel.dispatchEvent(new Event('change',{bubbles:true}))}
  return;
 }
});
window.addEventListener?.('hashchange',()=>{
 const next=String(location.hash||'').replace(/^#/,'');
 if(Object.hasOwn(names,next)&&next!==page)nav(next);
});
syncStart();render();syncStatus();
{const nt=initialQuery.get('zl_notif_target');if(nt){handleWorkspaceNotifNav({targetType:nt,targetId:initialQuery.get('zl_notif_id')||''});syncPageHash()}}
{const cid=initialQuery.get('client');if(cid){const c=visibleClients().find(x=>x.id===cid&&!x.deletedAt);if(c){const t=initialQuery.get('tab');const svc=hasServiceAgreement(c);detail(c.id,['overview','timeline','service','billing'].includes(t)?t:(svc?'service':'overview'),svc)}else toast('未找到该客户或无权查看');syncPageHash()}}
