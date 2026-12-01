import mongoose from 'mongoose';

/**
 * Singleton auth settings an admin can flip from the panel without a redeploy.
 * Only ONE document ever exists (key: 'auth').
 *
 * ISOLATED from StoreConfig on purpose — store toggles and sign-up security
 * are edited by different people for different reasons, and a bad write to one
 * should not be able to disturb the other.
 */
const authSettingSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'auth', unique: true, index: true },

        /**
         * Whether a new member must verify their phone with an SMS OTP before
         * registering. ON by default, so an empty database behaves exactly as
         * the code did before this setting existed.
         */
        registrationOtpRequired: { type: Boolean, default: true },

        // Audit trail — who last flipped it and when.
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        updatedByName: { type: String, default: '' },
    },
    { timestamps: true }
);

// Fetch (creating on first access) the single settings document.
authSettingSchema.statics.getSingleton = async function () {
    let doc = await this.findOne({ key: 'auth' });
    if (!doc) doc = await this.create({ key: 'auth' });
    return doc;
};

const AuthSetting = mongoose.model('AuthSetting', authSettingSchema);
export default AuthSetting;
