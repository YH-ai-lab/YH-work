import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('Stage 2 (Terminology & zero native confirm): zero legacy terms (返点户/开始服务日/价位) and zero native confirm() across frontend & shared-core', () => {
  const files = [
    '../public/workspace.js',
    '../public/finance.js',
    '../public/finance.html',
    '../public/my.js',
    '../public/my.html',
    '../public/shell-nav.js',
    '../lib/shared-core.mjs',
  ];
  for (const rel of files) {
    const content = read(rel);
    assert.equal(content.includes('返点户'), false, `${rel} must not contain legacy term 返点户`);
    assert.equal(content.includes('开始服务日'), false, `${rel} must not contain legacy term 开始服务日`);
    if (rel.endsWith('.js')) {
      assert.equal(/\bconfirm\s*\(/.test(content), false, `${rel} must not call native browser confirm()`);
    }
  }
  const sharedCore = read('../lib/shared-core.mjs');
  assert.equal(sharedCore.includes('价位'), false, 'shared-core.mjs must use 合作月费 instead of 价位');
});

test('Stage 2 (Finance CSP & Layout): finance.html has collapsible balance fold, 1-row primary filters, 2 commission subtabs, and zero inline script/style/handlers', () => {
  const html = read('../public/finance.html');
  assert.equal(html.includes('id="balance-fold"'), true, 'finance.html must collapse 8 balance cards in #balance-fold');
  assert.equal(html.includes('id="filters-more"'), true, 'finance.html must separate secondary filters into #filters-more');
  assert.equal(html.includes('data-kpi-filter="pending"'), true, 'finance.html must make 待复核 KPI clickable');
  assert.equal(html.includes('data-comm-subtab="todo"'), true, 'finance.html must include 待办核实 subtab');
  assert.equal(html.includes('data-comm-subtab="payroll"'), true, 'finance.html must include 工资条与奖惩明细 subtab');
  assert.equal(html.includes('3.5 素材统计审核'), false, 'Patch section numbering 3.5 must be cleaned');

  const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m => m[2].trim().length > 0);
  assert.equal(inlineScripts.length, 0, 'finance.html must have zero inline script bodies');
  assert.equal(/\sstyle\s*=\s*["']/i.test(html), false, 'finance.html must have zero inline style attributes');
  assert.equal(/\son[a-z]+\s*=\s*["']/i.test(html), false, 'finance.html must have zero inline on* handlers');

  const finJs = read('../public/finance.js');
  assert.equal(finJs.includes('switchCommSubtab('), true);
  assert.equal(finJs.includes('error.status === 409'), true, 'finance.js must handle 409 conflict while preserving user draft');
  assert.equal(finJs.includes("dlg.addEventListener('cancel'"), true, 'finance.js must guard dirty dialogs on Esc');
  assert.equal(finJs.includes('仍有未闭环待办'), true, 'Lock confirmation must display unclosed items warning');
});

test('Stage 2 (CRM sheet, pagination, safe script actions & batch client filter): workspace.js wires all Stage 2 controls', () => {
  const ws = read('../public/workspace.js');
  assert.equal(ws.includes('sheet-open-btn'), true, 'CRM sheet must include first-column quick-open detail icon');
  assert.equal(ws.includes('sheet-detail-col'), true, 'CRM sheet must mark detail column for right-sticky');
  assert.equal(ws.includes('crm-sheet-batch-apply'), true, 'CRM sheet must support batch sales/ops assignment');
  assert.equal(ws.includes('undoLabel:\'撤销\''), true, 'CRM mode switch and script delete must provide Undo toast');
  assert.equal(ws.includes('nonservice-stopped-page'), true, 'Stopped clients list must be paginated');
  assert.equal(ws.includes('sales-page'), true, 'Sales presales list must be paginated');
  assert.equal(ws.includes('scripts-page'), true, 'Scripts list must be paginated');
  assert.equal(ws.includes('script-toggle-clip:'), true, 'Scripts table must provide explicit clipped toggle button');
  assert.equal(ws.includes('scheduleScriptDeleteWithUndo('), true, 'Script inline delete must use undoable delay');
  assert.equal(ws.includes('f-client-filter'), true, 'Batch modal must provide client keyword filter');
  assert.equal(ws.includes('hasAnyUnsavedEdits('), true, 'beforeunload and link leave must guard all draft sources');
});
