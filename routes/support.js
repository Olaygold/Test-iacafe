const router = require('express').Router(),
  { sendEmail } = require('../email/email'),
  { config, valid } = require('../email/config'),
  templates = require('../email/templates');
router.get('/address', (req, res) =>
  res.set('Cache-Control', 'no-store').json({ address: config().support }),
);
router.post(
  '/contact',
  require('express-rate-limit')({
    windowMs: 900000,
    max: 5,
    message: { message: 'Please wait before sending another request.' },
  }),
  async (req, res) => {
    const uid = req.session?.user?.uid;
    if (!uid) return res.status(401).json({ message: 'Sign in to contact support.' });
    const { name, email, subject, message } = req.body;
    if (
      !valid(email) ||
      ![name, subject, message].every((s) => typeof s === 'string' && s.trim()) ||
      name.length > 120 ||
      subject.length > 140 ||
      message.length > 5000 ||
      /[\r\n]/.test(subject)
    )
      return res.status(400).json({ message: 'Check your email, subject and message.' });
    try {
      await sendEmail({
        category: 'support',
        to: config().support,
        replyTo: email,
        subject: '[Support] ' + subject,
        html: templates.contact({ name, email, uid, subject, message }),
      });
      return res.json({ success: true, message: 'Accepted for delivery.' });
    } catch {
      return res
        .status(503)
        .json({ message: 'Unable to confirm delivery. Please use another support channel.' });
    }
  },
);
module.exports = router;
