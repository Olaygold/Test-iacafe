'use strict';
// A new entry permits monitoring only. Financial permissions are not configurable here.
const labels = Object.freeze({
  airtime: 'Airtime',
  data: 'Data',
  cable: 'Cable TV',
  betting: 'Betting (API)',
  epin: 'PIN checks',
  epins: 'API PIN checks',
  exampin: 'Restore verified exam PIN storage',
});
const registered = (kind) => Object.hasOwn(labels, kind);
// Call on the same pg client as your order insert. All values come from the server.
// Start the lookup only after checkout has stopped sending. Never call this to retry a purchase.
async function track(
  client,
  {
    origin,
    id,
    kind,
    provider,
    reference,
    phone = null,
    network = null,
    providerAmount = null,
    product = null,
  },
) {
  if (
    !registered(kind) ||
    !['web', 'api'].includes(origin) ||
    !['VTU 2', 'VTU 3'].includes(provider) ||
    !/^\d{1,18}$/.test(String(id)) ||
    typeof reference !== 'string' ||
    !/^[-A-Za-z0-9_.:]{1,120}$/.test(reference) ||
    ['.', '..'].includes(reference)
  )
    throw Error('Invalid tracking input');
  const query =
    origin === 'api'
      ? `SELECT uid FROM public.api_transactions WHERE id=$1 AND category=$2 AND meta_data->>'provider_request_id'=$3 AND meta_data->>'provider'=$4 AND status='processing-api' FOR SHARE`
      : `SELECT uid FROM public.transactions WHERE id=$1 AND type=$2 AND request_id=$3 AND provider=$4 AND lower(status) IN ('processing','pending') FOR SHARE`;
  const {
    rows: [source],
  } = await client.query(query, [id, kind, reference, provider]);
  if (!source) throw Error('Unconfirmed order identity');
  const {
    rows: [row],
  } = await client.query(
    `INSERT INTO cafe_ops.dispatch_checks(origin,source_id,uid,ref,provider,kind,phone,network,amount,product,due) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '2 minutes') ON CONFLICT(origin,source_id) DO NOTHING RETURNING id`,
    [origin, String(id), source.uid, reference, provider, kind, phone, network, providerAmount, product],
  );
  return !!row;
}
module.exports = { labels, registered, track };
