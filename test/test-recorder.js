// Tests for lib/recorder.js (what the servers record, and when they ack).
const assert = require('assert');
const Recorder = require('../lib/recorder.js');
let now = 1000000;
const r = new Recorder(() => now);
let fails = 0;
function check(name, fn) { try { fn(); console.log('ok  ', name); } catch (e) { fails++; console.log('FAIL', name, '-', e.message); } }

check('lines go to one session per big screen / room, with v and ts', () => {
  r.add('', { type: 'beat', role: 'phone', player: 'A', t: 1 }, { sid: 's1', seq: 1 });
  r.add('K7M2', { type: 'beat', role: 'phone', player: 'A', t: 1 }, { sid: 's2', seq: 1 });
  const b = r.take();
  assert.strictEqual(b.length, 2);
  assert(b.some((x) => x.name.endsWith('_screen')) && b.some((x) => x.name.endsWith('_room-K7M2')));
  const line = JSON.parse(b[0].text);
  assert.strictEqual(line.v, Recorder.SCHEMA); assert.strictEqual(line.ts, now);
  const acks = b.flatMap((x) => r.stored(x));
  assert.deepStrictEqual(acks.map((a) => a.sid + a.upto).sort(), ['s11', 's21']);
});
check('a repeat (same sid + seq) is spotted; durable() says what is stored', () => {
  assert(r.duplicate('s1', 1));
  assert(!r.duplicate('s1', 2));
  r.add('', { type: 'status', role: 'phone', player: 'A' }, { sid: 's1', seq: 2 });
  assert(r.duplicate('s1', 2));
  assert.strictEqual(r.durable('s1'), 1); // seq 2 not stored yet
  const b = r.take(); r.stored(b[0]);
  assert.strictEqual(r.durable('s1'), 2);
});
check('a failed store is kept and tried again, without acking', () => {
  r.add('', { type: 'beat', role: 'phone', player: 'B' }, { sid: 's3', seq: 1 });
  const b = r.take();
  r.failed(b[0]);
  assert.strictEqual(r.pending(), 1);
  const again = r.take();
  assert(again[0].text.includes('"player":"B"'));
});
check('2 minutes without a phone starts a new session; display lines alone do not', () => {
  const first = r.add('', { type: 'score', role: 'display' }, null);
  now += 3 * 60000;
  const stillSame = r.add('', { type: 'score', role: 'display' }, null);
  assert.strictEqual(first, stillSame);
  const next = r.add('', { type: 'beat', role: 'phone', player: 'A' }, null);
  assert.notStrictEqual(next, first);
  const b = r.take();
  assert.strictEqual(b.length, 2); // the old session's last lines are still written
});
if (fails) { console.log(fails + ' failed'); process.exit(1); } else console.log('all passed');
