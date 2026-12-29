// server/pricing/services/sync-scheduler.js
'use strict';

let cron;
try {
  cron = require('node-cron');
} catch (e) {
  console.warn('[sync-scheduler] Warning: node-cron is not installed. Auto-sync scheduling is disabled.');
  cron = null;
}

const {
  syncAllProviders,
  getProvidersOnlineStatus,
  runHealthChecks,
  pruneOldSnapshots
} = require('./plan-sync.service');

const { SYNC_SETTINGS } = require('../config');

// ─── Logger Helpers ─────────────────────────────────────
function log(...args)  { console.log(`[sync-scheduler] ${new Date().toISOString()}`, ...args); }
function warn(...args) { console.warn(`[sync-scheduler] ${new Date().toISOString()}`, ...args); }
function err(...args)  { console.error(`[sync-scheduler] ${new Date().toISOString()}`, ...args); }

// ─── Scheduler State ────────────────────────────────────
const state = {
  isRunning:       false,
  lastRunAt:       null,
  lastRunResult:   null,
  lastPingAt:      null,
  totalRunCount:   0,
  cronJob:         null,
  pingCronJob:     null,
  startedAt:       null,
  isStarted:       false
};

function buildCronExpression(intervalHours) {
  const h = Math.max(1, Math.min(24, Math.round(intervalHours)));
  if (h === 1)  return '0 * * * *';           // every hour
  if (h === 24) return '0 0 * * *';           // every day at midnight
  return `0 */${h} * * *`;                    // every N hours
}

// ═══════════════════════════════════════════════════════
//  MAIN SYNC JOB (Runs on active cron scheduler)
// ═══════════════════════════════════════════════════════
async function runSyncJob() {
  if (state.isRunning) {
    warn('Sync already running — skipping schedule loop to prevent overlaps.');
    return;
  }

  state.isRunning = true;
  state.totalRunCount++;

  const runStart = Date.now();
  log(`━━━ Auto-Sync Job #${state.totalRunCount} starting ━━━`);

  try {
    // 1. Check provider online status
    log('Step 1: Pinging provider endpoints...');
    try {
      const onlineStatus = await getProvidersOnlineStatus();
      for (const [provider, status] of Object.entries(onlineStatus)) {
        if (status.online) {
          log(`  ${provider}: ✅ Online (${status.latencyMs}ms)`);
        } else {
          warn(`  ${provider}: ❌ Offline — ${status.error}`);
        }
      }
      state.lastPingAt = new Date();
    } catch (pingErr) {
      warn('Pings failed:', pingErr.message);
    }

    // 2. Sync all provider prices
    log('Step 2: Syncing active provider prices...');
    const syncResult = await syncAllProviders({ triggerType: 'scheduler' });
    state.lastRunResult = syncResult;

    // Log individual provider outputs
    if (syncResult.results) {
      for (const [provider, res] of Object.entries(syncResult.results)) {
        if (res.success) {
          log(`  ${provider}: Checked=${res.summary?.total_provider_plans} Matched=${res.summary?.matched} Changed=${res.summary?.price_changed}`);
        } else {
          warn(`  ${provider}: Sync Failed — ${res.error || 'Unknown error'}`);
        }
      }
    }

    // 3. Run pricing diagnostics
    log('Step 3: Calculating plan warnings...');
    try {
      const health = await runHealthChecks();
      if (health.total_plans_with_warnings > 0) {
        warn(`  Health: ${health.total_plans_with_warnings} plans flagged with active warnings`);
      } else {
        log(`  Health: All database pricing configurations verified ✅`);
      }
    } catch (healthErr) {
      warn('Diagnostics calculations failed:', healthErr.message);
    }

    // 4. Prune old bulk action snapshots
    log('Step 4: Pruning old snapshots...');
    try {
      const pruned = await pruneOldSnapshots(10); // Keep last 10 snapshots
      if (pruned > 0) {
        log(`  Pruned ${pruned} old bulk action snapshots`);
      }
    } catch (pruneErr) {
      warn('Snapshot pruning failed:', pruneErr.message);
    }

    const duration = Date.now() - runStart;
    state.lastRunAt = new Date();
    log(`━━━ Auto-Sync Job #${state.totalRunCount} completed in ${(duration / 1000).toFixed(1)}s ━━━`);
  } catch (e) {
    err(`Sync job #${state.totalRunCount} failed unexpectedly:`, e.message);
  } finally {
    state.isRunning = false;
  }
}

// ═══════════════════════════════════════════════════════
//  START SCHEDULER
// ═══════════════════════════════════════════════════════
function start() {
  if (state.isStarted) {
    warn('Scheduler already active.');
    return;
  }

  if (!cron) {
    err('Scheduler cannot start because node-cron is missing.');
    return;
  }

  const intervalHours = SYNC_SETTINGS.intervalHours || 5;
  const cronExpr = buildCronExpression(intervalHours);

  log(`Initializing scheduler: interval: ${intervalHours} hours.`);
  log(`Cron expression: "${cronExpr}"`);

  // Main sync schedule
  state.cronJob = cron.schedule(cronExpr, () => {
    runSyncJob().catch(e => err('Unhandled runSyncJob crash:', e.message));
  }, {
    scheduled: true,
    timezone: process.env.TZ || 'Africa/Lagos'
  });

  // Background ping loop (every 30 minutes)
  state.pingCronJob = cron.schedule('*/30 * * * *', () => {
    getProvidersOnlineStatus().catch(e => warn('Background ping process failed:', e.message));
  }, {
    scheduled: true,
    timezone: process.env.TZ || 'Africa/Lagos'
  });

  state.isStarted = true;
  state.startedAt = new Date();
  log(`Scheduler successfully started ✅`);

  // Run initial sync on startup
  const runOnStartup = String(process.env.SYNC_RUN_ON_STARTUP || 'true').toLowerCase() === 'true';
  if (runOnStartup) {
    log('Running initial sync in background in 15 seconds...');
    setTimeout(() => {
      runSyncJob().catch(e => err('Startup sync failure:', e.message));
    }, 15000);
  }
}

// ═══════════════════════════════════════════════════════
//  STOP SCHEDULER
// ═══════════════════════════════════════════════════════
function stop() {
  if (!state.isStarted) return;
  if (state.cronJob) { state.cronJob.destroy(); state.cronJob = null; }
  if (state.pingCronJob) { state.pingCronJob.destroy(); state.pingCronJob = null; }
  state.isStarted = false;
  log('Scheduler stopped.');
}

// ═══════════════════════════════════════════════════════
//  MANUAL TRIGGER PIPELINE
// ═══════════════════════════════════════════════════════
async function triggerManualSync(options = {}) {
  if (state.isRunning) {
    throw new Error('A sync is already active. Please let it finish.');
  }

  log('Manual sync execution triggered.');

  if (options.background) {
    runSyncJob().catch(e => err('Background sync failure:', e.message));
    return { success: true, message: 'Sync started in background.' };
  }

  await runSyncJob();
  return { success: true, message: 'Sync completed successfully.' };
}

// ─── Auto-Start Scheduler ───────────────────────────────
const autoStart = String(process.env.SYNC_AUTO_START || 'true').toLowerCase() !== 'false';
if (autoStart && require('../../../lib/jobs')) {
  setImmediate(() => {
    try {
      start();
    } catch (e) {
      err('Auto-start initialization failed:', e.message);
    }
  });
}

module.exports = {
  start,
  stop,
  triggerManual: triggerManualSync,
  runSyncJob
};
