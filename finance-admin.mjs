import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {openDatabase, snapshot} from './database.mjs';
import {importFinanceEntries, setFinanceAccount} from './lib/finance-ledger.mjs';
import {serveState} from './lib/state-service.mjs';
import {diff} from './lib/shared-core.mjs';

const [command, ...args] = process.argv.slice(2);
if (!['account', 'import', 'team-finance', 'status'].includes(command)) {
  throw Error('命令：account <账号> <姓名> <editor|viewer>（密码经标准输入）；import <私有导入文件>；team-finance <姓名>；status');
}
const DB = openDatabase(resolve(process.env.DB_PATH || 'data/workspace.db'));
try {
  if (command === 'account') {
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    setFinanceAccount(DB, ...args.slice(0, 3), password);
    console.log('财务账户已设置。');
  }
  if (command === 'import') {
    const batch = JSON.parse(readFileSync(args[0] === '-' ? 0 : resolve(args[0]), 'utf8'));
    console.log(JSON.stringify(importFinanceEntries(DB, batch)));
  }
  if (command === 'team-finance') {
    const name = args[0]?.trim();
    if (!name || name.length > 20) throw Error('财务成员姓名无效');
    const initial = snapshot(DB).state;
    if (initial.people.some(p => p.name === name)) {
      if (!initial.people.some(p => p.name === name && p.role === '财务')) throw Error('同名成员已有其他岗位，请先核对。');
      console.log('财务成员已存在。');
    } else {
      const next = {...initial, people: [...initial.people, {id: randomUUID(), name, role: '财务'}]};
      const origin = 'http://localhost';
      const response = await serveState(new Request(origin + '/api/state', {
        method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json', 'X-YHWork-Edit': 'public-workspace'},
        body: JSON.stringify({operations: diff(initial, next)}),
      }), DB, null);
      if (!response.ok) throw Error('财务成员添加失败，请刷新核对。');
      console.log('财务成员已添加。');
    }
  }
  if (command === 'status') {
    const accounts = DB.sql.prepare('SELECT username,name,role FROM finance_accounts ORDER BY username').all();
    const {rows} = DB.sql.prepare('SELECT count(*) AS rows FROM finance_entries').get();
    console.log(JSON.stringify({accounts, rows}));
  }
} finally {
  DB.close();
}
