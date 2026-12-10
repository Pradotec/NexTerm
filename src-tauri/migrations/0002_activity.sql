-- Generic activity log for tunnels, macros, multi-execution and network
-- diagnostics. Never stores secrets or terminal output.
CREATE TABLE activity_log (
    id          TEXT PRIMARY KEY NOT NULL,
    category    TEXT NOT NULL CHECK (category IN ('tunnel','macro','multi_exec','network','monitoring','transfer','system')),
    session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    detail      TEXT,
    status      TEXT NOT NULL DEFAULT 'info',
    created_at  TEXT NOT NULL
);
CREATE INDEX idx_activity_created ON activity_log(created_at);
CREATE INDEX idx_activity_category ON activity_log(category, created_at);
CREATE INDEX idx_transfer_history_created ON transfer_history(created_at);
