'use strict';
// One clock for existing reserve jobs and event delivery. Keep service-specific row locks,
// leases, expiry and claim rules. These tasks never consume the generic settlement queue.
const services = new Map();
function register(name, period, execute) {
  if (services.has(name)) throw Error('Service already registered: ' + name);
  services.set(name, {
    name,
    period,
    execute,
    busy: false,
    due: Date.now() + period,
    last: null,
    error: false,
  });
}
async function run(task, now) {
  if (task.busy || task.due > now) return;
  task.busy = true;
  task.due = now + task.period;
  try {
    await task.execute();
    task.error = false;
  } catch {
    task.error = true;
    console.error('[Settlement] service task failed', task.name);
  } finally {
    task.last = new Date();
    task.busy = false;
  }
}
function tick(now = Date.now()) {
  return Promise.all([...services.values()].map((t) => run(t, now)));
}
function summary() {
  return [...services.values()].map(({ name, last, busy, error }) => ({ name, last, busy, error }));
}
module.exports = { register, tick, summary };
