
// /API/utils/errors.js
exports.badRequest = (res, code, message) => res.status(400).json({ success:false, error:{ code, message } });
exports.notFound   = (res, code='order_not_found', message='Not found') => res.status(404).json({ success:false, error:{ code, message } });
exports.conflict   = (res, code='duplicate_request_id', message='Request ID already exists') => res.status(409).json({ success:false, error:{ code, message } });
exports.payReq     = (res, code='insufficient_funds', message='Insufficient wallet balance') => res.status(402).json({ success:false, error:{ code, message } });
