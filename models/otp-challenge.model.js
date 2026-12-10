const mongoose = require('mongoose');
const schema = new mongoose.Schema({ subject: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true, index: true }, purpose: { type: String, required: true }, codeHash: { type: String, required: true }, expiresAt: { type: Date, required: true, index: { expires: 0 } }, attempts: { type: Number, default: 0 }, consumedAt: Date }, { timestamps: true });
schema.index({ subject: 1, purpose: 1, createdAt: -1 });
module.exports = mongoose.models.OtpChallenge || mongoose.model('OtpChallenge', schema);
