'use strict';
// Credentials stay server-side. A contract identifier is not necessarily a bearer token.
const vars = {
  'VTU 1': ['VTU_TOKEN'],
  'VTU 2': ['A247_API_KEY', 'API_247_API_KEY'],
  '247 PIN': ['API247_KEY', 'A247_API_KEY', 'API_247_KEY', 'API247_TOKEN', 'API_247_API_KEY'],
  'VTU 3': ['TWOFAST_API_KEY', 'AMAKSUB_API_KEY'],
  'VTU 4': ['RBS_API_KEY'],
};
const env = (k) => String(process.env[k] || '').trim();
const official = (v) => /^https:\/\/2fast\.com\.ng\/api\/*$/i.test(v);
function credential(p) {
  const names = vars[p] || [];
  const name = names.find((k) => env(k));
  if (p === 'VTU 3') {
    const base = env('TWOFAST_BASE') || env('AMAKSUB_BASE');
    if (env('TWOFAST_BASE') && !official(env('TWOFAST_BASE'))) return { note: 'Check TWOFAST_BASE' };
    if (!name && env('AMAKSUB_CONTRACT_ID')) {
      if (official(base)) return { name: 'AMAKSUB_CONTRACT_ID', value: env('AMAKSUB_CONTRACT_ID') };
      return { note: 'Legacy contract detected · confirm 2FAST API key' };
    }
  }
  return name ? { name, value: env(name) } : { note: 'Not configured' };
}
function summary() {
  return ['VTU 1', 'VTU 2', '247 PIN', 'VTU 3'].map((id) => {
    const { name, note, value } = credential(id);
    return {
      id,
      configured: !!value,
      source: name || null,
      note: note || null,
      shared: id === '247 PIN' && !!value && value === credential('VTU 2').value,
    };
  });
}
module.exports = { credential, summary };
