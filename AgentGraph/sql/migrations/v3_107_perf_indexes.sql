-- v3.107.0: composite & partial indexes for /v1/loop/overview, timeline_streams,
-- recent DONE collab_tasks, and scheduled export row_hashes pruning.

CREATE INDEX IF NOT EXISTS idx_timeline_ws_sig_time
    ON timeline_streams (workspace_id, agent_signature, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_timeline_ws_type_time
    ON timeline_streams (workspace_id, event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_collab_tasks_ws_status_updated
    ON collab_tasks (workspace_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_exports_with_row_hashes
    ON exports (created_at)
    WHERE row_hashes IS NOT NULL;
