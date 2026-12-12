/**
 * Settle three members to the client's own reckoning (12-13 Dec 2026).
 * ---------------------------------------------------------------------------
 * Replaying their joins with every PV counted (the rule before 1 Dec), which is
 * how the client reckons it, gives:
 *
 *   SVS56055978 Deb Ranjan  4 closings: #1 paid, #2 paid, #3 withheld, #4 paid
 *   SVS87447156 Bipad Taran 1 closing:  #1 paid
 *   SVS46229590 Avishek     3 closings: #1 paid, #2 paid, #3 withheld
 *
 * What they have: Deb Ranjan #1 (backfill) + a ₹400 admin wallet credit on
 * 10 Dec; Bipad only the ₹400 admin credit; Avishek #1 and #2.
 *
 * An admin credit already paid the money for one closing, so that closing is
 * recorded without crediting the wallet again — only Total Earnings, the 8%
 * savings share and the TDS line it never got. Recording the closings matters:
 * the count decides every 3rd deduction and the Star at the 12th, and an
 * unrecorded opening match would make the system pay the opening again.
 *
 * Each member's current state is checked first; anything unexpected and that
 * member is skipped. Recorded in `fasttracksettlements`, never applied twice.
 *
 *   MONGO_URI='<uri>' node scripts/settle-fasttrack-dec2026.mjs [--apply]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';

const APPLY = process.argv.includes('--apply');
if (!process.env.MONGO_URI) { console.error('MONGO_URI is not set.'); process.exit(1); }
process.env.JWT_SECRET ||= 'not-used-by-this-script';
await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.DB_NAME || 'sarvasolution_t_main_db' });

const { default: User } = await import('../src/models/User.model.js');
const { default: UserFinance } = await import('../src/models/UserFinance.model.js');
const { default: Payout } = await import('../src/models/Payout.model.js');
const { savingsWalletService, SAVINGS_WALLET_PCT } = await import('../src/services/business/savingsWallet.service.js');
const { tdsLedgerService } = await import('../src/services/business/tdsLedger.service.js');
const db = mongoose.connection.db;

const GROSS = 500, ADMIN = 50, TDS = 10;
const PLAN = [
    { memberId: 'SVS56055978', expectClosings: 1, expectBuffer: [2, 0],
      steps: [{ kind: 'paid-earlier', no: 2 }, { kind: 'withheld', no: 3 }, { kind: 'paid', no: 4 }], buffer: [0, 0] },
    { memberId: 'SVS87447156', expectClosings: 0, expectBuffer: [1, 1],
      steps: [{ kind: 'paid-earlier', no: 1 }], buffer: [1, 0] },
    { memberId: 'SVS46229590', expectClosings: 2, expectBuffer: [0, 3],
      steps: [{ kind: 'withheld', no: 3 }], buffer: [0, 6] },
];

const backup = [];
for (const p of PLAN) {
    const user = await User.findOne({ memberId: p.memberId }).select('memberId fullName');
    const finance = await UserFinance.findOne({ user: user._id });
    const ft = finance.fastTrack;
    const closings = await Payout.countDocuments({ userId: user._id, payoutType: { $in: ['fast-track-bonus', 'fast-track-deduction'] } });
    const buf = [ft.pendingPairLeft + ft.carryForwardLeft, ft.pendingPairRight + ft.carryForwardRight];
    const done = await db.collection('fasttracksettlements').findOne({ memberId: p.memberId });
    const manual = await db.collection('walletadjustmentlogs').findOne({ memberId: p.memberId, action: 'Credit', amount: 400 }, { sort: { createdAt: 1 } });

    const head = `${p.memberId} ${user.fullName}: closings ${closings}, buffer L${buf[0]}:R${buf[1]}`;
    if (done) { console.log(`${head} — already settled ${done.appliedAt.toISOString()}, skipping`); continue; }
    if (closings !== p.expectClosings || buf[0] !== p.expectBuffer[0] || buf[1] !== p.expectBuffer[1]) {
        console.log(`${head} — NOT what was expected (closings ${p.expectClosings}, L${p.expectBuffer[0]}:R${p.expectBuffer[1]}); skipping`); continue;
    }
    if (p.steps.some(s => s.kind === 'paid-earlier') && !manual) { console.log(`${head} — no ₹400 admin credit found; skipping`); continue; }

    const walletNow = finance.wallet.availableBalance;
    const plusWallet = p.steps.filter(s => s.kind === 'paid').length * (GROSS - ADMIN - TDS - GROSS * SAVINGS_WALLET_PCT);
    console.log(`${head} → ${p.steps.map(s => `#${s.no} ${s.kind}`).join(', ')}; buffer → L${p.buffer[0]}:R${p.buffer[1]}; wallet +₹${plusWallet}`);
    if (!APPLY) continue;

    backup.push({ memberId: p.memberId, finance: finance.toObject() });
    await db.collection('fasttracksettlements').insertOne({ memberId: p.memberId, plan: p, appliedAt: new Date() });

    for (const s of p.steps) {
        const savings = s.kind === 'withheld' ? 0 : parseFloat((GROSS * SAVINGS_WALLET_PCT).toFixed(2));
        const net = s.kind === 'withheld' ? 0 : GROSS - ADMIN - TDS - savings;
        await Payout.create({
            userId: user._id, memberId: user.memberId,
            payoutType: s.kind === 'withheld' ? 'fast-track-deduction' : 'fast-track-bonus',
            grossAmount: GROSS, adminCharge: ADMIN, tdsDeducted: TDS, savingsDeduction: savings, netAmount: net,
            status: s.kind === 'withheld' ? 'deducted' : 'completed',
            metadata: {
                isFlashOut: false, closingCount: s.no, reason: 'Matching Bonus',
                settlement: s.kind === 'paid-earlier'
                    ? 'Recorded 13 Dec 2026; the ₹400 was already paid by admin wallet credit on 10 Dec'
                    : 'Recorded 13 Dec 2026 to settle the 1 Dec pre-qualification gate',
                walletAdjustmentLogId: s.kind === 'paid-earlier' ? String(manual._id) : undefined,
            },
        });
        if (s.kind !== 'withheld') {
            finance.wallet.totalEarnings += net;
            if (s.kind === 'paid') {
                finance.wallet.availableBalance += net;
                finance.fastTrack.weeklyEarnings += net;
            }
            await savingsWalletService.credit({ userId: user._id, memberId: user.memberId, sourceType: 'fast-track-bonus', grossAmount: GROSS });
            await tdsLedgerService.record({ userId: user._id, memberId: user.memberId, sourceType: 'fast-track-bonus', grossAmount: GROSS });
        }
        finance.fastTrack.dailyClosings += 1;
    }
    finance.fastTrack.pendingPairLeft = 0; finance.fastTrack.pendingPairRight = 0;
    finance.fastTrack.carryForwardLeft = p.buffer[0]; finance.fastTrack.carryForwardRight = p.buffer[1];
    finance.fastTrack.lastClosingTime = new Date();
    await finance.save();
    console.log(`  applied — wallet ₹${walletNow} → ₹${finance.wallet.availableBalance}`);
}
if (APPLY && backup.length) {
    const f = path.join(path.dirname(fileURLToPath(import.meta.url)), `fasttrack-settlement-backup-${Date.now()}.json`);
    fs.writeFileSync(f, JSON.stringify(backup, null, 2));
    console.log(`backup: ${f}`);
}
if (!APPLY) console.log('\nDry run — nothing written. Re-run with --apply.');
await mongoose.disconnect();
