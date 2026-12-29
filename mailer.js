// Compatibility adapter for older modules; there is only one outbound transport.
exports.sendMail = message => require('./email/email').sendEmail(message);
