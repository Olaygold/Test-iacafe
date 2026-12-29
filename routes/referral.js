
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');

// ═══════════════════════════════════════════════════════
// MIDDLEWARE
// ═══════════════════════════════════════════════════════

const authMiddleware = (req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ 
      success: false, 
      msg: 'Unauthorized. Please login' 
    });
  }
  next();
};

const adminMiddleware = (req, res, next) => {
  if (req.session?.admin?.role!=='admin') {
    return res.status(403).json({ 
      success: false, 
      msg: 'Admin access only' 
    });
  }
  next();
};

// ═══════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════

// Update last active timestamp on every authenticated request
const updateLastActive = async (uid) => {
  try {
    await pool.query(
      'UPDATE users SET last_active_at = NOW() WHERE uid = $1',
      [uid]
    );
  } catch (err) {
    console.error('Update last active error:', err);
  }
};

// Get prize amount based on leaderboard position
const getPrizeForPosition = (position) => {
  if (position === 1) return 50000;
  if (position === 2) return 30000;
  if (position === 3) return 10000;
  if (position >= 4 && position <= 10) return 5000;
  if (position >= 11 && position <= 50) return 1000;
  if (position >= 51 && position <= 100) return 500;
  return 0;
};

// Build full leaderboard combining real and dummy users
const buildLeaderboard = async (campaignId) => {
  try {
    // Real participants with their qualified referral counts
    const { rows: realUsers } = await pool.query(`
      SELECT 
        cp.uid,
        cp.is_dummy,
        u.full_name AS name,
        COUNT(cr.id) FILTER (WHERE cr.qualified = TRUE) 
          AS qualified_count,
        COUNT(cr.id) AS total_count
      FROM campaign_participants cp
      LEFT JOIN users u ON u.uid = cp.uid
      LEFT JOIN campaign_referrals cr 
        ON cr.referrer_uid = cp.uid 
        AND cr.campaign_id = cp.campaign_id
      WHERE cp.campaign_id = $1
        AND cp.is_dummy = FALSE
        AND cp.is_active = TRUE
      GROUP BY cp.uid, cp.is_dummy, u.full_name
    `, [campaignId]);

    const combined = [
      ...realUsers.map(u => ({
        uid: u.uid,
        name: u.name,
        is_dummy: false,
        qualified_count: parseInt(u.qualified_count) || 0,
        total_count: parseInt(u.total_count) || 0
      })),
    ];

    // Sort by qualified count descending
    combined.sort((a, b) => b.qualified_count - a.qualified_count);

    // Assign positions and prizes to top 100
    return combined.slice(0, 100).map((user, index) => ({
      ...user,
      position: index + 1,
      prize: getPrizeForPosition(index + 1)
    }));

  } catch (err) {
    console.error('Build leaderboard error:', err);
    return [];
  }
};

// ═══════════════════════════════════════════════════════
// ░░░░░░░░░░░ NORMAL REFERRAL SYSTEM ░░░░░░░░░░░░░░░░░░
// ═══════════════════════════════════════════════════════

