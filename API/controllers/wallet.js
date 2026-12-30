
// /API/controllers/wallet.js
const { pool } = require('../../db');

/**
 * Helper to get input from multiple sources
 */
function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) {
    return req.input;
  }
  return {
    ...req.query,
    ...req.params,
    ...req.body
  };
}

/**
 * Format currency amount
 */
function formatAmount(amount, decimals = 2) {
  return Number(amount || 0).toFixed(decimals);
}

/**
 * GET /wallet or GET /balance - Get user's wallet balance
 */
exports.get = async (req, res) => {
  try {
    // ✅ Use getInput() for potential future params
    const input = getInput(req);
    
    // Debug log
    if (process.env.DEBUG_API === 'true') {
      console.log('[Wallet] get - Method:', req.method);
      console.log('[Wallet] get - Input:', input);
    }

    // Get user ID from authenticated request
    const uid = req.api?.uid || req.user?.uid;
    
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'unauthorized',
          message: 'No user in request'
        },
        hint: 'Provide a valid API key via header or query parameter'
      });
    }

    // ✅ Extract optional parameters
    const {
      include_transactions,
      includeTransactions,
      include_stats,
      includeStats,
      transactions,
      stats
    } = input;

    const showTransactions = include_transactions === 'true' || include_transactions === '1' || 
                             includeTransactions === 'true' || includeTransactions === '1' ||
                             transactions === 'true' || transactions === '1';
    
    const showStats = include_stats === 'true' || include_stats === '1' ||
                      includeStats === 'true' || includeStats === '1' ||
                      stats === 'true' || stats === '1';

    // Fetch user balance
    const userResult = await pool.query(
      'SELECT balance, full_name, email, created_at FROM users WHERE uid = $1',
      [uid]
    );

    if (!userResult.rows[0]) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'user_not_found',
          message: 'User account not found'
        }
      });
    }

    const user = userResult.rows[0];
    const balance = Number(user.balance || 0);

    // Build response
    const response = {
      success: true,
      message: 'Wallet balance retrieved',
      data: {
        balance: balance,
        balance_formatted: formatAmount(balance),
        currency: 'NGN',
        currency_symbol: '₦'
      }
    };

    // Add user info
    response.data.user = {
      name: user.full_name,
      email: user.email,
      member_since: user.created_at
    };

    // Optionally include recent transactions
    if (showTransactions) {
      const txnResult = await pool.query(
        `SELECT id, type, status, amount, amount_charged, discount,
                balance_before, balance_after, request_id, created_at
         FROM api_transactions 
         WHERE uid = $1 
         ORDER BY created_at DESC 
         LIMIT 5`,
        [uid]
      );

      response.data.recent_transactions = txnResult.rows.map(txn => ({
        id: txn.id,
        type: txn.type,
        status: txn.status,
        amount: formatAmount(txn.amount),
        amount_charged: formatAmount(txn.amount_charged),
        discount: formatAmount(txn.discount),
        balance_before: formatAmount(txn.balance_before),
        balance_after: formatAmount(txn.balance_after),
        request_id: txn.request_id,
        created_at: txn.created_at
      }));
    }

    // Optionally include spending stats
    if (showStats) {
      // Total spent (all time)
      const totalSpentResult = await pool.query(
        `SELECT COALESCE(SUM(amount_charged), 0) as total_spent,
                COUNT(*) as total_orders
         FROM api_transactions 
         WHERE uid = $1 AND status IN ('completed-api', 'completed', 'success')`,
        [uid]
      );

      // Spent today
      const todaySpentResult = await pool.query(
        `SELECT COALESCE(SUM(amount_charged), 0) as spent_today,
                COUNT(*) as orders_today
         FROM api_transactions 
         WHERE uid = $1 
           AND status IN ('completed-api', 'completed', 'success')
           AND created_at >= CURRENT_DATE`,
        [uid]
      );

      // Spent this month
      const monthSpentResult = await pool.query(
        `SELECT COALESCE(SUM(amount_charged), 0) as spent_month,
                COUNT(*) as orders_month
         FROM api_transactions 
         WHERE uid = $1 
           AND status IN ('completed-api', 'completed', 'success')
           AND created_at >= DATE_TRUNC('month', CURRENT_DATE)`,
        [uid]
      );

      // Pending orders
      const pendingResult = await pool.query(
        `SELECT COUNT(*) as pending_orders,
                COALESCE(SUM(amount_charged), 0) as pending_amount
         FROM api_transactions 
         WHERE uid = $1 AND status IN ('processing-api', 'processing', 'pending')`,
        [uid]
      );

      response.data.stats = {
        total_spent: formatAmount(totalSpentResult.rows[0].total_spent),
        total_orders: parseInt(totalSpentResult.rows[0].total_orders, 10),
        spent_today: formatAmount(todaySpentResult.rows[0].spent_today),
        orders_today: parseInt(todaySpentResult.rows[0].orders_today, 10),
        spent_this_month: formatAmount(monthSpentResult.rows[0].spent_month),
        orders_this_month: parseInt(monthSpentResult.rows[0].orders_month, 10),
        pending_orders: parseInt(pendingResult.rows[0].pending_orders, 10),
        pending_amount: formatAmount(pendingResult.rows[0].pending_amount)
      };
    }

    res.json(response);

  } catch (e) {
    console.error('wallet.get', e);
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Failed to fetch wallet balance'
      }
    });
  }
};

