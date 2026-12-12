/**
 * Backfill: give back the first-direct PV that the 1 Dec gate wrongly forfeited.
 * ---------------------------------------------------------------------------
 * From 1 Dec 2026 (commit 4bf336d) to the fix in fastTrackBanking.js, PV only
 * reached a member's Fast Track buffer once they were qualified. Qualifying
 * needs one active direct per side and one is always active first, so that
 * first direct's PV was always dropped — e.g. SVS54262707 ended on legs 1:2
 * with a buffer of 0:2 and was never paid her opening match.
 *
 * For every member this finds the direct that was dropped, credits its PV to
 * the buffer side it belongs to, and then runs the real Fast Track matching so
 * whatever the member is now owed is paid exactly as the live system would.
 *
 * A direct counts as dropped only when ALL of these hold:
 *   - it is the member's earliest-activated active direct on that side
 *   - it activated after the gate went live
 *   - the member was already active then (inactive members never bank)
 *   - the member was not yet qualified then (no active direct on the other side)
 *   - its PV really reached the member (a BV transaction exists)
 *   - it is not already marked banked (transactions after the fix say so)
 *
 * Safe to re-run: every credit is recorded in `fasttrackbackfills` with a
 * unique (member, direct) key and is never applied twice. --apply writes a
 * backup of every touched finance record first.
 *
 *   MONGO_URI='<uri>' node scripts/backfill-fasttrack-first-direct.mjs           dry run
 *   MONGO_URI='<uri>' node scripts/backfill-fasttrack-first-direct.mjs --apply   credit + match
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

const APPLY = process.argv.includes('--apply');
const DB_NAME = process.env.DB_NAME || 'sarvasolution_t_main_db';
// Commit time of 4bf336d. Nothing before it was gated.
const GATE_LIVE = new Date('2026-12-01T14:29:46Z');

if (!process.env.MONGO_URI) { console.error('MONGO_URI is not set.'); process.exit(1); }
process.env.JWT_SECRET ||= 'not-used-by-this-script';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ist = d => d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '-';

await mongoose.connect(process.env.MONGO_URI, { dbName: DB_NAME });
const db = mongoose.connection.db;

// ---- Load the tree once ----------------------------------------------------
const users = await db.collection('users').find({}, {
    projection: { memberId: 1, fullName: 1, parentId: 1, position: 1, sponsorId: 1, status: 1,
        activationDate: 1, personalPV: 1, leftDirectActive: 1, rightDirectActive: 1 },
}).toArray();
const byMid = new Map(users.map(u => [u.memberId, u]));

// Which side of `sponsor` the user sits on, found by walking up the tree.
const sideUnder = (u, sponsorMid) => {
    let cur = u;
    for (let i = 0; i < 10000 && cur; i++) {
        if (cur.parentId === sponsorMid) return cur.position;
        cur = byMid.get(cur.parentId);
    }
    return null;
};

const directsBySponsor = new Map();
for (const u of users) {
    if (!u.sponsorId) continue;
    if (!directsBySponsor.has(u.sponsorId)) directsBySponsor.set(u.sponsorId, []);
    directsBySponsor.get(u.sponsorId).push(u);
}

// ---- Find the dropped directs ---------------------------------------------
const candidates = [];
const counterDrift = [];
for (const m of users) {
    const directs = (directsBySponsor.get(m.memberId) || []).filter(d => d.status === 'active');
    if (!directs.length) continue;

    const first = { left: null, right: null }, count = { left: 0, right: 0 };
    for (const d of directs) {
        const side = sideUnder(d, m.memberId);
        if (side !== 'left' && side !== 'right') continue;
        count[side] += 1;
        if (d.activationDate && (!first[side] || d.activationDate < first[side].activationDate)) first[side] = d;
    }

    // Not fixed here, but a wrong counter blocks qualification, so surface it.
    if ((m.leftDirectActive || 0) !== count.left || (m.rightDirectActive || 0) !== count.right) {
        counterDrift.push({ m: m.memberId, stored: `${m.leftDirectActive || 0}/${m.rightDirectActive || 0}`, actual: `${count.left}/${count.right}` });
    }

    if (m.status !== 'active') continue;
    for (const side of ['left', 'right']) {
        const d = first[side];
        if (!d || d.activationDate < GATE_LIVE) continue;
        if (!m.activationDate || m.activationDate > d.activationDate) continue;
        const other = first[side === 'left' ? 'right' : 'left'];
        if (other && other.activationDate <= d.activationDate) continue; // already qualified
        if (!(d.personalPV > 0)) continue;

        const tx = await db.collection('bvtransactions').findOne({ userId: m._id, fromUserId: d._id });
        if (!tx || tx.fastTrackBanked === true) continue;

        candidates.push({ member: m, direct: d, side, pv: d.personalPV });
    }
}

// ---- Report / simulate ----------------------------------------------------
const done = new Set((await db.collection('fasttrackbackfills').find({}).toArray()).map(r => `${r.memberId}:${r.directMemberId}`));
const todo = candidates.filter(c => !done.has(`${c.member.memberId}:${c.direct.memberId}`));

console.log(`Gate went live ${ist(GATE_LIVE)}. Dropped first directs found: ${candidates.length} (already backfilled: ${candidates.length - todo.length})\n`);
for (const c of todo) {
    const f = await db.collection('userfinances').findOne({ user: c.member._id });
    const ft = f?.fastTrack || {};
    let L = (ft.pendingPairLeft || 0) + (ft.carryForwardLeft || 0);
    let R = (ft.pendingPairRight || 0) + (ft.carryForwardRight || 0);
    const before = `L${L}:R${R}`;
    if (c.side === 'left') L += c.pv; else R += c.pv;
    const qualifiedNow = (c.member.leftDirectActive || 0) >= 1 && (c.member.rightDirectActive || 0) >= 1;
    const history = await db.collection('payouts').countDocuments({ userId: c.member._id, payoutType: /fast-track/ });
    const opening = history === 0;
    const matches = !qualifiedNow ? 0 : opening
        ? (((L >= 2 && R >= 1) || (L >= 1 && R >= 2)) ? 1 + Math.max(0, Math.min(L - (L >= 2 && R >= 1 ? 2 : 1), R - (L >= 2 && R >= 1 ? 1 : 2)) | 0) : 0)
        : Math.min(Math.floor(L), Math.floor(R));
    console.log(`${c.member.memberId} ${(c.member.fullName || '').slice(0, 22).padEnd(22)} +${c.pv} ${c.side.padEnd(5)} from ${c.direct.memberId} (activated ${ist(c.direct.activationDate)})  buffer ${before} -> L${L}:R${R}  ${qualifiedNow ? `~${matches} closing(s) due` : 'not qualified yet — waits in buffer'}`);
}
if (counterDrift.length) {
    console.log(`\nDirect-count mismatches (stored L/R vs actual): ${counterDrift.length}`);
    for (const d of counterDrift.slice(0, 50)) console.log(`  ${d.m} stored ${d.stored} actual ${d.actual}`);
}

if (!APPLY) { console.log('\nDry run — nothing written. Re-run with --apply.'); await mongoose.disconnect(); process.exit(0); }

// ---- Apply ----------------------------------------------------------------
const { matchingService } = await import('../src/services/business/matching.service.js');
const backupFile = path.join(__dirname, `fasttrack-backfill-backup-${Date.now()}.json`);
const backup = [];
for (const c of todo) backup.push(await db.collection('userfinances').findOne({ user: c.member._id }));
fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
console.log(`\nBackup of ${backup.length} finance records: ${backupFile}`);

await db.collection('fasttrackbackfills').createIndex({ memberId: 1, directMemberId: 1 }, { unique: true });
for (const c of todo) {
    try {
        await db.collection('fasttrackbackfills').insertOne({
            memberId: c.member.memberId, directMemberId: c.direct.memberId, side: c.side, pv: c.pv,
            reason: 'First-direct PV dropped by the 1 Dec pre-qualification gate', appliedAt: new Date(),
        });
    } catch (e) {
        if (e.code === 11000) { console.log(`skip ${c.member.memberId}: already backfilled`); continue; }
        throw e;
    }
    const field = c.side === 'left' ? 'fastTrack.pendingPairLeft' : 'fastTrack.pendingPairRight';
    await db.collection('userfinances').updateOne({ user: c.member._id }, { $inc: { [field]: c.pv } });
    await db.collection('bvtransactions').updateOne({ userId: c.member._id, fromUserId: c.direct._id }, { $set: { fastTrackBanked: true, backfilledAt: new Date() } });

    const t0 = new Date();
    await matchingService.processFastTrackMatching(c.member._id);
    const paid = await db.collection('payouts').find({ userId: c.member._id, payoutType: /fast-track/, createdAt: { $gte: t0 } }).toArray();
    const net = paid.reduce((s, p) => s + (p.netAmount || 0), 0);
    console.log(`${c.member.memberId}: credited +${c.pv} ${c.side}; ${paid.length} closing(s) [${paid.map(p => p.payoutType.replace('fast-track-', '')).join(', ')}], net ₹${net.toFixed(2)}`);
}
await mongoose.disconnect();
