-- v3.109.0: Commercial Paddle Billing mirror (customers, subscriptions, webhook ledger)
-- plus principal_metrics retention index.

CREATE TABLE IF NOT EXISTS paddle_customers (
    customer_id   TEXT PRIMARY KEY,
    email         TEXT NOT NULL,
    last_event_at TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_paddle_customers_email
    ON paddle_customers (LOWER(email));

CREATE TABLE IF NOT EXISTS paddle_subscriptions (
    subscription_id               TEXT PRIMARY KEY,
    customer_id                   TEXT NOT NULL,
    workspace_id                  UUID REFERENCES workspaces(id) ON DELETE SET NULL,
    tenant_id                     TEXT,
    user_id                       UUID REFERENCES human_users(id) ON DELETE SET NULL,
    subscription_status           TEXT NOT NULL,
    plan_slug                     TEXT NOT NULL,
    price_id                      TEXT NOT NULL,
    product_id                    TEXT NOT NULL,
    billing_interval              TEXT,
    currency_code                 TEXT,
    unit_amount                   TEXT,
    next_billed_at                TIMESTAMPTZ,
    trial_ends_at                 TIMESTAMPTZ,
    scheduled_change_action       TEXT,
    scheduled_change_effective_at TIMESTAMPTZ,
    paddle_created_at             TIMESTAMPTZ,
    last_event_at                 TIMESTAMPTZ,
    custom_data                   JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_paddle_subs_workspace
    ON paddle_subscriptions (workspace_id, paddle_created_at DESC);

CREATE INDEX IF NOT EXISTS idx_paddle_subs_customer
    ON paddle_subscriptions (customer_id);

CREATE INDEX IF NOT EXISTS idx_paddle_subs_user
    ON paddle_subscriptions (user_id);

CREATE INDEX IF NOT EXISTS idx_paddle_subs_status
    ON paddle_subscriptions (subscription_status);

CREATE TABLE IF NOT EXISTS paddle_webhook_events (
    event_id     TEXT PRIMARY KEY,
    event_type   TEXT NOT NULL,
    occurred_at  TIMESTAMPTZ,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_principal_metrics_minute
    ON principal_metrics (minute);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentgraph_app') THEN
        GRANT SELECT ON paddle_customers, paddle_subscriptions TO agentgraph_app;
    END IF;
END $$;

