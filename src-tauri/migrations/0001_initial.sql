-- NexTerm initial schema.
-- Secrets are NEVER stored here: credentials only hold references into the OS vault.
PRAGMA foreign_keys = ON;

CREATE TABLE folders (
    id          TEXT PRIMARY KEY NOT NULL,
    parent_id   TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    color       TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    expanded    INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX idx_folders_parent ON folders(parent_id);

CREATE TABLE credentials (
    id          TEXT PRIMARY KEY NOT NULL,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('password','passphrase','token','rdp','other')),
    username    TEXT,
    -- opaque key used to look the secret up in the OS credential store
    vault_ref   TEXT NOT NULL UNIQUE,
    description TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE ssh_keys (
    id               TEXT PRIMARY KEY NOT NULL,
    name             TEXT NOT NULL,
    key_type         TEXT NOT NULL,
    fingerprint      TEXT,
    public_key       TEXT,
    private_key_path TEXT,
    passphrase_credential_id TEXT REFERENCES credentials(id) ON DELETE SET NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

CREATE TABLE sessions (
    id                   TEXT PRIMARY KEY NOT NULL,
    name                 TEXT NOT NULL,
    protocol             TEXT NOT NULL CHECK (protocol IN ('ssh','sftp','rdp','vnc','telnet','serial','local')),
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
    -- protocol-specific options (timeouts, keepalive, startup command, terminal type, shell, bastion ...)
    options              TEXT NOT NULL DEFAULT '{}',
    sort_order           INTEGER NOT NULL DEFAULT 0,
    last_connected_at    TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);
CREATE INDEX idx_sessions_folder ON sessions(folder_id);
CREATE INDEX idx_sessions_favorite ON sessions(favorite);
CREATE INDEX idx_sessions_last_connected ON sessions(last_connected_at);

CREATE TABLE tags (
    id    TEXT PRIMARY KEY NOT NULL,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT
);

CREATE TABLE session_tags (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    tag_id     TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (session_id, tag_id)
);
CREATE INDEX idx_session_tags_tag ON session_tags(tag_id);

CREATE TABLE tunnels (
    id           TEXT PRIMARY KEY NOT NULL,
    name         TEXT NOT NULL,
    session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('local','remote','dynamic')),
    bind_address TEXT NOT NULL DEFAULT '127.0.0.1',
    bind_port    INTEGER NOT NULL,
    target_host  TEXT,
    target_port  INTEGER,
    auto_start   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
CREATE INDEX idx_tunnels_session ON tunnels(session_id);

CREATE TABLE macros (
    id          TEXT PRIMARY KEY NOT NULL,
    name        TEXT NOT NULL,
    description TEXT,
    shortcut    TEXT,
    protocols   TEXT NOT NULL DEFAULT '[]',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE macro_steps (
    id         TEXT PRIMARY KEY NOT NULL,
    macro_id   TEXT NOT NULL REFERENCES macros(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('command','delay')),
    value      TEXT NOT NULL
);
CREATE INDEX idx_macro_steps_macro ON macro_steps(macro_id, position);

CREATE TABLE connection_history (
    id          TEXT PRIMARY KEY NOT NULL,
    session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    session_name TEXT NOT NULL,
    protocol    TEXT NOT NULL,
    host        TEXT NOT NULL,
    event       TEXT NOT NULL CHECK (event IN ('attempt','connected','disconnected','error')),
    message     TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX idx_connection_history_created ON connection_history(created_at);
CREATE INDEX idx_connection_history_session ON connection_history(session_id);

CREATE TABLE command_history (
    id          TEXT PRIMARY KEY NOT NULL,
    session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    command     TEXT NOT NULL,
    source      TEXT NOT NULL,
    exit_status INTEGER,
    created_at  TEXT NOT NULL
);
CREATE INDEX idx_command_history_created ON command_history(created_at);

CREATE TABLE transfer_history (
    id          TEXT PRIMARY KEY NOT NULL,
    session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    direction   TEXT NOT NULL CHECK (direction IN ('upload','download')),
    source      TEXT NOT NULL,
    destination TEXT NOT NULL,
    bytes       INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL,
    message     TEXT,
    created_at  TEXT NOT NULL
);

CREATE TABLE application_settings (
    key        TEXT PRIMARY KEY NOT NULL,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE workspace_layouts (
    id         TEXT PRIMARY KEY NOT NULL,
    name       TEXT NOT NULL,
    layout     TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE recent_items (
    id         TEXT PRIMARY KEY NOT NULL,
    item_type  TEXT NOT NULL,
    item_id    TEXT NOT NULL,
    opened_at  TEXT NOT NULL,
    UNIQUE(item_type, item_id)
);

CREATE TABLE known_hosts (
    id          TEXT PRIMARY KEY NOT NULL,
    host        TEXT NOT NULL,
    port        INTEGER NOT NULL,
    key_type    TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    public_key  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    UNIQUE(host, port, key_type)
);
