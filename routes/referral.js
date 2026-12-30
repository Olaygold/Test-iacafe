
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
  if (!req.session.user || !req.session.user.is_admin) {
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

    // Dummy participants
    const { rows: dummyUsers } = await pool.query(`
      SELECT 
        cp.id,
        cp.uid,
        cp.is_dummy,
        cp.display_name AS name,
        cp.dummy_referral_count AS qualified_count,
        cp.dummy_referral_count AS total_count
      FROM campaign_participants cp
      WHERE cp.campaign_id = $1
        AND cp.is_dummy = TRUE
        AND cp.is_active = TRUE
    `, [campaignId]);

    // Combine real and dummy users
    const combined = [
      ...realUsers.map(u => ({
        uid: u.uid,
        name: u.name,
        is_dummy: false,
        qualified_count: parseInt(u.qualified_count) || 0,
        total_count: parseInt(u.total_count) || 0
      })),
      ...dummyUsers.map(u => ({
        uid: u.uid,
        name: u.name,
        is_dummy: true,
        qualified_count: parseInt(u.qualified_count) || 0,
        total_count: parseInt(u.total_count) || 0
      }))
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

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const referralLink = `${baseUrl}/register?ref=${uid}`;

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
    const availableBalance = totalEarned - totalWithdrawn;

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
      referral_link: referralLink,
      referral_uid: uid,
      available_balance: availableBalance,
      total_earned: totalEarned,
      total_withdrawn: totalWithdrawn,
      stats,
      referrals: referrals.map(r => ({
        id: r.id,
        full_name: r.full_name,
        phone: r.phone,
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
router.post('/register', async (req, res) => {
  const client = await pool.connect();
  try {
    const { referrer_uid, referred_uid } = req.body;

    if (!referrer_uid || !referred_uid) {
      return res.status(400).json({ 
        success: false, 
        msg: 'Missing referrer or referred user' 
      });
    }

    // Cannot refer yourself
    if (referrer_uid === referred_uid) {
      return res.status(400).json({ 
        success: false, 
        msg: 'Cannot refer yourself' 
      });
    }

    await client.query('BEGIN');

    // Check referrer exists and is not dummy
    const { rows: referrer } = await client.query(
      'SELECT uid FROM users WHERE uid = $1 AND is_dummy = FALSE',
      [referrer_uid]
    );

    if (!referrer[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ 
        success: false, 
        msg: 'Referrer not found' 
      });
    }

    // Check if referral already exists
    const { rows: existing } = await client.query(
      'SELECT id FROM referrals WHERE referrer_uid=$1 AND referred_uid=$2',
      [referrer_uid, referred_uid]
    );

    if (existing[0]) {
      await client.query('ROLLBACK');
      return res.json({ success: true, msg: 'Referral already recorded' });
    }

    // Set expiry to 30 days from now
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    // Insert referral record
    await client.query(`
      INSERT INTO referrals 
        (referrer_uid, referred_uid, status, expires_at)
      VALUES ($1, $2, 'pending', $3)
    `, [referrer_uid, referred_uid, expiresAt]);

    // Save referred_by on the new user
    await client.query(
      'UPDATE users SET referred_by = $1 WHERE uid = $2',
      [referrer_uid, referred_uid]
    );

    // Also check if there is an active campaign
    // and referrer is a campaign participant
    const { rows: activeCampaign } = await client.query(`
      SELECT id FROM campaigns
      WHERE status = 'active'
        AND start_date <= NOW()
        AND end_date >= NOW()
      LIMIT 1
    `);

    if (activeCampaign[0]) {
      const campaignId = activeCampaign[0].id;

      // Check if referrer joined the campaign
      const { rows: participant } = await client.query(
        `SELECT id FROM campaign_participants 
         WHERE campaign_id=$1 AND uid=$2 AND is_dummy=FALSE`,
        [campaignId, referrer_uid]
      );

      if (participant[0]) {
        // Check not already in campaign referrals
        const { rows: existingCampRef } = await client.query(
          `SELECT id FROM campaign_referrals 
           WHERE campaign_id=$1 AND referred_uid=$2`,
          [campaignId, referred_uid]
        );

        if (!existingCampRef[0]) {
          // Record in campaign referrals too
          await client.query(`
            INSERT INTO campaign_referrals 
              (campaign_id, referrer_uid, referred_uid)
            VALUES ($1, $2, $3)
          `, [campaignId, referrer_uid, referred_uid]);
        }
      }
    }

    await client.query('COMMIT');
    res.json({ success: true, msg: 'Referral registered successfully' });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Register referral error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

// ─────────────────────────────────────────
// POST - Record a transaction for referred user
// Call this inside your transaction/purchase route
// every time a user buys data, airtime etc
// ─────────────────────────────────────────
router.post('/record-transaction', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    const { uid, amount } = req.body;
    await updateLastActive(uid);

    await client.query('BEGIN');

    // Check if this user was referred and referral is still pending
    const { rows: referral } = await client.query(`
      SELECT * FROM referrals
      WHERE referred_uid = $1
        AND status = 'pending'
        AND expires_at > NOW()
    `, [uid]);

    if (!referral[0]) {
      await client.query('ROLLBACK');
      return res.json({ 
        success: true, 
        msg: 'No pending referral found for this user' 
      });
    }

    const ref = referral[0];

    // Update transaction count and total spent
    const newCount = ref.transaction_count + 1;
    const newSpent = parseFloat(ref.total_spent) + parseFloat(amount);

    await client.query(`
      UPDATE referrals
      SET 
        transaction_count = $1,
        total_spent = $2
      WHERE id = $3
    `, [newCount, newSpent, ref.id]);

    // Check if qualification conditions are met
    // Must have 10 transactions AND spent at least ₦1000
    if (newCount >= 10 && newSpent >= 1000) {
      await client.query(`
        UPDATE referrals
        SET 
          status = 'qualified',
          qualified_at = NOW()
        WHERE id = $1
      `, [ref.id]);

      console.log(`Referral ${ref.id} qualified! Referrer: ${ref.referrer_uid}`);
    }

    await client.query('COMMIT');

    res.json({ 
      success: true,
      transaction_count: newCount,
      total_spent: newSpent,
      qualified: newCount >= 10 && newSpent >= 1000
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Record transaction error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

// ─────────────────────────────────────────
// POST - Withdraw referral balance to main wallet
// ─────────────────────────────────────────
router.post('/withdraw', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    const uid = req.session.user.uid;
    await updateLastActive(uid);

    await client.query('BEGIN');

    // Calculate available balance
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
    const availableBalance = totalEarned - totalWithdrawn;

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
        (uid, amount, type, status, request_id, created_at)
      VALUES ($1, $2, 'referral_withdrawal', 'completed', $3, NOW())
    `, [uid, availableBalance, requestId]);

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
router.post('/campaign/qualify', async (req, res) => {
  const client = await pool.connect();
  try {
    const { uid, amount } = req.body;

    if (!uid || !amount) {
      return res.status(400).json({ 
        success: false, 
        msg: 'UID and amount required' 
      });
    }

    if (parseFloat(amount) < 1000) {
      return res.json({ 
        success: false, 
        msg: 'Amount below ₦1000 minimum for campaign qualification' 
      });
    }

    await client.query('BEGIN');

    // Get active campaign
    const { rows: camp } = await client.query(`
      SELECT id FROM campaigns
      WHERE status='active'
        AND start_date<=NOW()
        AND end_date>=NOW()
      LIMIT 1
    `);

    if (!camp[0]) {
      await client.query('ROLLBACK');
      return res.json({ success: false, msg: 'No active campaign' });
    }

    const campaignId = camp[0].id;

    // Find unqualified campaign referral for this user
    const { rows: campRef } = await client.query(`
      SELECT cr.*
      FROM campaign_referrals cr
      JOIN campaign_participants cp
        ON cp.uid = cr.referrer_uid
        AND cp.campaign_id = cr.campaign_id
        AND cp.is_dummy = FALSE
      WHERE cr.referred_uid=$1
        AND cr.campaign_id=$2
        AND cr.qualified=FALSE
    `, [uid, campaignId]);

    if (!campRef[0]) {
      await client.query('ROLLBACK');
      return res.json({ 
        success: false, 
        msg: 'No unqualified campaign referral found for this user' 
      });
    }

    // Mark as qualified
    await client.query(`
      UPDATE campaign_referrals
      SET qualified=TRUE, qualified_at=NOW()
      WHERE id=$1
    `, [campRef[0].id]);

    await client.query('COMMIT');

    res.json({ 
      success: true, 
      msg: 'Campaign referral qualified successfully' 
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Campaign qualify error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════
// ░░░░░░░░░░░ CRON JOBS (Auto Background Tasks) ░░░░░░░░
// ═══════════════════════════════════════════════════════

// ─────────────────────────────────────────
// CRON JOB 1 - Auto credit ₦120 to referrers
// whose referral has been qualified for 3+ days
// Run this daily
// ─────────────────────────────────────────
const processCreditedReferrals = async () => {
  const client = await pool.connect();
  try {
    console.log('Running referral credit cron job...');

    await client.query('BEGIN');

    // Find all qualified referrals where 3 days have passed
    const { rows: qualifiedRefs } = await client.query(`
      SELECT * FROM referrals
      WHERE status = 'qualified'
        AND qualified_at <= NOW() - INTERVAL '3 days'
    `);

    for (const ref of qualifiedRefs) {
      // Mark as credited
      await client.query(`
        UPDATE referrals
        SET status='credited', credited_at=NOW()
        WHERE id=$1
      `, [ref.id]);

      // Add ₦120 to referral ledger
      await client.query(`
        INSERT INTO referral_ledger (uid, amount, type, referral_id)
        VALUES ($1, 120, 'credit', $2)
      `, [ref.referrer_uid, ref.id]);

      console.log(
        `Credited ₦120 to ${ref.referrer_uid} for referral ${ref.id}`
      );
    }

    await client.query('COMMIT');
    console.log(`Credited ${qualifiedRefs.length} referrals`);

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Credit referrals cron error:', err);
  } finally {
    client.release();
  }
};

// ─────────────────────────────────────────
// CRON JOB 2 - Auto disqualify expired referrals
// Referrals that did not reach 10 transactions
// within 30 days get disqualified
// Run this daily
// ─────────────────────────────────────────
const processDisqualifiedReferrals = async () => {
  const client = await pool.connect();
  try {
    console.log('Running referral disqualification cron job...');

    await client.query('BEGIN');

    // Find expired pending referrals
    const { rows: expiredRefs } = await client.query(`
      SELECT * FROM referrals
      WHERE status = 'pending'
        AND expires_at < NOW()
    `);

    for (const ref of expiredRefs) {
      await client.query(`
        UPDATE referrals
        SET status='disqualified', disqualified_at=NOW()
        WHERE id=$1
      `, [ref.id]);

      console.log(
        `Disqualified referral ${ref.id} - 
         ${ref.transaction_count}/10 transactions completed`
      );
    }

    await client.query('COMMIT');
    console.log(`Disqualified ${expiredRefs.length} referrals`);

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Disqualify referrals cron error:', err);
  } finally {
    client.release();
  }
};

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
router.post('/admin/campaign/add-dummy', adminMiddleware, async (req, res) => {
  try {
    const { campaign_id, display_name, referral_count } = req.body;

    if (!campaign_id || !display_name || referral_count === undefined) {
      return res.status(400).json({
        success: false,
        msg: 'Campaign ID, display name and referral count are required'
      });
    }

    // Generate unique dummy uid
    const dummyUid = `dummy_${Date.now()}_${crypto
      .randomBytes(4)
      .toString('hex')}`;

    const { rows } = await pool.query(`
      INSERT INTO campaign_participants
        (campaign_id, uid, is_dummy, is_active, 
         display_name, dummy_referral_count)
      VALUES ($1, $2, TRUE, TRUE, $3, $4)
      RETURNING *
    `, [campaign_id, dummyUid, display_name, referral_count]);

    res.json({ 
      success: true, 
      msg: `Dummy user "${display_name}" added successfully`,
      dummy_user: rows[0] 
    });

  } catch (err) {
    console.error('Admin add dummy error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Update dummy user
// ─────────────────────────────────────────
router.put('/admin/campaign/update-dummy/:id', adminMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { display_name, referral_count, is_active } = req.body;

    const { rows } = await pool.query(`
      UPDATE campaign_participants
      SET
        display_name = COALESCE($1, display_name),
        dummy_referral_count = COALESCE($2, dummy_referral_count),
        is_active = COALESCE($3, is_active)
      WHERE id=$4 AND is_dummy=TRUE
      RETURNING *
    `, [display_name, referral_count, is_active, id]);

    if (!rows[0]) {
      return res.json({ 
        success: false, 
        msg: 'Dummy user not found' 
      });
    }

    res.json({ 
      success: true, 
      msg: 'Dummy user updated successfully',
      dummy_user: rows[0] 
    });

  } catch (err) {
    console.error('Admin update dummy error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Delete dummy user
// ─────────────────────────────────────────
router.delete('/admin/campaign/delete-dummy/:id', adminMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    const { rows } = await pool.query(
      `DELETE FROM campaign_participants 
       WHERE id=$1 AND is_dummy=TRUE 
       RETURNING *`,
      [id]
    );

    if (!rows[0]) {
      return res.json({ success: false, msg: 'Dummy user not found' });
    }

    res.json({ 
      success: true, 
      msg: 'Dummy user removed successfully' 
    });

  } catch (err) {
    console.error('Admin delete dummy error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Get all dummy users for a campaign
// ─────────────────────────────────────────
router.get('/admin/campaign/dummies/:campaignId', adminMiddleware, async (req, res) => {
  try {
    const { campaignId } = req.params;

    const { rows } = await pool.query(`
      SELECT * FROM campaign_participants
      WHERE campaign_id=$1 AND is_dummy=TRUE
      ORDER BY dummy_referral_count DESC
    `, [campaignId]);

    res.json({ success: true, dummies: rows });

  } catch (err) {
    console.error('Admin get dummies error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────
// ADMIN - Full leaderboard with dummy flags visible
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
      total_paid: rows
        .filter(r => r.status === 'credited')
        .length * 120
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
