// Do not log SQL, values, provider responses, credentials or client references.
module.exports = function diagnostic(e) {
  const code = String(e?.code || 'error').slice(0, 16);
  let detail = '';
  if (['42703', '42883', '42P01', '42804', '42846'].includes(code)) {
    const msg = String(e.message || '');
    if (
      /^(column |operator does not exist: |function |relation |could not identify |cannot cast type |UNION types )/.test(
        msg,
      )
    )
      detail = msg
        .split('\n')[0]
        .replace(/'[^']*'/g, '?')
        .replace(/\d{6,}/g, '#')
        .slice(0, 155);
  } else if (/EMAXCONNSESSION|max clients reached/i.test(e?.message || ''))
    detail = 'session pool at capacity';
  return [code, detail, e.position ? 'position=' + Number(e.position) : ''].filter(Boolean).join(' ');
};
