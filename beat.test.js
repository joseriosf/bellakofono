import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTap, tempo, levelsAt } from './beat.js';

test('tempo: toques cada 500 ms son 120 BPM', () => {
  let taps = [];
  for (const t of [0, 500]) taps = addTap(taps, t);
  assert.equal(tempo(taps), null);
  taps = addTap(taps, 1000);
  assert.equal(tempo(taps), 120);
});

test('una pausa larga empieza de nuevo', () => {
  assert.deepEqual(addTap([0, 500], 5000), [5000]);
});

test('los graves pegan en el golpe y caen', () => {
  const flat = () => 0.5;
  assert.ok(levelsAt(4, 12, flat)[0] > levelsAt(4.8, 12, flat)[0] + 0.5);
  assert.ok(levelsAt(-0.5, 12, flat).every((v) => v >= 0 && v <= 1));
});
