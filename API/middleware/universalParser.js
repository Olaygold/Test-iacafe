
// API/middleware/universalParser.js
const express = require('express');
const multer = require('multer');

// Create multer instance once (not inside function)
const upload = multer();

/**
 * Universal Request Parser Middleware
 * Normalizes all input into req.input
 */
function universalParser(req, res, next) {
  // Initialize req.input
  req.input = {};

  // 1. Query parameters (GET ?key=value)
  if (req.query && typeof req.query === 'object') {
    Object.assign(req.input, req.query);
  }

  // 2. URL params (:id, :request_id, etc.)
  if (req.params && typeof req.params === 'object') {
    Object.assign(req.input, req.params);
  }

  // 3. Body (POST/PUT data) - could be object or still string
  if (req.body) {
    if (typeof req.body === 'object') {
      Object.assign(req.input, req.body);
    } else if (typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body);
        Object.assign(req.input, parsed);
      } catch (e) {
        // Not JSON, try query string format
        const params = new URLSearchParams(req.body);
        for (const [key, value] of params) {
          req.input[key] = value;
        }
      }
    }
  }

  // 4. API key from headers (multiple formats)
  if (!req.input.api_key) {
    // x-api-key header
    if (req.headers['x-api-key']) {
      req.input.api_key = req.headers['x-api-key'];
    }
    // api-key header
    else if (req.headers['api-key']) {
      req.input.api_key = req.headers['api-key'];
    }
    // Authorization: Bearer xxx
    else if (req.headers['authorization']) {
      const auth = req.headers['authorization'];
      if (auth.startsWith('Bearer ')) {
        req.input.api_key = auth.slice(7).trim();
      } else if (auth.startsWith('Token ')) {
        req.input.api_key = auth.slice(6).trim();
      }
    }
  }

  // 5. Other custom headers
  const headerMappings = {
    'x-request-id': 'request_id',
    'x-phone': 'phone',
    'x-amount': 'amount',
    'x-network': 'network'
  };

  for (const [header, key] of Object.entries(headerMappings)) {
    if (req.headers[header] && !req.input[key]) {
      req.input[key] = req.headers[header];
    }
  }

  // Debug log (remove in production)
  if (process.env.DEBUG_API === 'true') {
    console.log('[API] Method:', req.method);
    console.log('[API] Content-Type:', req.headers['content-type']);
    console.log('[API] req.input:', req.input);
  }

  next();
}

/**
 * Creates middleware chain that handles ALL content types
 * IMPORTANT: Apply all parsers unconditionally
 */
function createUniversalHandler() {
  const jsonParser = express.json({ 
    limit: '10mb',
    strict: false // Allow primitives
  });
  
  const urlencodedParser = express.urlencoded({ 
    extended: true, 
    limit: '10mb' 
  });
  
  const multipartParser = upload.none();

  return [
    // 1. Try JSON parsing
    (req, res, next) => {
      const contentType = (req.headers['content-type'] || '').toLowerCase();
      
      // Skip if no body expected
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        return next();
      }

      if (contentType.includes('application/json')) {
        return jsonParser(req, res, next);
      }
      next();
    },

    // 2. Try URL-encoded parsing
    (req, res, next) => {
      const contentType = (req.headers['content-type'] || '').toLowerCase();
      
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        return next();
      }

      if (contentType.includes('application/x-www-form-urlencoded')) {
        return urlencodedParser(req, res, next);
      }
      next();
    },

    // 3. Try multipart parsing
    (req, res, next) => {
      const contentType = (req.headers['content-type'] || '').toLowerCase();
      
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        return next();
      }

      if (contentType.includes('multipart/form-data')) {
        return multipartParser(req, res, next);
      }
      next();
    },

    // 4. Fallback: Try to parse raw body as JSON or form-data
    (req, res, next) => {
      const contentType = (req.headers['content-type'] || '').toLowerCase();
      
      // If no content-type but has body, try JSON
      if (!contentType && req.method !== 'GET' && !req.body) {
        return jsonParser(req, res, (err) => {
          // Ignore parsing errors, continue
          next();
        });
      }
      next();
    },

    // 5. Finally normalize everything into req.input
    universalParser
  ];
}

module.exports = { universalParser, createUniversalHandler };
