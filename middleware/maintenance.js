/* ═══════════════════════════════════════════════════════════════════
   MAINTENANCE MIDDLEWARE
   Checks if the requested page is under maintenance
   ═══════════════════════════════════════════════════════════════════ */

const { pool } = require('../db');
const path = require('path');
const fs = require('fs/promises');

const maintenanceMiddleware = async (req, res, next) => {
  try {
    // Skip for API routes, admin routes, static assets, auth routes
    const skipPaths = [
      '/api/', '/admin', '/login', '/register', '/logout',
      '/forgot', '/reset/', '/healthz', '/keep-alive',
      '/maintenance', '/CSS/', '/js/', '/images/', '/fonts/',
      '/favicon', '.css', '.js', '.png', '.jpg', '.jpeg',
      '.gif', '.svg', '.woff', '.woff2', '.ttf', '.ico'
    ];

    const reqPath = req.path.toLowerCase();
    if (skipPaths.some(skip => reqPath.includes(skip.toLowerCase()))) {
      return next();
    }

    // Get current page path
    const pagePath = req.path;

    // Check if this specific page OR global (*) is under maintenance
    const { rows } = await pool.query(
      `SELECT * FROM maintenance 
       WHERE is_active = true 
       AND (page_path = $1 OR page_path = '*')
       ORDER BY 
         CASE WHEN page_path = $1 THEN 0 ELSE 1 END
       LIMIT 1`,
      [pagePath]
    );

    if (rows.length === 0) {
      return next();
    }

    const maintenance = rows[0];

    // Check if maintenance has expired
    if (maintenance.end_time && new Date(maintenance.end_time) <= new Date()) {
      // Auto-deactivate expired maintenance
      await pool.query(
        'UPDATE maintenance SET is_active = false, updated_at = NOW() WHERE id = $1',
        [maintenance.id]
      );
      return next();
    }

    // Check if current user is exempted
    const user = req.session?.user;
    if (user && maintenance.exempted_users && maintenance.exempted_users.length > 0) {
      const isExempted = maintenance.exempted_users.some(exempted => {
        const ex = (exempted || '').trim().toLowerCase();
        const userUid = (user.uid || '').toString().toLowerCase();
        const userEmail = (user.email || '').toLowerCase();
        return ex === userUid || ex === userEmail;
      });

      if (isExempted) {
        return next();
      }
    }

    // Redirect to maintenance page
    const maintenancePage = `/maintenance?page=${encodeURIComponent(pagePath)}`;
    
    // For AJAX/JSON requests
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(503).json({
        success: false,
        code: 'MAINTENANCE',
        message: maintenance.message || 'This page is currently under maintenance',
        page: pagePath,
        end_time: maintenance.end_time
      });
    }

    // For HTML requests - redirect to maintenance page
    return res.redirect(maintenancePage);

  } catch (err) {
    console.error('Maintenance middleware error:', err);
    // On error, let the request through (don't block users)
    next();
  }
};

module.exports = maintenanceMiddleware;
