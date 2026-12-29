
// /API/utils/responders.js
exports.processing = (product_name, service_name, payload) => ({
  code: 'success',
  message: 'ORDER PROCESSING',
  data: { product_name, service_name, status: 'processing-api', ...payload }
});
exports.completed  = (product_name, service_name, payload) => ({
  code: 'success',
  message: 'ORDER COMPLETED',
  data: { product_name, service_name, status: 'completed-api', ...payload }
});
exports.refunded   = (product_name, service_name, payload) => ({
  code: 'success',
  message: 'ORDER REFUNDED',
  data: { product_name, service_name, status: 'refunded', ...payload }
});
