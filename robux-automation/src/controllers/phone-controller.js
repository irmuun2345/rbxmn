const { isUniqueViolation } = require('../models/db-errors');
// Every order and gift-card action requires the buyer's Roblox account to
// have a phone number first. An account holds one number, but several accounts
// may share it: children buy on a parent's phone, or for each other. Discount
// levels are per Roblox account, so sharing a number shares no discount.
async function ensurePhoneLinked(dbHelpers, userId) {
  const link = await new Promise((resolve, reject) => {
    dbHelpers.getPhoneLinkByUserId(userId, (error, row) => (error ? reject(error) : resolve(row)));
  });
  if (!link) {
    throw Object.assign(
      new Error('Захиалга үүсгэхийн өмнө утасны дугаараа холбоно уу.'),
      { code: 'PHONE_NOT_LINKED' }
    );
  }
  return link;
}

/** Eight digits, however they were typed; null if it is not that. */
function cleanPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return /^\d{8}$/.test(digits) ? digits : null;
}
const PHONE_MESSAGE = 'Утасны дугаараа 8 оронтой тоогоор оруулна уу.';

class PhoneController {
  constructor(dbHelpers) {
    this.dbHelpers = dbHelpers;
  }

  async getStatus(req, res) {
    try {
      const link = await new Promise((resolve, reject) => {
        this.dbHelpers.getPhoneLinkByUserId(req.session.userId, (error, row) => (error ? reject(error) : resolve(row)));
      });
      res.json({
        success: true,
        linked: Boolean(link),
        phoneNumber: link ? link.phone_number : null
      });
    } catch (error) {
      console.error('Get phone status error:', error);
      res.status(500).json({ success: false, error: 'Утасны холболтын мэдээлэл авахад алдаа гарлаа.' });
    }
  }

  async link(req, res) {
    const phoneNumber = cleanPhone(req.body.phoneNumber);
    if (!phoneNumber) {
      return res.status(400).json({ success: false, error: PHONE_MESSAGE });
    }

    try {
      const existingLink = await new Promise((resolve, reject) => {
        this.dbHelpers.getPhoneLinkByUserId(req.session.userId, (error, row) => (error ? reject(error) : resolve(row)));
      });
      if (existingLink) {
        return res.status(409).json({
          success: false,
          error: 'Таны Roblox аккаунт өөр утасны дугаартай аль хэдийн холбогдсон байна. Админтай холбогдоно уу.'
        });
      }

      await new Promise((resolve, reject) => {
        this.dbHelpers.linkPhoneNumber(phoneNumber, req.session.userId, (error, result) => (
          error ? reject(error) : resolve(result)
        ));
      });

      res.json({ success: true, message: 'Утасны дугаар холбогдлоо.', phoneNumber });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return res.status(409).json({
          success: false,
          error: 'Таны Roblox аккаунтад утасны дугаар аль хэдийн холбогдсон байна. Хуудсаа шинэчилнэ үү.'
        });
      }
      console.error('Link phone error:', error);
      res.status(500).json({ success: false, error: 'Утасны дугаар холбогдсонгүй.' });
    }
  }
}

module.exports = { PhoneController, ensurePhoneLinked, cleanPhone, PHONE_MESSAGE };