/**
 * GET /wallet/transactions - Get wallet transaction history
 */
exports.transactions = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'unauthorized',
          message: 'No user in request'
        }
      });
    }

    // ✅ Use getInput() for pagination/filters
    const input = getInput(req);

    const {
      limit,
      per_page,
      perPage,
      page,
      offset,
      status,
      type,
      category,
      from_date,
      fromDate,
      to_date,
      toDate,
      start_date,
      end_date
    } = input;

    const limitValue = Math.min(Number(limit || per_page || perPage) || 20, 100);
    const pageValue = Number(page) || 1;
    const offsetValue = Number(offset) || (pageValue - 1) * limitValue;
    const statusFilter = status || null;
    const typeFilter = type || category || null;
    const fromDateFilter = from_date || fromDate || start_date || null;
    const toDateFilter = to_date || toDate || end_date || null;

    // Build query
    let queryStr = `
      SELECT id, type, category, status, product_name, service_id,
             customer_id, amount, amount_charged, discount,
             balance_before, balance_after, request_id, 
             meta_data, created_at, updated_at
      FROM api_transactions 
      WHERE uid = $1
    `;
    const params = [uid];
    let paramIndex = 2;

    if (statusFilter) {
      queryStr += ` AND status = $${paramIndex}`;
      params.push(statusFilter);
      paramIndex++;
    }

    if (typeFilter) {
      queryStr += ` AND (type = $${paramIndex} OR category = $${paramIndex})`;
      params.push(typeFilter);
      paramIndex++;
    }

    if (fromDateFilter) {
      queryStr += ` AND created_at >= $${paramIndex}`;
      params.push(fromDateFilter);
      paramIndex++;
    }

    if (toDateFilter) {
      queryStr += ` AND created_at <= $${paramIndex}`;
      params.push(toDateFilter);
      paramIndex++;
    }

    queryStr += ` ORDER BY created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limitValue, offsetValue);

    const result = await pool.query(queryStr, params);

    // Get total count
    let countQuery = 'SELECT COUNT(*) FROM api_transactions WHERE uid = $1';
    const countParams = [uid];
    let countIndex = 2;

    if (statusFilter) {
      countQuery += ` AND status = $${countIndex}`;
      countParams.push(statusFilter);
      countIndex++;
    }

    if (typeFilter) {
      countQuery += ` AND (type = $${countIndex} OR category = $${countIndex})`;
      countParams.push(typeFilter);
      countIndex++;
    }

    if (fromDateFilter) {
      countQuery += ` AND created_at >= $${countIndex}`;
      countParams.push(fromDateFilter);
      countIndex++;
    }

    if (toDateFilter) {
      countQuery += ` AND created_at <= $${countIndex}`;
      countParams.push(toDateFilter);
    }

    const countResult = await pool.query(countQuery, countParams);
    const totalCount = parseInt(countResult.rows[0].count, 10);

    res.json({
      success: true,
      message: 'Transaction history retrieved',
      data: {
        transactions: result.rows.map(txn => ({
          id: txn.id,
          type: txn.type,
          category: txn.category,
          status: txn.status,
          product_name: txn.product_name,
          service_id: txn.service_id,
          customer_id: txn.customer_id,
          amount: formatAmount(txn.amount),
          amount_charged: formatAmount(txn.amount_charged),
          discount: formatAmount(txn.discount),
          balance_before: formatAmount(txn.balance_before),
          balance_after: formatAmount(txn.balance_after),
          request_id: txn.request_id,
          meta_data: txn.meta_data,
          created_at: txn.created_at,
          updated_at: txn.updated_at
        }))
      },
      filters: {
        status: statusFilter,
        type: typeFilter,
        from_date: fromDateFilter,
        to_date: toDateFilter
      },
      pagination: {
        total: totalCount,
        count: result.rows.length,
        limit: limitValue,
        page: pageValue,
        pages: Math.ceil(totalCount / limitValue)
      }
    });

  } catch (e) {
    console.error('wallet.transactions', e);
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Failed to fetch transactions'
      }
    });
  }
};

/**
 * GET /wallet/summary - Get wallet summary with stats
 */
exports.summary = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'unauthorized',
          message: 'No user in request'
        }
      });
    }

    // Fetch all data in parallel
    const [
      userResult,
      totalResult,
      todayResult,
      weekResult,
      monthResult,
      pendingResult,
      categoryResult
    ] = await Promise.all([
      // User balance
      pool.query('SELECT balance, full_name, email FROM users WHERE uid = $1', [uid]),
      
      // Total stats
      pool.query(`
        SELECT COALESCE(SUM(amount_charged), 0) as total,
               COUNT(*) as count
        FROM api_transactions 
        WHERE uid = $1 AND status IN ('completed-api', 'completed', 'success')
      `, [uid]),
      
      // Today
      pool.query(`
        SELECT COALESCE(SUM(amount_charged), 0) as total,
               COUNT(*) as count
        FROM api_transactions 
        WHERE uid = $1 
          AND status IN ('completed-api', 'completed', 'success')
          AND created_at >= CURRENT_DATE
      `, [uid]),
      
      // This week
      pool.query(`
        SELECT COALESCE(SUM(amount_charged), 0) as total,
               COUNT(*) as count
        FROM api_transactions 
        WHERE uid = $1 
          AND status IN ('completed-api', 'completed', 'success')
          AND created_at >= DATE_TRUNC('week', CURRENT_DATE)
      `, [uid]),
      
      // This month
      pool.query(`
        SELECT COALESCE(SUM(amount_charged), 0) as total,
               COUNT(*) as count
        FROM api_transactions 
        WHERE uid = $1 
          AND status IN ('completed-api', 'completed', 'success')
          AND created_at >= DATE_TRUNC('month', CURRENT_DATE)
      `, [uid]),
      
      // Pending
      pool.query(`
        SELECT COALESCE(SUM(amount_charged), 0) as total,
               COUNT(*) as count
        FROM api_transactions 
        WHERE uid = $1 AND status IN ('processing-api', 'processing', 'pending')
      `, [uid]),
      
      // By category
      pool.query(`
        SELECT category,
               COUNT(*) as count,
               COALESCE(SUM(amount_charged), 0) as total
        FROM api_transactions 
        WHERE uid = $1 AND status IN ('completed-api', 'completed', 'success')
        GROUP BY category
        ORDER BY total DESC
      `, [uid])
    ]);

    const user = userResult.rows[0];
    if (!user) {
      return res.status(404).json({
        success: false,
        error: { code: 'user_not_found', message: 'User not found' }
      });
    }

    res.json({
      success: true,
      message: 'Wallet summary retrieved',
      data: {
        balance: {
          current: Number(user.balance || 0),
          formatted: formatAmount(user.balance),
          currency: 'NGN',
          symbol: '₦'
        },
        user: {
          name: user.full_name,
          email: user.email
        },
        spending: {
          all_time: {
            amount: formatAmount(totalResult.rows[0].total),
            orders: parseInt(totalResult.rows[0].count, 10)
          },
          today: {
            amount: formatAmount(todayResult.rows[0].total),
            orders: parseInt(todayResult.rows[0].count, 10)
          },
          this_week: {
            amount: formatAmount(weekResult.rows[0].total),
            orders: parseInt(weekResult.rows[0].count, 10)
          },
          this_month: {
            amount: formatAmount(monthResult.rows[0].total),
            orders: parseInt(monthResult.rows[0].count, 10)
          }
        },
        pending: {
          amount: formatAmount(pendingResult.rows[0].total),
          orders: parseInt(pendingResult.rows[0].count, 10)
        },
        by_category: categoryResult.rows.map(row => ({
          category: row.category || 'other',
          amount: formatAmount(row.total),
          orders: parseInt(row.count, 10)
        }))
      }
    });

  } catch (e) {
    console.error('wallet.summary', e);
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Failed to fetch wallet summary'
      }
    });
  }
};
