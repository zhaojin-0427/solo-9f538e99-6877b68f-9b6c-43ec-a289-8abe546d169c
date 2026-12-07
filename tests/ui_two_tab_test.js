/* 双标签页 UI 复测（可选；需要 jsdom：`npm install jsdom` 后运行本脚本）。
 *
 *   node tests/ui_two_tab_test.js
 *
 * 脚本会自行在临时 SQLite 上启动 `python3 app.py`（随机端口），再用两个 jsdom
 * 窗口模拟两个浏览器标签页，覆盖：
 *   1) 一页出路线 A 预览后，另一处用“片号/摆位完全相同”的录入保存，
 *      本页经 focus/轮询发现盘面 rev 前进 → 旧预览退回、所选边保留、可一键重算；
 *   2) 两个标签页近乎同时确认同一路线 → 恰一方成功，另一方 409 冲突 + 当前盘面；
 *   3) 真实 4s 轮询在无事件钩子时也能退回旧预览；
 *   4) 两个页面均无未捕获脚本错误。
 *
 * 没有 jsdom 时打印 SKIP 并以 0 退出（核心并发回归由 tests/selftest.py [6] 覆盖）。
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { spawn } = require('child_process');

let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (e) {
  console.log('SKIP  tests/ui_two_tab_test.js：未安装 jsdom（可选 UI 双页测试）。');
  console.log('      安装后重试：npm install jsdom （或 NODE_PATH 指向含 jsdom 的 node_modules）');
  process.exit(0);
}

const ROOT = path.dirname(__dirname);
const PASS_LINE = '  PASS  ';
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log(PASS_LINE + name + (detail ? '  ::  ' + detail : '')); }
  else { fail++; failures.push(name); console.log('  FAIL  ' + name + (detail ? '  ::  ' + detail : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(base, deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) return true;
    } catch (e) { /* 服务尚未起来 */ }
    await sleep(250);
  }
  return false;
}

async function http(base, method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitUntil(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await fn(); } catch (e) { last = { __err: e.message }; }
    if (last) return last;
    await sleep(120);
  }
  throw new Error('waitUntil timeout: ' + label + ' last=' + JSON.stringify(last));
}

// ---- 跨 jsdom 窗口的 BroadcastChannel 桥（不回投发送者，语义接近浏览器）----
const { EventEmitter } = require('events');
const hub = new EventEmitter();
let bcSeq = 0;
function installBridge(window, base) {
  window.fetch = function (input, init) {
    let url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/')) url = base + url;
    return fetch(url, init);
  };
  window.confirm = () => true;
  window.BroadcastChannel = class BroadcastChannel {
    constructor(name) {
      this.name = name;
      this._id = ++bcSeq;
      this.onmessage = null;
      this._handler = (payload) => {
        if (payload.from === this._id) return;
        if (typeof this.onmessage === 'function') this.onmessage({ data: payload.data });
      };
      hub.on('bc:' + name, this._handler);
    }
    postMessage(data) { hub.emit('bc:' + this.name, { from: this._id, data }); }
    close() { hub.off('bc:' + this.name, this._handler); }
  };
}

async function openTab(base, label, consoleErrors) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => consoleErrors.push(`[${label}] jsdomError: ${e.message}`));
  vc.on('error', (...a) => consoleErrors.push(`[${label}] console.error: ${a.join(' ')}`));
  const dom = await JSDOM.fromURL(base + '/', {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) { installBridge(window, base); },
  });
  const win = dom.window;
  const doc = win.document;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (win.MosaicTray && doc.querySelectorAll('.edge-group').length > 0) break;
    await sleep(100);
  }
  await sleep(300);
  return { label, dom, win, doc, api: win.MosaicTray };
}

function alertText(tab) { return tab.doc.getElementById('alertBox').textContent || ''; }
function hasBtn(tab, act) { return !!tab.doc.querySelector('[data-act="' + act + '"]'); }
function previewSeamCount(tab) { return tab.doc.querySelectorAll('.seam-preview').length; }

