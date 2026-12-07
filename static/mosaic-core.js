/* 马赛克托盘几何核心（浏览器 / Node 共用）。
 * 约定与 mosaic_core.py 完全一致：
 * 坐标 (x=列向右, y=行向下)；侧别 N=0,E=1,S=2,W=3；
 * rotPoint 为屏幕顺时针 90° 倍数：R(x,y)=(-y,x)。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MosaicCore = factory();
  }
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var SIDES = ['N', 'E', 'S', 'W'];
  var SIDE_INDEX = { N: 0, E: 1, S: 2, W: 3 };
  var NORMAL = [[0, -1], [1, 0], [0, 1], [-1, 0]];

  function mod4(k) { return ((Math.trunc(k) % 4) + 4) % 4; }

  function rotPoint(p, k) {
    var x = Math.trunc(p[0]), y = Math.trunc(p[1]);
    k = mod4(k);
    for (var i = 0; i < k; i++) { var nx = -y, ny = x; x = nx; y = ny; }
    return [x, y];
  }

  function rotSide(side, k) {
    var s = (typeof side === 'string') ? SIDE_INDEX[side] : Math.trunc(side);
    return (s + mod4(k)) % 4;
  }

  function sideName(sideIndex) { return SIDES[mod4(sideIndex)]; }

  function edgeSegment(cell, side) {
    var x = Math.trunc(cell[0]), y = Math.trunc(cell[1]);
    var s = mod4(side);
    if (s === 0) return [[x, y], [x + 1, y]];          // N
    if (s === 1) return [[x + 1, y], [x + 1, y + 1]];  // E
    if (s === 2) return [[x, y + 1], [x + 1, y + 1]];  // S
    return [[x, y], [x, y + 1]];                       // W
  }

  function canonSegment(seg) {
    return [seg[0].slice(), seg[1].slice()].sort(function (a, b) {
      return a[0] - b[0] || a[1] - b[1];
    });
  }

  function pieceCells(piece) {
    var rot = mod4(piece.rot || 0);
    var px = Math.trunc(piece.px || 0), py = Math.trunc(piece.py || 0);
    var out = [];
    var seen = {};
    (piece.shape || []).forEach(function (raw) {
      var r = rotPoint(raw, rot);
      var c = [r[0] + px, r[1] + py];
      var k = c[0] + ',' + c[1];
      if (!seen[k]) { seen[k] = true; out.push(c); }
    });
    return out;
  }

  function composePlacement(piece, k, tx, ty) {
    k = mod4(k);
    var r = rotPoint([Math.trunc(piece.px || 0), Math.trunc(piece.py || 0)], k);
    return {
      rot: (mod4(piece.rot || 0) + k) % 4,
      px: r[0] + Math.trunc(tx),
      py: r[1] + Math.trunc(ty)
    };
  }

  function normalizeRef(ref) {
    if (!ref || typeof ref !== 'object') throw new Error('边引用格式不正确');
    var pid = ref.piece_id || ref.piece;
    var cell = ref.cell;
    var side = ref.side;
    if (!pid || !cell || side === undefined || side === null) {
      throw new Error('边引用缺少字段');
    }
    if (typeof side === 'number') side = SIDES[mod4(side)];
    if (!Object.prototype.hasOwnProperty.call(SIDE_INDEX, side)) throw new Error('未知边侧：' + side);
    return { piece_id: String(pid), cell: [Math.trunc(cell[0]), Math.trunc(cell[1])], side: side };
  }

  function edgeKey(ref) {
    var r = normalizeRef(ref);
    return r.piece_id + '|' + r.cell[0] + ',' + r.cell[1] + '|' + r.side;
  }

  function edgeGeometry(piece, ref) {
    ref = normalizeRef(ref);
    var rot = mod4(piece.rot || 0);
    var tc = rotPoint(ref.cell, rot);
    var trayCell = [tc[0] + Math.trunc(piece.px || 0), tc[1] + Math.trunc(piece.py || 0)];
    var traySide = rotSide(SIDE_INDEX[ref.side], rot);
    var seg = edgeSegment(trayCell, traySide);
    return {
      ref: ref,
      tray_cell: trayCell,
      tray_side: SIDES[traySide],
      segment: seg.map(function (p) { return p.slice(); }),
      canon_segment: canonSegment(seg),
      normal: NORMAL[traySide].slice()
    };
  }

  function boundaryEdges(piece) {
    var shape = {};
    var cells = (piece.shape || []).map(function (c) { return [Math.trunc(c[0]), Math.trunc(c[1])]; });
    cells.forEach(function (c) { shape[c[0] + ',' + c[1]] = true; });
    var result = [];
    cells.forEach(function (c) {
      for (var s = 0; s < 4; s++) {
        var n = NORMAL[s];
        if (!shape[(c[0] + n[0]) + ',' + (c[1] + n[1])]) {
          result.push({ piece_id: String(piece.id), cell: [c[0], c[1]], side: SIDES[s] });
        }
      }
    });
    return result;
  }

  function bbox(cells) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    cells.forEach(function (c) {
      minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
    });
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  return {
    SIDES: SIDES, NORMAL: NORMAL,
    mod4: mod4, rotPoint: rotPoint, rotSide: rotSide, sideName: sideName,
    edgeSegment: edgeSegment, canonSegment: canonSegment,
    pieceCells: pieceCells, composePlacement: composePlacement,
    normalizeRef: normalizeRef, edgeKey: edgeKey, edgeGeometry: edgeGeometry,
    boundaryEdges: boundaryEdges, bbox: bbox
  };
});
