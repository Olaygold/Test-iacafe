-- Run each statement separately OUTSIDE a transaction after comparing existing indexes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ia_customer_history ON transactions(uid,created_at DESC,id DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ia_transaction_request ON transactions(request_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ia_funding_reference ON transactions(transaction_ref) WHERE type='deposit';
CREATE INDEX CONCURRENTLY IF NOT EXISTS ia_api_customer_order ON api_transactions(uid,request_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ia_active_plan_price ON api247_data_plans(network_id,user_price,name) WHERE active;
