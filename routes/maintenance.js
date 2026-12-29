/* ═══════════════════════════════════════════════════════════════════
   MAINTENANCE ROUTES
   Public: Get maintenance status
   Admin: Manage maintenance for all pages
   ═══════════════════════════════════════════════════════════════════ */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs/promises');
const { pool } = require('../db');

/* ─────────────────────────────────────────────
   PUBLIC ROUTES
   ───────────────────────────────────────────── */

// Get maintenance status for a specific page
router.get('/status', async (req, res) => {
  try {
    const page = req.query.page || '/';

    const { rows } = await pool.query(
      `SELECT page_path, message, info_message, start_time, end_time, 
              duration_minutes, is_active
       FROM maintenance 
       WHERE is_active = true 
       AND (page_path = $1 OR page_path = '*')
       ORDER BY 
         CASE WHEN page_path = $1 THEN 0 ELSE 1 END
       LIMIT 1`,
      [page]
    );

    if (rows.length === 0) {
      return res.json({ success: true, maintenance: null });
    }

    const m = rows[0];

    // Check if expired
    if (m.end_time && new Date(m.end_time) <= new Date()) {
      await pool.query(
        'UPDATE maintenance SET is_active = false, updated_at = NOW() WHERE page_path = $1',
        [m.page_path]
      );
      return res.json({ success: true, maintenance: null });
    }

    res.json({
      success: true,
      maintenance: {
        page_path: m.page_path,
        message: m.message,
        info_message: m.info_message,
        start_time: m.start_time,
        end_time: m.end_time,
        is_active: m.is_active
      }
    });

  } catch (err) {
    console.error('Maintenance status error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Check user balance during maintenance
router.get('/balance', async (req, res) => {
  try {
    if (!req.session?.user) {
      return res.json({ success: false, message: 'Not logged in' });
    }

    const { rows } = await pool.query(
      'SELECT balance FROM users WHERE uid = $1',
      [req.session.user.uid]
    );

    if (rows.length === 0) {
      return res.json({ success: false, message: 'User not found' });
    }

    res.json({ success: true, balance: rows[0].balance });

  } catch (err) {
    console.error('Balance check error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

/* ─────────────────────────────────────────────
   ADMIN ROUTES
   ───────────────────────────────────────────── */

// Admin auth check helper
const requireAdmin = (req, res, next) => {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, message: 'Admin access required' });
  }
  next();
};

// Get all pages from public folder
router.get('/pages', requireAdmin, async (req, res) => {
  try {
    const publicDir = path.join(__dirname, '..', 'public');
    const pages = [];

    // Scan public directory for HTML files
    async function scanDir(dir, prefix = '') {
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });

        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);

          // Skip certain directories
          const skipDirs = ['CSS', 'js', 'images', 'fonts', 'assets', 
                           'node_modules', 'docs', 'components'];
          
          if (entry.isDirectory() && !skipDirs.includes(entry.name)) {
            await scanDir(fullPath, `${prefix}/${entry.name}`);
          }

          if (entry.isFile() && entry.name.endsWith('.html')) {
            // Convert filename to route path
            let pagePath;
            if (entry.name === 'index.html') {
              pagePath = prefix || '/';
            } else {
              pagePath = `${prefix}/${entry.name.replace('.html', '')}`;
            }
            
            // Skip maintenance page itself and some system pages
            const skipPages = ['/maintenance', '/404', '/500'];
            if (!skipPages.includes(pagePath)) {
              pages.push(pagePath);
            }
          }
        }
      } catch (err) {
        console.error(`Error scanning ${dir}:`, err.message);
      }
    }

    await scanDir(publicDir);

    // Sort pages alphabetically
    pages.sort();

    res.json({ success: true, pages });

  } catch (err) {
    console.error('Pages scan error:', err);
    res.status(500).json({ success: false, message: 'Failed to scan pages' });
  }
});

