import assert from 'node:assert/strict';
import test from 'node:test';
import { patch } from '../src/game.js';

// Reference: https://github.com/vzhou842/generals.io-Node.js-Bot-example/blob/master/main.js
function officialPatch(old, diff) {
	var out = [];
	var i = 0;
	while (i < diff.length) {
		if (diff[i]) {  // matching
			Array.prototype.push.apply(out, old.slice(out.length, out.length + diff[i]));
		}
		i++;
		if (i < diff.length && diff[i]) {  // mismatching
			Array.prototype.push.apply(out, diff.slice(i + 1, i + 1 + diff[i]));
			i += diff[i];
		}
		i++;
	}
	return out;
}

test('applies official patch segments and drops uncopied tails', () => {
  for (const [previous, diff, expected] of [
    [[0, 0], [1, 1, 3], [0, 3]],
    [[0, 0], [0, 1, 2, 1], [2, 0]],
    [[8, 9], [1], [8]],
    [[8, 9], [], []],
    [[], [0, 1, 5, 0, 1, 6], [5, 6]],
  ]) {
    assert.deepEqual(patch(previous, diff), officialPatch(previous, diff));
    assert.deepEqual(patch(previous, diff), expected);
  }
});

test('rejects patches that read beyond either input', () => {
  assert.throws(() => patch([3], [2]), { message: 'invalid diff' });
  assert.throws(() => patch([], [0, 2, 1]), { message: 'invalid diff' });
});
