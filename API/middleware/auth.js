
// API/middleware/auth.js
const crypto = require('crypto');
const { pool } = require('../../db');

function clientIP(req) {
  const xff = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Get API key from multiple sources
 */
function extractApiKey(req) {
  // 1. From req.input (normalized by universalParser)
  if (req.input?.api_key) {
    return req.input.api_key;
  }

  // 2. From query string
  if (req.query?.api_key) {
    return req.query.api_key;
  }

  // 3. From body
  if (req.body?.api_key) {
    return req.body.api_key;
  }

  // 4. From x-api-key header
  if (req.headers['x-api-key']) {
    return req.headers['x-api-key'];
  }

  // 5. From api-key header
  if (req.headers['api-key']) {
    return req.headers['api-key'];
  }

  // 6. From Authorization header
  const auth = req.headers['authorization'] || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  if (auth.startsWith('Token ')) {
    return auth.slice(6).trim();
  }

  return null;
}

module.exports = async function auth(req, res, next) {
  try {
    const apiKey = extractApiKey(req);

    if (!apiKey) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'auth_required',
          message: 'API key is required'
        },
        hint: 'Provide api_key via query param, request body, x-api-key header, or Authorization: Bearer <key>'
      });
    }

    // Hash the API key to compare with database
    const hash = crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');

    // Look up the API key
    const result = await pool.query(
      `SELECT k.id, k.uid, k.scopes, k.active, u.balance, u.full_name, u.email
       FROM user_api_keys k
       JOIN users u ON k.uid = u.uid
       WHERE k.key_hash = $1 AND k.active = TRUE`,
      [hash]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'invalid_api_key',
          message: 'Invalid or inactive API key'
        }
      });
    }

    const keyData = result.rows[0];
    const ip = clientIP(req);

    // Attach to request for use in routes
    req.api = {
      keyId: keyData.id,
      uid: keyData.uid,
      scopes: keyData.scopes || [],
      ip: ip
    };

    // Also attach user info for convenience
    req.developer = {
      uid: keyData.uid,
      balance: parseFloat(keyData.balance || 0),
      name: keyData.full_name,
      email: keyData.email
    };

    // IP allowlist check
    const ipResult = await pool.query(
      'SELECT cidrs FROM user_ip_allowlist WHERE uid = $1',
      [keyData.uid]
    );

    const cidrs = ipResult.rows[0]?.cidrs || [];

    if (cidrs.length > 0) {
      const allowed = cidrs.some(cidr => {
        if (cidr === '*' || cidr === '0.0.0.0/0') return true;
        // Simple prefix check (for basic CIDR support)
        const prefix = cidr.replace('/32', '').replace('/24', '').split('.').slice(0, 3).join('.');
        return ip.startsWith(prefix) || ip === cidr.replace('/32', '');
      });

      if (!allowed) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'ip_not_allowed',
            message: 'Your IP is not on the allowlist'
          },
          your_ip: ip
        });
      }
    }

    // Update last used (non-blocking)
    pool.query(
      'UPDATE user_api_keys SET last_used_at = NOW(), last_ip = $1 WHERE id = $2',
      [ip, keyData.id]
    ).catch(() => {});

    next();

  } catch (error) {
    console.error('Auth middleware error:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Authentication failed'
      }
    });
  }
};
