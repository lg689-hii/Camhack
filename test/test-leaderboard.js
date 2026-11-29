// test-leaderboard.js — the leaderboard rules (lib/leaderboard.js)
const assert = require('assert');
const LB = require('../lib/leaderboard.js');
const ok = (name, fn) => { fn(); console.log('ok  ', name); };

ok('a name is cleaned: no markup, spaces squeezed, 24 characters at most', () => {
  const e = LB.clean({ id: 'K7M2-1', name: '  <b>The   Steady</b> Beats and a very long tail ', ms: 61000, level: 'gentle' }, 5);
  assert.strictEqual(e.name, 'bThe Steady/b Beats and ');
  assert.deepStrictEqual([e.ms, e.level, e.mode, e.at], [61000, 'gentle', 'screen', 5]);
});
ok('bad entries are refused', () => {
  assert.strictEqual(typeof LB.clean({ id: 'x', name: '', ms: 60000 }), 'string');
  assert.strictEqual(typeof LB.clean({ id: 'x', name: 'a', ms: 100 }), 'string');
  assert.strictEqual(typeof LB.clean({ id: 'bad id!', name: 'a', ms: 60000 }), 'string');
});
ok('fastest first, ranked within the level; the same round again is a rename', () => {
  let l = [];
  const add = (id, name, ms, level = 'normal') => { const e = LB.clean({ id, name, ms, level }); l = LB.upsert(l, e); return LB.answer(l, e); };
  add('a', 'Slow', 90000);
  assert.strictEqual(add('b', 'Fast', 40000).rank, 1);
  assert.strictEqual(add('c', 'Gentle one', 20000, 'gentle').rank, 1);
  const r = add('a', 'Slow but steady', 30000);
  assert.strictEqual(r.rank, 2);
  assert.deepStrictEqual(r.entries.map((e) => [e.name, e.ms]), [['Fast', 40000], ['Slow but steady', 90000]]);
  assert.strictEqual(LB.forLevel(l, 'gentle').length, 1);
  assert.strictEqual(LB.forLevel(l, '').length, 3);
});
console.log('all passed');
