-- Standalone network drives (SMB/CIFS, WebDAV, FTP) defined and mounted
-- directly from the Mounts view, independent of any SSH session. Each row holds
-- only the non-secret connection fields; the password is stored in the OS vault
-- keyed by the row id (vault ref "network-mount:<id>"), never here.
CREATE TABLE network_mounts (
    id             TEXT PRIMARY KEY NOT NULL,
    name           TEXT NOT NULL,
    type           TEXT NOT NULL,            -- 'smb' | 'webdav' | 'ftp'
    host           TEXT,
    port           INTEGER,
    share          TEXT,                     -- SMB share name
    url            TEXT,                     -- WebDAV server URL
    domain         TEXT,                     -- SMB domain (NTLM)
    vendor         TEXT,                     -- WebDAV vendor hint
    username       TEXT,
    remote_path    TEXT,                     -- subtree exposed as the drive root
    drive_letter   TEXT,                     -- preferred Windows drive letter
    mount_path     TEXT,                     -- custom Unix mountpoint
    cache_mode     TEXT,                     -- off|minimal|writes|full
    cache_max_size TEXT,                     -- rclone size token, e.g. "10G"
    explicit_tls   INTEGER NOT NULL DEFAULT 0, -- FTP: explicit FTPS (AUTH TLS)
    auto_mount     INTEGER NOT NULL DEFAULT 0, -- mount automatically at startup
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);
CREATE INDEX idx_network_mounts_name ON network_mounts(name COLLATE NOCASE);