// Get all maintenance entries
router.get('/list', requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, page_path, is_active, message, info_message, 
              start_time, end_time, duration_minutes, 
              exempted_users, created_at, updated_at
       FROM maintenance 
       ORDER BY is_active DESC, updated_at DESC`
    );

    // Auto-deactivate expired ones
    const now = new Date();
    for (const row of rows) {
      if (row.is_active && row.end_time && new Date(row.end_time) <= now) {
        await pool.query(
          'UPDATE maintenance SET is_active = false, updated_at = NOW() WHERE id = $1',
          [row.id]
        );
        row.is_active = false;
      }
    }

    res.json({ success: true, maintenance: rows });

  } catch (err) {
    console.error('Maintenance list error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Set maintenance for a page
router.post('/set', requireAdmin, async (req, res) => {
  try {
    const { 
      page_path, 
      duration_minutes = 0, 
      message, 
      info_message, 
      exempted_users = [] 
    } = req.body;

    if (!page_path) {
      return res.status(400).json({ success: false, message: 'Page path is required' });
    }

    // Calculate end time
    let endTime = null;
    const duration = parseInt(duration_minutes) || 0;
    if (duration > 0) {
      endTime = new Date(Date.now() + duration * 60 * 1000);
    }

    // Default messages
    const defaultMessage = 'We are currently performing scheduled maintenance to improve your experience. We will be back online shortly!';
    const defaultInfo = 'Our team is working hard to bring you new features and improvements. Your data is safe.';

    // If global (*), handle specially
    if (page_path === '*') {
      // Upsert global maintenance
      await pool.query(
        `INSERT INTO maintenance (page_path, is_active, message, info_message, 
         start_time, end_time, duration_minutes, exempted_users, updated_at)
         VALUES ($1, true, $2, $3, NOW(), $4, $5, $6, NOW())
         ON CONFLICT (page_path) 
         DO UPDATE SET 
           is_active = true,
           message = EXCLUDED.message,
           info_message = EXCLUDED.info_message,
           start_time = NOW(),
           end_time = EXCLUDED.end_time,
           duration_minutes = EXCLUDED.duration_minutes,
           exempted_users = EXCLUDED.exempted_users,
           updated_at = NOW()`,
        [
          '*',
          message || defaultMessage,
          info_message || defaultInfo,
          endTime,
          duration,
          exempted_users
        ]
      );

      return res.json({ 
        success: true, 
        message: 'Global maintenance enabled!',
        end_time: endTime
      });
    }

    // Upsert specific page maintenance
    await pool.query(
      `INSERT INTO maintenance (page_path, is_active, message, info_message, 
       start_time, end_time, duration_minutes, exempted_users, updated_at)
       VALUES ($1, true, $2, $3, NOW(), $4, $5, $6, NOW())
       ON CONFLICT (page_path) 
       DO UPDATE SET 
         is_active = true,
         message = EXCLUDED.message,
         info_message = EXCLUDED.info_message,
         start_time = NOW(),
         end_time = EXCLUDED.end_time,
         duration_minutes = EXCLUDED.duration_minutes,
         exempted_users = EXCLUDED.exempted_users,
         updated_at = NOW()`,
      [
        page_path,
        message || defaultMessage,
        info_message || defaultInfo,
        endTime,
        duration,
        exempted_users
      ]
    );

    res.json({ 
      success: true, 
      message: `Maintenance enabled for ${page_path}`,
      end_time: endTime
    });

  } catch (err) {
    console.error('Set maintenance error:', err);
    res.status(500).json({ success: false, message: 'Failed to set maintenance' });
  }
});

// Clear maintenance for a specific page
router.post('/clear', requireAdmin, async (req, res) => {
  try {
    const { page_path } = req.body;

    if (!page_path) {
      return res.status(400).json({ success: false, message: 'Page path required' });
    }

    await pool.query(
      'UPDATE maintenance SET is_active = false, updated_at = NOW() WHERE page_path = $1',
      [page_path]
    );

    res.json({ 
      success: true, 
      message: `Maintenance cleared for ${page_path}` 
    });

  } catch (err) {
    console.error('Clear maintenance error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Clear ALL maintenance
router.post('/clear-all', requireAdmin, async (req, res) => {
  try {
    await pool.query(
      'UPDATE maintenance SET is_active = false, updated_at = NOW() WHERE is_active = true'
    );

    res.json({ 
      success: true, 
      message: 'All maintenance cleared!' 
    });

  } catch (err) {
    console.error('Clear all error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Update maintenance (edit exempted users, message, duration)
router.post('/update', requireAdmin, async (req, res) => {
  try {
    const { 
      page_path, 
      message, 
      info_message, 
      duration_minutes, 
      exempted_users,
      is_active 
    } = req.body;

    if (!page_path) {
      return res.status(400).json({ success: false, message: 'Page path required' });
    }

    // Build dynamic update
    const updates = [];
    const values = [];
    let paramIndex = 1;

    if (message !== undefined) {
      updates.push(`message = $${paramIndex++}`);
      values.push(message);
    }

    if (info_message !== undefined) {
      updates.push(`info_message = $${paramIndex++}`);
      values.push(info_message);
    }

    if (duration_minutes !== undefined) {
      const duration = parseInt(duration_minutes) || 0;
      let endTime = null;
      if (duration > 0) {
        endTime = new Date(Date.now() + duration * 60 * 1000);
      }
      updates.push(`duration_minutes = $${paramIndex++}`);
      values.push(duration);
      updates.push(`end_time = $${paramIndex++}`);
      values.push(endTime);
    }

    if (exempted_users !== undefined) {
      updates.push(`exempted_users = $${paramIndex++}`);
      values.push(exempted_users);
    }

    if (is_active !== undefined) {
      updates.push(`is_active = $${paramIndex++}`);
      values.push(is_active);
      if (is_active) {
        updates.push(`start_time = NOW()`);
      }
    }

    updates.push('updated_at = NOW()');
    values.push(page_path);

    if (updates.length <= 1) {
      return res.status(400).json({ success: false, message: 'Nothing to update' });
    }

    await pool.query(
      `UPDATE maintenance SET ${updates.join(', ')} WHERE page_path = $${paramIndex}`,
      values
    );

    res.json({ success: true, message: `Updated maintenance for ${page_path}` });

  } catch (err) {
    console.error('Update maintenance error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Delete maintenance entry completely
router.post('/delete', requireAdmin, async (req, res) => {
  try {
    const { page_path } = req.body;

    if (!page_path) {
      return res.status(400).json({ success: false, message: 'Page path required' });
    }

    await pool.query('DELETE FROM maintenance WHERE page_path = $1', [page_path]);

    res.json({ success: true, message: `Deleted maintenance for ${page_path}` });

  } catch (err) {
    console.error('Delete maintenance error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;
