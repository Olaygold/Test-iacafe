const express = require('express');
const router = express.Router();
const { sendEmail } = require('../email/email');

router.post('/contact', async (req, res) => {
  try {
    const { name, email, uid, subject, message } = req.body;

    if (!name || !email || !subject || !message) {
      return res.status(400).json({ success: false, message: 'All fields required' });
    }

    // Send email to support
    await sendEmail({
      from: `IA Café Support <noreply@iacafe.com.ng>`,
      to: 'iaworld.ng@gmail.com',
      replyTo: email,
      subject: `[Support] ${subject}`,
      html: `
        <h3>New Support Message</h3>
        <p><strong>From:</strong> ${name} (${email})</p>
        <p><strong>UID:</strong> ${uid || 'N/A'}</p>
        <p><strong>Subject:</strong> ${subject}</p>
        <hr>
        <p>${message.replace(/\n/g, '<br>')}</p>
      `
    });

    res.json({ success: true, message: 'Message sent successfully' });

  } catch (err) {
    console.error('Contact form error:', err);
    res.status(500).json({ success: false, message: 'Failed to send message' });
  }
});

module.exports = router;
