'use strict';
const { atomic } = require('../../lib/settle');
const { rows, one, revision, bump, event, backup, verified, text, reason } = require('./store');
const { check, int, calculate, formula, order, controlling, match } = require('./pricing');
const { providers, paths } = require('./adapters');
const { isDeepStrictEqual: same } = require('node:util'),
  { createHash } = require('node:crypto');
const bool = (v) => {
  check(typeof v === 'boolean');
  return v;
};
const price = (v) => int(v, 1, 20000000);
function selection(ids) {
  check(Array.isArray(ids) && ids.length <= 2000, 'Select up to 2,000 plans.');
  return [...new Set(ids.map((v) => int(v, 1, 2147483647)))].sort((a, b) => a - b);
}
function scope(b) {
  check(order.includes(b.scope));
  const group = ['individual', 'group'].includes(b.scope),
    ids = group ? selection(b.ids) : null;
  if (group) check(ids.length && (b.scope === 'group' || ids.length === 1), 'Select plans first.');
  return {
    scope: b.scope,
    provider: b.provider,
    network: b.scope === 'network' ? int(b.network, 1, 4) : null,
    category: b.scope === 'category' ? text(b.category) : null,
    ids,
  };
}
const planKeys = [
  'name',
  'description',
  'notes',
  'priority',
  'approved',
  'active',
  'web',
  'api',
  'manual_web',
  'manual_api',
  'fee',
  'loss_reason',
];
const pick = (r, keys) => Object.fromEntries(keys.map((k) => [k, r[k]]));
function projection(r, v) {
  const p = { ...r, ...v };
  const out = {};
  for (const channel of ['web', 'api']) {
    const sale = p[channel];
    out[channel] = sale;
    out[channel + '_net'] = sale && p.cost != null ? sale - p.cost - p.fees : null;
  }
  return out;
}
async function save(c, id, v) {
  const keys = Object.keys(v);
  check(keys.length > 0 && keys.every((k) => planKeys.includes(k)));
  await c.query(
    `update cafe_ops.dp_catalogue set updated=now(),${keys.map((k, i) => k + '=$' + (i + 2)).join(',')} where id=$1`,
    [id, ...Object.values(v)],
  );
}
async function restore(c, b, commit) {
  const row = await one(c, 'select state from cafe_ops.dp_backups where seq=$1', [int(b.snapshot, 1)]);
  check(row, 'Snapshot not found');
  const s = row.state,
    ids = selection(b.ids || []),
    full = b.full === true;
  check(full || ids.length, 'Select IDs or full restore.');
  const changes = [],
    plans = new Map((s.plans || []).map((p) => [p.id, p])),
    links = new Map((s.routes || []).map((r) => [r.id, r.sid])),
    sources = new Map((s.sources || []).map((p) => [String(p.sid), p]));
  const current = await rows(c, 'select * from cafe_ops.dp_plans order by id');
  const bySource = new Map(current.map((r) => [r.sid, r]));
  if (!full)
    check(
      ids.every((id) => plans.has(id)),
      'Selected plan not present in snapshot.',
    );
  for (const p of current) {
    if (!full && !ids.includes(p.id)) continue;
    const old = plans.get(p.id),
      sid = String(links.get(p.id)),
      source = sources.get(sid);
    let after;
    if (!old) after = { ...pick(p, planKeys), active: false, approved: false, loss_reason: null };
    else {
      const target = bySource.get(sid);
      check(target, 'Saved route unavailable');
      after = pick(old, planKeys);
      const savedSettings = s.providers.find((x) => x.id === target.provider)?.settings;
      const providerReset =
        full && ['fee', 'auth', 'path'].some((k) => savedSettings?.[k] !== target.settings[k]);
      if (
        providerReset ||
        !verified(target) ||
        target.stale ||
        source.evidence !== target.evidence ||
        !same(source.metadata, target.metadata) ||
        !target.available ||
        source.basis !== target.basis ||
        source.actual !== target.actual ||
        target.fees !== old.fee + target.settings.fee ||
        after.loss_reason
      ) {
        after.approved = after.active = false;
        after.loss_reason = null;
      }
    }
    const before = { ...pick(p, planKeys), sid: p.sid };
    after.sid = old ? sid : p.sid;
    if (!same(before, after)) {
      changes.push({ id: p.id, before, after });
      if (commit) {
        await save(c, p.id, pick(after, planKeys));
        await c.query('update cafe_ops.dp_routes set sid=$2 where id=$1', [p.id, after.sid]);
      }
    }
  }
  if (full) {
    for (const p of s.providers) {
      const current = await one(c, 'select settings from cafe_ops.dp_providers where id=$1', [p.id]);
      if (!same(p.settings, current.settings)) {
        changes.push({ provider: p.id, before: current.settings, after: p.settings });
        if (commit) await settings(c, p.id, p.settings, current.settings);
      }
    }
    for (const [key, sort] of [
      ['rules', 'seq'],
      ['gates', 'provider,network,category'],
    ]) {
      const before = await rows(c, `select to_jsonb(t) value from cafe_ops.dp_${key} t order by ${sort}`),
        after = s[key] || [];
      if (
        !same(
          before.map((r) => r.value),
          after,
        )
      ) {
        changes.push({ section: key, before: before.map((r) => r.value), after });
        if (commit) {
          await c.query(`delete from cafe_ops.dp_${key}`);
          await c.query(
            `insert into cafe_ops.dp_${key} select * from jsonb_populate_recordset(null::cafe_ops.dp_${key},$1::jsonb)`,
            [JSON.stringify(after)],
          );
        }
      }
    }
  }
  return changes;
}
async function settings(c, id, s, old) {
  const reset = s.path !== old.path || s.auth !== old.auth;
  await c.query(
    `update cafe_ops.dp_providers set settings=$2,updated=now(),next_run=now()+make_interval(mins=>$3),verified=case when $4 then null else verified end where id=$1`,
    [id, s, s.minutes, reset],
  );
  if (reset || old.fee !== s.fee)
    await c.query(
      `update cafe_ops.dp_catalogue set loss_reason=null,active=false,approved=false,updated=now() where id in(select id from cafe_ops.dp_plans where provider=$1)`,
      [id],
    );
  if (reset)
    await c.query(
      'update cafe_ops.dp_sources set basis=null,actual=null,evidence=null,verified_at=null where provider=$1',
      [id],
    );
}
async function operate(c, b, commit) {
  const id = b.provider;
  const changes = [];
  if (b.action === 'snapshot') return [{ section: 'Complete configuration and catalogue' }];
  if (b.action === 'restore') return restore(c, b, commit);
  check(providers.has(id), 'Choose a provider.');
  const p = await one(c, 'select * from cafe_ops.dp_providers where id=$1', [id]);
  if (b.action === 'settings') {
    const s = {
      enabled: bool(b.enabled),
      minutes: int(b.minutes),
      stale: int(b.stale, 1, 720),
      low: int(b.low),
      rise: int(b.rise, 0, 100000),
      fee: int(b.fee, 0, 20000000),
      auth: id === '247api' ? b.auth : 'Bearer',
    };
    check([0, 15, 30, 60, 360, 720, 1440].includes(s.minutes));
    if (id === '247api') {
      check(paths.includes(b.path) && ['Token', 'Bearer'].includes(b.auth));
      s.path = b.path;
    }
    const reset = s.auth !== p.settings.auth || s.path !== p.settings.path;
    check(
      !s.enabled || (verified(p) && !reset),
      'Save disabled and complete an authenticated sync before enabling.',
    );
    if (commit) await settings(c, id, s, p.settings);
    return [{ before: p.settings, after: s, requiresReapproval: reset || s.fee !== p.settings.fee }];
  }
  if (b.action === 'gate') {
    const net = int(b.network, 0, 4),
      cat = text(b.category, 140, 0);
    check(net || cat);
    const blocked = bool(b.blocked);
    const targets = await rows(
      c,
      `select id,blocked,active from cafe_ops.dp_plans where provider=$1 and ($2=0 or network=$2) and ($3='' or category=$3) order by id`,
      [id, net, cat],
    );
    check(targets.length, 'No matches');
    if (commit)
      await c.query(
        'insert into cafe_ops.dp_gates values($1,$2,$3,$4) on conflict(provider,network,category) do update set blocked=excluded.blocked',
        [id, net, cat, blocked],
      );
    return [{ network: net, category: cat, blocked, targets }];
  }
  const rules = await rows(
    c,
    'select * from cafe_ops.dp_rules where enabled and provider=$1 order by seq desc',
    [id],
  );
  if (b.action === 'retire') {
    const rule = rules.find((r) => r.seq === b.seq);
    check(rule, 'No active rule');
    if (commit) await c.query('update cafe_ops.dp_rules set enabled=false where seq=$1', [rule.seq]);
    return [{ retire: rule, keepPrices: true }];
  }
  const ruleAction = ['rule', 'reprice'].includes(b.action),
    filter = ruleAction ? scope(b) : { provider: id, ids: selection(b.ids) };
  const all = await rows(c, 'select * from cafe_ops.dp_plans where provider=$1 order by id', [id]);
  const plans = all.filter((r) => match(filter, r));
  check(
    plans.length > 0 && (!filter.ids || filter.ids.length === plans.length),
    'Select matching plan IDs from this provider.',
  );
  if (b.action === 'rule') {
    const channel = b.channel;
    check(['web', 'api'].includes(channel));
    const proposed = { ...filter, channel, formula: formula(b), seq: (rules[0]?.seq || 0) + 1 };
    if (commit) {
      const t = await one(
        c,
        'insert into cafe_ops.dp_rules(provider,scope,network,category,ids,channel,formula) values($1,$2,$3,$4,$5,$6,$7) returning seq',
        [id, filter.scope, filter.network, filter.category, filter.ids, channel, proposed.formula],
      );
      proposed.seq = t.seq;
    }
    rules.unshift(proposed);
    changes.push({ policy: { ...proposed, seq: 'new' } });
  }
  if (['cost', 'edit', 'custom', 'override', 'link'].includes(b.action))
    check(plans.length === 1, 'Select exactly one plan.');
  for (const r of plans) {
    const v = {};
    if (b.action === 'publish') {
      check(
        p.settings.enabled && verified(p) && !r.stale && !r.blocked && r.available && !r.missing,
        'Enable the synced provider and check network availability first.',
      );
      check(
        r.cost && r.verified_at && r.web && r.api && r.worst >= 0,
        'Confirm the cost and both selling prices. Bulk publish does not allow losses.',
      );
      Object.assign(v, { approved: true, active: true });
    } else if (b.action === 'cost') {
      check(verified(p) && !r.stale && r.available && !r.missing, 'Refresh the provider first.');
      check(['quote', 'telecom', 'actual'].includes(b.basis));
      const amount = price(b.amount);
      if (b.basis !== 'actual') check(amount === r[b.basis], 'Amount must equal the selected price.');
      check(b.attest === true, 'Confirm independent cost verification.');
      const evidence = text(b.evidence, 240, 6);
      if (/^D[0-9a-f]{32}$/.test(evidence)) {
        const receipt = await one(
          c,
          `select x.actual from cafe_ops.dp_orders o join cafe_ops.dp_checks x using(reference) where reference=$1 and sid=$2 and state='delivered' and o.snapshot->'metadata'=$3::jsonb`,
          [evidence, r.sid, r.metadata],
        );
        const proof = await one(
          c,
          `select details from cafe_ops.dp_events where kind='debit-proof' and id=$1 and details->>'reference'=$2 and details->'metadata'=$3::jsonb order by seq desc limit 1`,
          [r.id, evidence, r.metadata],
        );
        check(
          receipt?.actual === amount || proof?.details.actual === amount,
          'Reference does not prove this plan and amount.',
        );
      }

      const shared = all.filter((a) => a.sid === r.sid).map((a) => a.id);
      changes.push({ shared, previous: r.cost, basis: b.basis, amount, evidence, disablesAllLinked: true });
      if (commit) {
        await c.query(
          `update cafe_ops.dp_sources set basis=$2,actual=$3,evidence=$4,verified_at=now(),increased=false where sid=$1`,
          [r.sid, b.basis, amount, evidence],
        );
        await event(c, 'cost-evidence', b.actor, b.reason, id, r.id, {
          amount,
          evidence,
          previous: r.cost,
          basis: b.basis,
        });
        await c.query(
          'update cafe_ops.dp_catalogue set approved=false,active=false,loss_reason=null,updated=now() where id=any($1)',
          [shared],
        );
        for (const flagged of await rows(
          c,
          `select id,profit,worst from cafe_ops.dp_plans where sid=$1 and profit in ('loss','low','zero')`,
          [r.sid],
        ))
          await event(c, 'alert', b.actor, flagged.profit, id, flagged.id, { net: flagged.worst });
      }
      continue;
    } else if (b.action === 'custom') {
      check(r.cost && r.available && !r.stale && verified(p), 'Verify source cost first.');
      const name = text(b.name),
        description = text(b.description || '', 500, 0);
      changes.push({ linked: r.id, name, description, active: false });
      if (commit) {
        const t = await one(
          c,
          'insert into cafe_ops.dp_catalogue(name,description,custom) values($1,$2,true) returning id',
          [name, description],
        );
        await c.query('insert into cafe_ops.dp_routes values($1,$2)', [t.id, r.sid]);
        changes.at(-1).created = t.id;
      }
      continue;
    } else if (b.action === 'link') {
      const t = all.find((a) => a.id === b.target);
      check(
        r.custom &&
          t?.cost &&
          t.available &&
          verified(p) &&
          !t.stale &&
          ['network', 'category', 'validity', 'volume'].every((k) => r[k] === t[k]) &&
          ['sim', 'wallet', 'device', 'description'].every((k) => r.metadata[k] === t.metadata[k]) &&
          b.confirmEquivalent === true,
        'Only verified, equivalent routes for custom plans.',
      );
      changes.push({ id: r.id, before: r.sid, after: t.sid });
      if (commit) await c.query('update cafe_ops.dp_routes set sid=$2 where id=$1', [r.id, t.sid]);
      Object.assign(v, { active: false, approved: false, loss_reason: null });
    } else if (b.action === 'edit') {
      Object.assign(v, {
        name: text(b.name),
        notes: text(b.notes || '', 800, 0),
        description: text(b.description || '', 500, 0),
        priority: int(b.priority, 0, 999999),
        fee: int(b.fee, 0, 20000000),
      });
      for (const ch of ['web', 'api']) {
        v['manual_' + ch] = bool(b['manual_' + ch]);
        if (v['manual_' + ch]) v[ch] = price(b[ch]);
      }
      Object.assign(v, { loss_reason: null, approved: false, active: false });
    } else if (ruleAction) {
      for (const ch of b.action === 'rule' ? [b.channel] : ['web', 'api']) {
        const rule = controlling(rules, r, ch);
        if (
          !rule ||
          r['manual_' + ch] ||
          !r.cost ||
          r.stale ||
          !verified(p) ||
          (b.action === 'rule' && rule !== rules[0])
        )
          continue;
        const value = price(calculate(r.cost, r.fees, rule.formula).amount);
        if (value !== r[ch]) v[ch] = value;
      }
      if (v.api || v.web) Object.assign(v, { active: false, approved: false, loss_reason: null });
    } else if (b.action === 'override') {
      check(
        r.profit === 'loss' && b.acceptLoss === true && b.reason.length >= 15,
        'Explicitly confirm loss with a detailed reason.',
      );
      Object.assign(v, { loss_reason: b.reason, active: false, approved: false });
    } else if (['approve', 'enable'].includes(b.action)) {
      check(
        verified(p) && r.available && !r.stale && r.cost && r.api && r.web && (r.worst >= 0 || r.loss_reason),
        'Verify availability, cost, prices and loss protection first.',
      );
      if (b.action === 'enable') {
        check(r.approved, 'Approve selected plans first.');
        v.active = true;
      } else v.approved = true;
    } else if (b.action === 'disable') v.active = false;
    else check(false, 'Unknown operation.');
    const projected = { ...r, fees: r.fees - r.fee + (v.fee ?? r.fee) };
    changes.push({
      id: r.id,
      name: r.name,
      before: { ...pick(r, Object.keys(v)), ...projection(r, {}) },
      after: { ...v, ...projection(projected, v) },
      ...(ruleAction
        ? {
            controls: ['web', 'api'].map((ch) =>
              r['manual_' + ch] ? 'manual' : controlling(rules, r, ch)?.scope || 'none',
            ),
            cost: r.cost,
          }
        : {}),
    });
    if (commit && Object.keys(v).length) {
      await save(c, r.id, v);
      const a = await one(c, 'select profit,worst from cafe_ops.dp_plans where id=$1', [r.id]);
      if (['loss', 'zero', 'low'].includes(a.profit))
        await event(c, 'alert', b.actor, a.profit, id, r.id, { net: a.worst });
    }
  }
  return changes;
}
async function manage(pool, actor, input, commit = false) {
  const { token, ...b } = input;
  b.actor = actor;
  b.reason = reason(b.reason);
  return atomic(pool, async (c) => {
    const rev = await revision(c, commit ? 'for update' : 'for share');
    const changes = await operate(c, b, false);
    const digest = createHash('sha256').update(JSON.stringify({ rev, b, changes })).digest('hex');
    if (!commit) return { rev, token: digest, changes };
    check(digest === token, 'Catalogue or request changed. Preview again.', 409);
    const snap = await backup(
      c,
      actor,
      (b.action === 'snapshot' ? '' : 'Before ' + b.action + ' · ') + b.reason,
    );
    const result = await operate(c, b, true);
    await event(c, b.action, actor, b.reason, b.provider || null, null, {
      backup: snap.seq,
      changes: result,
    });
    await bump(c);
    return { snapshot: snap.seq, affected: result.length };
  });
}
module.exports = { manage };
