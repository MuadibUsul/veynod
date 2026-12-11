-- v3.111.0: GitHub OAuth account identity column and partial unique index.

ALTER TABLE human_users
    ADD COLUMN IF NOT EXISTS github_id VARCHAR(255);

CREATE UNIQUE INDEX IF NOT EXISTS uq_human_users_github_id
    ON human_users (github_id)
    WHERE github_id IS NOT NULL;
