// Run: node --test test/fastTrackBanking.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldBankFastTrackPV } from '../src/services/business/fastTrackBanking.js';

const member = (l, r) => ({ memberId: 'M', leftDirectActive: l, rightDirectActive: r });
const direct = { sponsorId: 'M' };
const stranger = { sponsorId: 'SOMEONE_ELSE' };

/**
 * Replays a sequence of activations under one member and returns the buffer.
 * Each step: [side, isOwnDirect]. Mirrors the sale flow: the direct count is
 * bumped first (handleUserActivation), then the PV is propagated.
 */
const replay = (steps) => {
    const m = member(0, 0);
    const buf = { left: 0, right: 0 };
    for (const [side, own] of steps) {
        if (own) m[`${side}DirectActive`] += 1;
        if (shouldBankFastTrackPV({ member: m, side, source: own ? direct : stranger, transactionType: 'first-purchase' })) {
            buf[side] += 1;
        }
    }
    return buf;
};

test('qualified member banks everything', () => {
    assert.equal(shouldBankFastTrackPV({ member: member(1, 1), side: 'left', source: stranger, transactionType: 'first-purchase' }), true);
    assert.equal(shouldBankFastTrackPV({ member: member(3, 1), side: 'right', source: stranger, transactionType: 'repurchase' }), true);
});

test('SVS54262707 Sampa: own left direct, own right direct, one more right -> 1:2 is matchable', () => {
    // 22:28 Pradip (own, left) / 22:29 Swapan (own, right) / 22:29 Uttam (under Swapan, right)
    const buf = replay([['left', true], ['right', true], ['right', false]]);
    assert.deepEqual(buf, { left: 1, right: 2 });
});

test('SVS56055978 Deb Ranjan: own right direct + 4 under it, then left side -> only the direct counts on the right', () => {
    const buf = replay([
        ['right', true], ['right', false], ['right', false], ['right', false], ['right', false],
        ['left', true], ['left', false], ['left', false], ['left', false],
    ]);
    assert.deepEqual(buf, { left: 4, right: 1 });
});

test('a backlog built while unqualified is still forfeited (the case the gate exists for)', () => {
    const steps = [['left', true]];
    for (let i = 0; i < 28; i++) steps.push(['left', false]);
    steps.push(['right', true]);
    assert.deepEqual(replay(steps), { left: 1, right: 1 });
});

test('a second own direct on the same side before qualifying is not banked', () => {
    assert.deepEqual(replay([['left', true], ['left', true], ['right', true]]), { left: 1, right: 1 });
});

test('spillover from someone else is not banked before qualifying', () => {
    assert.equal(shouldBankFastTrackPV({ member: member(0, 0), side: 'left', source: stranger, transactionType: 'first-purchase' }), false);
});

test('a repurchase from the first direct does not count as its activation', () => {
    assert.equal(shouldBankFastTrackPV({ member: member(1, 0), side: 'left', source: direct, transactionType: 'repurchase' }), false);
});

test('unknown side is never banked before qualifying', () => {
    assert.equal(shouldBankFastTrackPV({ member: member(1, 0), side: 'none', source: direct, transactionType: 'first-purchase' }), false);
});
