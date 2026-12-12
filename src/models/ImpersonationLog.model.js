import mongoose from 'mongoose';

/**
 * One row each time an admin opens a member's account in read-only view.
 * Kept for accountability: who looked at whose account, when, and from where.
 */
const impersonationLogSchema = new mongoose.Schema({
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    adminMemberId: { type: String, default: '' },
    adminName: { type: String, default: '' },
    target: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    targetMemberId: { type: String, required: true, index: true },
    targetName: { type: String, default: '' },
    reason: { type: String, default: '' },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
    expiresAt: { type: Date, required: true },
}, { timestamps: true });

impersonationLogSchema.index({ createdAt: -1 });

const ImpersonationLog = mongoose.model('ImpersonationLog', impersonationLogSchema);
export default ImpersonationLog;