// ─────────────────────────────────────────
// GET - User referral link and overview
// ─────────────────────────────────────────
router.get('/overview', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    await updateLastActive(uid);

    const origin=process.env.PUBLIC_ORIGIN||process.env.APP_BASE_URL;const baseUrl=origin?new URL(origin).origin:'';
    const referralLink = `${baseUrl}/register?ref=${encodeURIComponent(uid)}`;

    // Get all referrals for this user
    const { rows: referrals } = await pool.query(`
      SELECT 
        r.id,
        r.referred_uid,
        r.status,
        r.transaction_count,
        r.total_spent,
        r.qualified_at,
        r.credited_at,
        r.disqualified_at,
        r.expires_at,
        r.created_at,
        u.full_name,
        u.phone
      FROM referrals r
      LEFT JOIN users u ON u.uid = r.referred_uid
      WHERE r.referrer_uid = $1
      ORDER BY r.created_at DESC
    `, [uid]);

    // Calculate referral balance from ledger
    const { rows: ledger } = await pool.query(`
      SELECT 
        COALESCE(SUM(amount) FILTER (WHERE type = 'credit'), 0) AS total_earned,
        COALESCE(SUM(amount) FILTER (WHERE type = 'withdrawal'), 0) AS total_withdrawn
      FROM referral_ledger
      WHERE uid = $1
    `, [uid]);

    const totalEarned = parseFloat(ledger[0].total_earned) || 0;
    const totalWithdrawn = parseFloat(ledger[0].total_withdrawn) || 0;
    const availableBalance = Number((totalEarned - totalWithdrawn).toFixed(2));

    // Count referral statuses
    const stats = {
      total: referrals.length,
      pending: referrals.filter(r => r.status === 'pending').length,
      qualified: referrals.filter(r => r.status === 'qualified').length,
      credited: referrals.filter(r => r.status === 'credited').length,
      disqualified: referrals.filter(r => r.status === 'disqualified').length
    };

    res.json({
      success: true,
      reward:await require('../lib/rates').get(pool,'incentives.web.referral'),
      referral_link: referralLink,
      referral_uid: uid,
      available_balance: availableBalance,
      total_earned: totalEarned,
      total_withdrawn: totalWithdrawn,
      stats,
      referrals: referrals.map(r => ({
        id: r.id,
        full_name: r.full_name,
        phone: r.phone?'••• '+String(r.phone).slice(-4):null,
        status: r.status,
        transaction_count: r.transaction_count,
        total_spent: r.total_spent,
        qualified_at: r.qualified_at,
        credited_at: r.credited_at,
        disqualified_at: r.disqualified_at,
        expires_at: r.expires_at,
        joined_at: r.created_at
      }))
    });

  } catch (err) {
    console.error('Referral overview error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// POST - Register referral when new user signs up
// Call this inside your registration route
// after successfully creating the new user
// ─────────────────────────────────────────
// Registration and purchase progress are internal server operations only.
router.post('/withdraw', authMiddleware, async (req, res) => {
  const client=await pool.connect().catch(()=>null);if(!client)return require('../lib/unavailable')(req,res);
  try {
    const uid = req.session.user.uid;

    await client.query('BEGIN');

    const wallet=(await client.query('SELECT balance FROM users WHERE uid=$1 AND is_locked IS NOT TRUE FOR UPDATE',[uid])).rows[0];
    if(!wallet)throw Error('Wallet unavailable');
    const { rows: ledger } = await client.query(`
      SELECT 
        COALESCE(SUM(amount) FILTER (WHERE type = 'credit'), 0) 
          AS total_earned,
        COALESCE(SUM(amount) FILTER (WHERE type = 'withdrawal'), 0) 
          AS total_withdrawn
      FROM referral_ledger
      WHERE uid = $1
    `, [uid]);

    const totalEarned = parseFloat(ledger[0].total_earned) || 0;
    const totalWithdrawn = parseFloat(ledger[0].total_withdrawn) || 0;
    const availableBalance = Number((totalEarned - totalWithdrawn).toFixed(2));

    if (availableBalance <= 0) {
      await client.query('ROLLBACK');
      return res.json({ 
        success: false, 
        msg: 'No referral balance available to withdraw' 
      });
    }

    // Add to main wallet
    await client.query(
      'UPDATE users SET balance = balance + $1 WHERE uid = $2',
      [availableBalance, uid]
    );

    // Record withdrawal in ledger
    await client.query(`
      INSERT INTO referral_ledger (uid, amount, type)
      VALUES ($1, $2, 'withdrawal')
    `, [uid, availableBalance]);

    // Record in transactions table
    const requestId = `ref_withdraw_${uid}_${Date.now()}`;
    await client.query(`
      INSERT INTO transactions 
        (uid, amount, type, status, request_id, created_at,balance_before,balance_after)
      VALUES ($1, $2, 'referral_withdrawal', 'completed', $3, NOW(),$4,$4::numeric+$2::numeric)
    `, [uid, availableBalance, requestId,wallet.balance]);

    await client.query('COMMIT');

    res.json({
      success: true,
      msg: `₦${availableBalance} has been added to your wallet!`,
      amount: availableBalance,
      request_id: requestId
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Withdraw referral balance error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════
// ░░░░░░░░░░░ CAMPAIGN SYSTEM ░░░░░░░░░░░░░░░░░░░░░░░░░
// ═══════════════════════════════════════════════════════

// ─────────────────────────────────────────
// GET - Get active campaign details
// ─────────────────────────────────────────
router.get('/campaign/active', authMiddleware, async (req, res) => {
  try {
    if(!(await pool.query("select to_regclass('public.campaigns') as ready")).rows[0].ready)return res.json({success:true,campaign:null});
    const uid = req.session.user.uid;
    await updateLastActive(uid);

    const { rows: campaigns } = await pool.query(`
      SELECT * FROM campaigns
      WHERE status = 'active'
        AND start_date <= NOW()
        AND end_date >= NOW()
      ORDER BY created_at DESC
      LIMIT 1
    `);

    if (!campaigns[0]) {
      return res.json({ 
        success: true, 
        campaign: null, 
        msg: 'No active campaign at the moment' 
      });
    }

    const campaign = campaigns[0];

    // Check if current user has joined
    const { rows: joined } = await pool.query(
      `SELECT id FROM campaign_participants 
       WHERE campaign_id=$1 AND uid=$2 AND is_dummy=FALSE`,
      [campaign.id, uid]
    );

    // Get total real participants count
    const { rows: countResult } = await pool.query(
      `SELECT COUNT(*) FROM campaign_participants 
       WHERE campaign_id=$1 AND is_dummy=FALSE`,
      [campaign.id]
    );

    res.json({
      success: true,
      campaign: {
        ...campaign,
        has_joined: !!joined[0],
        total_participants: parseInt(countResult[0].count) || 0
      }
    });

  } catch (err) {
    console.error('Get active campaign error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// POST - Join campaign
// ─────────────────────────────────────────
router.post('/campaign/join/:campaignId', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { campaignId } = req.params;
    await updateLastActive(uid);

    // Check campaign is active
    const { rows: camp } = await pool.query(
      `SELECT * FROM campaigns 
       WHERE id=$1 AND status='active' 
         AND start_date<=NOW() AND end_date>=NOW()`,
      [campaignId]
    );

    if (!camp[0]) {
      return res.json({ 
        success: false, 
        msg: 'Campaign not found or no longer active' 
      });
    }

    // Check if already joined
    const { rows: existing } = await pool.query(
      `SELECT id FROM campaign_participants 
       WHERE campaign_id=$1 AND uid=$2`,
      [campaignId, uid]
    );

    if (existing[0]) {
      return res.json({ 
        success: false, 
        msg: 'You have already joined this campaign' 
      });
    }

    // Join campaign
    await pool.query(`
      INSERT INTO campaign_participants 
        (campaign_id, uid, is_dummy, is_active)
      VALUES ($1, $2, FALSE, TRUE)
    `, [campaignId, uid]);

    res.json({ 
      success: true, 
      msg: 'You have successfully joined the campaign! Start referring now!' 
    });

  } catch (err) {
    console.error('Join campaign error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// GET - My campaign stats and position
// ─────────────────────────────────────────
router.get('/campaign/my-stats/:campaignId', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { campaignId } = req.params;
    await updateLastActive(uid);

    // Check if user joined
    const { rows: participant } = await pool.query(
      `SELECT * FROM campaign_participants 
       WHERE campaign_id=$1 AND uid=$2 AND is_dummy=FALSE`,
      [campaignId, uid]
    );

    if (!participant[0]) {
      return res.json({ 
        success: true, 
        joined: false,
        msg: 'You have not joined this campaign yet'
      });
    }

    // Get referral stats for this campaign
    const { rows: stats } = await pool.query(`
      SELECT
        COUNT(*) AS total_refs,
        COUNT(*) FILTER (WHERE qualified = TRUE) AS qualified_refs
      FROM campaign_referrals
      WHERE campaign_id=$1 AND referrer_uid=$2
    `, [campaignId, uid]);

    // Get full leaderboard to find position
    const leaderboard = await buildLeaderboard(campaignId);
    const myEntry = leaderboard.find(
      e => e.uid === uid && !e.is_dummy
    );

    res.json({
      success: true,
      joined: true,
      stats: {
        total_refs: parseInt(stats[0].total_refs) || 0,
        qualified_refs: parseInt(stats[0].qualified_refs) || 0,
        position: myEntry ? myEntry.position : 'Unranked',
        current_prize: myEntry ? myEntry.prize : 0,
        in_top_100: !!myEntry
      }
    });

  } catch (err) {
    console.error('My campaign stats error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// GET - Public leaderboard (no dummy flags shown)
// ─────────────────────────────────────────
router.get('/campaign/leaderboard/:campaignId', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { campaignId } = req.params;
    await updateLastActive(uid);

    const leaderboard = await buildLeaderboard(campaignId);

    // Clean leaderboard - hide dummy flags from users
    const cleanLeaderboard = leaderboard.map(entry => ({
      position: entry.position,
      name: entry.name,
      qualified_count: entry.qualified_count,
      prize: entry.prize,
      is_me: entry.uid === uid && !entry.is_dummy
    }));

    // Find current user's position
    const myEntry = leaderboard.find(
      e => e.uid === uid && !e.is_dummy
    );

    res.json({
      success: true,
      leaderboard: cleanLeaderboard,
      my_position: myEntry ? {
        position: myEntry.position,
        qualified_count: myEntry.qualified_count,
        prize: myEntry.prize
      } : null
    });

  } catch (err) {
    console.error('Campaign leaderboard error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// POST - Qualify campaign referral 
// Call this when a referred user makes ₦1000 deposit
// ─────────────────────────────────────────
const processCreditedReferrals=()=>require('../lib/rewards').credit(pool);
const processDisqualifiedReferrals=()=>require('../lib/rewards').expire(pool);

// Export cron jobs so you can schedule them in server.js
router.cronJobs = {
  processCreditedReferrals,
  processDisqualifiedReferrals
};

// ═══════════════════════════════════════════════════════
// ░░░░░░░░░░░ ADMIN ROUTES ░░░░░░░░░░░░░░░░░░░░░░░░░░░░
// ═══════════════════════════════════════════════════════

// ─────────────────────────────────────────
// ADMIN - Create new campaign
// ─────────────────────────────────────────
router.post('/admin/campaign/create', adminMiddleware, async (req, res) => {
  try {
    const { title, description, start_date, end_date } = req.body;
    const adminUid = req.session.user.uid;

    if (!title || !start_date || !end_date) {
      return res.status(400).json({
        success: false,
        msg: 'Title, start date and end date are required'
      });
    }

    const { rows } = await pool.query(`
      INSERT INTO campaigns 
        (title, description, start_date, end_date, status, created_by)
      VALUES ($1, $2, $3, $4, 'active', $5)
      RETURNING *
    `, [title, description || '', start_date, end_date, adminUid]);

    res.json({ 
      success: true, 
      msg: 'Campaign created successfully',
      campaign: rows[0] 
    });

  } catch (err) {
    console.error('Admin create campaign error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Get all campaigns
// ─────────────────────────────────────────
router.get('/admin/campaign/all', adminMiddleware, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT 
        c.*,
        COUNT(cp.id) FILTER (WHERE cp.is_dummy=FALSE) 
          AS real_participants,
        COUNT(cp.id) FILTER (WHERE cp.is_dummy=TRUE) 
          AS dummy_participants,
        COUNT(cr.id) AS total_referrals,
        COUNT(cr.id) FILTER (WHERE cr.qualified=TRUE) 
          AS qualified_referrals
      FROM campaigns c
      LEFT JOIN campaign_participants cp ON cp.campaign_id=c.id
      LEFT JOIN campaign_referrals cr ON cr.campaign_id=c.id
      GROUP BY c.id
      ORDER BY c.created_at DESC
    `);

    res.json({ success: true, campaigns: rows });

  } catch (err) {
    console.error('Admin get all campaigns error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - End campaign manually
// ─────────────────────────────────────────
router.put('/admin/campaign/end/:campaignId', adminMiddleware, async (req, res) => {
  try {
    const { campaignId } = req.params;

    const { rows } = await pool.query(`
      UPDATE campaigns 
      SET status='ended', end_date=NOW()
      WHERE id=$1
      RETURNING *
    `, [campaignId]);

    if (!rows[0]) {
      return res.json({ success: false, msg: 'Campaign not found' });
    }

    res.json({ 
      success: true, 
      msg: 'Campaign ended successfully',
      campaign: rows[0]
    });

  } catch (err) {
    console.error('Admin end campaign error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Add dummy user to campaign
// ─────────────────────────────────────────
router.get('/admin/campaign/leaderboard/:campaignId', adminMiddleware, async (req, res) => {
  try {
    const { campaignId } = req.params;

    const leaderboard = await buildLeaderboard(campaignId);

    res.json({ 
      success: true, 
      leaderboard 
      // Admin sees is_dummy flags clearly
    });

  } catch (err) {
    console.error('Admin leaderboard error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Get all referrals overview
// ─────────────────────────────────────────
router.get('/admin/referrals', adminMiddleware, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT 
        r.*,
        u1.full_name AS referrer_name,
        u1.phone AS referrer_phone,
        u2.full_name AS referred_name,
        u2.phone AS referred_phone
      FROM referrals r
      LEFT JOIN users u1 ON u1.uid = r.referrer_uid
      LEFT JOIN users u2 ON u2.uid = r.referred_uid
      ORDER BY r.created_at DESC
    `);

    const stats = {
      total: rows.length,
      pending: rows.filter(r => r.status === 'pending').length,
      qualified: rows.filter(r => r.status === 'qualified').length,
      credited: rows.filter(r => r.status === 'credited').length,
      disqualified: rows.filter(r => r.status === 'disqualified').length,
      total_paid:Number((await pool.query("SELECT coalesce(sum(amount),0) AS paid FROM referral_ledger WHERE type='credit'")).rows[0].paid)
    };

    res.json({ success: true, stats, referrals: rows });

  } catch (err) {
    console.error('Admin referrals overview error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Manually run cron jobs
// ─────────────────────────────────────────
router.post('/admin/run-cron', adminMiddleware, async (req, res) => {
  try {
    await require('../server/operations').writeLog(pool,req.session.admin.email,'referrals.run','referrals','Manual scheduled settlement requested',null,null);
    await processCreditedReferrals();
    await processDisqualifiedReferrals();

    res.json({ 
      success: true, 
      msg: 'Cron jobs executed successfully' 
    });

  } catch (err) {
    console.error('Manual cron error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
