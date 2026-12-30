'use strict';
exports.names = [
  'bulk',
  'schedules',
  'read',
  'airtime',
  'budget-data',
  'cable',
  'electricity',
  'epins',
  'smm',
  'a2c',
];
const writes = new Set([
  '/airtime',
  '/budget-data',
  '/electricity',
  '/epins',
  '/smm/order',
  '/smm/refill',
  '/smm/cancel',
  '/a2c/request-otp',
  '/a2c/verify-otp',
  '/a2c/transfer',
]);
exports.required = (route, method) =>
  ['/cable', '/tv'].includes(route)
    ? 'cable'
    : method === 'POST' && /^\/(bulk|schedules)(?:\/|$)/.test(route)
      ? route.split('/')[1]
      : writes.has(route)
        ? route.split('/')[1]
        : 'read';
