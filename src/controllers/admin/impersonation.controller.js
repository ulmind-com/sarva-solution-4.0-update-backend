import jwt from 'jsonwebtoken';
import User from '../../models/User.model.js';
import ImpersonationLog from '../../models/ImpersonationLog.model.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/ApiError.js';
import { ApiResponse } from '../../utils/ApiResponse.js';

/**
 * Admin "view as member".
 * ---------------------------------------------------------------------------
 * Issues a short-lived token that signs in AS the member, so an admin sees
 * exactly what the member sees — dashboard, wallet, tree, payouts — without
 * knowing or changing their password.
 *
 * The token is read-only: authMiddleware refuses anything but GET while it is
 * in use, so an admin can investigate but can never withdraw, order, change a
 * password or submit KYC on a member's behalf. It also stops working the
 * moment the admin who opened it loses admin rights, and every use is logged.
 */
export const IMPERSONATION_TTL_MINUTES = 30;

export const startImpersonation = asyncHandler(async (req, res) => {
    const { memberId } = req.params;
    const target = await User.findOne({ memberId }).select('memberId fullName role');
    if (!target) throw new ApiError(404, 'User not found');
    if (target.role === 'admin') throw new ApiError(400, 'Admin accounts cannot be opened this way');

    const expiresAt = new Date(Date.now() + IMPERSONATION_TTL_MINUTES * 60 * 1000);
    const log = await ImpersonationLog.create({
        admin: req.user._id,
        adminMemberId: req.user.memberId,
        adminName: req.user.fullName,
        target: target._id,
        targetMemberId: target.memberId,
        targetName: target.fullName,
        reason: String(req.body?.reason || '').slice(0, 500),
        ip: req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || '',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
        expiresAt,
    });

    const token = jwt.sign(
        {
            userId: target._id,
            memberId: target.memberId,
            role: target.role,
            imp: { adminId: String(req.user._id), logId: String(log._id) },
        },
        process.env.JWT_SECRET || 'secret',
        { expiresIn: `${IMPERSONATION_TTL_MINUTES}m` }
    );

    return res.status(200).json(new ApiResponse(200, {
        token,
        expiresAt,
        user: { memberId: target.memberId, fullName: target.fullName },
        admin: { memberId: req.user.memberId, fullName: req.user.fullName },
    }, `Viewing ${target.fullName}'s account (read-only)`));
});

/** GET /api/v1/admin/impersonation-logs?memberId=&page=&limit= */
export const listImpersonationLogs = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
    const filter = req.query.memberId ? { targetMemberId: String(req.query.memberId) } : {};
    const [logs, total] = await Promise.all([
        ImpersonationLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        ImpersonationLog.countDocuments(filter),
    ]);
    return res.status(200).json(new ApiResponse(200, { logs, total, page, limit }, 'Impersonation log'));
});
