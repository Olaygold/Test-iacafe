'use strict';
// SQL fragments for fixed column expressions only. Never interpolate request input.
// Old rows may contain blanks, placeholders or out-of-range strings. Do not strip
// arbitrary symbols or default an unknown cost to zero for provider verification.
module.exports = function decimal(column) {
  const value = `btrim((${column})::text)`;
  return `(CASE WHEN ${value} ~ '^[+-]?[0-9]{1,30}([.][0-9]{1,12})?$' THEN ${value}::numeric END)`;
};
