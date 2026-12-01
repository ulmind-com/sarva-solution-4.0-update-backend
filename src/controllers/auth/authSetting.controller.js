import AuthSetting from '../../models/AuthSetting.model.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/ApiResponse.js';

/**
 * Auth settings an admin flips from the panel — currently just the
 * registration OTP requirement.
 *
 * Precedence:
 *   1. OTP_VERIFICATION_REQUIRED=false in the environment is a hard kill
 *      switch and wins over the panel. It exists so a deployment can force
 *      OTP off (and so the behaviour that was already shipped is preserved).
 *   2. Otherwise the stored setting decides.
 *   3. If the setting has never been written, OTP is required.
 */

const ENV_FORCES_OTP_OFF = process.env.OTP_VERIFICATION_REQUIRED === 'false';

// Short cache so registration does not hit the database for this on every call.
const CACHE_TTL_MS = 15 * 1000;
let cached = null;
let cachedAt = 0;

const invalidateCache = () => { cached = null; cachedAt = 0; };

/**
 * The single source of truth for "must this registration carry a verified OTP?".
 * Falls back to `true` (the safe answer) if the setting cannot be read.
 */
export const isRegistrationOtpRequired = async () => {
    if (ENV_FORCES_OTP_OFF) return false;

    if (cached !== null && Date.now() - cachedAt < CACHE_TTL_MS) return cached;

    try {
        const doc = await AuthSetting.getSingleton();
        cached = doc.registrationOtpRequired !== false;
    } catch (err) {
        console.error('AuthSetting read failed, defaulting OTP to required:', err.message);
        return true;
    }
    cachedAt = Date.now();
    return cached;
};

/**
 * GET /api/v1/auth-config   (public, no auth)
 * Lets the website and the mobile app find out whether to show the OTP step.
 * Returns nothing sensitive.
 */
export const getPublicAuthConfig = asyncHandler(async (req, res) => {
    const registrationOtpRequired = await isRegistrationOtpRequired();
    return res.status(200).json(
        new ApiResponse(200, { registrationOtpRequired }, 'Auth configuration fetched.')
    );
});

/**
 * GET /api/v1/admin/auth-settings
 */
export const getAuthSettings = asyncHandler(async (req, res) => {
    const doc = await AuthSetting.getSingleton();
    return res.status(200).json(
        new ApiResponse(200, {
            registrationOtpRequired: doc.registrationOtpRequired !== false,
            // Surfaced so the panel can explain why the toggle looks ignored.
            envForcesOtpOff: ENV_FORCES_OTP_OFF,
            effectiveOtpRequired: ENV_FORCES_OTP_OFF ? false : doc.registrationOtpRequired !== false,
            updatedByName: doc.updatedByName || '',
            updatedAt: doc.updatedAt || null,
        }, 'Auth settings fetched.')
    );
});

/**
 * PATCH /api/v1/admin/auth-settings   { registrationOtpRequired: boolean }
 */
export const updateAuthSettings = asyncHandler(async (req, res) => {
    const doc = await AuthSetting.getSingleton();

    if (typeof req.body.registrationOtpRequired === 'boolean') {
        doc.registrationOtpRequired = req.body.registrationOtpRequired;
    }

    doc.updatedBy = req.user?._id;
    doc.updatedByName = req.user?.fullName || req.user?.memberId || '';
    await doc.save();
    invalidateCache();

    return res.status(200).json(
        new ApiResponse(200, {
            registrationOtpRequired: doc.registrationOtpRequired !== false,
            envForcesOtpOff: ENV_FORCES_OTP_OFF,
            effectiveOtpRequired: ENV_FORCES_OTP_OFF ? false : doc.registrationOtpRequired !== false,
            updatedByName: doc.updatedByName || '',
            updatedAt: doc.updatedAt || null,
        }, 'Auth settings updated.')
    );
});
