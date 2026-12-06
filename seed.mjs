import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {openDatabase} from './database.mjs';
import {validateState} from './lib/shared-core.mjs';

const source=process.argv[2];
if(!source)throw Error('用法：node seed.mjs 最新线上备份.json；不会覆盖已有数据库。');
const input=JSON.parse(readFileSync(resolve(source),'utf8'));
const state=input.state??input;
validateState(state);
const DB=openDatabase(resolve(process.env.DB_PATH||'data/workspace.db'));
try{
  DB.sql.exec('BEGIN IMMEDIATE');
  if(DB.sql.prepare('SELECT id FROM workspace_state WHERE id=?').get('main'))throw Error('数据库已有记录，已拒绝覆盖。');
  const revision=Number.isSafeInteger(input.revision)&&input.revision>0?input.revision:1;
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)').run('main',JSON.stringify(state),revision,new Date().toISOString());
  DB.sql.exec('COMMIT');
  console.log('导入成功：客户 '+state.clients.length+'，团队 '+state.people.length+'，批次 '+state.batches.length+'。');
}catch(error){DB.sql.exec('ROLLBACK');throw error}finally{DB.close()}
