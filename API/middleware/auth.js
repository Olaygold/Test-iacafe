
// API/middleware/auth.js
const crypto = require('crypto');
const { pool } = require('../../db');

const ipaddr=require('ipaddr.js');
function clientIP(req){return req.ip||req.socket.remoteAddress;}
function matches(ip,entry){
 if(entry==='*')return true;
 try{const addr=ipaddr.process(ip);const [network,bits]=entry.includes('/')?ipaddr.parseCIDR(entry):[ipaddr.process(entry),addr.kind()==='ipv4'?32:128];return addr.kind()===network.kind()&&addr.match(network,bits);}catch{return false;}
}
/**
 * Get API key from multiple sources
 */
function extractApiKey(req) {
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

    if (typeof apiKey!=='string'||!apiKey||apiKey.length>512) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'auth_required',
          message: 'API key is required'
        },
        hint: 'Use X-API-Key or Authorization: Bearer <key>'
      });
    }

    // Hash the API key to compare with database
    const hash = crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');

    // Look up the API key
    const result = await pool.query(
      `SELECT k.id, k.uid, k.scopes, k.active, u.balance, u.full_name, u.email
       FROM user_api_keys k
       JOIN users u ON k.uid = u.uid
       WHERE k.key_hash = $1 AND k.active = TRUE AND k.revoked_at IS NULL AND u.is_locked IS NOT TRUE`,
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
      const allowed=cidrs.some(c=>matches(ip,c));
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

    // Log route templates, not request bodies, keys, query strings or recipient IDs.
    const route=req.route.path;
    res.once('finish',()=>pool.query('INSERT INTO cafe_ops.api_usage(uid,key_id,route,status) VALUES($1,$2,$3,$4)',[keyData.uid,keyData.id,route,res.statusCode]).catch(()=>console.error('API usage write failed')));
    const required=require('../../lib/scopes').required(route,req.method);
    // Legacy keys without explicit grants are read-only until replaced.
    const scopes=keyData.scopes?.length?keyData.scopes:['read'];
    if(route!=='/whoami'&&!scopes.includes(required))return res.status(403).json({success:false,error:{code:'insufficient_scope',message:'Required permission: '+required}});
    if(required!=='read'&&req.method!=='POST')return res.status(405).set('Allow','POST').json({success:false,error:{code:'post_required'}});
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
