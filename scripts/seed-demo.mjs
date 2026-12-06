import {existsSync, mkdirSync, rmSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {openDatabase} from '../database.mjs';
import {validateState} from '../lib/shared-core.mjs';
import {shiftMonth} from '../lib/client-lifecycle.mjs';
import {setFinanceAccount} from '../lib/finance-ledger.mjs';
import {syncWorkspaceDeals} from '../lib/commission-service.mjs';

const force = process.argv.includes('--force');
const dbPath = resolve(process.env.DB_PATH || 'data/workspace.db');
mkdirSync(dirname(dbPath), {recursive: true});

if (force && existsSync(dbPath)) {
  rmSync(dbPath, {force: true});
  rmSync(dbPath + '-wal', {force: true});
  rmSync(dbPath + '-shm', {force: true});
}

const now = new Date();
const pad = n => String(n).padStart(2, '0');
const curMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const prevMonth = shiftMonth(curMonth, -1);
const prev2Month = shiftMonth(curMonth, -2);
const todayStr = `${curMonth}-${pad(Math.min(now.getDate(), 28))}`;
const nowIso = now.toISOString();

const people = [
  {id: 't1', name: '林默', role: '销售'},
  {id: 't2', name: '周扬', role: '销售'},
  {id: 't3', name: '苏晴', role: '运营'},
  {id: 't4', name: '许安', role: '运营'},
  {id: 't5', name: '何川', role: '财务'},
  {id: 't6', name: '沈禾', role: '摄影'},
  {id: 't7', name: '唐宁', role: '剪辑'},
  {id: 't8', name: '陆遥', role: '剪辑'},
];

const mkOnboarding = (opsId, done) => [
  {owner: opsId, status: done ? '已完成' : '进行中'},
  {owner: opsId, status: done ? '已完成' : '进行中'},
];

const mkTasks = (opsId, editorId, doneCount) => [
  {owner: opsId, status: doneCount > 0 ? '已完成' : '进行中'},
  {owner: opsId, status: doneCount > 1 ? '已完成' : '进行中'},
  {owner: editorId, status: doneCount > 2 ? '已完成' : '进行中'},
  {owner: opsId, status: doneCount > 3 ? '已完成' : '进行中'},
  {owner: opsId, status: doneCount > 4 ? '已完成' : '进行中'},
];

const clients = [
  {
    id: 'c1', name: '木野全屋定制', industry: '家居定制', contact: '微信：muye_demo', intent: '高',
    owner: 't1', opsOwner: 't3', stage: '已成交', cooperationMode: 'service', platform: '本地推',
    plan: '尊享版', price: 6800, rebateRate: 4, platformRebateRate: 12,
    start: `${prev2Month}-06`, dealDate: `${prev2Month}-03`, createdAt: `${prev2Month}-01`,
    actor: '需要', deliveryTarget: 20, onboarding: mkOnboarding('t3', true),
    currentTasks: mkTasks('t3', 't7', 4), cycleNo: 3, cycleHistory: [],
  },
  {
    id: 'c2', name: '青禾口腔连锁', industry: '医疗健康', contact: '微信：qinghe_demo', intent: '高',
    owner: 't1', opsOwner: 't3', stage: '已成交', cooperationMode: 'service', platform: '本地推',
    plan: '标准版', price: 5800, rebateRate: 0, platformRebateRate: 12,
    start: `${prev2Month}-14`, dealDate: `${prev2Month}-11`, createdAt: `${prev2Month}-08`,
    actor: '不需要', deliveryTarget: 15, onboarding: mkOnboarding('t3', true),
    currentTasks: mkTasks('t3', 't7', 3), cycleNo: 2, cycleHistory: [],
  },
  {
    id: 'c3', name: '山岚精品咖啡', industry: '餐饮零售', contact: '微信：shanlan_demo', intent: '高',
    owner: 't2', opsOwner: 't4', stage: '已成交', cooperationMode: 'service', platform: '小红书',
    plan: '基础版', price: 3800, rebateRate: 0, platformRebateRate: 10,
    start: `${prevMonth}-08`, dealDate: `${prevMonth}-05`, createdAt: `${prevMonth}-02`,
    actor: '不需要', deliveryTarget: 12, onboarding: mkOnboarding('t4', true),
    currentTasks: mkTasks('t4', 't8', 3), cycleNo: 2, cycleHistory: [],
  },
  {
    id: 'c4', name: '星光轻医美', industry: '丽人美业', contact: '微信：xingguang_demo', intent: '高',
    owner: 't1', opsOwner: 't3', stage: '已成交', cooperationMode: 'service', platform: '本地推',
    plan: '尊享版', price: 8800, rebateRate: 6, platformRebateRate: 14,
    start: `${prevMonth}-12`, dealDate: `${prevMonth}-09`, createdAt: `${prevMonth}-06`,
    actor: '需要', deliveryTarget: 20, onboarding: mkOnboarding('t3', true),
    currentTasks: mkTasks('t3', 't7', 4), cycleNo: 2, cycleHistory: [],
  },
  {
    id: 'c5', name: '晨风汽车贴膜', industry: '汽车服务', contact: '微信：chenfeng_demo', intent: '中',
    owner: 't2', opsOwner: 't4', stage: '已成交', cooperationMode: 'service', platform: '本地推',
    plan: '标准版', price: 4800, rebateRate: 0, platformRebateRate: 12,
    start: `${prev2Month}-10`, dealDate: `${prev2Month}-07`, createdAt: `${prev2Month}-05`,
    actor: '不需要', deliveryTarget: 15, onboarding: mkOnboarding('t4', true),
    currentTasks: mkTasks('t4', 't8', 2), cycleNo: 2, cycleHistory: [],
    serviceBreaks: [{id: 'sb-demo-1', pausedOn: `${prevMonth}-02`, resumedOn: `${prevMonth}-20`, note: '门店升级装修暂停投放'}],
  },
  {
    id: 'c6', name: '云栖精品民宿', industry: '文旅住宿', contact: '微信：yunqi_demo', intent: '高',
    owner: 't1', opsOwner: 't4', stage: '已成交', cooperationMode: 'service', platform: '高德',
    plan: '标准版', price: 4500, rebateRate: 0, platformRebateRate: 10,
    start: `${curMonth}-03`, dealDate: `${curMonth}-01`, createdAt: `${prevMonth}-26`,
    actor: '不需要', deliveryTarget: 15, onboarding: mkOnboarding('t4', true),
    currentTasks: mkTasks('t4', 't7', 2), cycleNo: 1, cycleHistory: [],
  },
  {
    id: 'c7', name: '清澄眼科诊所', industry: '医疗健康', contact: '微信：qingcheng_demo', intent: '高',
    owner: 't2', opsOwner: 't3', stage: '已成交', cooperationMode: 'service', platform: '本地推',
    plan: '标准版', price: 5200, rebateRate: 0, platformRebateRate: 12,
    start: `${prevMonth}-22`, dealDate: `${prevMonth}-19`, createdAt: `${prevMonth}-15`,
    actor: '需要', deliveryTarget: 15, onboarding: mkOnboarding('t3', true),
    currentTasks: mkTasks('t3', 't8', 3), cycleNo: 1, cycleHistory: [],
  },
  {
    id: 'c8', name: '禾风生鲜超市', industry: '本地生活', contact: '微信：hefeng_demo', intent: '中',
    owner: 't2', opsOwner: 't4', stage: '已成交', cooperationMode: 'service', platform: '本地推',
    plan: '基础版', price: 3200, rebateRate: 0, platformRebateRate: 12,
    start: `${curMonth}-05`, dealDate: `${curMonth}-02`, createdAt: `${prevMonth}-28`,
    actor: '不需要', deliveryTarget: 10, onboarding: mkOnboarding('t4', false),
    currentTasks: mkTasks('t4', 't8', 1), cycleNo: 1, cycleHistory: [],
  },
  {
    id: 'c9', name: '远山户外装备', industry: '电商零售', contact: '微信：yuanshan_demo', intent: '高',
    owner: 't1', opsOwner: 't3', stage: '已成交', cooperationMode: 'rebate', platform: '本地推',
    plan: '纯返点代投', price: 0, rebateRate: 5, platformRebateRate: 12,
    start: `${prev2Month}-05`, dealDate: `${prev2Month}-04`, createdAt: `${prev2Month}-02`,
    actor: '不需要', deliveryTarget: 0, onboarding: mkOnboarding('t3', true),
  },
  {
    id: 'c10', name: '晴川美妆集合', industry: '美妆零售', contact: '微信：qingchuan_demo', intent: '高',
    owner: 't2', opsOwner: 't4', stage: '已成交', cooperationMode: 'rebate', platform: '小红书',
    plan: '纯返点代投', price: 0, rebateRate: 6, platformRebateRate: 13,
    start: `${prevMonth}-10`, dealDate: `${prevMonth}-09`, createdAt: `${prevMonth}-07`,
    actor: '不需要', deliveryTarget: 0, onboarding: mkOnboarding('t4', true),
  },
  {
    id: 'c11', name: '初见手作烘焙', industry: '餐饮零售', contact: '微信：chujian_demo', intent: '中',
    owner: 't2', opsOwner: 't4', stage: '已停投', cooperationMode: 'service', platform: '本地推',
    plan: '基础版', price: 3000, rebateRate: 0, platformRebateRate: 10,
    start: `${prev2Month}-02`, dealDate: `${prev2Month}-01`, createdAt: `${prev2Month}-01`,
    actor: '不需要', deliveryTarget: 10, onboarding: mkOnboarding('t4', true),
  },
  {
    id: 'c12', name: '原点运动中心', industry: '运动健身', contact: '微信：yuandian_demo', intent: '高',
    owner: 't1', opsOwner: 't3', stage: '待签约', cooperationMode: 'service', platform: '本地推',
    plan: '标准版', price: 5800, rebateRate: 0, start: '', createdAt: `${curMonth}-01`,
    actor: '不需要', onboarding: mkOnboarding('t3', false),
  },
  {
    id: 'c13', name: '知味轻食工坊', industry: '餐饮零售', contact: '微信：zhiwei_demo', intent: '中',
    owner: 't2', opsOwner: 't4', stage: '已报价', cooperationMode: 'service', platform: '小红书',
    plan: '基础版', price: 3600, rebateRate: 0, start: '', createdAt: `${curMonth}-02`,
    actor: '不需要', onboarding: mkOnboarding('t4', false),
  },
  {
    id: 'c14', name: '泊远空间设计', industry: '家居定制', contact: '微信：boyuan_demo', intent: '中',
    owner: 't1', opsOwner: '', stage: '初步接触', cooperationMode: 'service', platform: '本地推',
    plan: '标准版', price: 5000, rebateRate: 0, start: '', createdAt: `${curMonth}-04`,
    actor: '不需要', onboarding: mkOnboarding('', false),
  },
];

const periods = {};
for (const c of clients.filter(x => x.stage === '已成交' && x.cooperationMode === 'service')) {
  for (const m of [prevMonth, curMonth]) {
    periods[`${c.id}:${m}`] = {
      fee: c.price,
      received: m === prevMonth ? c.price : 0,
      recharge: 0,
      spend: 0,
      inquiries: m === prevMonth ? 68 : 42,
      leads: m === prevMonth ? 29 : 18,
      renewal: m === prevMonth ? '已续费' : '待沟通',
      note: '示例数据：月度交付节奏正常。',
      summary: m === prevMonth ? '上月线索成本稳定，客户满意。' : '本月正在按批次推进拍摄与投放。',
      deliveredCount: m === prevMonth ? c.deliveryTarget : Math.max(4, Math.floor(c.deliveryTarget * 0.6)),
      deliveryTarget: c.deliveryTarget,
      dailyBudget: c.price >= 6000 ? 600 : 300,
      hasReport: true,
      tasks: mkTasks(c.opsOwner || 't3', 't7', m === prevMonth ? 5 : 3),
    };
  }
}

const batches = [
  {id: 'b1', client: 'c1', month: curMonth, name: '第一批 · 工厂工艺与板材实测', talk: 8, mix: 6, date: `${curMonth}-08`, from: '09:30', to: '12:00', place: '木野工厂展厅', owner: 't3', status: '素材加工'},
  {id: 'b2', client: 'c2', month: curMonth, name: '第一批 · 口腔种植科普专场', talk: 10, mix: 5, date: `${curMonth}-11`, from: '14:00', to: '17:30', place: '青禾中心门诊', owner: 't3', status: '待拍摄'},
  {id: 'b3', client: 'c3', month: curMonth, name: '第一批 · 门店新品手冲混剪', talk: 2, mix: 10, date: `${curMonth}-06`, from: '10:00', to: '12:30', place: '山岚咖啡旗舰店', owner: 't4', status: '已发布'},
  {id: 'b4', client: 'c4', month: curMonth, name: '第一批 · 院长面诊案例口播', talk: 12, mix: 8, date: `${curMonth}-14`, from: '14:30', to: '18:00', place: '星光门诊部', owner: 't3', status: '待拍摄'},
  {id: 'b5', client: 'c5', month: curMonth, name: '恢复首拍 · 贴膜车间实景对比', talk: 6, mix: 6, date: `${curMonth}-16`, from: '09:30', to: '12:00', place: '晨风施工车间', owner: 't4', status: '待拍摄'},
  {id: 'b6', client: 'c6', month: curMonth, name: '首月启动 · 民宿空镜与房间测评', talk: 5, mix: 10, date: `${curMonth}-19`, from: '13:30', to: '17:00', place: '云栖山景门店', owner: 't4', status: '待拍摄'},
];

const announcements = [
  {
    id: 'ann-demo-1', kind: 'announcement', title: '欢迎体验 YH Work 开源演示环境',
    author: '林默', createdAt: nowIso, updatedAt: nowIso, showOnOverview: true,
    content: '当前环境全部为自动生成的 100% 虚构示例数据，用于演示「客户契约 → 交付排期 → 单向财务台账 → 30天周期提成 → 员工自助看板」的完整闭环。\n\n你可以自由测试 CRM 筛选、服务暂停/恢复、财务中心高自由度分页、全文脚本检索以及 /my/ 个人业绩明细。',
  },
  {
    id: 'ann-demo-2', kind: 'announcement', title: '本月结算提醒：财务流水核对截止日',
    author: '何川', createdAt: nowIso, updatedAt: nowIso, showOnOverview: false,
    content: '请各位运营与销售同事在每月 28 日前核对客户充值与续费凭证，确保 30 天满月周期的提成核算准时锁账。',
  },
  {
    id: 'ann-demo-3', kind: 'announcement', title: '脚本库已启用毫秒级全库检索',
    author: '苏晴', createdAt: nowIso, updatedAt: nowIso, showOnOverview: false,
    content: '视频文案库顶部搜索框现已支持 SQLite FTS5 全文检索，可直接按客户名、关键词或标签秒搜全库脚本。',
  },
  {
    id: 'kb-demo-1', kind: 'knowledge', title: 'SOP：新客户签约到上线开投 48 小时交接清单',
    author: '苏晴', createdAt: nowIso, updatedAt: nowIso, showOnOverview: false,
    content: '1. 销售在 CRM 录入客户主档并填写签约打款日与合作模式。\n2. 财务在财务中心登记首单服务费并核实入账。\n3. 运营接手后完成建群、脚本选题与首批拍摄排期，上线后填写「上线起算日」触发 30 天周期跟踪。',
  },
  {
    id: 'kb-demo-2', kind: 'knowledge', title: '规范：客户中途暂停与恢复合作怎么操作？',
    author: '何川', createdAt: nowIso, updatedAt: nowIso, showOnOverview: false,
    content: '直接在客户编辑表单的「服务状态与暂停区间」填写暂停日期即可；暂停期间系统自动不计应收与续费提醒。客户恢复合作后填入恢复日期，系统将按新锚点继续计算后续周期。',
  },
  {
    id: 'kb-demo-3', kind: 'knowledge', title: '剪辑素材工分与交付条数统计说明',
    author: '唐宁', createdAt: nowIso, updatedAt: nowIso, showOnOverview: false,
    content: '真人口播（长视频）按 1.4 工分/条计件，混剪短视频按 1.0 工分/条计件。每日在素材统计表填报后，经运营核对确认即可实时同步到个人业绩看板（/my/）。',
  },
];

const feedback = [
  {
    id: 'fb-1', title: '财务流水单页希望能自由看 50~200 条', author: '何川', status: '已解决', handler: '林默', createdAt: nowIso,
    replies: [{id: 'fbr-1', author: '林默', text: '已上线自定义单页行数、整页展开与紧凑行高模式。', time: nowIso}],
  },
  {
    id: 'fb-2', title: '希望能快速按客户搜历史拍摄脚本', author: '苏晴', status: '已解决', handler: '林默', createdAt: nowIso,
    replies: [{id: 'fbr-2', author: '林默', text: '已接入 SQLite FTS5 trigram 全文检索，支持跨项目实时查找。', time: nowIso}],
  },
];

const logs = [
  {id: 'l1', client: 'c1', person: 't1', time: nowIso, text: '已确认本月工厂工艺系列选题，客户对上月线索质量满意，准备安排下期续费。'},
  {id: 'l2', client: 'c5', person: 't4', time: nowIso, text: '门店装修已完工，已录入恢复日期，安排下周恢复首拍。'},
  {id: 'l3', client: 'c12', person: 't1', time: nowIso, text: '标准版报价方案已发客户确认，预计本周内签约打款。'},
];

const state = {
  version: 2,
  people,
  clients,
  periods,
  batches,
  logs,
  announcements,
  feedback,
};
validateState(state);

const DB = openDatabase(dbPath);
try {
  const existing = DB.sql.prepare('SELECT id FROM workspace_state WHERE id=?').get('main');
  if (existing) {
    throw new Error(`数据库已有数据，已拒绝覆盖：${dbPath}（如需重置请追加 --force）`);
  }

  DB.sql.exec('BEGIN IMMEDIATE');
  DB.sql.prepare('INSERT INTO workspace_state(id,payload,revision,updated_at) VALUES(?,?,?,?)')
    .run('main', JSON.stringify(state), 1, nowIso);
  DB.sql.exec('COMMIT');

  // 1. Demo login accounts (password: YHWorkDemo#2026)
  const demoPassword = process.env.DEMO_PASSWORD || 'YHWorkDemo#2026';
  const demoAccounts = [
    {username: 'admin', name: '林默', role: 'editor', personId: 't1'},
    {username: 'finance', name: '何川', role: 'editor', personId: 't5'},
    {username: 'sales1', name: '周扬', role: 'staff', personId: 't2'},
    {username: 'ops1', name: '苏晴', role: 'staff', personId: 't3'},
    {username: 'editor1', name: '唐宁', role: 'staff', personId: 't7'},
  ];
  for (const acc of demoAccounts) {
    setFinanceAccount(DB, acc.username, acc.name, acc.role, demoPassword, {personId: acc.personId});
  }

  // 2. Realistic Finance Ledger entries (48 entries across 3 months)
  const financeEntries = [
    // Opening balances across core accounts
    {id: 'fe-open-1', date: `${prev2Month}-01`, customer: '期初账户备款', account: '公司对公', direction: '+', amountCents: 18500000, category: '备款', status: '已确认', note: '演示期初余额'},
    {id: 'fe-open-2', date: `${prev2Month}-01`, customer: '期初账户备款', account: '公司对私', direction: '+', amountCents: 4200000, category: '备款', status: '已确认', note: '演示期初余额'},
    {id: 'fe-open-3', date: `${prev2Month}-01`, customer: '渠道A预存备款', account: '渠道A对公备款', direction: '+', amountCents: 9600000, category: '备款', status: '已确认', note: '上游渠道备款'},
    {id: 'fe-open-4', date: `${prev2Month}-01`, customer: '渠道B预存备款', account: '渠道B对私备款', direction: '+', amountCents: 5400000, category: '备款', status: '已确认', note: '上游渠道备款'},
  ];

  let feSeq = 1;
  const addFe = (e) => {
    financeEntries.push({
      id: `fe-demo-${feSeq++}`,
      status: '已确认',
      settlementStatus: '',
      accountName: '',
      accountId: '',
      agency: '',
      note: '',
      ...e,
    });
  };

  // First-order fees & renewals
  const feeSchedule = [
    ['c1', '木野全屋定制', `${prev2Month}-03`, prev2Month, 680000, '服务费', '公司对公'],
    ['c1', '木野全屋定制', `${prevMonth}-06`, prevMonth, 680000, '续费', '公司对公'],
    ['c1', '木野全屋定制', `${curMonth}-05`, curMonth, 680000, '续费', '公司对公'],
    ['c2', '青禾口腔连锁', `${prev2Month}-11`, prev2Month, 580000, '服务费', '公司对公'],
    ['c2', '青禾口腔连锁', `${prevMonth}-14`, prevMonth, 580000, '续费', '公司对公'],
    ['c3', '山岚精品咖啡', `${prevMonth}-05`, prevMonth, 380000, '服务费', '公司对私'],
    ['c3', '山岚精品咖啡', `${curMonth}-06`, curMonth, 380000, '续费', '公司对私'],
    ['c4', '星光轻医美', `${prevMonth}-09`, prevMonth, 880000, '服务费', '公司对公'],
    ['c4', '星光轻医美', `${curMonth}-06`, curMonth, 880000, '续费', '公司对公'],
    ['c5', '晨风汽车贴膜', `${prev2Month}-07`, prev2Month, 480000, '服务费', '公司对私'],
    ['c5', '晨风汽车贴膜', `${prevMonth}-20`, curMonth, 480000, '续费', '公司对私'],
    ['c6', '云栖精品民宿', `${curMonth}-01`, curMonth, 450000, '服务费', '公司对公'],
    ['c7', '清澄眼科诊所', `${prevMonth}-19`, prevMonth, 520000, '服务费', '公司对公'],
    ['c8', '禾风生鲜超市', `${curMonth}-02`, curMonth, 320000, '服务费', '公司对私'],
  ];
  for (const [cid, cname, date, rMonth, cents, cat, acc] of feeSchedule) {
    addFe({
      date, customerId: cid, customer: cname, account: acc, direction: '+',
      amountCents: cents, category: cat, renewalMonth: rMonth, note: `${cat}入账`,
    });
  }

  // Ad recharges & ad spend entries (24 realistic rows across 3 months)
  const adSchedule = [
    ['c1', '木野全屋定制', `${prev2Month}-08`, 1500000, 1440000, '渠道A', '渠道A对公备款'],
    ['c1', '木野全屋定制', `${prevMonth}-09`, 1800000, 1728000, '渠道A', '渠道A对公备款'],
    ['c1', '木野全屋定制', `${curMonth}-03`, 2000000, 1920000, '渠道A', '渠道A对公备款'],
    ['c2', '青禾口腔连锁', `${prev2Month}-16`, 1000000, 1000000, '渠道A', '渠道A对公备款'],
    ['c2', '青禾口腔连锁', `${prevMonth}-16`, 1200000, 1200000, '渠道A', '渠道A对公备款'],
    ['c4', '星光轻医美', `${prevMonth}-14`, 2500000, 2350000, '渠道B', '渠道B对私备款'],
    ['c4', '星光轻医美', `${curMonth}-04`, 3000000, 2820000, '渠道B', '渠道B对私备款'],
    ['c9', '远山户外装备', `${prev2Month}-10`, 5000000, 4750000, '渠道A', '渠道A对公备款'],
    ['c9', '远山户外装备', `${prevMonth}-12`, 6000000, 5700000, '渠道A', '渠道A对公备款'],
    ['c9', '远山户外装备', `${curMonth}-04`, 5500000, 5225000, '渠道A', '渠道A对公备款'],
    ['c10', '晴川美妆集合', `${prevMonth}-15`, 4000000, 3760000, '渠道B', '渠道B对私备款'],
    ['c10', '晴川美妆集合', `${curMonth}-05`, 4500000, 4230000, '渠道B', '渠道B对私备款'],
  ];
  for (const [cid, cname, date, rechargeCents, recvCents, agency, agencyAcc] of adSchedule) {
    addFe({
      date, customerId: cid, customer: cname, accountName: `${cname}-投放户`,
      account: '公司对公', direction: '+', amountCents: recvCents, rechargeCents,
      category: '充值', agency, note: '客户广告充值回款',
    });
    addFe({
      date, customerId: cid, customer: cname, accountName: `${cname}-投放户`,
      account: agencyAcc, direction: '-', amountCents: -Math.round(rechargeCents / 1.12), rechargeCents,
      category: '投放消耗', agency, agencyRebate: 0.12, note: '代理备款划扣充值',
    });
  }

  // Pending review & operating expenses
  addFe({date: todayStr, customerId: 'c3', customer: '山岚精品咖啡', account: '公司对私', direction: '+', amountCents: 600000, rechargeCents: 600000, category: '充值', status: '待复核', note: '待财务核对银行回单'});
  addFe({date: todayStr, customerId: 'c7', customer: '清澄眼科诊所', account: '公司对公', direction: '+', amountCents: 520000, category: '续费', renewalMonth: curMonth, status: '待复核', note: '客户已发转账截图'});
  addFe({date: todayStr, customerId: 'c9', customer: '远山户外装备', account: '渠道A对公备款', direction: '-', amountCents: -1785714, rechargeCents: 2000000, category: '投放消耗', agency: '渠道A', status: '待复核', settlementStatus: '未回款', note: '垫资充值待客户明日打款'});
  addFe({date: `${curMonth}-01`, customer: '园区物业 · 办公室月租', account: '公司对公', direction: '-', amountCents: -850000, category: '固定支出', note: `${curMonth} 房租`});
  addFe({date: `${curMonth}-02`, customer: '云主机与企业域名', account: '公司对公', direction: '-', amountCents: -42000, category: '固定支出', note: '自托管服务器续费'});
  addFe({date: `${curMonth}-03`, customer: '拍摄道具与外勤交通报销', account: '公司对私', direction: '-', amountCents: -68500, category: '报销', note: '沈禾外拍报销'});

  const insFe = DB.sql.prepare('INSERT INTO finance_entries(id,revision,payload,updated_at,updated_by) VALUES(?,1,?,?,?)');
  for (const e of financeEntries) {
    insFe.run(e.id, JSON.stringify(e), nowIso, '何川');
  }

  // 3. Fixed expense templates, fixed expenses, reimbursements
  const fixedTemplates = [
    {id: 'ft-1', name: '办公室月租', category: '房租与物业', amountCents: 850000, dueDay: 1, account: '公司对公', active: true, note: '每月 1 日对公转账'},
    {id: 'ft-2', name: '云服务器与域名', category: '软件与云服务', amountCents: 42000, dueDay: 5, account: '公司对公', active: true, note: '单机自托管成本'},
    {id: 'ft-3', name: '社保与代账服务', category: '财税与社保', amountCents: 680000, dueDay: 15, account: '公司对公', active: true, note: '固定月度支出'},
  ];
  const insFt = DB.sql.prepare('INSERT INTO finance_fixed_templates(id,revision,payload,updated_at,updated_by) VALUES(?,1,?,?,?)');
  for (const t of fixedTemplates) insFt.run(t.id, JSON.stringify(t), nowIso, '何川');

  const fixedExps = [
    {id: 'fx-1', templateId: 'ft-1', month: curMonth, name: '办公室月租', category: '房租与物业', amountCents: 850000, dueDate: `${curMonth}-01`, status: '已付款', paidDate: `${curMonth}-01`, account: '公司对公', note: ''},
    {id: 'fx-2', templateId: 'ft-2', month: curMonth, name: '云服务器与域名', category: '软件与云服务', amountCents: 42000, dueDate: `${curMonth}-05`, status: '已付款', paidDate: `${curMonth}-02`, account: '公司对公', note: ''},
    {id: 'fx-3', templateId: 'ft-3', month: curMonth, name: '社保与代账服务', category: '财税与社保', amountCents: 680000, dueDate: `${curMonth}-15`, status: '待付款', paidDate: '', account: '公司对公', note: ''},
  ];
  const insFx = DB.sql.prepare('INSERT INTO finance_fixed_expenses(id,revision,payload,updated_at,updated_by) VALUES(?,1,?,?,?)');
  for (const x of fixedExps) insFx.run(x.id, JSON.stringify(x), nowIso, '何川');

  const reimburses = [
    {id: 'rb-1', date: `${curMonth}-03`, applicant: '沈禾', category: '拍摄与执行费用（演员 / 场地 / 道具）', amountCents: 68500, status: '已打款', paidDate: `${curMonth}-03`, account: '公司对私', note: '木野展厅外拍打车及道具'},
    {id: 'rb-2', date: todayStr, applicant: '苏晴', category: '业务招待费（烟酒 / 餐饮）', amountCents: 32000, status: '待审核', paidDate: '', account: '', note: '星光客户月度复盘沟通餐费'},
  ];
  const insRb = DB.sql.prepare('INSERT INTO finance_reimbursements(id,revision,payload,updated_at,updated_by) VALUES(?,1,?,?,?)');
  for (const r of reimburses) insRb.run(r.id, JSON.stringify(r), nowIso, '何川');

  // 4. 24 Fictional Scripts (auto-indexed into workspace_scripts_fts)
  const scriptSamples = [
    ['c1', '木野全屋定制', '工厂源头直供，别再为展厅溢价买单', '竖版 · 普通话 · 口播', '真人口播', 1, '已拍'],
    ['c1', '木野全屋定制', '30 秒看懂 ENF 级实木多层板与颗粒板区别', '竖版 · 普通话 · 口播', '真人口播', 0, '已拍'],
    ['c1', '木野全屋定制', '小户型客厅满墙电视柜这样设计多出 5 平米储物', '竖版 · 混剪', '混剪短视频', 1, '已拍'],
    ['c1', '木野全屋定制', '装修避坑：封边工艺不过关，入住两年就翘边', '横版 · 普通话 · 口播', '真人口播', 0, '待拍'],
    ['c2', '青禾口腔连锁', '种牙前一定要问清这三个隐藏费用', '竖版 · 普通话 · 口播', '真人口播', 1, '已拍'],
    ['c2', '青禾口腔连锁', '数字化导板种植全过程科普，老人也能轻松看懂', '竖版 · 普通话 · 口播', '真人口播', 0, '已拍'],
    ['c2', '青禾口腔连锁', '洗牙会不会让牙缝变大？医生用模型现场演示', '竖版 · 方言 · 口播', '真人口播', 0, '待拍'],
    ['c2', '青禾口腔连锁', '隐形矫正 12 个月对比实录', '竖版 · 混剪', '混剪短视频', 0, '已拍'],
    ['c3', '山岚精品咖啡', '手冲耶加雪菲的正确水温与研磨刻度', '竖版 · 混剪', '混剪短视频', 1, '已拍'],
    ['c3', '山岚精品咖啡', '工作日 9.9 元自带杯活动探店打卡', '竖版 · 普通话 · 混剪', '混剪短视频', 0, '已拍'],
    ['c3', '山岚精品咖啡', '深烘和中浅烘咖啡豆到底怎么选不踩雷', '竖版 · 普通话 · 口播', '真人口播', 0, '待拍'],
    ['c4', '星光轻医美', '换季敏感肌补水项目怎么选不交智商税', '竖版 · 普通话 · 口播', '真人口播', 1, '已拍'],
    ['c4', '星光轻医美', '院长面对面：初抗衰光电项目频次建议', '竖版 · 普通话 · 口播', '真人口播', 0, '已拍'],
    ['c4', '星光轻医美', '到院面诊流程全记录，无隐形推销', '竖版 · 混剪', '混剪短视频', 0, '待拍'],
    ['c5', '晨风汽车贴膜', '新车提车第一件事：车衣厚度怎么测才靠谱', '竖版 · 普通话 · 口播', '真人口播', 0, '已拍'],
    ['c5', '晨风汽车贴膜', '无尘施工车间装贴隐形车衣延时实拍', '竖版 · 混剪', '混剪短视频', 1, '已拍'],
    ['c5', '晨风汽车贴膜', '隔热膜红外线阻隔率现场测试对比', '横版 · 混剪', '混剪短视频', 0, '待拍'],
    ['c6', '云栖精品民宿', '推窗见山：周末逃离城市两小时的疗愈小院', '竖版 · 混剪', '混剪短视频', 1, '已拍'],
    ['c6', '云栖精品民宿', '宠物友好民宿实测：带狗出游也能住得体面', '竖版 · 普通话 · 口播', '真人口播', 0, '待拍'],
    ['c7', '清澄眼科诊所', '近视手术术前 20 项检查到底在查什么', '竖版 · 普通话 · 口播', '真人口播', 0, '已拍'],
    ['c7', '清澄眼科诊所', '全飞秒与晶体植入适用人群一图讲透', '竖版 · 普通话 · 口播', '真人口播', 0, '待拍'],
    ['c8', '禾风生鲜超市', '清晨 5 点直采基地发车，当日蔬菜不上隔夜架', '竖版 · 混剪', '混剪短视频', 0, '已拍'],
    ['c8', '禾风生鲜超市', '周末家庭囤菜清单：50 元搞定三餐食材', '竖版 · 方言 · 口播', '真人口播', 0, '待拍'],
    ['c1', '木野全屋定制', '完工实景回访：128 平原木风衣帽间细节展示', '竖版 · 混剪', '混剪短视频', 0, '已拍'],
  ];
  const insSc = DB.sql.prepare(
    `INSERT INTO workspace_scripts(id,client_id,project_name,cycle_no,batch_label,seq_no,title,task_type,tags,shoot_status,footage_code,subtitle_text,script_body,action_notes,is_hot,is_edited,created_by,created_at,updated_at)
     VALUES(?,?,?,1,'第1批',?,?,?,?,?,?,?, ?,?, ?,1,'苏晴',?,?)`
  );
  scriptSamples.forEach((s, idx) => {
    const [cid, pname, title, tags, taskType, isHot, shootStatus] = s;
    insSc.run(
      `sc-demo-${idx + 1}`, cid, pname, idx + 1, title, taskType, tags, shootStatus,
      `A${pad(idx + 1)}`, `${pname}核心卖点提炼`,
      `【开头钩子】${title}。\n【核心内容】结合${pname}真实交付场景拆解客户最关心的问题，给出明确对比与到店福利。\n【结尾引导】点击左下角预约体验。`,
      '自然光中景开场，切3个特写镜头', isHot, nowIso, nowIso
    );
  });

  // 5. Editor production logs (so /my/ shows rich editor points & bonus)
  const prodLogs = [
    ['pl-1', `${curMonth}-02`, 't7', 'c1', '木野全屋定制', '真人口播', 4, 1.4, 5.6, '已确认'],
    ['pl-2', `${curMonth}-03`, 't7', 'c2', '青禾口腔连锁', '真人口播', 3, 1.4, 4.2, '已确认'],
    ['pl-3', `${curMonth}-04`, 't7', 'c4', '星光轻医美', '真人口播', 5, 1.4, 7.0, '已确认'],
    ['pl-4', `${curMonth}-05`, 't7', 'c1', '木野全屋定制', '混剪短视频', 6, 1.0, 6.0, '已确认'],
    ['pl-5', todayStr, 't7', 'c6', '云栖精品民宿', '混剪短视频', 4, 1.0, 4.0, '待核对'],
    ['pl-6', `${curMonth}-02`, 't8', 'c3', '山岚精品咖啡', '混剪短视频', 6, 1.0, 6.0, '已确认'],
    ['pl-7', `${curMonth}-04`, 't8', 'c5', '晨风汽车贴膜', '混剪短视频', 5, 1.0, 5.0, '已确认'],
    ['pl-8', `${curMonth}-05`, 't8', 'c7', '清澄眼科诊所', '真人口播', 3, 1.4, 4.2, '已确认'],
    ['pl-9', todayStr, 't8', 'c8', '禾风生鲜超市', '混剪短视频', 4, 1.0, 4.0, '待核对'],
  ];
  const insPl = DB.sql.prepare(
    `INSERT INTO workspace_production_logs(id,work_date,month,editor_id,client_id,script_id,project_name,task_type,quantity,weight,points,counts_delivery,status,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,'',?,?,?,?,?,1,?,'苏晴',?,?)`
  );
  for (const [id, d, ed, cid, pname, tt, qty, w, pts, st] of prodLogs) {
    insPl.run(id, d, curMonth, ed, cid, pname, tt, qty, w, pts, st, nowIso, nowIso);
  }

  // 6. Praise flowers
  const insFl = DB.sql.prepare('INSERT INTO workspace_flowers(id,day,month,from_id,to_id,tag,note,created_at) VALUES(?,?,?,?,?,?,?,?)');
  insFl.run('fl-1', todayStr, curMonth, 't1', 't3', '交付稳健', '木野与青禾本月排期推进非常稳，客户反馈很好！', nowIso);
  insFl.run('fl-2', todayStr, curMonth, 't3', 't7', '出片高效', '星光轻医美 5 条口播当天交付，节奏丝滑。', nowIso);
  insFl.run('fl-3', todayStr, curMonth, 't5', 't2', '配合顺畅', '续费回单同步及时，对账省心。', nowIso);

  // 7. Sync sales deals & 30-day commission cycles, then verify/confirm mature ones for realistic /finance/ & /my/
  syncWorkspaceDeals(DB, state, {asOf: todayStr});
  DB.sql.prepare(`UPDATE sales_deals SET verify_status='已核实', verified_at=?, verified_by='何川', verified_fee_cents=contract_fee_cents WHERE deal_month IN (?, ?)`).run(nowIso, prev2Month, prevMonth);
  DB.sql.prepare(`UPDATE finance_commission_cycles SET status='已核算', updated_at=?, updated_by='何川' WHERE settle_month=? AND status='待核算'`).run(nowIso, prevMonth);

  console.log(`\nYH Work demo database created: ${dbPath}`);
  console.log(`Clients: ${clients.length} | Ledger entries: ${financeEntries.length} | Scripts: ${scriptSamples.length} | Production logs: ${prodLogs.length}`);
  console.log('\nDemo Login Accounts (Password: ' + demoPassword + '):');
  console.log('  admin   (林默 · 管理者/销售 · editor) -> /workspace, /finance/, /my/');
  console.log('  finance (何川 · 财务       · editor) -> /workspace, /finance/, /my/');
  console.log('  sales1  (周扬 · 销售       · staff)  -> /workspace, /my/');
  console.log('  ops1    (苏晴 · 运营       · staff)  -> /workspace, /my/');
  console.log('  editor1 (唐宁 · 剪辑       · staff)  -> /workspace, /my/');
} finally {
  DB.close();
}
