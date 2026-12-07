/* 马赛克托盘试接台 —— 前端交互与 SVG 绘制（原生 JS，无外部依赖）。 */
(function () {
  'use strict';
  var MC = window.MosaicCore;

  var CELL = 40;      // 每格 SVG 像素
  var PAD = 28;       // 坐标标签留白
  var SIDE_CN = { N: '上', E: '右', S: '下', W: '左' };
  var PALETTE = ['#2563eb', '#0d9488', '#7c3aed', '#db2777', '#ea580c',
    '#16a34a', '#0891b2', '#ca8a04', '#4f46e5', '#059669', '#e11d48', '#65a30d'];

  // 与 seed.py 的演示路线稳定对应
  var ROUTE_FIXED = [
    { piece_id: 'wing-b', cell: [1, 0], side: 'E' },
    { piece_id: 'fixed-core', cell: [0, 1], side: 'W' }
  ];
  var ROUTE_CENTER = [
    { piece_id: 'wing-a', cell: [0, 0], side: 'N' },
    { piece_id: 'top-c', cell: [0, 1], side: 'S' }
  ];

  var state = null;          // 服务器最新状态（SQLite）
  var logs = [];
  var U = {
    mode: 'trial',           // 'trial' | 'setup'
    setup: null,            // 录入草稿 {tray, pieces, editingId, placeMode}
    selection: [],          // 已选边 ref（0..2）
    candidates: [],
    chosenId: null,
    preview: false,
    previewRev: null,       // 当前预览所基于的盘面修订号（/api/solve 返回的 rev）
    solving: false,
    confirming: false,
    syncing: false          // 后台同步 /api/state 是否在途
  };
  var paintSession = null;
  var syncTimer = null;
  var bc = null;             // 同浏览器其他标签页的即时变更通道（不支持时退回轮询）

  // ---------------------------------------------------------------- utilities
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function sideCn(side) { return SIDE_CN[side] || side; }
  function refLabel(ref, pieces) {
    var p = (pieces || (state && state.pieces) || []).find(function (x) { return x.id === ref.piece_id; });
    var name = p ? p.name : ref.piece_id;
    return '「' + name + '」' + sideCn(ref.side) + '边·本地格(' + (ref.cell[0] + 1) + ',' + (ref.cell[1] + 1) + ')';
  }
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { t.className = 'toast'; }, 3600);
  }
  function showAlert(kind, msg, conflicts, actionsHtml) {
    var box = $('alertBox');
    var html = '<div class="alert ' + kind + '"><div>' + esc(msg) + '</div>';
    if (conflicts && conflicts.length) {
      html += '<ul>' + conflicts.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>';
    }
    if (actionsHtml) {
      html += '<div class="alert-actions">' + actionsHtml + '</div>';
    }
    html += '</div>';
    box.innerHTML = html;
  }
  function clearAlert() { $('alertBox').innerHTML = ''; }

  var ACTION_RECOMPUTE =
    '<button type="button" class="btn btn-sm btn-primary" data-act="recompute-selection">🔄 按当前盘面重新求解所选边</button>';
  var ACTION_CLEAR_SEL =
    '<button type="button" class="btn btn-sm btn-ghost" data-act="clear-selection-alert">清除所选边</button>';

  function renderRevBadge() {
    var el = $('revStatus');
    if (!el || !state) return;
    var rev = (state.rev == null ? 0 : state.rev);
    el.textContent = '盘面版本 r' + rev;
    el.title = 'SQLite 盘面修订号：每次确认写入 / 录入保存 / 重置后单调递增；' +
      '两个标签页据此发现盘面变化并退回旧预览。';
    el.className = 'db-status ok';
  }

  // 本页自己的写操作成功后，通知其他标签页立即同步（失败无妨，轮询兜底）。
  function announceChange(nextState) {
    if (bc && nextState && nextState.rev != null) {
      try { bc.postMessage({ type: 'state-changed', rev: nextState.rev, at: Date.now() }); }
      catch (e) { /* 通道关闭等情况忽略 */ }
    }
  }

  // 其他标签页（或本页焦点/定时）发现 rev 前进：用最新盘面替换本地状态，
  // 并把本页旧预览整体退回；已选边保留，供用户一键按新盘面重算。
  function handleExternalChange(oldRev, newRev) {
    var keptEdges = U.selection.slice();
    var hadPreview = U.preview || U.candidates.length > 0;
    U.candidates = [];
    U.chosenId = null;
    U.preview = false;
    U.previewRev = null;
    if (U.solving) U.solving = false;
    $('solveStatus').textContent = '';
    renderBoard();
    renderCandidates();
    renderSelection();
    renderGroupsSeams();
    loadLogs();
    if (keptEdges.length === 2) {
      showAlert('warn',
        '盘面已在另一个标签页（或另一页操作）中更新：版本 r' + oldRev + ' → r' + newRev + '。' +
        (hadPreview ? '本页的旧预览已退回，棋盘已切换为当前 SQLite 盘面。' : '棋盘已刷新为当前 SQLite 盘面。') +
        '所选的两条边已保留，可按新盘面重新求解；若他页接的是别处，原摆法通常仍可在重算后照原样确认。',
        null, ACTION_RECOMPUTE + ACTION_CLEAR_SEL);
      toast('盘面已被其他标签页更新，旧预览已退回', true);
    } else if (hadPreview) {
      showAlert('warn', '盘面已在其他标签页更新（版本 r' + oldRev + ' → r' + newRev +
        '），旧预览已退回，当前显示的是 SQLite 最新盘面。');
      toast('盘面已更新，旧预览已退回', true);
    } else {
      showAlert('warn', '盘面已在其他标签页更新（版本 r' + oldRev + ' → r' + newRev + '），已刷新为当前盘面。');
    }
  }

  async function syncState() {
    if (U.syncing) return;
    U.syncing = true;
    try {
      var res = await api('/api/state');
      var next = res.state;
      var prevRev = state ? state.rev : null;
      var changed = prevRev != null && next.rev !== prevRev;
      state = next;
      renderRevBadge();
      renderGroupsSeams();
      if (changed && U.mode !== 'setup') {
        handleExternalChange(prevRev, next.rev);
      }
    } catch (e) {
      /* 后台同步失败不打断操作；下次轮询/聚焦再试 */
    } finally {
      U.syncing = false;
    }
  }

  function initCrossTabSync() {
    try {
      if (typeof window.BroadcastChannel === 'function') {
        bc = new window.BroadcastChannel('mosaic-tray-sync-v1');
        bc.onmessage = function (ev) {
          var d = ev && ev.data;
          if (d && d.type === 'state-changed') syncState();
        };
      }
    } catch (e) { bc = null; }
    syncTimer = setInterval(function () {
      if (document.hidden) return;
      syncState();
    }, 4000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) syncState();
    });
    window.addEventListener('focus', function () { syncState(); });
    window.addEventListener('pageshow', function () { syncState(); });
  }

  async function api(path, opts) {
    opts = opts || {};
    var res = await fetch(path, Object.assign({
      headers: { 'Content-Type': 'application/json' }
    }, opts));
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || (data && data.ok === false)) {
      var err = new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
      err.conflicts = data && data.conflicts;
      err.data = data;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------- data load
  async function loadState() {
    var res = await api('/api/state');
    state = res.state;
    renderRevBadge();
  }
  async function loadLogs() {
    try {
      var res = await api('/api/logs');
      logs = res.logs || [];
      renderLogs();
    } catch (e) { /* 日志失败不阻断 */ }
  }
  async function loadHealth() {
    try {
      var h = await api('/api/health');
      var name = String(h.db || '').split('/').pop();
      var el = $('dbStatus');
      el.textContent = 'SQLite 已连接 · ' + name;
      el.className = 'db-status ok';
    } catch (e) {
      var el2 = $('dbStatus');
      el2.textContent = '数据库未连接';
      el2.className = 'db-status err';
    }
  }

  // ---------------------------------------------------------------- board model
  function currentModel() {
    if (U.mode === 'setup' && U.setup) {
      return {
        tray: U.setup.tray, pieces: U.setup.pieces, seams: [],
        interactive: 'place', movedPids: new Set(), groupMoves: [],
        basePieces: U.setup.pieces, previewCandidate: null
      };
    }
    if (U.preview && U.candidates.length) {
      var c = U.candidates.find(function (x) { return x.id === U.chosenId; }) || U.candidates[0];
      var pieces = state.pieces.map(function (p) { return Object.assign({}, p, { shape: p.shape }); });
      var byId = {};
      pieces.forEach(function (p) { byId[p.id] = p; });
      var movedPids = new Set();
      var groupMoves = [];
      c.moves.forEach(function (mv) {
        if (mv.moved) {
          groupMoves.push(mv);
          mv.piece_ids.forEach(function (pid) {
            movedPids.add(pid);
            if (byId[pid]) Object.assign(byId[pid], MC.composePlacement(byId[pid], mv.k, mv.tx, mv.ty));
          });
        }
      });
      var seams = state.seams.slice();
      seams.push({ id: 'preview', edge_a: c.edges[0], edge_b: c.edges[1], segment: c.seam_segment, _preview: true });
      return {
        tray: state.tray, pieces: pieces, seams: seams,
        interactive: null, movedPids: movedPids, groupMoves: groupMoves,
        basePieces: state.pieces, previewCandidate: c
      };
    }
    return {
      tray: state.tray, pieces: state.pieces, seams: state.seams,
      interactive: 'edges', movedPids: new Set(), groupMoves: [],
      basePieces: state.pieces, previewCandidate: null
    };
  }

  function usedEdgeKeys(seams) {
    var s = {};
    seams.forEach(function (se) {
      ['edge_a', 'edge_b'].forEach(function (f) {
        if (se[f]) s[MC.edgeKey(se[f])] = true;
      });
    });
    return s;
  }

  function centroidPixels(cells) {
    var sx = 0, sy = 0;
    cells.forEach(function (c) { sx += c[0] + 0.5; sy += c[1] + 0.5; });
    return [sx / cells.length * CELL, sy / cells.length * CELL];
  }

  // ---------------------------------------------------------------- SVG render
  function renderBoard() {
    if (!state && !(U.mode === 'setup')) return;
    var model = currentModel();
    var R = model.tray.rows, C = model.tray.cols;
    var W = C * CELL, H = R * CELL;
    var svg = [];
    svg.push('<svg id="traySvg" viewBox="' + (-PAD) + ' ' + (-PAD) + ' ' + (W + PAD * 2) + ' ' + (H + PAD * 2) +
      '" role="img" aria-label="托盘棋盘">');
    svg.push('<defs><marker id="arrowHead" markerWidth="11" markerHeight="11" refX="8" refY="3.2" orient="auto" markerUnits="strokeWidth">' +
      '<path d="M0,0 L9,3.2 L0,6.4 Z" fill="#d97706"/></marker></defs>');

    // 托盘底与网格
    svg.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="12" fill="#f8fafc" stroke="#0f172a" stroke-width="2.5"/>');
    for (var x = 0; x <= C; x++) {
      svg.push('<line x1="' + (x * CELL) + '" y1="0" x2="' + (x * CELL) + '" y2="' + H +
        '" stroke="' + (x === 0 || x === C ? '#0f172a' : '#d7e0ec') + '" stroke-width="' + (x === 0 || x === C ? 2.5 : 1) + '"/>');
    }
    for (var y = 0; y <= R; y++) {
      svg.push('<line x1="0" y1="' + (y * CELL) + '" x2="' + W + '" y2="' + (y * CELL) +
        '" stroke="' + (y === 0 || y === R ? '#0f172a' : '#d7e0ec') + '" stroke-width="' + (y === 0 || y === R ? 2.5 : 1) + '"/>');
    }
    for (var cx = 0; cx < C; cx++) {
      svg.push('<text x="' + (cx * CELL + CELL / 2) + '" y="-10" text-anchor="middle" font-size="11" fill="#94a3b8">' + (cx + 1) + '</text>');
    }
    for (var cy = 0; cy < R; cy++) {
      svg.push('<text x="-10" y="' + (cy * CELL + CELL / 2 + 4) + '" text-anchor="end" font-size="11" fill="#94a3b8">' + (cy + 1) + '</text>');
    }

    // 预览：旧位置幽灵轮廓
    if (model.groupMoves.length) {
      var baseById = {};
      model.basePieces.forEach(function (p) { baseById[p.id] = p; });
      model.groupMoves.forEach(function (mv) {
        mv.piece_ids.forEach(function (pid) {
          var op = baseById[pid];
          if (!op) return;
          MC.pieceCells(op).forEach(function (c) {
            svg.push('<rect x="' + (c[0] * CELL + 2) + '" y="' + (c[1] * CELL + 2) + '" width="' + (CELL - 4) +
              '" height="' + (CELL - 4) + '" rx="5" fill="rgba(217,119,6,.08)" stroke="#d97706" stroke-width="1.6" stroke-dasharray="5 4"/>');
          });
        });
      });
    }

    // 残片格子
    model.pieces.forEach(function (p) {
      var cells = MC.pieceCells(p);
      var moved = model.movedPids.has(p.id);
      cells.forEach(function (c) {
        svg.push('<rect class="' + (moved ? 'moved-cell' : '') + '" x="' + (c[0] * CELL + 1.5) +
          '" y="' + (c[1] * CELL + 1.5) + '" width="' + (CELL - 3) + '" height="' + (CELL - 3) +
          '" rx="6" fill="' + esc(p.color) + '" fill-opacity="0.92" stroke="rgba(15,23,42,.55)" stroke-width="1.5">' +
          '<title>' + esc(p.name) + (p.fixed ? '（固定片）' : '') + '</title></rect>');
      });
      var b = MC.bbox(cells);
      var bx = b.minX * CELL + 5, by = b.minY * CELL + 5;
      if (p.fixed) {
        svg.push('<g><rect x="' + bx + '" y="' + by + '" width="26" height="18" rx="5" fill="#b45309" stroke="#fff" stroke-width="1.2"/>' +
          '<text class="badge-text" x="' + (bx + 13) + '" y="' + (by + 9.5) + '">固</text></g>');
      } else if (moved) {
        svg.push('<g><rect x="' + bx + '" y="' + by + '" width="26" height="18" rx="5" fill="#d97706" stroke="#fff" stroke-width="1.2"/>' +
          '<text class="badge-text" x="' + (bx + 13) + '" y="' + (by + 9.5) + '">挪</text></g>');
      }
    });

    // 移动箭头
    if (model.groupMoves.length) {
      var curById = {};
      model.pieces.forEach(function (p) { curById[p.id] = p; });
      var baseById2 = {};
      model.basePieces.forEach(function (p) { baseById2[p.id] = p; });
      model.groupMoves.forEach(function (mv) {
        var oldCells = [], newCells = [];
        mv.piece_ids.forEach(function (pid) {
          if (baseById2[pid]) oldCells = oldCells.concat(MC.pieceCells(baseById2[pid]));
          if (curById[pid]) newCells = newCells.concat(MC.pieceCells(curById[pid]));
        });
        if (!oldCells.length || !newCells.length) return;
        var a = centroidPixels(oldCells), b2 = centroidPixels(newCells);
        if (Math.abs(a[0] - b2[0]) < 2 && Math.abs(a[1] - b2[1]) < 2 && mv.k === 0) return;
        svg.push('<line class="arrow-line" x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b2[0] + '" y2="' + b2[1] +
          '" stroke="#d97706" stroke-width="3.5" stroke-dasharray="7 5" opacity="0.95"/>');
        svg.push('<circle cx="' + a[0] + '" cy="' + a[1] + '" r="4.5" fill="#d97706"/>');
        var label = mv.k ? ('↻ ' + mv.k * 90 + '°') : '平移';
        var mx = (a[0] + b2[0]) / 2, my = (a[1] + b2[1]) / 2 - 8;
        svg.push('<text x="' + mx + '" y="' + my + '" text-anchor="middle" font-size="14" font-weight="800" fill="#92400e" ' +
          'style="paint-order:stroke;stroke:#ffffff;stroke-width:4px;stroke-linejoin:round">' + label + '</text>');
      });
    }

    // 接缝（已有 + 预览）
    var used = usedEdgeKeys(model.seams);
    model.seams.forEach(function (seam) {
      var seg, color, cls, width;
      if (seam._preview) {
        seg = seam.segment; color = '#16a34a'; cls = 'seam-line seam-preview'; width = 6;
      } else {
        var p = model.pieces.find(function (x) { return x.id === seam.edge_a.piece_id; });
        if (!p) return;
        seg = MC.edgeGeometry(p, seam.edge_a).segment;
        color = '#7c3aed'; cls = 'seam-line'; width = 5.5;
      }
      var p1 = seg[0], p2 = seg[1];
      var x1 = p1[0] * CELL, y1 = p1[1] * CELL, x2 = p2[0] * CELL, y2 = p2[1] * CELL;
      svg.push('<g><title>接缝 #' + (seam.id === 'preview' ? '预览' : seam.id) + '：' +
        esc(refLabel(seam.edge_a, model.pieces)) + ' ↔ ' + esc(refLabel(seam.edge_b, model.pieces)) + '</title>' +
        '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="#ffffff" stroke-width="' + (width + 4) + '" stroke-linecap="round"/>' +
        '<line class="' + cls + '" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + color + '" stroke-width="' + width + '"/>' +
        '<circle cx="' + x1 + '" cy="' + y1 + '" r="4" fill="' + color + '"/><circle cx="' + x2 + '" cy="' + y2 + '" r="4" fill="' + color + '"/></g>');
    });

    // 可接格边（仅试接现状模式可点）
    if (model.interactive === 'edges') {
      var selKeys = {};
      U.selection.forEach(function (r) { selKeys[MC.edgeKey(r)] = true; });
      model.pieces.forEach(function (p) {
        MC.boundaryEdges(p).forEach(function (ref) {
          var key = MC.edgeKey(ref);
          if (used[key]) return;
          var geom = MC.edgeGeometry(p, ref);
          var q1 = geom.segment[0], q2 = geom.segment[1];
          var ex1 = q1[0] * CELL, ey1 = q1[1] * CELL, ex2 = q2[0] * CELL, ey2 = q2[1] * CELL;
          var encoded = encodeURIComponent(JSON.stringify(ref));
          svg.push('<g class="edge-group' + (selKeys[key] ? ' selected' : '') + '" data-edge="' + encoded + '">' +
            '<line class="edge-hit" x1="' + ex1 + '" y1="' + ey1 + '" x2="' + ex2 + '" y2="' + ey2 +
            '" stroke="rgba(0,0,0,0)" stroke-width="20" stroke-linecap="round" pointer-events="stroke"/>' +
            '<line class="edge-visible" x1="' + ex1 + '" y1="' + ey1 + '" x2="' + ex2 + '" y2="' + ey2 +
            '" stroke="#0e7490" stroke-width="3" stroke-linecap="round"/>' +
            '<title>' + esc(p.name) + ' · ' + sideCn(ref.side) + '边 · 本地格(' + (ref.cell[0] + 1) + ',' + (ref.cell[1] + 1) + ')</title></g>');
        });
      });
    }

    // 录入放置点覆盖层
    if (model.interactive === 'place' && U.setup && U.setup.placeMode && U.setup.editingId) {
      for (var px = 0; px < C; px++) {
        for (var py = 0; py < R; py++) {
          svg.push('<rect x="' + (px * CELL) + '" y="' + (py * CELL) + '" width="' + CELL + '" height="' + CELL +
            '" fill="#000" fill-opacity="0" pointer-events="all" style="cursor:crosshair" data-place="' + px + ',' + py + '"/>');
        }
      }
    }

    if (!model.pieces.length) {
      svg.push('<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" font-size="16" fill="#94a3b8">托盘为空，请先录入残片</text>');
    }
    svg.push('</svg>');
    $('boardWrap').innerHTML = svg.join('');
    renderModeTag();
    updateConfirmButton();
  }

  function renderModeTag() {
    var tag = $('boardModeTag');
    var back = $('btnBackCurrent');
    if (U.mode === 'setup') {
      tag.textContent = '录入编辑（草稿未保存）'; tag.className = 'tag setup'; back.hidden = true;
    } else if (U.preview && U.candidates.length) {
      tag.textContent = '预览摆法（橙色=要挪的片）'; tag.className = 'tag preview'; back.hidden = false;
    } else {
      tag.textContent = '现状（SQLite 已保存）'; tag.className = 'tag trial'; back.hidden = true;
    }
    $('setupModeTag').hidden = U.mode !== 'setup';
  }

  // ---------------------------------------------------------------- selection bar
  function renderSelection() {
    var bar = $('selectionBar');
    var html = '<span class="hint" style="margin:0">已选边：</span>';
    for (var i = 0; i < 2; i++) {
      var ref = U.selection[i];
      if (ref) {
        html += '<span class="edge-chip">' + (i + 1) + ' ' + esc(refLabel(ref)) +
          '<button class="x" type="button" data-act="remove-sel" data-i="' + i + '" title="取消这条边">×</button></span>';
      } else {
        html += '<span class="edge-chip empty">边 ' + (i + 1) + '：点击托盘上的青色格边</span>';
      }
    }
    bar.innerHTML = html;
  }

  // ---------------------------------------------------------------- candidates
  function currentCandidate() {
    return U.candidates.find(function (c) { return c.id === U.chosenId; }) || U.candidates[0] || null;
  }

  function moveDesc(mv) {
    var names = mv.piece_ids.map(function (pid) {
      var p = state.pieces.find(function (x) { return x.id === pid; });
      return p ? p.name : pid;
    }).join('、');
    if (!mv.moved) return '<b>' + esc(names) + '</b> 保持原位原朝向' + (mv.fixed ? '（含固定片，锁定）' : '');
    var parts = [];
    if (mv.k) parts.push('整组顺时针转 ' + mv.k * 90 + '°');
    if (mv.tx || mv.ty) parts.push('平移对位 (' + (mv.tx >= 0 ? '+' : '') + mv.tx + ', ' + (mv.ty >= 0 ? '+' : '') + mv.ty + ')');
    return '<b>' + esc(names) + '</b> ' + (parts.join('；') || '保持不动');
  }

  function renderCandidates() {
    var box = $('candidateList');
    $('candCount').textContent = U.candidates.length ? ('共 ' + U.candidates.length + ' 个展示方案') : '';
    if (!U.candidates.length) {
      box.innerHTML = '<div class="empty-note">尚未求解。点选两条格边，或使用上方“演示路线”自动选边求解。</div>';
      return;
    }
    var html = '<div class="cand-list">';
    U.candidates.forEach(function (c) {
      var active = c.id === U.chosenId ? ' active' : '';
      var chips = c.tags.map(function (t) {
        var cls = 'chip';
        if (t.indexOf('推荐') >= 0) cls += ' rec';
        if (t.indexOf('居中') >= 0) cls += ' center';
        if (t.indexOf('仅移动一组') >= 0) cls += ' move1';
        return '<span class="' + cls + '">' + esc(t) + '</span>';
      }).join('');
      var m = c.metrics;
      html += '<button type="button" class="cand-card' + active + '" data-cand="' + c.id + '">' +
        '<div class="cand-top"><span class="cand-no">方案 ' + (c.id + 1) + '</span>' + chips + '</div>' +
        '<div class="cand-desc">' + c.moves.map(moveDesc).join('<br>') + '</div>' +
        '<div class="cand-metrics">挪动 ' + m.moved_pieces + ' 片 / ' + m.moved_groups + ' 组 · ' +
        '格位移合计 ' + m.cell_displacement + ' · 四周最小空边 ' + m.tray_margin + ' 格 · ' +
        '接缝距盘心 ' + m.seam_center_distance + '</div></button>';
    });
    html += '</div>';
    box.innerHTML = html;
  }

  function updateConfirmButton() {
    var btn = $('btnConfirm');
    var c = currentCandidate();
    btn.disabled = !(U.preview && c && !U.solving && !U.confirming);
    btn.textContent = U.confirming ? '正在核对并写入…' :
      (c && U.preview ? '✓ 确认方案 ' + (c.id + 1) + ' · 核对预览并写入 SQLite' : '✓ 确认此摆法 · 核对后写入 SQLite');
  }

  // ---------------------------------------------------------------- groups/seams/logs
  function renderGroupsSeams() {
    if (!state) return;
    var gbox = $('groupList');
    if (!state.groups.length) gbox.innerHTML = '<div class="empty-note">暂无残片</div>';
    else {
      gbox.innerHTML = state.groups.map(function (g) {
        var dots = g.piece_ids.map(function (pid) {
          var p = state.pieces.find(function (x) { return x.id === pid; });
          if (!p) return '';
          return '<span class="legend-item"><span class="piece-dot" style="display:inline-block;width:11px;height:11px;border-radius:3px;background:' + p.color + '"></span>' + esc(p.name) + '</span>';
        }).join('');
        return '<div class="group-row"><div class="gname">组 ' + esc(g.id) +
          (g.fixed ? '<span class="badge-fixed">含固定片·锁定</span>' : '') + '</div>' +
          '<div class="row" style="margin-top:4px;gap:10px">' + dots + '</div></div>';
      }).join('');
    }
    var sbox = $('seamList');
    if (!state.seams.length) sbox.innerHTML = '<div class="empty-note">还没有接缝：选两条边求解并确认后写入。</div>';
    else {
      sbox.innerHTML = state.seams.slice().reverse().map(function (s) {
        return '<div class="seam-row"><span class="dot"></span><span class="mono">#' + s.id + '</span>' +
          '<span>' + esc(refLabel(s.edge_a)) + ' ↔ ' + esc(refLabel(s.edge_b)) + '</span></div>';
      }).join('');
    }
  }

  function renderLogs() {
    var box = $('logList');
    if (!logs.length) { box.innerHTML = '<div class="empty-note">暂无操作记录</div>'; return; }
    box.innerHTML = logs.slice(0, 12).map(function (l) {
      var time = String(l.created_at || '').replace('T', ' ').slice(5, 19);
      return '<div class="log-row ' + (l.ok ? 'ok' : 'err') + '"><span class="log-time mono">' + esc(time) + '</span>' +
        (l.ok ? '✓ ' : '✗ ') + esc(l.message || '') + '</div>';
    }).join('');
  }

  // ---------------------------------------------------------------- setup panel
  function editingPiece() {
    if (!U.setup || !U.setup.editingId) return null;
    return U.setup.pieces.find(function (p) { return p.id === U.setup.editingId; }) || null;
  }

  function renderSetup() {
    var panel = $('setupPanel');
    $('setupModeTag').hidden = U.mode !== 'setup';
    if (U.mode !== 'setup' || !U.setup) {
      var fixedN = state ? state.pieces.filter(function (p) { return p.fixed; }).length : 0;
      var seamN = state ? state.seams.length : 0;
      panel.innerHTML =
        '<div class="alert warn" style="margin:0 0 10px">当前展示的是 SQLite 中已保存的试接现状：' +
        (state ? state.tray.rows + '×' + state.tray.cols + ' 托盘、' + state.pieces.length + ' 块残片、' +
          seamN + ' 条接缝、' + fixedN + ' 块固定片。' : '加载中…') + '</div>' +
        '<div class="row"><button class="btn btn-primary" type="button" data-act="enter-setup">✎ 录入 / 修改托盘与残片</button>' +
        '<button class="btn btn-ghost" type="button" data-act="reset-from-setup">↺ 恢复演示数据</button></div>' +
        '<p class="hint">录入面板可设置托盘行列（≤12）、添加至多 12 块残片、在 12×12 编辑区绘制占格、' +
        '旋转/平移摆位并勾选固定片。保存时服务端会校验出界与重叠，并整体替换录入、清空旧接缝。</p>';
      return;
    }

    var d = U.setup;
    var p = editingPiece();
    var html = '';
    html += '<div class="setup-grid">';
    html += '<div class="tray-size-row">' +
      '<label class="field">行数（1–12）<input id="trayRows" type="number" min="1" max="12" value="' + d.tray.rows + '"></label>' +
      '<label class="field">列数（1–12）<input id="trayCols" type="number" min="1" max="12" value="' + d.tray.cols + '"></label>' +
      '<span class="hint" style="align-self:flex-end;margin:0">共 ' + (d.tray.rows * d.tray.cols) + ' 格</span></div>';

    html += '<div><div class="row between" style="margin-bottom:6px"><h3 style="margin:0">残片（' + d.pieces.length + '/12）</h3>' +
      '<button class="btn btn-sm btn-ghost" type="button" data-act="add-piece"' + (d.pieces.length >= 12 ? ' disabled' : '') + '>＋ 添加残片</button></div>' +
      '<div class="piece-list">';
    d.pieces.map(function (pc) {
      var active = pc.id === d.editingId ? ' active' : '';
      html += '<div class="piece-item' + active + '">' +
        '<span class="piece-dot" style="background:' + esc(pc.color) + '"></span>' +
        '<input class="name-input" type="text" maxlength="40" value="' + esc(pc.name) + '" data-id="' + esc(pc.id) + '" aria-label="残片名称">' +
        '<label class="fixed-check" title="固定片：试接时位置与朝向锁定"><input type="checkbox" data-act="toggle-fixed" data-id="' +
          esc(pc.id) + '"' + (pc.fixed ? ' checked' : '') + '>固定</label>' +
        '<button class="btn btn-sm btn-ghost" type="button" data-act="select-piece" data-id="' + esc(pc.id) + '">编辑</button>' +
        '<button class="icon-btn" type="button" data-act="delete-piece" data-id="' + esc(pc.id) +
          '" title="删除" ' + (d.pieces.length <= 1 ? 'disabled' : '') + '>🗑</button></div>';
    }).join('');
    html += '</div></div>';

    if (p) {
      var onSet = {};
      p.shape.forEach(function (c) { onSet[c[0] + ',' + c[1]] = true; });
      html += '<div><h3>占格绘制（点击/拖涂 12×12 区）· 正在编辑：' + esc(p.name) + '</h3>' +
        '<div class="shape-editor-wrap"><div class="shape-grid" id="shapeGrid" style="--edit-color:' + esc(p.color) + '">';
      for (var sy = 0; sy < 12; sy++) {
        for (var sx = 0; sx < 12; sx++) {
          var on = onSet[sx + ',' + sy] ? ' on' : '';
          html += '<button type="button" class="shape-cell' + on + '" data-x="' + sx + '" data-y="' + sy +
            '" aria-label="编辑格 ' + (sx + 1) + ',' + (sy + 1) + '"></button>';
        }
      }
      html += '</div><div class="shape-meta">' +
        '<p>已占 <b id="shapeCount">' + p.shape.length + '</b> 格（形状坐标可从任意格起绘）</p>' +
        '<p id="placeInfo">摆位：顺时针旋转 ' + (p.rot * 90) + '°；锚点平移 (' + p.px + ', ' + p.py + ')</p>' +
        '<div class="nudge-pad">' +
          '<button type="button" data-act="nudge" data-dx="0" data-dy="-1" style="grid-column:2;grid-row:1" title="上移">↑</button>' +
          '<button type="button" data-act="nudge" data-dx="-1" data-dy="0" style="grid-column:1;grid-row:2" title="左移">←</button>' +
          '<button type="button" data-act="nudge" data-dx="0" data-dy="1" style="grid-column:2;grid-row:2" title="下移">↓</button>' +
          '<button type="button" data-act="nudge" data-dx="1" data-dy="0" style="grid-column:3;grid-row:2" title="右移">→</button>' +
        '</div>' +
        '<div class="row" style="margin-top:8px"><button class="btn btn-sm btn-ghost" type="button" data-act="rot-piece">↻ 顺时针转 90°</button></div>' +
        '<div style="margin-top:8px"><button class="btn btn-sm ' + (d.placeMode ? 'btn-warn active' : 'btn-ghost') +
          '" type="button" data-act="place-mode">' + (d.placeMode ? '● 点托盘格放置中（再点按钮退出）' : '◎ 在托盘上点格放置') + '</button></div>' +
        '<p class="hint">点格放置时，以旋转后形状包围盒的左上角对齐所点格；也可用方向键微调。</p>' +
        '</div></div></div>';
    } else {
      html += '<div class="empty-note">点击某块残片的「编辑」按钮，绘制占格并设置摆位。</div>';
    }

    html += '<div class="setup-actions">' +
      '<button class="btn btn-primary" type="button" data-act="save-setup">💾 保存录入到 SQLite 并返回试接</button>' +
      '<button class="btn btn-ghost" type="button" data-act="cancel-setup">取消（恢复已保存状态）</button></div>' +
      '<p class="hint">保存由服务端复核：托盘 ≤12×12、残片 ≤12、不出界、不重叠；通过后整体写入 SQLite。</p>';
    html += '</div>';
    panel.innerHTML = html;
  }

  function updatePlaceInfo() {
    var p = editingPiece();
    var el = $('placeInfo');
    if (p && el) el.textContent = '摆位：顺时针旋转 ' + (p.rot * 90) + '°；锚点平移 (' + p.px + ', ' + p.py + ')';
    var cnt = $('shapeCount');
    if (p && cnt) cnt.textContent = p.shape.length;
  }

  function enterSetup() {
    U.setup = {
      tray: { rows: state.tray.rows, cols: state.tray.cols },
      pieces: state.pieces.map(function (p) {
        return { id: p.id, name: p.name, color: p.color, shape: p.shape.map(function (c) { return c.slice(); }),
          rot: p.rot, px: p.px, py: p.py, fixed: p.fixed };
      }),
      editingId: state.pieces[0] ? state.pieces[0].id : null,
      placeMode: false
    };
    U.mode = 'setup';
    clearAlert();
    renderSetup(); renderBoard();
  }
  function cancelSetup() {
    U.mode = 'trial'; U.setup = null;
    renderSetup(); renderBoard();
  }
  async function saveSetup() {
    var d = U.setup;
    if (!d) return;
    var payload = {
      tray: { rows: parseInt(d.tray.rows, 10), cols: parseInt(d.tray.cols, 10) },
      pieces: d.pieces.map(function (p, i) {
        return { id: p.id, name: p.name, color: p.color, shape: p.shape, rot: p.rot,
          px: p.px, py: p.py, fixed: !!p.fixed, sort_order: i };
      })
    };
    var btn = document.querySelector('[data-act="save-setup"]');
    if (btn) btn.disabled = true;
    try {
      var res = await api('/api/setup', { method: 'PUT', body: JSON.stringify(payload) });
      state = res.state;
      U.mode = 'trial'; U.setup = null;
      U.selection = []; U.candidates = []; U.chosenId = null; U.preview = false; U.previewRev = null;
      renderRevBadge();
      announceChange(res.state);
      showAlert('success', res.message || '录入已保存');
      toast('录入已写入 SQLite');
      renderAll(); loadLogs();
    } catch (err) {
      showAlert('error', '录入校验未通过：' + err.message);
      toast('保存被拒绝，请按提示修改', true);
      if (btn) btn.disabled = false;
    }
  }

  function addPiece() {
    var d = U.setup;
    if (!d || d.pieces.length >= 12) return;
    var id = 'u' + Date.now().toString(36);
    var n = d.pieces.length;
    d.pieces.push({
      id: id, name: '新残片 ' + (n + 1), color: PALETTE[n % PALETTE.length],
      shape: [[0, 0], [1, 0], [0, 1]], rot: 0, px: 0, py: 0, fixed: false
    });
    d.editingId = id; d.placeMode = false;
    renderSetup(); renderBoard();
  }
  function deletePiece(id) {
    var d = U.setup;
    if (!d || d.pieces.length <= 1) return;
    d.pieces = d.pieces.filter(function (p) { return p.id !== id; });
    if (d.editingId === id) d.editingId = d.pieces[0] ? d.pieces[0].id : null;
    renderSetup(); renderBoard();
  }
  function nudgePiece(dx, dy) {
    var p = editingPiece(); if (!p) return;
    p.px += dx; p.py += dy;
    updatePlaceInfo(); renderBoard();
  }
  function rotatePiece() {
    var p = editingPiece(); if (!p) return;
    p.rot = (p.rot + 1) % 4;
    updatePlaceInfo(); renderBoard();
  }
  function onPlaceClick(str) {
    var p = editingPiece(); var d = U.setup;
    if (!p || !d || !d.placeMode) return;
    var parts = str.split(','); var x = parseInt(parts[0], 10), y = parseInt(parts[1], 10);
    var rotated = p.shape.map(function (c) { return MC.rotPoint(c, p.rot); });
    var b = MC.bbox(rotated);
    p.px = x - b.minX; p.py = y - b.minY;
    updatePlaceInfo(); renderBoard();
  }
  function setShapeCell(p, x, y, on) {
    var idx = p.shape.findIndex(function (c) { return c[0] === x && c[1] === y; });
    if (on && idx < 0) p.shape.push([x, y]);
    if (!on && idx >= 0) p.shape.splice(idx, 1);
  }

  // ---------------------------------------------------------------- solve/confirm
  function onEdgeClick(ref) {
    if (U.solving || U.confirming) return;
    if (U.mode === 'setup') return;
    var key = MC.edgeKey(ref);
    var idx = U.selection.findIndex(function (r) { return MC.edgeKey(r) === key; });
    if (idx >= 0) {
      U.selection.splice(idx, 1);
    } else if (U.selection.length < 2) {
      U.selection.push(ref);
    } else {
      U.selection = [ref];
    }
    U.candidates = []; U.chosenId = null; U.preview = false;
    clearAlert();
    renderBoard(); renderSelection(); renderCandidates();
    if (U.selection.length === 2) doSolve(U.selection.slice());
  }

  async function doSolve(edges) {
    U.solving = true;
    U.previewRev = null;
    $('solveStatus').textContent = '正在枚举两组刚性摆法并核对冲突…';
    updateConfirmButton();
    try {
      var res = await api('/api/solve', { method: 'POST', body: JSON.stringify({ edges: edges }) });
      U.candidates = res.candidates;
      U.chosenId = res.recommended_id;
      U.preview = true;
      // 记录预览所基于的盘面版本；确认时回传，服务端据此判断预览后盘面是否被他页改动。
      U.previewRev = (res.rev != null ? res.rev : (state ? state.rev : null));
      clearAlert();
      renderBoard(); renderCandidates(); renderSelection();
      $('solveStatus').textContent = '共 ' + res.total_valid + ' 种合法摆法，已默认选中推荐方案';
      toast('找到 ' + res.total_valid + ' 种合法摆法');
    } catch (err) {
      U.candidates = []; U.chosenId = null; U.preview = false; U.previewRev = null;
      showAlert('error', '求解失败：' + err.message, err.conflicts);
      renderBoard(); renderCandidates();
      $('solveStatus').textContent = '';
    } finally {
      U.solving = false;
      updateConfirmButton();
    }
  }

  async function runRoute(which) {
    if (U.mode === 'setup') { cancelSetup(); }
    var refs = (which === 'fixed' ? ROUTE_FIXED : ROUTE_CENTER).map(function (r) { return {
      piece_id: r.piece_id, cell: r.cell.slice(), side: r.side
    }; });
    U.selection = refs;
    U.candidates = []; U.chosenId = null; U.preview = false;
    clearAlert();
    renderBoard(); renderSelection(); renderCandidates();
    await doSolve(refs);
  }

  async function onConfirm() {
    var c = currentCandidate();
    if (!c || !U.preview) return;
    var sentBaseRev = U.previewRev;
    U.confirming = true;
    $('solveStatus').textContent = '正在按写入前最新盘面重新核对预览…';
    updateConfirmButton();
    try {
      var res = await api('/api/confirm', {
        method: 'POST',
        body: JSON.stringify({ edges: c.edges, moves: c.moves, base_rev: U.previewRev })
      });
      state = res.state;
      U.selection = []; U.candidates = []; U.chosenId = null; U.preview = false; U.previewRev = null;
      renderRevBadge();
      announceChange(res.state);
      var msg = res.message + (res.seam ? '（新接缝 #' + res.seam.id + '）' : '');
      if (res.board_changed) {
        msg += ' 预览基于盘面 r' + res.base_rev + '，确认前盘面已被其他标签页更新到 r' + res.rev +
          '（他页先接了别处）；该摆法与最新盘面仍兼容，已照原样写入。';
      }
      showAlert('success', msg);
      toast('已照摆写入 SQLite：新摆位 + 新接缝');
      renderAll();
      await loadLogs();
    } catch (err) {
      // 服务端在写锁事务内按“写入前盘面”复核失败：回传的 state 即当前盘面，
      // 已入库的摆位/接缝原样保留。
      if (err.data && err.data.state) state = err.data.state;
      var serverRev = err.data ? err.data.rev : null;
      var staleNote = (sentBaseRev != null && serverRev != null && serverRev !== sentBaseRev)
        ? '（本预览基于旧盘面 r' + sentBaseRev + '，当前盘面已是 r' + serverRev + '）' : '';
      U.candidates = []; U.chosenId = null; U.preview = false; U.previewRev = null;
      // 保留 U.selection：冲突说明与当前盘面之外，允许用户直接按新盘面重算所选边。
      renderRevBadge();
      showAlert('error', '确认未通过，数据库保留现状：' + err.message + staleNote,
        err.conflicts, U.selection.length === 2 ? ACTION_RECOMPUTE + ACTION_CLEAR_SEL : ACTION_CLEAR_SEL);
      toast('冲突，未写入，已显示当前盘面', true);
      renderAll();
      await loadLogs();
    } finally {
      U.confirming = false;
      $('solveStatus').textContent = '';
      updateConfirmButton();
    }
  }

  async function resetDemo() {
    if (!window.confirm('重置将清空当前试接确认与录入修改，恢复内置演示数据。确定继续？')) return;
    try {
      var res = await api('/api/reset', { method: 'POST' });
      state = res.state;
      U.mode = 'trial'; U.setup = null;
      U.selection = []; U.candidates = []; U.chosenId = null; U.preview = false; U.previewRev = null;
      renderRevBadge();
      announceChange(res.state);
      clearAlert();
      renderAll();
      await loadLogs();
      showAlert('success', res.message || '已重置');
      toast('已恢复演示数据');
    } catch (e) { toast('重置失败：' + e.message, true); }
  }

  function renderAll() {
    renderSetup();
    renderBoard();
    renderSelection();
    renderCandidates();
    renderGroupsSeams();
  }

  // ---------------------------------------------------------------- events
  function bindEvents() {
    $('btnReset').addEventListener('click', resetDemo);
    $('btnClearSel').addEventListener('click', function () {
      U.selection = []; U.candidates = []; U.chosenId = null; U.preview = false;
      clearAlert(); renderBoard(); renderSelection(); renderCandidates();
      $('solveStatus').textContent = '';
    });
    $('btnBackCurrent').addEventListener('click', function () {
      U.preview = false; renderBoard();
    });
    $('btnConfirm').addEventListener('click', onConfirm);
    $('routeFixed').addEventListener('click', function () { runRoute('fixed'); });
    $('routeCenter').addEventListener('click', function () { runRoute('center'); });
    $('btnRefreshLogs').addEventListener('click', loadLogs);

    // 冲突 / 盘面变更提示条上的动作按钮（重算保留边、清除选边）
    $('alertBox').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      if (act === 'recompute-selection') {
        if (U.selection.length === 2 && !U.solving) doSolve(U.selection.slice());
      } else if (act === 'clear-selection-alert') {
        U.selection = []; U.candidates = []; U.chosenId = null;
        U.preview = false; U.previewRev = null;
        clearAlert(); renderBoard(); renderSelection(); renderCandidates();
        $('solveStatus').textContent = '';
      }
    });

    // 棋盘事件委托：格边点击 / 录入放置点击
    $('boardWrap').addEventListener('click', function (e) {
      var edgeEl = e.target.closest ? e.target.closest('[data-edge]') : null;
      if (edgeEl) {
        try { onEdgeClick(JSON.parse(decodeURIComponent(edgeEl.getAttribute('data-edge')))); }
        catch (err) { toast('边数据解析失败', true); }
        return;
      }
      var placeEl = e.target.closest ? e.target.closest('[data-place]') : null;
      if (placeEl) onPlaceClick(placeEl.getAttribute('data-place'));
    });

    // 方案选择
    $('candidateList').addEventListener('click', function (e) {
      var card = e.target.closest('[data-cand]');
      if (!card || U.confirming) return;
      U.chosenId = parseInt(card.getAttribute('data-cand'), 10);
      U.preview = true;
      renderBoard(); renderCandidates();
    });

    // 选边 chips 的删除按钮
    $('selectionBar').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act="remove-sel"]');
      if (!btn) return;
      var i = parseInt(btn.getAttribute('data-i'), 10);
      U.selection.splice(i, 1);
      U.candidates = []; U.chosenId = null; U.preview = false;
      renderBoard(); renderSelection(); renderCandidates();
    });

    // 录入面板：点击类动作委托
    $('setupPanel').addEventListener('click', function (e) {
      var actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      var act = actEl.getAttribute('data-act');
      if (act === 'enter-setup') { enterSetup(); return; }
      if (act === 'reset-from-setup') { resetDemo(); return; }
      if (U.mode !== 'setup') return;
      if (act === 'cancel-setup') { cancelSetup(); return; }
      if (act === 'save-setup') { saveSetup(); return; }
      if (act === 'add-piece') { addPiece(); return; }
      if (act === 'delete-piece') { deletePiece(actEl.getAttribute('data-id')); return; }
      if (act === 'select-piece') {
        U.setup.editingId = actEl.getAttribute('data-id'); U.setup.placeMode = false;
        renderSetup(); renderBoard(); return;
      }
      if (act === 'rot-piece') { rotatePiece(); return; }
      if (act === 'place-mode') {
        U.setup.placeMode = !U.setup.placeMode;
        renderSetup(); renderBoard(); return;
      }
      if (act === 'nudge') {
        nudgePiece(parseInt(actEl.getAttribute('data-dx'), 10), parseInt(actEl.getAttribute('data-dy'), 10));
        return;
      }
    });

    // 录入面板：输入类
    $('setupPanel').addEventListener('input', function (e) {
      if (U.mode !== 'setup' || !U.setup) return;
      if (e.target.id === 'trayRows' || e.target.id === 'trayCols') {
        var v = parseInt(e.target.value, 10);
        if (!isNaN(v)) {
          v = Math.max(1, Math.min(12, v));
          U.setup.tray[e.target.id === 'trayRows' ? 'rows' : 'cols'] = v;
          renderBoard();
        }
        return;
      }
      if (e.target.classList.contains('name-input')) {
        var p = U.setup.pieces.find(function (x) { return x.id === e.target.getAttribute('data-id'); });
        if (p) p.name = e.target.value;
      }
    });
    $('setupPanel').addEventListener('change', function (e) {
      if (U.mode !== 'setup' || !U.setup) return;
      if (e.target.hasAttribute('data-act') && e.target.getAttribute('data-act') === 'toggle-fixed') {
        var p = U.setup.pieces.find(function (x) { return x.id === e.target.getAttribute('data-id'); });
        if (p) { p.fixed = e.target.checked; renderBoard(); }
      }
    });

    // 形状网格拖涂
    $('setupPanel').addEventListener('pointerdown', function (e) {
      var cell = e.target.closest('.shape-cell');
      if (!cell || U.mode !== 'setup') return;
      var p = editingPiece(); if (!p) return;
      e.preventDefault();
      var x = +cell.dataset.x, y = +cell.dataset.y;
      var exists = p.shape.some(function (c) { return c[0] === x && c[1] === y; });
      paintSession = { p: p, on: !exists };
      setShapeCell(p, x, y, paintSession.on);
      cell.classList.toggle('on', paintSession.on);
      updatePlaceInfo(); renderBoard();
    });
    $('setupPanel').addEventListener('pointerover', function (e) {
      if (!paintSession) return;
      var cell = e.target.closest('.shape-cell');
      if (!cell || cell.parentElement.id !== 'shapeGrid') return;
      var p = paintSession.p;
      var x = +cell.dataset.x, y = +cell.dataset.y;
      var before = p.shape.some(function (c) { return c[0] === x && c[1] === y; });
      if (before !== paintSession.on) {
        setShapeCell(p, x, y, paintSession.on);
        cell.classList.toggle('on', paintSession.on);
        updatePlaceInfo(); renderBoard();
      }
    });
    window.addEventListener('pointerup', function () { paintSession = null; });
  }

  // ---------------------------------------------------------------- init
  // 测试 / 双标签页演练钩子（生产代码不依赖；jsdom 双页测试与手工演示可调用）。
  window.MosaicTray = {
    syncState: function () { return syncState(); },
    runRoute: runRoute,
    doSolve: doSolve,
    onConfirm: onConfirm,
    resetDemo: resetDemo,
    saveSetup: saveSetup,
    getUI: function () {
      return {
        mode: U.mode,
        rev: state ? state.rev : null,
        selection: U.selection.map(function (r) { return { piece_id: r.piece_id, cell: r.cell.slice(), side: r.side }; }),
        candidateCount: U.candidates.length,
        chosenId: U.chosenId,
        preview: U.preview,
        previewRev: U.previewRev,
        confirming: U.confirming,
        solving: U.solving
      };
    }
  };

  (async function init() {
    bindEvents();
    renderSetup();
    try {
      await loadState();
    } catch (e) {
      $('boardWrap').innerHTML = '<div class="alert error">无法加载状态：' + esc(e.message) +
        '。请确认 Flask 服务已启动。</div>';
      loadHealth();
      return;
    }
    renderAll();
    loadHealth();
    loadLogs();
    initCrossTabSync();
  })();
})();
