module.exports = (_req, res) => {
  const message = 'Service unavailable. No charge was made.';
  res
    .status(503)
    .json({ success: false, message, msg: message, error: { code: 'service_unavailable', message } });
};
