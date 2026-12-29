/**
 * IA-Café Push Notification Automation Engine
 * Triggers notifications based on events
 */

const { pool } = require('../db');
const webpush = require('web-push');

// Initialize VAPID
if(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT) webpush.setVapidDetails(
  process.env.VAPID_SUBJECT,
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

class PushAutomationEngine {
  constructor() {
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    
    // Start queue processor
    this.startQueueProcessor();
    this.initialized = true;
    console.log('✅ Push automation engine initialized');
  }

  /**
   * Trigger: Order Completed
   */
  async onOrderCompleted(uid, orderData) {
    try {
      // Check for automation rules
      const { rows: rules } = await pool.query(
        `SELECT * FROM push_automation_rules 
         WHERE trigger_type = 'order_completed' 
         AND active = true`
      );

      for (const rule of rules) {
        const condition = JSON.parse(rule.trigger_condition || '{}');
        
        // Check conditions (e.g., min_amount, product_type)
        if (condition.min_amount && orderData.amount < condition.min_amount) continue;
        if (condition.product_type && orderData.type !== condition.product_type) continue;

        // Schedule or send immediately
        if (rule.delay_minutes > 0) {
          await this.scheduleNotification(uid, rule, rule.delay_minutes);
        } else {
          await this.sendToUser(uid, rule.title, rule.body, rule.url);
        }
      }

      // Also trigger "first purchase" if applicable
      const orderCount = await pool.query(
        'SELECT COUNT(*) FROM transactions WHERE uid = $1 AND type = $2 AND status = $3',
        [uid, orderData.type, 'completed']
      );
      
      if (parseInt(orderCount.rows[0].count) === 1) {
        await this.onFirstPurchase(uid, orderData);
      }

    } catch (error) {
      console.error('Order completed automation error:', error);
    }
  }

  /**
   * Trigger: Order Failed
   */
  async onOrderFailed(uid, orderData, reason) {
    try {
      const { rows: rules } = await pool.query(
        `SELECT * FROM push_automation_rules 
         WHERE trigger_type = 'order_failed' 
         AND active = true`
      );

      for (const rule of rules) {
        let title = rule.title;
        let body = rule.body.replace('{{reason}}', reason || 'Unknown error');
        
        await this.sendToUser(uid, title, body, rule.url || '/support');
      }
    } catch (error) {
      console.error('Order failed automation error:', error);
    }
  }

  /**
   * Trigger: Low Balance
   */
  async onLowBalance(uid, currentBalance) {
    try {
      const { rows: rules } = await pool.query(
        `SELECT * FROM push_automation_rules 
         WHERE trigger_type = 'low_balance' 
         AND active = true`
      );

      for (const rule of rules) {
        const condition = JSON.parse(rule.trigger_condition || '{}');
        const threshold = condition.threshold || 100;
        
        if (currentBalance <= threshold) {
          // Check if we already sent this recently (prevent spam)
          const recent = await pool.query(
            `SELECT 1 FROM push_logs 
             WHERE uid = $1 AND title = $2 AND created_at > NOW() - INTERVAL '24 hours'
             LIMIT 1`,
            [uid, rule.title]
          );
          
          if (recent.rows.length === 0) {
            await this.sendToUser(uid, rule.title, rule.body, rule.url || '/fund');
          }
        }
      }
    } catch (error) {
      console.error('Low balance automation error:', error);
    }
  }

  /**
   * Trigger: First Purchase
   */
  async onFirstPurchase(uid, orderData) {
    try {
      const { rows: rules } = await pool.query(
        `SELECT * FROM push_automation_rules 
         WHERE trigger_type = 'first_purchase' 
         AND active = true`
      );

      for (const rule of rules) {
        await this.sendToUser(uid, rule.title, rule.body, rule.url || '/refer');
      }
    } catch (error) {
      console.error('First purchase automation error:', error);
    }
  }

  /**
   * Trigger: Abandoned Cart (for pending transactions > 30 mins)
   */
  async checkAbandonedCarts() {
    try {
      const { rows: pending } = await pool.query(
        `SELECT DISTINCT uid FROM transactions 
         WHERE status = 'pending' 
         AND created_at < NOW() - INTERVAL '30 minutes'
         AND created_at > NOW() - INTERVAL '24 hours'`
      );

      const { rows: rules } = await pool.query(
        `SELECT * FROM push_automation_rules 
         WHERE trigger_type = 'abandoned_cart' 
         AND active = true`
      );

      for (const item of pending) {
        for (const rule of rules) {
          // Check if already reminded
          const reminded = await pool.query(
            `SELECT 1 FROM push_logs 
             WHERE uid = $1 AND title = $2 AND created_at > NOW() - INTERVAL '24 hours'
             LIMIT 1`,
            [item.uid, rule.title]
          );
          
          if (reminded.rows.length === 0) {
            await this.sendToUser(item.uid, rule.title, rule.body, rule.url || '/transactions');
          }
        }
      }
    } catch (error) {
      console.error('Abandoned cart check error:', error);
    }
  }

  /**
   * Send notification to specific user
   */
  async sendToUser(uid, title, body, url = '/dashboard') {
    try {
      const { rows: subs } = await pool.query(
        'SELECT * FROM push_subscriptions WHERE uid = $1',
        [uid]
      );

      if (subs.length === 0) return;

      const payload = JSON.stringify({ title, body, url, icon: '/icons/icon-192x192.png' });

      for (const sub of subs) {
        try {
          await webpush.sendNotification({
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth }
          }, payload);
        } catch (err) {
          if (err.statusCode === 404 || err.statusCode === 410) {
            await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]);
          }
        }
      }
    } catch (error) {
      console.error('Send to user error:', error);
    }
  }

  /**
   * Schedule notification for later
   */
  async scheduleNotification(uid, rule, delayMinutes) {
    await pool.query(
      `INSERT INTO push_queue (title, body, target_type, user_ids, url, scheduled_at, source)
       VALUES ($1, $2, 'users', $3, $4, NOW() + INTERVAL '${delayMinutes} minutes', $5)`,
      [rule.title, rule.body, JSON.stringify([uid]), rule.url, 'automation']
    );
  }

  /**
   * Process scheduled queue
   */
  startQueueProcessor() {
    // Run every minute
    setInterval(async () => {
      try {
        const { rows: queued } = await pool.query(
          `SELECT * FROM push_queue 
           WHERE scheduled_at <= NOW() 
           AND processed = false 
           LIMIT 50`
        );

        for (const item of queued) {
          try {
            // Send logic here (similar to admin send)
            const userIds = JSON.parse(item.user_ids || '[]');
            
            for (const uid of userIds) {
              await this.sendToUser(uid, item.title, item.body, item.url);
            }

            // Mark as processed
            await pool.query(
              'UPDATE push_queue SET processed = true, processed_at = NOW() WHERE id = $1',
              [item.id]
            );
          } catch (err) {
            console.error('Queue item failed:', err);
          }
        }
      } catch (error) {
        console.error('Queue processor error:', error);
      }
    }, 60000); // Every minute

    // Check abandoned carts every 30 minutes
    setInterval(() => this.checkAbandonedCarts(), 30 * 60000);
  }
}

module.exports = new PushAutomationEngine();
