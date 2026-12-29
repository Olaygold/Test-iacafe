/**
 * IA-Café Push Notification Routes
 * Handles VAPID keys, subscriptions, and sending notifications
 */

const express = require('express');
const router = express.Router();
const webpush = require('web-push');
const { pool } = require('../db');

// Initialize VAPID with env vars
if(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT) webpush.setVapidDetails(
  process.env.VAPID_SUBJECT || 'mailto:support@iacafe.com.ng',
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

/**
 * GET /api/vapid-public-key
 * Returns VAPID public key for frontend subscription
 */
router.use(['/vapid-public-key','/subscribe','/send-notification'],(req,res,next)=>process.env.VAPID_PUBLIC_KEY&&process.env.VAPID_PRIVATE_KEY&&process.env.VAPID_SUBJECT?next():require('../lib/unavailable')(req,res));
router.get('/vapid-public-key', (req, res) => {
  res.json({ 
    publicKey: process.env.VAPID_PUBLIC_KEY 
  });
});

/**
 * POST /api/subscribe
 * Save push subscription to database
 */
router.post('/subscribe', async (req, res) => {
  try {
    const { subscription, segment, userAgent, platform, timestamp } = req.body;
    
    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ 
        success: false, 
        msg: 'Invalid subscription object' 
      });
    }

    const { endpoint, keys } = subscription;
    if(!require('../server/hub/channels').allowedEndpoint(endpoint))return res.status(400).json({success:false,msg:'Unsupported push service'});
    const { p256dh, auth } = keys;

    // Insert or update subscription
    await pool.query(
      `INSERT INTO push_subscriptions 
       (endpoint, p256dh, auth, segment, user_agent, platform, created_at, uid)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (endpoint) 
       DO UPDATE SET 
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         segment = EXCLUDED.segment,
         user_agent = EXCLUDED.user_agent,
         platform = EXCLUDED.platform,
         updated_at = CURRENT_TIMESTAMP`,
      [
        endpoint, 
        p256dh, 
        auth, 
        segment || 'customers', 
        userAgent || '', 
        platform || 'unknown',
        timestamp || new Date().toISOString(),
        req.session?.user?.uid || null
      ]
    );

    // Send welcome notification
    try {
      await webpush.sendNotification(subscription, JSON.stringify({
        title: 'IA-Café',
        body: 'You will now receive order updates and promotions!',
        icon: '/icons/icon-192x192.png',
        url: '/dashboard',
        tag: 'welcome',
        requireInteraction: false
      }));
    } catch (err) {
      console.log('Welcome notification failed (non-critical):', err.message);
    }

    res.json({ 
      success: true, 
      msg: 'Subscribed successfully' 
    });

  } catch (error) {
    console.error('Subscribe error:', error);
    res.status(500).json({ 
      success: false, 
      msg: 'Failed to save subscription' 
    });
  }
});

/**
 * POST /api/unsubscribe
 * Remove push subscription from database
 */
router.post('/unsubscribe', async (req, res) => {
  try {
    const { endpoint } = req.body;
    
    if (!endpoint) {
      return res.status(400).json({ 
        success: false, 
        msg: 'Endpoint required' 
      });
    }

    await pool.query(
      'DELETE FROM push_subscriptions WHERE endpoint = $1',
      [endpoint]
    );

    res.json({ 
      success: true, 
      msg: 'Unsubscribed successfully' 
    });

  } catch (error) {
    console.error('Unsubscribe error:', error);
    res.status(500).json({ 
      success: false, 
      msg: 'Failed to unsubscribe' 
    });
  }
});

/**
 * POST /api/send-notification
 * Send notification to specific segment or user
 * Body: { title, body, segment?, uid?, url?, icon?, actions? }
 */
router.post('/send-notification', async (req, res) => {
  try {
    // Check if admin or system call
    const isAdmin = req.session?.admin?.role === 'admin';
    const isSystem = !!process.env.PUSH_API_KEY && req.headers['x-api-key'] === process.env.PUSH_API_KEY;
    
    if (!isAdmin && !isSystem) {
      return res.status(403).json({ 
        success: false, 
        msg: 'Unauthorized' 
      });
    }

    const { 
      title, 
      body, 
      segment = 'customers', 
      uid, 
      url = '/dashboard',
      icon = '/icons/icon-192x192.png',
      actions = [],
      tag = 'general',
      requireInteraction = false
    } = req.body;

    // Build query
    let query = 'SELECT * FROM push_subscriptions WHERE 1=1';
    const params = [];
    let paramCount = 0;

    if (uid) {
      paramCount++;
      query += ` AND uid = $${paramCount}`;
      params.push(uid);
    } else if (segment) {
      paramCount++;
      query += ` AND segment = $${paramCount}`;
      params.push(segment);
    }

    const { rows: subscriptions } = await pool.query(query, params);

    if (subscriptions.length === 0) {
      return res.status(404).json({ 
        success: false, 
        msg: 'No subscribers found' 
      });
    }

    const payload = JSON.stringify({
      title,
      body,
      icon,
      url,
      actions,
      tag,
      requireInteraction
    });

    // Send to all subscribers
    const results = await Promise.allSettled(
      subscriptions.map(async (sub) => {
        const pushSubscription = {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth
          }
        };

        try {
          await webpush.sendNotification(pushSubscription, payload);
          return { success: true, endpoint: sub.endpoint };
        } catch (err) {
          // If subscription expired, remove it
          if (err.statusCode === 404 || err.statusCode === 410) {
            await pool.query(
              'DELETE FROM push_subscriptions WHERE endpoint = $1',
              [sub.endpoint]
            );
            return { success: false, endpoint: sub.endpoint, reason: 'expired' };
          }
          throw err;
        }
      })
    );

    const successful = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
    const failed = results.filter(r => r.status === 'rejected' || !r.value.success).length;

    res.json({
      success: true,
      sent: successful,
      failed: failed,
      total: subscriptions.length
    });

  } catch (error) {
    console.error('Send notification error:', error);
    res.status(500).json({ 
      success: false, 
      msg: 'Failed to send notifications' 
    });
  }
});

/**
 * GET /api/subscription-stats
 * Get subscription statistics (admin only)
 */
router.get('/subscription-stats', async (req, res) => {
  try {
    if (req.session?.admin?.role !== 'admin') {
      return res.status(403).json({ success: false, msg: 'Admin only' });
    }

    const stats = await pool.query(`
      SELECT 
        segment,
        platform,
        COUNT(*) as count,
        COUNT(CASE WHEN uid IS NOT NULL THEN 1 END) as logged_in_count
      FROM push_subscriptions
      GROUP BY segment, platform
    `);

    const total = await pool.query('SELECT COUNT(*) FROM push_subscriptions');

    res.json({
      success: true,
      total: parseInt(total.rows[0].count),
      breakdown: stats.rows
    });

  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
