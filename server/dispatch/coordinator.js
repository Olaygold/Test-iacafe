'use strict';
// A single scheduler for specialist adapters. A DB reservation spans replicas;
// a unique lease is renewed while the adapter runs. No pooled connection held idle.
const { randomUUID } = require('node:crypto');
const jobs = new Map();
function register(key, seconds, run) {
  if (!/^[a-z-]{2,36}$/.test(key) || !Number.isFinite(seconds) || seconds < 5 || typeof run !== 'function')
    throw Error('Invalid settlement adapter');
  if (!jobs.has(key)) jobs.set(key, { key, seconds, run });
}
let started = false,
  busy = false;
async function tick(background = false) {
  if (busy || !jobs.size) return;
  busy = true;
  try {
    const { pool, C, one } = require('./core');
    const cfg = await one(pool, `SELECT cooldown,now() AS clock FROM ${C} WHERE singleton`);
    if (!cfg) return;
    for (const job of jobs.values()) {
      const name = 'task:' + job.key,
        token = randomUUID();
      if (job.active) continue;
      if (Date.parse(cfg.cooldown?.[name]?.due) > new Date(cfg.clock).getTime()) continue;
      const claim = await one(
        pool,
        `UPDATE ${C} SET cooldown=jsonb_set(cooldown,ARRAY[$1::text],jsonb_build_object('lease',$2::text,'due',now()+interval '180 seconds','started',now())) WHERE singleton AND coalesce((cooldown->$1::text->>'due')::timestamptz,'-infinity')<=now() RETURNING singleton`,
        [name, token],
      );
      if (!claim) continue;
      const task = async () => {
        const renew = setInterval(
          () =>
            pool
              .query(
                `UPDATE ${C} SET cooldown=jsonb_set(cooldown,ARRAY[$1::text,'due'],to_jsonb(now()+interval '180 seconds')) WHERE singleton AND cooldown->$1::text->>'lease'=$2`,
                [name, token],
              )
              .catch(() => console.warn('[Settlement 04] adapter lease unavailable', job.key)),
          45000,
        );
        renew.unref();
        let ok = false;
        try {
          await job.run();
          ok = true;
        } catch (e) {
          console.warn('[Settlement 04]', job.key, e.code || 'incomplete');
        } finally {
          clearInterval(renew);
          await pool.query(
            `UPDATE ${C} SET cooldown=jsonb_set(cooldown,ARRAY[$1::text],jsonb_build_object('finished',now(),'ok',$3::boolean,'due',now()+$4::int*interval '1 second')) WHERE singleton AND cooldown->$1::text->>'lease'=$2`,
            [name, token, ok, job.seconds],
          );
        }
      };
      job.active = true;
      const running = task().finally(() => {
        job.active = false;
      });
      if (background)
        running.catch((e) =>
          console.warn('[Settlement 04] adapter unavailable', job.key, e.code || 'unknown'),
        );
      else await running;
      break;
    }
  } finally {
    busy = false;
  }
}
function start() {
  if (started) return;
  started = true;
  console.log('[IA Cafe] Settlement 04 • central worker started');
  const loop = async () => {
    try {
      await tick(true);
    } catch (e) {
      console.warn('[Settlement 04] schedule', e.code || 'unavailable');
    } finally {
      setTimeout(loop, 2500).unref();
    }
  };
  setTimeout(loop, 11000).unref();
}
module.exports = { start, register, tick };
