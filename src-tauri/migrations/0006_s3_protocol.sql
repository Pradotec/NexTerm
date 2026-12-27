-- Widen the sessions.protocol CHECK to also allow 's3'. Adding Protocol::S3
-- (generic S3-compatible object storage) means a session saved with protocol
-- 's3' must pass the CHECK; the 0005 constraint listed only
-- ssh/sftp/ftp/rdp/vnc/telnet/rlogin/serial/local, so it would fail with a CHECK
-- error on a fresh database. SQLite cannot alter a CHECK in place, so the table
-- is rebuilt — exactly as 0005 did.
--
-- sqlx runs each migration inside a transaction with foreign_keys ON (on SQLite
-- it ignores the no-transaction directive, and PRAGMA foreign_keys is a no-op
-- inside a transaction). With foreign keys on, DROP TABLE performs an implicit
-- DELETE that fires ON DELETE CASCADE / SET NULL on the child tables — which
-- would wipe session_tags and tunnels and unlink the history tables. To avoid
-- any data loss we snapshot the child rows into TEMP tables, rebuild sessions,
-- then restore them.

CREATE TEMP TABLE _bk_session_tags AS SELECT * FROM session_tags;
CREATE TEMP TABLE _bk_tunnels AS SELECT * FROM tunnels;
CREATE TEMP TABLE _bk_links AS
             SELECT 'connection_history' AS tbl, id, session_id FROM connection_history WHERE session_id IS NOT NULL
   UNION ALL SELECT 'command_history',          id, session_id FROM command_history    WHERE session_id IS NOT NULL
   UNION ALL SELECT 'transfer_history',         id, session_id FROM transfer_history   WHERE session_id IS NOT NULL
   UNION ALL SELECT 'activity_log',             id, session_id FROM activity_log       WHERE session_id IS NOT NULL;

CREATE TABLE sessions_new (
    id                   TEXT PRIMARY KEY NOT NULL,
    name                 TEXT NOT NULL,
    protocol             TEXT NOT NULL CHECK (protocol IN ('ssh','sftp','ftp','rdp','vnc','telnet','rlogin','serial','local','s3')),
    host                 TEXT NOT NULL DEFAULT '',
    port                 INTEGER,
    username             TEXT,
    auth_method          TEXT NOT NULL DEFAULT 'password'
                         CHECK (auth_method IN ('password','key','agent','keyboard_interactive','none')),
    credential_id        TEXT REFERENCES credentials(id) ON DELETE SET NULL,
    ssh_key_id           TEXT REFERENCES ssh_keys(id) ON DELETE SET NULL,
    private_key_path     TEXT,
    folder_id            TEXT REFERENCES folders(id) ON DELETE SET NULL,
    environment          TEXT NOT NULL DEFAULT 'other'
                         CHECK (environment IN ('production','staging','development','test','local','other')),
    favorite             INTEGER NOT NULL DEFAULT 0,
    color                TEXT,
    icon                 TEXT,
    description          TEXT,
    options              TEXT NOT NULL DEFAULT '{}',
    sort_order           INTEGER NOT NULL DEFAULT 0,
    last_connected_at    TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);
INSERT INTO sessions_new
    (id, name, protocol, host, port, username, auth_method, credential_id, ssh_key_id,
     private_key_path, folder_id, environment, favorite, color, icon, description, options,
     sort_order, last_connected_at, created_at, updated_at)
SELECT
     id, name, protocol, host, port, username, auth_method, credential_id, ssh_key_id,
     private_key_path, folder_id, environment, favorite, color, icon, description, options,
     sort_order, last_connected_at, created_at, updated_at
FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX idx_sessions_folder ON sessions(folder_id);
CREATE INDEX idx_sessions_favorite ON sessions(favorite);
CREATE INDEX idx_sessions_last_connected ON sessions(last_connected_at);

-- Restore the CASCADE children (their rows were deleted by the implicit DELETE).
INSERT INTO session_tags SELECT * FROM _bk_session_tags;
INSERT INTO tunnels SELECT * FROM _bk_tunnels;

-- Restore the SET NULL links (rows kept, session_id was nulled).
UPDATE connection_history SET session_id =
    (SELECT session_id FROM _bk_links WHERE tbl = 'connection_history' AND id = connection_history.id)
    WHERE id IN (SELECT id FROM _bk_links WHERE tbl = 'connection_history');
UPDATE command_history SET session_id =
    (SELECT session_id FROM _bk_links WHERE tbl = 'command_history' AND id = command_history.id)
    WHERE id IN (SELECT id FROM _bk_links WHERE tbl = 'command_history');
UPDATE transfer_history SET session_id =
    (SELECT session_id FROM _bk_links WHERE tbl = 'transfer_history' AND id = transfer_history.id)
    WHERE id IN (SELECT id FROM _bk_links WHERE tbl = 'transfer_history');
UPDATE activity_log SET session_id =
    (SELECT session_id FROM _bk_links WHERE tbl = 'activity_log' AND id = activity_log.id)
    WHERE id IN (SELECT id FROM _bk_links WHERE tbl = 'activity_log');

DROP TABLE _bk_session_tags;
DROP TABLE _bk_tunnels;
DROP TABLE _bk_links;