async function run() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mosaic-ui-two-tab-'));
  const dbPath = path.join(tmpDir, 'mosaic.db');
  const server = spawn('python3', [path.join(ROOT, 'app.py')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { MOSAIC_DB: dbPath, PORT: String(port) }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  const consoleErrors = [];
  try {
    const healthy = await waitForHealth(base, 25000);
    if (!healthy) {
      console.log(serverLog.slice(-2000));
      check('测试服务器 /api/health 就绪', false, 'server did not become healthy');
      return;
    }
    console.log('== 双标签页 UI 复测，服务器', base, '库', dbPath);

    const A = await openTab(base, 'A', consoleErrors);
    const B = await openTab(base, 'B', consoleErrors);
    check('两个标签页加载钩子与可点边', !!A.api && !!B.api &&
      A.doc.querySelectorAll('.edge-group').length > 20 && B.doc.querySelectorAll('.edge-group').length > 20,
      `A=${A.doc.querySelectorAll('.edge-group').length} B=${B.doc.querySelectorAll('.edge-group').length}`);
    check('顶栏版本徽章初始 r1', A.doc.getElementById('revStatus').textContent === '盘面版本 r1',
      A.doc.getElementById('revStatus').textContent);

    // 1) A 出路线 A 预览
    await A.api.runRoute('fixed');
    const ui1 = A.api.getUI();
    check('A 路线 A 预览就绪（1 方案、2 边、baseRev=1）',
      ui1.preview === true && ui1.candidateCount === 1 && ui1.previewRev === 1 && ui1.selection.length === 2,
      JSON.stringify(ui1));
    check('A 画出绿色预览接缝且确认按钮可用',
      previewSeamCount(A) === 1 && A.doc.getElementById('btnConfirm').disabled === false);

    // 2) 外部以相同片号/摆位重录保存
    const st = await http(base, 'GET', '/api/state');
    const samePayload = {
      tray: st.data.state.tray,
      pieces: st.data.state.pieces.map((p) => ({
        id: p.id, name: p.name, color: p.color, shape: p.shape,
        rot: p.rot, px: p.px, py: p.py, fixed: p.fixed, sort_order: p.sort_order,
      })),
    };
    const put = await http(base, 'PUT', '/api/setup', samePayload);
    check('相同内容录入保存 200 且 rev→2', put.status === 200 && put.data.state.rev === 2,
      `status=${put.status} rev=${put.data.state && put.data.state.rev}`);

    A.win.dispatchEvent(new A.win.Event('focus'));
    await waitUntil(() => {
      const ui = A.api.getUI();
      return ui.preview === false && ui.candidateCount === 0 && ui.previewRev === null ? ui : null;
    }, 8000, 'A 旧预览退回');
    const ui2 = A.api.getUI();
    check('A 旧预览退回（候选清空、previewRev=null）',
      ui2.preview === false && ui2.candidateCount === 0 && ui2.previewRev === null, JSON.stringify(ui2));
    check('A 保留所选两边', ui2.selection.length === 2 &&
      ui2.selection[0].piece_id === 'wing-b' && ui2.selection[1].piece_id === 'fixed-core');
    check('A 提示旧预览已退回并提供重算按钮',
      alertText(A).includes('旧预览已退回') && hasBtn(A, 'recompute-selection'), alertText(A).slice(0, 100));
    check('A 棋盘回到当前盘面（无预览接缝）且徽章 r2',
      previewSeamCount(A) === 0 && A.doc.getElementById('revStatus').textContent === '盘面版本 r2');

    A.doc.querySelector('[data-act="recompute-selection"]').click();
    await waitUntil(() => {
      const ui = A.api.getUI();
      return ui.preview === true && ui.candidateCount >= 1 ? ui : null;
    }, 10000, 'A 重算预览');
    const ui3 = A.api.getUI();
    check('点重算后按保留边重新出预览（baseRev=2）',
      ui3.preview === true && ui3.previewRev === 2 && previewSeamCount(A) === 1, JSON.stringify(ui3));

    // 3) 重置后两页同方案交错确认
    const rs = await http(base, 'POST', '/api/reset');
    check('重置 rev=3、2 接缝', rs.status === 200 && rs.data.state.rev === 3 &&
      rs.data.state.seams.length === 2, `rev=${rs.data.state.rev}`);
    await Promise.all([A.api.syncState(), B.api.syncState()]);
    await A.api.runRoute('fixed');
    await B.api.runRoute('fixed');
    check('B 路线 A 预览就绪（baseRev=3）', B.api.getUI().previewRev === 3,
      JSON.stringify(B.api.getUI()));

    const pA = A.api.onConfirm();
    const pB = B.api.onConfirm();
    await Promise.allSettled([pA, pB]);
    await sleep(1200);
    const aOk = alertText(A).includes('摆位与新接缝已在同一事务写入');
    const bOk = alertText(B).includes('摆位与新接缝已在同一事务写入');
    check('交错确认恰有一页成功', (aOk ? 1 : 0) + (bOk ? 1 : 0) === 1, `A=${aOk} B=${bOk}`);
    const loser = aOk ? B : A;
    const la = alertText(loser);
    check('失败页给出 409 冲突说明（边占用/同组 + 版本提示）',
      la.includes('确认未通过') && la.includes('r3') &&
      (la.includes('接缝') || la.includes('组')), la.slice(0, 200));
    check('失败页保留重算入口并显示当前盘面',
      hasBtn(loser, 'recompute-selection') && previewSeamCount(loser) === 0);
    const st2 = await http(base, 'GET', '/api/state');
    const routeOnce = st2.data.state.seams.filter((s) =>
      [s.edge_a.piece_id, s.edge_b.piece_id].sort().join('+') === 'fixed-core+wing-b');
    check('服务端 3 接缝且路线 A 边对仅一条',
      st2.data.state.seams.length === 3 && routeOnce.length === 1,
      `seams=${st2.data.state.seams.length} pair=${routeOnce.length}`);
    check('两页徽章均收敛 r4',
      A.doc.getElementById('revStatus').textContent === '盘面版本 r4' &&
      B.doc.getElementById('revStatus').textContent === '盘面版本 r4',
      `${A.doc.getElementById('revStatus').textContent} / ${B.doc.getElementById('revStatus').textContent}`);

    // 4) 纯轮询退回
    await http(base, 'POST', '/api/reset'); // r5
    await A.api.runRoute('fixed');
    check('轮询场景 A 预览基于 r5', A.api.getUI().previewRev === 5, String(A.api.getUI().previewRev));
    await http(base, 'POST', '/api/reset'); // r6
    await waitUntil(() => {
      const ui = A.api.getUI();
      return ui.preview === false && ui.candidateCount === 0 && alertText(A).includes('旧预览已退回') ? ui : null;
    }, 9000, '轮询退回');
    check('4s 轮询自动退回重置后的旧预览且保留边', A.api.getUI().selection.length === 2);

    await sleep(300);
    check('两个标签页无未捕获脚本错误', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 600));
    try { A.win.close(); B.win.close(); } catch (e) { /* ignore */ }
  } finally {
    server.kill('SIGTERM');
    setTimeout(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {} }, 500);
  }

  console.log('\n' + '='.repeat(64));
  console.log(`UI 双页测试：${pass} 通过 / ${fail} 失败`);
  if (consoleErrors.length) console.log('控制台错误:\n' + consoleErrors.join('\n'));
  console.log('='.repeat(64));
  process.exit(fail ? 1 : 0);
}

run().catch((e) => { console.error('UI HARNESS FATAL', e); process.exit(2); });
