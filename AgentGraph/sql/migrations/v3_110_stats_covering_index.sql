-- v3.110.0: covering index on timeline_streams so workspace_stats aggregates
-- (count, sum(token_cost), avg(latency_ms), max(created_at)) execute via
-- Index-Only Scan without touching heap pages.

CREATE INDEX IF NOT EXISTS idx_timeline_ws_stats
    ON timeline_streams (workspace_id, created_at DESC)
    INCLUDE (token_cost, latency_ms);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_ws_created_amount
    ON usage_ledger (workspace_id, created_at DESC)
    INCLUDE (amount);
