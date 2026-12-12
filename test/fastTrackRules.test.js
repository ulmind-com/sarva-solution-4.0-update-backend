// Run: npm test
// The client's own reckonings (12-13 Dec 2026). If one of these fails, the
// system no longer pays what the client expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateFastTrack, pickMatch, isWithheldClosing } from '../src/services/business/fastTrackRules.js';

const at = (hhmm) => `2026-12-10T${hhmm}:00+05:30`;

test('Deb Ranjan SVS56055978: 5 right before qualifying, then 4 left -> 4 closings, #3 withheld', () => {
    const ev = [
        { at: at('15:04'), side: 'right', pv: 1 }, { at: at('15:05'), side: 'right', pv: 1 },
        { at: at('15:06'), side: 'right', pv: 1 }, { at: at('15:07'), side: 'right', pv: 1 },
        { at: at('15:08'), side: 'right', pv: 1 },
        { at: at('15:20'), side: 'left', pv: 1 }, { at: at('15:24'), side: 'left', pv: 1 },
        { at: at('15:29'), side: 'left', pv: 1 }, { at: at('23:00'), side: 'left', pv: 1 },
    ];
    const r = simulateFastTrack(ev, at('15:20'));
    assert.equal(r.closings.length, 4);
    assert.equal(r.paid, 3);
    assert.equal(r.withheld, 1);
    assert.equal(r.closings[2].withheld, true);
    assert.deepEqual([r.left, r.right], [0, 0]);
});

test('Bipad Taran SVS87447156: 3 left before qualifying, then 1 right -> one 2:1 closing', () => {
    const ev = [
        { at: at('15:05'), side: 'left', pv: 1 }, { at: at('15:06'), side: 'left', pv: 1 },
        { at: at('15:07'), side: 'left', pv: 1 }, { at: at('15:08'), side: 'right', pv: 1 },
    ];
    const r = simulateFastTrack(ev, at('15:08'));
    assert.equal(r.paid, 1);
    assert.deepEqual([r.left, r.right], [1, 0]);
});

test('Avishek SVS46229590: 6 right before qualifying -> 3 closings, #3 withheld, R6 carried', () => {
    const ev = [
        ...[0, 1, 2, 3, 4, 5].map(i => ({ at: at(`15:0${i}`), side: 'right', pv: 1 })),
        { at: at('15:14'), side: 'left', pv: 1 }, { at: at('15:20'), side: 'right', pv: 1 },
        { at: at('15:24'), side: 'left', pv: 1 }, { at: at('15:25'), side: 'right', pv: 1 },
        { at: at('15:29'), side: 'right', pv: 1 }, { at: at('23:00'), side: 'left', pv: 1 },
        { at: at('23:01'), side: 'right', pv: 1 },
    ];
    const r = simulateFastTrack(ev, at('15:14'));
    assert.equal(r.paid, 2);
    assert.equal(r.withheld, 1);
    assert.deepEqual([r.left, r.right], [0, 6]);
});

test('Sampa SVS54262707: own left direct, own right direct, one more right -> 1:2 paid', () => {
    const ev = [
        { at: '2026-12-02T22:28:00+05:30', side: 'left', pv: 1 },
        { at: '2026-12-02T22:29:00+05:30', side: 'right', pv: 1 },
        { at: '2026-12-02T22:29:30+05:30', side: 'right', pv: 1 },
    ];
    assert.equal(simulateFastTrack(ev, '2026-12-02T22:29:00+05:30').paid, 1);
});

test('nothing matches before qualifying, but the PV is kept for later', () => {
    const r = simulateFastTrack([{ at: at('10:00'), side: 'left', pv: 5 }, { at: at('10:01'), side: 'right', pv: 5 }], null);
    assert.equal(r.closings.length, 0);
    assert.deepEqual([r.left, r.right], [5, 5]);
});

test('daily limit: 9 closings a day, then the weaker leg is flushed', () => {
    const r = simulateFastTrack([{ at: at('10:00'), side: 'left', pv: 20 }, { at: at('10:01'), side: 'right', pv: 15 }], at('09:00'));
    assert.equal(r.closings.length, 9);
    assert.deepEqual([r.left, r.right], [10, 0]);
});

test('opening prefers 2:1, then 1:2; after that 1:1; every 3rd withheld', () => {
    assert.deepEqual(pickMatch(2, 2, true), { matchedLeft: 2, matchedRight: 1 });
    assert.deepEqual(pickMatch(1, 2, true), { matchedLeft: 1, matchedRight: 2 });
    assert.equal(pickMatch(1, 1, true), null);
    assert.deepEqual(pickMatch(1, 1, false), { matchedLeft: 1, matchedRight: 1 });
    assert.deepEqual([3, 6, 9, 12, 15].map(isWithheldClosing), [true, true, true, true, true]);
    assert.deepEqual([1, 2, 4, 5].map(isWithheldClosing), [false, false, false, false]);
});
