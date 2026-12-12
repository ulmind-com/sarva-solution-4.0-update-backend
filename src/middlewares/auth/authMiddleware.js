import jwt from 'jsonwebtoken';
import User from '../../models/User.model.js';

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const authMiddleware = async (req, res, next) => {
    try {
        const token = req.headers.authorization?.split(' ')[1];

        if (!token) {
            return res.status(401).json({
                success: false,
                message: 'No token provided, authorization denied'
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'secret');

        // Verify user still exists
        const user = await User.findById(decoded.userId).select('-password');
        if (!user) {
            return res.status(401).json({
                success: false,
                message: 'User no longer exists'
            });
        }

        // Admin "view as member" token (impersonation.controller.js). Read-only,
        // and only while the admin who opened it is still an admin.
        if (decoded.imp) {
            const admin = await User.findById(decoded.imp.adminId).select('role isBlocked memberId fullName');
            if (!admin || admin.role !== 'admin' || admin.isBlocked || user.role === 'admin') {
                return res.status(401).json({
                    success: false,
                    message: 'This admin view has ended. Open it again from the admin panel.'
                });
            }
            if (!READ_ONLY_METHODS.has(req.method)) {
                return res.status(403).json({
                    success: false,
                    code: 'IMPERSONATION_READ_ONLY',
                    message: 'Admin view is read-only — nothing can be changed from here.'
                });
            }
            req.impersonatedBy = admin;
            req.user = user;
            return next();
        }

        // Read fresh from the database on every request, so blocking a member
        // ends the session they are already in rather than waiting for the token
        // to expire.
        if (user.isBlocked) {
            return res.status(401).json({
                success: false,
                message: user.blockReason
                    ? `Account Suspended. Reason: ${user.blockReason}`
                    : 'Account Suspended. Please contact support.'
            });
        }

        req.user = user;
        next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            message: 'Token is not valid'
        });
    }
};

export default authMiddleware;
