CREATE TABLE IF NOT EXISTS cutoff_closures (
    product_id varchar(32) REFERENCES products(id), day date NOT NULL, source text NOT NULL,
    organic_included boolean NOT NULL, fee_rate numeric NOT NULL CHECK (fee_rate BETWEEN 0 AND 1),
    closed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (product_id, day)
);
CREATE TABLE IF NOT EXISTS cutoff_lines (
    product_id varchar(32), day date, country text, channel text,
    spend numeric NOT NULL CHECK (spend >= 0), revenue numeric NOT NULL CHECK (revenue >= 0),
    PRIMARY KEY (product_id, day, country, channel),
    FOREIGN KEY (product_id, day) REFERENCES cutoff_closures(product_id, day)
);
CREATE TABLE IF NOT EXISTS cutoff_country_audience (
    product_id varchar(32), day date, country text, dau bigint, first_opens bigint,
    PRIMARY KEY(product_id,day,country), FOREIGN KEY(product_id,day) REFERENCES cutoff_closures(product_id,day)
);
-- One cumulative attribution observation per install cohort, version and age.
CREATE TABLE IF NOT EXISTS attribution_cohorts (
    product_id varchar(32) REFERENCES products(id), install_date date, version text, age integer,
    users bigint NOT NULL, spend numeric NOT NULL, revenue numeric NOT NULL, retained bigint,
    source text NOT NULL, PRIMARY KEY (product_id, install_date, version, age)
);
CREATE TABLE IF NOT EXISTS product_daily (
    product_id varchar(32) REFERENCES products(id), day date, version text, active_users bigint NOT NULL,
    revenue numeric NOT NULL, fullscreen_views bigint, fullscreen_seconds numeric,
    source text NOT NULL, PRIMARY KEY (product_id, day, version)
);
ALTER TABLE attribution_cohorts ADD COLUMN IF NOT EXISTS churned bigint;
ALTER TABLE attribution_cohorts ADD COLUMN IF NOT EXISTS installs bigint;
ALTER TABLE attribution_cohorts ADD COLUMN IF NOT EXISTS final_users bigint;
ALTER TABLE attribution_cohorts ADD COLUMN IF NOT EXISTS revenue_breakdown jsonb NOT NULL DEFAULT '{}';
ALTER TABLE product_daily ADD COLUMN IF NOT EXISTS engagement jsonb NOT NULL DEFAULT '{}';
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='attribution_cohorts'::regclass AND attname='segment') THEN
        ALTER TABLE attribution_cohorts ADD COLUMN segment jsonb NOT NULL DEFAULT '{}',
            DROP CONSTRAINT attribution_cohorts_pkey, ADD PRIMARY KEY(product_id,install_date,version,age,segment);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='product_daily'::regclass AND attname='segment') THEN
        ALTER TABLE product_daily ADD COLUMN segment jsonb NOT NULL DEFAULT '{}',
            DROP CONSTRAINT product_daily_pkey, ADD PRIMARY KEY(product_id,day,version,segment);
    END IF;
END $$;
CREATE TABLE IF NOT EXISTS tactic_schedules (
    campaign_id varchar(64) PRIMARY KEY REFERENCES campaigns(id), tactic_id varchar(64) REFERENCES tactics(id),
    enabled boolean NOT NULL DEFAULT false, cooldown_hours integer NOT NULL, budget_cap_vnd numeric NOT NULL
);
CREATE TABLE IF NOT EXISTS tactic_executions (
    id bigserial PRIMARY KEY, campaign_id varchar(64) NOT NULL REFERENCES campaigns(id), tactic_id varchar(64) NOT NULL,
    day date NOT NULL, hour integer NOT NULL, rule_number integer NOT NULL,
    external_id text NOT NULL, account_id text NOT NULL, change jsonb NOT NULL, state text NOT NULL,
    detail text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(campaign_id, day, hour)
);
CREATE INDEX IF NOT EXISTS tactic_executions_campaign_time ON tactic_executions(campaign_id,created_at DESC);
ALTER TABLE tactic_executions ADD COLUMN IF NOT EXISTS rule_key text;
CREATE TABLE IF NOT EXISTS creative_review_observations (
    job_id varchar(64) REFERENCES campaign_launch_jobs(id), creative_id varchar(64) REFERENCES creatives(id),
    ad_id text NOT NULL, provider_status text NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(job_id, creative_id, ad_id)
);
ALTER TABLE cutoff_lines ADD COLUMN IF NOT EXISTS paid_installs bigint;
ALTER TABLE cutoff_closures ADD COLUMN IF NOT EXISTS dau bigint;
ALTER TABLE cutoff_closures ADD COLUMN IF NOT EXISTS first_opens bigint;
CREATE TABLE IF NOT EXISTS business_costs (
    product_id varchar(32) REFERENCES products(id), day date, cloud_vnd numeric NOT NULL CHECK(cloud_vnd>=0),
    source text NOT NULL, PRIMARY KEY(product_id,day)
);
ALTER TABLE marketers ADD COLUMN IF NOT EXISTS access_role text NOT NULL DEFAULT 'viewer';
ALTER TABLE marketers ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE marketers ADD COLUMN IF NOT EXISTS member_key_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS marketers_member_key ON marketers(member_key_hash) WHERE member_key_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS monetization_days (
    product_id varchar(32) REFERENCES products(id), day date, active_users bigint,
    source text NOT NULL, PRIMARY KEY(product_id,day)
);
CREATE TABLE IF NOT EXISTS monetization_lines (
    product_id varchar(32), day date, kind text, name text, format text, revenue numeric NOT NULL,
    impressions bigint, requests bigint, filled bigint, subscribers bigint, eligible bigint, conversions bigint,
    PRIMARY KEY(product_id,day,kind,name,format), FOREIGN KEY(product_id,day) REFERENCES monetization_days(product_id,day)
);

ALTER TABLE marketers ADD COLUMN IF NOT EXISTS username text UNIQUE;
ALTER TABLE marketers ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE marketers ADD COLUMN IF NOT EXISTS auth_version integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash text PRIMARY KEY,
    member_id varchar(64) NOT NULL REFERENCES marketers(id) ON DELETE CASCADE,
    auth_version integer NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS web_sessions_expiry ON web_sessions(expires_at);
