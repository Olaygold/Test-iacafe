// Enable only in the dedicated scheduler instance, never implicitly at import.
module.exports = process.env.JOBS_ENABLED === 'true' && process.env.NODE_ENV !== 'test';
