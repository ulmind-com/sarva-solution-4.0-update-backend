/**
 * Reset each member's wallet.pendingWithdrawal (UserFinance) to the sum of their
 * withdrawals that are really still pending.
 *
 * Until the fix in adminManager.controller.js, approving a withdrawal cleared
 * the pending amount on User.wallet instead of UserFinance.wallet, so every
 * paid withdrawal stayed "pending" on the member's wallet screen. Run AFTER
 * that fix is deployed, or approvals made in between drift again.
 *
 *   MONGO_URI='<uri>' node scripts/recompute-pending-withdrawal.mjs [--apply]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

const APPLY = process.argv.includes('--apply');
if (!process.env.MONGO_URI) { console.error('MONGO_URI is not set.'); process.exit(1); }
await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.DB_NAME || 'sarvasolution_t_main_db' });
const db = mongoose.connection.db;

const pending = new Map((await db.collection('payouts').aggregate([
    { $match: { payoutType: 'withdrawal', status: 'pending' } },
    { $group: { _id: '$userId', s: { $sum: '$netAmount' } } },
]).toArray()).map(x => [String(x._id), Math.round(x.s * 100) / 100]));

const all = await db.collection('userfinances').find({}, { projection: { user: 1, memberId: 1, 'wallet.pendingWithdrawal': 1 } }).toArray();
const changes = all
    .map(f => ({ _id: f._id, memberId: f.memberId, from: f.wallet?.pendingWithdrawal || 0, to: pending.get(String(f.user)) || 0 }))
    .filter(c => Math.abs(c.from - c.to) > 0.009);

console.log(`${changes.length} members to correct; pending shown drops by ₹${changes.reduce((s, c) => s + c.from - c.to, 0).toFixed(2)}`);
for (const c of changes.slice(0, 15)) console.log(`  ${c.memberId}: ₹${c.from} → ₹${c.to}`);

if (APPLY && changes.length) {
    const f = path.join(path.dirname(fileURLToPath(import.meta.url)), `pending-withdrawal-backup-${Date.now()}.json`);
    fs.writeFileSync(f, JSON.stringify(changes, null, 2));
    await db.collection('userfinances').bulkWrite(changes.map(c => ({
        updateOne: { filter: { _id: c._id }, update: { $set: { 'wallet.pendingWithdrawal': c.to } } },
    })));
    console.log(`applied; backup ${f}`);
} else if (!APPLY) console.log('Dry run — nothing written. Re-run with --apply.');
await mongoose.disconnect();
