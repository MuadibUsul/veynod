-- v3.108.0: high-selectivity partial & composite indexes for sub-10ms Loop overview,
-- runner placement queries, and workspace alert listings.

CREATE INDEX IF NOT EXISTS idx_timeline_ws_no_alert_time
    ON timeline_streams (workspace_id, created_at DESC)
    WHERE event_type <> 'ALERT_RAISED';

CREATE INDEX IF NOT EXISTS idx_runner_placements_ws_created
    ON runner_placements (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_runner_placements_ws_open_created
    ON runner_placements (workspace_id, created_at DESC)
    WHERE status IN ('suggested', 'offered', 'claimed', 'unplaced');

CREATE INDEX IF NOT EXISTS idx_situation_alerts_ws_state_id
    ON situation_alerts (workspace_id, state, id DESC);
