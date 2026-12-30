const states = require('../public/js/payment-state');
const { groups } = states;
const sql = (column = 'status') =>
  `(CASE ${Object.entries(groups)
    .filter(([k]) => k !== 'review')
    .map(
      ([k, v]) =>
        `WHEN lower(replace(replace(trim(${column}::text),'_','-'),' ','-')) IN (${v.map((x) => `'${x}'`).join(',')}) THEN '${k}'`,
    )
    .join(' ')} ELSE 'review' END)`;
module.exports = { ...states, sql };
