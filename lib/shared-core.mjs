import {inferCooperationMode} from './client-lifecycle.mjs';
export const roots=['people','clients','periods','batches','logs','feedback','announcements'];
export const attachmentMaxMb=20,attachmentMaxBytes=attachmentMaxMb*1024*1024;
export const attachmentImageLimit=20;
export const attachmentDocumentTypes={
 doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
 pdf:'application/pdf',csv:'text/csv',txt:'text/plain; charset=utf-8',md:'text/markdown; charset=utf-8',zip:'application/zip'
};
export function documentFileExtension(name){return typeof name==='string'&&name.includes('.')?name.slice(name.lastIndexOf('.')+1).toLowerCase():''}
const banned=new Set(['__proto__','constructor','prototype']);
export function copy(v){return v===undefined?undefined:structuredClone(v)}
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v}
export function equal(a,b){return JSON.stringify(canonical(a))===JSON.stringify(canonical(b))}
function keyed(a){return Array.isArray(a)&&a.every(v=>v&&typeof v==='object'&&typeof v.id==='string')}
export function diff(before,after){const ops=[];function walk(a,b,path){if(equal(a,b))return;if(!['imageIds','documents','serviceBreaks','followUp','cycleHistory'].includes(path.at(-1))&&a!==undefined&&b!==undefined&&a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)){
 const aa=keyed(a)&&keyed(b)?Object.fromEntries(a.map(v=>[v.id,v])):a,bb=keyed(a)&&keyed(b)?Object.fromEntries(b.map(v=>[v.id,v])):b;
 for(const key of new Set([...Object.keys(aa),...Object.keys(bb)]))walk(aa[key],bb[key],[...path,key]);
 }else ops.push({path,before:{exists:a!==undefined,...(a===undefined?{}:{value:copy(a)})},after:{exists:b!==undefined,...(b===undefined?{}:{value:copy(b)})}})}
 for(const root of roots)walk(root==='announcements'?before[root]??[]:before[root],root==='announcements'?after[root]??[]:after[root],[root]);return ops;
}
function slot(container,key){if(Array.isArray(container))return /^\d+$/.test(key)?Number(key):container.findIndex(x=>x?.id===key);return key}
export function readPath(state,path){let obj=state;for(const key of path){if(!obj||typeof obj!=='object')return {exists:false};const k=slot(obj,key);if(k===-1||!Object.hasOwn(obj,k))return {exists:false};obj=obj[k]}return {exists:true,value:obj}}
export function writePath(state,path,value){let obj=state;for(const key of path.slice(0,-1)){const k=slot(obj,key);if(k===-1||!obj[k]||typeof obj[k]!=='object')throw Error('修改目标不存在');obj=obj[k]}const last=path.at(-1),k=slot(obj,last);if(Array.isArray(obj)&&k===-1)obj.push(copy(value));else obj[k]=copy(value)}
export function validateOps(ops){if(!Array.isArray(ops)||!ops.length||ops.length>800)throw Error('修改数量无效');for(const op of ops){if(!Array.isArray(op.path)||op.path.length<2||op.path.length>10||!roots.includes(op.path[0])||op.path.some(k=>typeof k!=='string'||!k||k.length>160||banned.has(k)))throw Error('修改路径无效');if(!op.before||typeof op.before.exists!=='boolean'||!op.after||op.after.exists!==true||!Object.hasOwn(op.after,'value'))throw Error('本工作台不支持删除已有数据');if(op.path.at(-1)==='id')throw Error('不能修改记录标识')}}
export function validateAssignments(state,ops){const hasRole=(id,role)=>!id||state.people.some(p=>p.id===id&&(String(p.role).includes(role)||(role==='销售'&&String(p.role).includes('运营'))));for(const op of ops){const path=op.path;let owner,role;if(path[0]==='batches'&&(path.length===2&&!op.before.exists||path[2]==='client'||path[2]==='date'&&!op.before.value)){const b=state.batches.find(b=>b.id===path[1]);if(b?.date&&state.clients.some(c=>c.id===b.client&&c.requiresFilming===false))throw Error('该客户无需拍摄');}if(path[0]==='clients'&&path.length===2){if(!hasRole(op.after.value.owner,'销售'))throw Error('客户所属销售须为销售或运营成员');if(!hasRole(op.after.value.opsOwner,'运营'))throw Error('客户所属运营需要属于运营岗位');continue}if(path[0]==='clients'&&path[2]==='owner'){owner=op.after.value;role='销售'}else if(path[0]==='clients'&&path[2]==='opsOwner'){owner=op.after.value;role='运营'}else if(path[0]==='clients'&&path[2]==='onboarding'&&path[4]==='owner'){owner=op.after.value;role='运营'}else if(path[0]==='batches'&&(path.length===2||path[2]==='owner')){owner=path.length===2?op.after.value.owner:op.after.value;role='运营'}else if(path[0]==='periods'&&path[2]==='tasks'&&path[4]==='owner'){owner=op.after.value;role=path[3]==='2'?'剪辑':'运营'}if(role&&!hasRole(owner,role))throw Error('该负责人需要属于'+role+'岗位')}}
export function applyOps(state,ops,{force=false,skip=[]}={}){const next=copy(state),conflicts=[];for(const op of ops){if(skip.some(p=>equal(p,op.path)))continue;if(op.path[0]==='announcements')next.announcements??=[];const current=readPath(next,op.path);if(equal(current,op.after))continue;const stamp=['updatedAt','summaryUpdatedAt','dailyBudgetUpdatedAt'].includes(op.path.at(-1));if(stamp&&current.exists&&Number.isFinite(Date.parse(current.value))&&Number.isFinite(Date.parse(op.after.value))){writePath(next,op.path,Date.parse(current.value)>Date.parse(op.after.value)?current.value:op.after.value);continue}if(!force&&!equal(current,op.before)){conflicts.push({path:op.path,current,desired:op.after});continue}writePath(next,op.path,op.after.value)}return {state:next,conflicts}}
function validRemovalDate(value){
 if(value===undefined||value===null)return true;
 if(typeof value!=='string')return false;
 const date=new Date(value);
 return Number.isFinite(date.getTime())&&date.toISOString()===value;
}
function validateImageIds(record){
 const ids=record.imageIds;
 const validId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
 if(Array.isArray(ids)&&ids.length>attachmentImageLimit)throw Error(`每条记录最多上传 ${attachmentImageLimit} 张图片`);
 if(ids!==undefined&&(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!validId.test(id)))){
  throw Error('图片附件格式无效');
 }
 const files=record.documents;
 if(files!==undefined&&(!Array.isArray(files)||files.length>4||files.some(file=>!file||typeof file.id!=='string'||!validId.test(file.id)||
  !Object.hasOwn(attachmentDocumentTypes,documentFileExtension(file.name))||file.name.length>180||/[\u0000-\u001f/\\]/.test(file.name)||
  !Number.isSafeInteger(file.size)||file.size<1||file.size>attachmentMaxBytes)||new Set(files.map(file=>file.id)).size!==files.length)){
  throw Error('文件附件格式无效');
 }
}
function validateServiceBreaks(client){
 const breaks=client.serviceBreaks;
 const validDay=date=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&validRemovalDate(date+'T00:00:00.000Z');
 const explicitStart=client.serviceStartedOn;
 if(explicitStart!==undefined&&explicitStart!==''&&(!validDay(explicitStart)||client.start&&explicitStart>client.start)){
  throw Error('服务起始日无效或晚于上线起算日');
 }
 const start=explicitStart||client.start;
 if(breaks===undefined)return;
 if(!Array.isArray(breaks)||breaks.length>500)throw Error('服务暂停记录无效');
 let previousEnd='';
 for(const [index,gap] of breaks.entries()){
  if(!gap||typeof gap.id!=='string'||!gap.id||
     (gap.pausedOn!==''&&!validDay(gap.pausedOn))||(gap.resumedOn!==''&&!validDay(gap.resumedOn))||
     (!gap.pausedOn&&!gap.resumedOn)||(!gap.resumedOn&&index!==breaks.length-1)||
     (gap.pausedOn&&gap.resumedOn&&gap.pausedOn>=gap.resumedOn)||
     (index===0&&start&&start>(gap.pausedOn||gap.resumedOn))||
     (index>0&&previousEnd>=(gap.pausedOn||gap.resumedOn))){
   throw Error('停服与恢复日期顺序无效');
  }
  previousEnd=gap.resumedOn;
 }
 if(breaks.at(-1)?.resumedOn===''&&client.stage==='已成交'&&inferCooperationMode(client)==='service'){
  throw Error('请先记录恢复服务日期');
 }
}
function validateAnnouncements(announcements){
 for(const item of announcements??[]){
  if(typeof item.title!=='string'||!item.title.trim()||item.title.length>80||
     typeof item.content!=='string'||!item.content.trim()||item.content.length>3000||
     !validRemovalDate(item.deletedAt)){
   throw Error('公告格式无效');
  }
  if(item.showOnOverview!==undefined&&typeof item.showOnOverview!=='boolean')throw Error('公告总览显示设置无效');
  validateImageIds(item);
 }
}
function validateSummaryHistory(state){
 const clients=new Set(state.clients.map(c=>c.id));
 for(const entry of state.logs){
  if(entry.kind!=='service-summary')continue;
  if(!clients.has(entry.client)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(entry.month)||
     typeof entry.time!=='string'||!validRemovalDate(entry.time)||typeof entry.text!=='string'||entry.text.length>3000||entry.resolved!==undefined&&typeof entry.resolved!=='boolean'){
   throw Error('整体情况 / 卡点记录无效');
  }
 }
}
function validateFollowUp(next,people){
 if(next===undefined)return;
 if(!next||typeof next.text!=='string'||next.text.length>300||
    typeof next.owner!=='string'||next.owner&&!people.some(p=>p.id===next.owner)||
    typeof next.due!=='string'||next.due&&(!/^\d{4}-\d{2}-\d{2}$/.test(next.due)||!validRemovalDate(next.due+'T00:00:00.000Z'))||
    typeof next.done!=='boolean')throw Error('客户下一步跟进信息无效');
}
export function validateState(state){if(!state||typeof state!=='object'||state.version!==2)throw Error('数据格式无效');for(const root of roots.filter(r=>r!=='periods')){const list=root==='announcements'&&state[root]===undefined?[]:state[root];if(!Array.isArray(list)||list.length>10000)throw Error('记录数量或格式无效');const ids=new Set();for(const row of list){if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id)||banned.has(row.id))throw Error('记录标识无效');ids.add(row.id)}}if(!state.periods||typeof state.periods!=='object'||Array.isArray(state.periods))throw Error('月份数据无效');for(const c of state.clients){if(c.cooperationMode!==undefined&&c.cooperationMode!==''&&!['service','rebate'].includes(c.cooperationMode))throw Error('合作模式须为代运营服务或纯返点代投');validateServiceBreaks(c);if(c.requiresFilming!==undefined&&typeof c.requiresFilming!=='boolean')throw Error('拍摄需求设置无效');if(typeof c.name!=='string'||!c.name.trim())throw Error('公司名称不能为空');if(c.priorityClass!==undefined&&!["A","B","C"].includes(c.priorityClass))throw Error('重点分类须为 A、B 或 C 类');if(c.rebateRate!==undefined&&(!Number.isFinite(c.rebateRate)||c.rebateRate<0||c.rebateRate>50))throw Error('给客返点须在 0% 到 50% 之间');if(c.serviceRank!==undefined&&!Number.isFinite(c.serviceRank))throw Error('客户展示顺序无效');if(!validRemovalDate(c.deletedAt))throw Error('客户删除时间无效');if(c.paymentDate!==undefined&&c.paymentDate!==''&&(typeof c.paymentDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(c.paymentDate)||!validRemovalDate(c.paymentDate+'T00:00:00.000Z')))throw Error('签约打款日无效');if(c.handoffNote!==undefined&&(typeof c.handoffNote!=='string'||c.handoffNote.length>1000))throw Error('成交交接摘要最多填写1000字');if(c.otherNotes!==undefined&&(typeof c.otherNotes!=='string'||c.otherNotes.length>2000))throw Error('交接与备注最多填写2000字');if(c.price!==undefined&&(!Number.isFinite(c.price)||c.price<0))throw Error('合作月费无效');if(c.platform!==undefined&&c.platform!==''&&!['本地推','小红书','高德'].includes(c.platform))throw Error('投放平台须为本地推、小红书或高德');if(c.packageType!==undefined&&(typeof c.packageType!=='string'||c.packageType.length>40))throw Error('套餐名称无效');if(c.platformRebateRate!==undefined&&c.platformRebateRate!==''&&(!Number.isFinite(c.platformRebateRate)||c.platformRebateRate<0||c.platformRebateRate>50))throw Error('代理商返点须在 0% 到 50% 之间');if(c.firstWonAt!==undefined&&c.firstWonAt!==''&&(typeof c.firstWonAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(c.firstWonAt)||!validRemovalDate(c.firstWonAt+'T00:00:00.000Z')))throw Error('首单成单日期无效');if(c.firstWonBy!==undefined&&(typeof c.firstWonBy!=='string'||c.firstWonBy.length>80))throw Error('首单归属销售无效');if(c.firstAmount!==undefined&&c.firstAmount!==''&&(!Number.isFinite(c.firstAmount)||c.firstAmount<0))throw Error('首单实收/应收金额无效');if(c.createdAt!==undefined&&c.createdAt!==''&&(typeof c.createdAt!=='string'||!(/^\d{4}-\d{2}-\d{2}$/.test(c.createdAt)&&validRemovalDate(c.createdAt+'T00:00:00.000Z')||validRemovalDate(c.createdAt))))throw Error('客户录入日期无效');if(c.deliveryTarget!==undefined&&(!Number.isSafeInteger(c.deliveryTarget)||c.deliveryTarget<0))throw Error('约定交付条数须为不小于零的整数');if(c.currentTasks!==undefined&&(!Array.isArray(c.currentTasks)||c.currentTasks.length!==5))throw Error('当前周期执行环节数据无效');if(c.cycleNo!==undefined&&(!Number.isSafeInteger(c.cycleNo)||c.cycleNo<1))throw Error('服务周期轮次无效');if(c.cycleHistory!==undefined&&(!Array.isArray(c.cycleHistory)||c.cycleHistory.length>100))throw Error('历史周期记录无效')}for(const p of Object.values(state.periods)){validateFollowUp(p.followUp,state.people);if(p.rechargeRecorded!==undefined&&typeof p.rechargeRecorded!=='boolean')throw Error('充值登记状态无效');for(const f of ['fee','received','recharge','dailyBudget'])if(p[f]!==undefined&&p[f]!==null&&(!Number.isFinite(p[f])||p[f]<0))throw Error('金额不能为负数');for(const f of ['deliveredCount','deliveryTarget'])if(p[f]!==undefined&&(!Number.isSafeInteger(p[f])||p[f]<0))throw Error('交付条数须为不小于零的整数');if(!Array.isArray(p.tasks)||p.tasks.length!==5)throw Error('执行环节数据无效')}validateSummaryHistory(state);for(const b of state.batches){if(!validRemovalDate(b.deletedAt))throw Error('排期删除时间无效');if(b.actor!==undefined&&!['需要','不需要'].includes(b.actor))throw Error('视频批次演员设置无效');for(const f of ['talk','mix','shootCount'])if(b[f]!==undefined&&(!Number.isSafeInteger(b[f])||b[f]<0))throw Error('视频条数无效');if(b.slot!==undefined&&!['','上午','下午'].includes(b.slot))throw Error('拍摄时段无效')}for(const f of state.feedback){if(!['待处理','处理中','已解决'].includes(f.status)||!Array.isArray(f.replies))throw Error('反馈格式无效');if(!validRemovalDate(f.deletedAt)||f.replies.some(r=>!validRemovalDate(r?.deletedAt)))throw Error('反馈删除时间无效');validateImageIds(f)}validateAnnouncements(state.announcements);if(JSON.stringify(state).length>1500000)throw Error('当前数据量超过工作台单次容量，请联系维护者扩展存储')}
if(typeof window!=='undefined')window.ZL_PATCH={diff,applyOps,validateOps,validateState,validateAssignments};
