/**
 * Give back every PV the 1-13 Dec 2026 pre-qualification gate dropped.
 * ---------------------------------------------------------------------------
 * The client reckons Fast Track with every join counted, qualified or not, so
 * the gate was removed (fastTrackRules.js). This puts the PV it dropped back in
 * each member's buffer and runs the real matching for members who already
 * qualify, so they are paid whatever the restored PV now matches.
 *
 * A BV transaction's PV was dropped when:
 *   - fastTrackBanked === false (recorded by the code from 12 Dec), or
 *   - it has no flag (older), landed after the gate went live, and the member
 *     did not yet have an active direct on both sides at that moment.
 * fastTrackBanked === true means it was banked or already given back.
 * Members settled by hand (fasttracksettlements) are already at the client's
 * figures and are left alone.
 *
 * Idempotent: each transaction is marked fastTrackBanked: true + restoredAt.
 *
 *   MONGO_URI='<uri>' node scripts/restore-prequalification-pv.mjs [--apply]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

const APPLY = process.argv.includes('--apply');
const GATE_LIVE = new Date('2026-12-01T14:29:46Z');
if (!process.env.MONGO_URI) { console.error('MONGO_URI is not set.'); process.exit(1); }
process.env.JWT_SECRET ||= 'not-used-by-this-script';
await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.DB_NAME || 'sarvasolution_t_main_db' });
const db = mongoose.connection.db;
const { pickMatch, isWithheldClosing, isQualifiedForFastTrack, DAILY_CLOSING_LIMIT } = await import('../src/services/business/fastTrackRules.js');

const users = await db.collection('users').find({}, { projection: {
    memberId: 1, fullName: 1, parentId: 1, position: 1, sponsorId: 1, status: 1, activationDate: 1,
    personalPV: 1, leftDirectActive: 1, rightDirectActive: 1 } }).toArray();
const byMid = new Map(users.map(u => [u.memberId, u])), byId = new Map(users.map(u => [String(u._id), u]));
const sideUnder = (u, s) => { let c = u; for (let i = 0; i < 10000 && c; i++) { if (c.parentId === s) return c.position; c = byMid.get(c.parentId); } return null; };
const directs = new Map();
for (const u of users) if (u.sponsorId) (directs.get(u.sponsorId) || directs.set(u.sponsorId, []).get(u.sponsorId)).push(u);
const qualifiedAt = (m) => {
    const first = { left: null, right: null };
    for (const d of (directs.get(m.memberId) || [])) {
        if (d.status !== 'active') continue;
        // Members migrated in from the old system are active with no
        // activationDate — they have been active since before any of this.
        const since = d.activationDate ? new Date(d.activationDate) : new Date(0);
        const s = sideUnder(d, m.memberId);
        if ((s === 'left' || s === 'right') && (!first[s] || since < first[s])) first[s] = since;
    }
    return first.left && first.right ? new Date(Math.max(first.left, first.right)) : null;
};

const settled = new Set((await db.collection('fasttracksettlements').find({}).toArray()).map(r => r.memberId));
const txs = await db.collection('bvtransactions').find({
    createdAt: { $gte: GATE_LIVE }, transactionType: 'first-purchase', fastTrackBanked: { $ne: true },
}).toArray();

const perMember = new Map();
for (const t of txs) {
    const m = byId.get(String(t.userId));
    if (!m || settled.has(m.memberId)) continue;
    if (t.legAffected !== 'left' && t.legAffected !== 'right') continue;
    if (t.fastTrackBanked !== false) {
        const q = qualifiedAt(m);
        if (q && t.createdAt >= q) continue;               // banked at the time
    }
    const pv = t.pvAmount > 0 ? t.pvAmount : (byId.get(String(t.fromUserId))?.personalPV || 0);
    if (!(pv > 0)) continue;
    const e = perMember.get(m.memberId) || { m, left: 0, right: 0, txIds: [] };
    e[t.legAffected] += pv; e.txIds.push(t._id);
    perMember.set(m.memberId, e);
}

// Preview what matching would do now.
let totalPV = 0, totalNet = 0, nQualified = 0;
const rows = [];
const startOfDay = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })); startOfDay.setHours(0, 0, 0, 0);
for (const e of perMember.values()) {
    totalPV += e.left + e.right;
    const f = await db.collection('userfinances').findOne({ user: e.m._id });
    const ft = f?.fastTrack || {};
    let L = (ft.pendingPairLeft || 0) + (ft.carryForwardLeft || 0) + e.left;
    let R = (ft.pendingPairRight || 0) + (ft.carryForwardRight || 0) + e.right;
    const q = isQualifiedForFastTrack(e.m);
    let paid = 0, withheld = 0;
    if (q) {
        nQualified++;
        let history = await db.collection('payouts').countDocuments({ userId: e.m._id, payoutType: /^fast-track-/ });
        let lifetime = await db.collection('payouts').countDocuments({ userId: e.m._id, payoutType: { $in: ['fast-track-bonus', 'fast-track-deduction'] } });
        let today = await db.collection('payouts').countDocuments({ userId: e.m._id, payoutType: { $in: ['fast-track-bonus', 'fast-track-deduction'] }, createdAt: { $gte: new Date(Date.now() - (Date.now() - startOfDay.getTime())) } });
        while (today < DAILY_CLOSING_LIMIT) {
            const mt = pickMatch(L, R, history === 0); if (!mt) break;
            L -= mt.matchedLeft; R -= mt.matchedRight; history++; lifetime++; today++;
            if (isWithheldClosing(lifetime)) withheld++; else paid++;
        }
    }
    totalNet += paid * 400;
    rows.push({ e, q, paid, withheld, L, R });
}
rows.sort((a, b) => b.paid - a.paid || (b.e.left + b.e.right) - (a.e.left + a.e.right));
console.log(`Members to restore: ${rows.length} (qualified now: ${nQualified}), PV restored: ${totalPV}, paid out now: ₹${totalNet} net\n`);
for (const r of rows.filter(r => r.q)) console.log(`  ${r.e.m.memberId} ${(r.e.m.fullName || '').slice(0, 22).padEnd(22)} +L${r.e.left} +R${r.e.right} → ${r.paid} paid, ${r.withheld} withheld now; buffer after L${r.L}:R${r.R}`);
console.log(`  …and ${rows.length - nQualified} not yet qualified: PV waits in their buffer until they qualify.`);

if (!APPLY) { console.log('\nDry run — nothing written. Re-run with --apply.'); await mongoose.disconnect(); process.exit(0); }

const { matchingService } = await import('../src/services/business/matching.service.js');
const backupFile = path.join(path.dirname(fileURLToPath(import.meta.url)), `prequal-restore-backup-${Date.now()}.json`);
const backup = [];
for (const r of rows) backup.push(await db.collection('userfinances').findOne({ user: r.e.m._id }));
fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
console.log(`\nbackup: ${backupFile}`);

let paidTotal = 0;
for (const r of rows) {
    const { e } = r;
    // Mark first, then credit: a crash in between under-restores (safe, re-runnable
    // after clearing restoredAt) rather than double-crediting.
    const marked = await db.collection('bvtransactions').updateMany(
        { _id: { $in: e.txIds }, fastTrackBanked: { $ne: true } },
        { $set: { fastTrackBanked: true, restoredAt: new Date() } });
    if (marked.modifiedCount !== e.txIds.length) { console.log(`  ${e.m.memberId}: changed underneath (${marked.modifiedCount}/${e.txIds.length}), skipped credit — re-check`); continue; }
    await db.collection('userfinances').updateOne({ user: e.m._id },
        { $inc: { 'fastTrack.pendingPairLeft': e.left, 'fastTrack.pendingPairRight': e.right } });
    if (r.q) {
        const t0 = new Date();
        await matchingService.processFastTrackMatching(e.m._id);
        const p = await db.collection('payouts').find({ userId: e.m._id, payoutType: /^fast-track-/, createdAt: { $gte: t0 } }).toArray();
        const net = p.reduce((s, x) => s + (x.netAmount || 0), 0); paidTotal += net;
        if (p.length) console.log(`  ${e.m.memberId}: ${p.map(x => x.payoutType.replace('fast-track-', '')).join(', ')} → ₹${net}`);
    }
}
console.log(`\nRestored ${rows.length} members; paid now ₹${paidTotal}.`);
await mongoose.disconnect();
