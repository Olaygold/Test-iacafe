/**
 * IA-Café Admin Push Notification Routes
 * Advanced targeting, automation, and analytics
 */

const express = require('express');
const router = express.Router();
const webpush = require('web-push');
const { pool } = require('../db');

// Initialize VAPID
if(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT) webpush.setVapidDetails(
  process.env.VAPID_SUBJECT,
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

// Middleware to check admin
const requireAdmin = (req, res, next) => {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(403).json({ success: false, msg: 'Admin access required' });
  }
  next();
};

/**
 * GET /api/admin/push/dashboard
 * Get push notification dashboard stats
 */
router.get('/dashboard', requireAdmin, async (req, res) => {
  try {
    // Total subscribers
    const totalSub = await pool.query('SELECT COUNT(*) FROM push_subscriptions');
    
    // By segment
    const bySegment = await pool.query(`
      SELECT segment, COUNT(*) as count 
      FROM push_subscriptions 
      GROUP BY segment
    `);
    
    // By platform
    const byPlatform = await pool.query(`
      SELECT platform, COUNT(*) as count 
      FROM push_subscriptions 
      GROUP BY platform
    `);
    
    // Recent deliveries (last 24h)
    const recent = await pool.query(`
      SELECT COUNT(*) as count 
      FROM push_logs 
      WHERE created_at > NOW() - INTERVAL '24 hours'
    `);
    
    // Automation rules count
    const automations = await pool.query('SELECT COUNT(*) FROM push_automation_rules WHERE active = true');

    res.json({
      success: true,
      stats: {
        total: parseInt(totalSub.rows[0].count),
        bySegment: bySegment.rows,
        byPlatform: byPlatform.rows,
        recentDeliveries: parseInt(recent.rows[0].count),
        activeAutomations: parseInt(automations.rows[0].count)
      }
    });
  } catch (error) {
    console.error('Dashboard error:', error);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * GET /api/admin/push/users
 * Search users with push subscriptions
 */
router.get('/users', requireAdmin, async (req, res) => {
  try {
    const { search, segment, limit = 50, offset = 0 } = req.query;
    
    let query = `
      SELECT 
        u.uid, 
        u.full_name, 
        u.email, 
        u.phone,
        u.balance,
        ps.endpoint,
        ps.segment as push_segment,
        ps.platform,
        ps.created_at as subscribed_at
      FROM users u
      LEFT JOIN push_subscriptions ps ON u.uid = ps.uid
      WHERE ps.endpoint IS NOT NULL
    `;
    
    const params = [];
    let paramCount = 0;
    
    if (search) {
      paramCount++;
      query += ` AND (u.full_name ILIKE $${paramCount} OR u.email ILIKE $${paramCount} OR u.phone ILIKE $${paramCount})`;
      params.push(`%${search}%`);
    }
    
    if (segment) {
      paramCount++;
      query += ` AND ps.segment = $${paramCount}`;
      params.push(segment);
    }
    
    query += ` ORDER BY ps.created_at DESC LIMIT $${++paramCount} OFFSET $${++paramCount}`;
    params.push(limit, offset);
    
    const { rows } = await pool.query(query, params);
    
    res.json({ success: true, users: rows });
  } catch (error) {
    console.error('Users search error:', error);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * POST /api/admin/push/send
 * Send notification with advanced targeting
 */
router.post('/send', requireAdmin, async (req, res) => {
  try {
    const {
      title,
      body,
      targetType, // 'all', 'segment', 'users', 'specific'
      segment,
      userIds,    // Array of uids
      url = '/dashboard',
      icon = '/icons/icon-192x192.png',
      image,      // Large image for notification
      actions = [], // [{action: 'open', title: 'View'}, {action: 'close', title: 'Dismiss'}]
      tag = 'admin',
      requireInteraction = false,
      urgent = false, // High priority
      schedule,     // ISO date for scheduled send
      saveAsTemplate // Boolean
    } = req.body;

    // Validate
    if (!title || !body) {
      return res.status(400).json({ success: false, msg: 'Title and body required' });
    }

    // Save template if requested
    if (saveAsTemplate) {
      await pool.query(
        `INSERT INTO push_templates (name, title, body, url, icon, actions, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [title, title, body, url, icon, JSON.stringify(actions), req.session.admin.email]
      );
    }

    // If scheduled, save to queue
    if (schedule) {
      const scheduleTime = new Date(schedule);
      await pool.query(
        `INSERT INTO push_queue (title, body, target_type, segment, user_ids, url, icon, image, actions, tag, require_interaction, urgent, scheduled_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [title, body, targetType, segment, userIds ? JSON.stringify(userIds) : null, url, icon, image, JSON.stringify(actions), tag, requireInteraction, urgent, scheduleTime, req.session.admin.email]
      );
      
      return res.json({
        success: true,
        msg: `Notification scheduled for ${scheduleTime.toLocaleString()}`,
        scheduled: true
      });
    }

    // Build target query
    let targetQuery = 'SELECT * FROM push_subscriptions WHERE 1=1';
    const targetParams = [];
    let paramIdx = 0;

    if (targetType === 'segment' && segment) {
      paramIdx++;
      targetQuery += ` AND segment = $${paramIdx}`;
      targetParams.push(segment);
    } else if (targetType === 'users' && userIds?.length > 0) {
      paramIdx++;
      targetQuery += ` AND uid = ANY($${paramIdx})`;
      targetParams.push(userIds);
    } else if (targetType === 'specific' && userIds?.length === 1) {
      paramIdx++;
      targetQuery += ` AND uid = $${paramIdx}`;
      targetParams.push(userIds[0]);
    }
    // 'all' = no filter

    const { rows: subscriptions } = await pool.query(targetQuery, targetParams);

    if (subscriptions.length === 0) {
      return res.status(404).json({ success: false, msg: 'No target subscribers found' });
    }

    const payload = JSON.stringify({
      title,
      body,
      icon,
      image,
      url,
      actions,
      tag,
      requireInteraction,
      urgent,
      sentAt: new Date().toISOString()
    });

    // Send notifications
    const results = await Promise.allSettled(
      subscriptions.map(async (sub) => {
        const pushSub = {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth }
        };

        try {
          await webpush.sendNotification(pushSub, payload);
          
          // Log successful delivery
          await pool.query(
            `INSERT INTO push_logs (endpoint, uid, title, body, status, sent_by)
             VALUES ($1, $2, $3, $4, 'delivered', $5)`,
            [sub.endpoint, sub.uid, title, body, req.session.admin.email]
          );
          
          return { success: true, endpoint: sub.endpoint };
        } catch (err) {
          const status = err.statusCode;
          
          // Log failure
          await pool.query(
            `INSERT INTO push_logs (endpoint, uid, title, body, status, error, sent_by)
             VALUES ($1, $2, $3, $4, 'failed', $5, $6)`,
            [sub.endpoint, sub.uid, title, body, err.message, req.session.admin.email]
          );

          // Remove expired subscriptions
          if (status === 404 || status === 410) {
            await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]);
            return { success: false, endpoint: sub.endpoint, reason: 'expired_removed' };
          }
          
          return { success: false, endpoint: sub.endpoint, reason: err.message };
        }
      })
    );

    const successful = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
    const failed = results.filter(r => r.status === 'rejected' || !r.value?.success).length;
    const expired = results.filter(r => r.value?.reason === 'expired_removed').length;

    res.json({
      success: true,
      sent: successful,
      failed: failed,
      expired_removed: expired,
      total: subscriptions.length,
      targetType,
      segment: segment || null
    });

  } catch (error) {
    console.error('Send error:', error);
    res.status(500).json({ success: false, msg: 'Failed to send notifications' });
  }
});

/**
 * GET /api/admin/push/templates
 * Get saved templates
 */
router.get('/templates', requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM push_templates ORDER BY created_at DESC'
    );
    res.json({ success: true, templates: rows });
  } catch (error) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * GET /api/admin/push/logs
 * Get delivery logs with pagination
 */
router.get('/logs', requireAdmin, async (req, res) => {
  try {
    const { limit = 100, offset = 0, status, dateFrom, dateTo } = req.query;
    
    let query = 'SELECT * FROM push_logs WHERE 1=1';
    const params = [];
    let paramCount = 0;
    
    if (status) {
      paramCount++;
      query += ` AND status = $${paramCount}`;
      params.push(status);
    }
    
    if (dateFrom) {
      paramCount++;
      query += ` AND created_at >= $${paramCount}`;
      params.push(dateFrom);
    }
    
    if (dateTo) {
      paramCount++;
      query += ` AND created_at <= $${paramCount}`;
      params.push(dateTo);
    }
    
    query += ` ORDER BY created_at DESC LIMIT $${++paramCount} OFFSET $${++paramCount}`;
    params.push(limit, offset);
    
    const { rows } = await pool.query(query, params);
    
    // Get stats
    const stats = await pool.query(`
      SELECT 
        status,
        COUNT(*) as count
      FROM push_logs
      WHERE created_at > NOW() - INTERVAL '7 days'
      GROUP BY status
    `);
    
    res.json({ success: true, logs: rows, stats: stats.rows });
  } catch (error) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * POST /api/admin/push/automation
 * Create automation rule
 */
router.post('/automation', requireAdmin, async (req, res) => {
  try {
    const {
      name,
      triggerType, // 'order_completed', 'order_failed', 'low_balance', 'first_purchase', 'abandoned_cart', 'scheduled'
      triggerCondition, // JSON condition
      title,
      body,
      url,
      delayMinutes = 0,
      active = true
    } = req.body;

    const { rows } = await pool.query(
      `INSERT INTO push_automation_rules 
       (name, trigger_type, trigger_condition, title, body, url, delay_minutes, active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [name, triggerType, JSON.stringify(triggerCondition), title, body, url, delayMinutes, active, req.session.admin.email]
    );

    res.json({ 
      success: true, 
      msg: 'Automation rule created',
      ruleId: rows[0].id 
    });
  } catch (error) {
    console.error('Automation create error:', error);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * GET /api/admin/push/automation
 * List automation rules
 */
router.get('/automation', requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM push_automation_rules ORDER BY created_at DESC'
    );
    res.json({ success: true, rules: rows });
  } catch (error) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * PUT /api/admin/push/automation/:id/toggle
 * Enable/disable automation
 */
router.put('/automation/:id/toggle', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { active } = req.body;
    
    await pool.query(
      'UPDATE push_automation_rules SET active = $1 WHERE id = $2',
      [active, id]
    );
    
    res.json({ success: true, msg: `Automation ${active ? 'enabled' : 'disabled'}` });
  } catch (error) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * DELETE /api/admin/push/automation/:id
 * Delete automation rule
 */
router.delete('/automation/:id', requireAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM push_automation_rules WHERE id = $1', [req.params.id]);
    res.json({ success: true, msg: 'Automation deleted' });
  } catch (error) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
