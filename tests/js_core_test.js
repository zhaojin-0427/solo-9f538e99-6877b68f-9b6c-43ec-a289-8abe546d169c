/* 前端几何核心的 Node 自测：node tests/js_core_test.js */
const assert = require('assert');
const MC = require('../static/mosaic-core.js');

let pass = 0;
function ok(name, cond) {
  assert.ok(cond, name);
  console.log('  PASS  ' + name);
  pass++;
}

// 旋转约定与 Python 一致（屏幕顺时针）
ok('rotPoint (1,0) k=1 -> (0,1)', JSON.stringify(MC.rotPoint([1, 0], 1)) === '[0,1]');
ok('rotPoint (1,0) k=2 -> (-1,0)', JSON.stringify(MC.rotPoint([1, 0], 2)) === '[-1,0]');
ok('rotPoint (0,-1) k=1 -> (1,0)', JSON.stringify(MC.rotPoint([0, -1], 1)) === '[1,0]');
ok('rotSide N k=1 -> E', MC.rotSide('N', 1) === 1);

// 种子 wing-b：横条 shape [[0,0],[1,0]] 摆位 px3 py7 rot0
const wingB = { id: 'wing-b', shape: [[0, 0], [1, 0]], rot: 0, px: 3, py: 7 };
ok('wing-b cells', JSON.stringify(MC.pieceCells(wingB).sort()) === JSON.stringify([[3, 7], [4, 7]]));
const g = MC.edgeGeometry(wingB, { piece_id: 'wing-b', cell: [1, 0], side: 'E' });
ok('wing-b E segment', JSON.stringify(g.segment) === '[[5,7],[5,8]]');
ok('wing-b E normal', JSON.stringify(g.normal) === '[1,0]');

// 旋转后摆位复合：wing-a 初始 (px1,py6,rot0) 施加组变换 k0 t(0,-2)
const wingA = { id: 'wing-a', shape: [[0, 0], [0, 1], [1, 1]], rot: 0, px: 1, py: 6 };
const np = MC.composePlacement(wingA, 0, 0, -2);
ok('compose k0 t(0,-2)', JSON.stringify(np) === JSON.stringify({ rot: 0, px: 1, py: 4 }));
const movedCells = MC.pieceCells(Object.assign({}, wingA, np));
ok('wing-a moved cells', JSON.stringify(movedCells.sort()) === JSON.stringify([[1, 4], [1, 5], [2, 5]]));

// k=1 复合：平移向量也要随旋转
const np2 = MC.composePlacement({ rot: 0, px: 1, py: 6 }, 1, 0, 0);
// R_cw(1,6) = (-6, 1)
ok('compose k1 rotates translation', JSON.stringify(np2) === JSON.stringify({ rot: 1, px: -6, py: 1 }));

// 边界单位边数量：2x2 方块周长 8 条单位边；L 三格片周长也是 8
const square = { id: 'F', shape: [[0, 0], [1, 0], [0, 1], [1, 1]], rot: 0, px: 5, py: 4 };
ok('2x2 boundary unit edges = 8', MC.boundaryEdges(square).length === 8);
const lshape = { id: 'L', shape: [[0, 0], [0, 1], [1, 1]], rot: 0, px: 0, py: 0 };
ok('L triomino boundary edges = 8', MC.boundaryEdges(lshape).length === 8);

// 两条对合边的 canon segment 相同、法向相反（路线 A 终态）
const fixed = { id: 'fixed-core', shape: [[0, 0], [1, 0], [0, 1], [1, 1]], rot: 0, px: 5, py: 4 };
const egF = MC.edgeGeometry(fixed, { piece_id: 'fixed-core', cell: [0, 1], side: 'W' });
const wingBMoved = Object.assign({}, wingB, MC.composePlacement(wingB, 0, 0, -2));
const egW = MC.edgeGeometry(wingBMoved, { piece_id: 'wing-b', cell: [1, 0], side: 'E' });
ok('route A segments coincide', JSON.stringify(egF.canon_segment) === JSON.stringify(egW.canon_segment));
ok('route A normals opposite', egF.normal[0] + egW.normal[0] === 0 && egF.normal[1] + egW.normal[1] === 0);

console.log('\nJS core tests passed: ' + pass);
