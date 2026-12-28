-- Reusable command snippets the user can search and quick-send into terminals.
-- Placeholders such as {{host}} / {{user}} are expanded client-side at send
-- time (the active session supplies the values); the raw command text is
-- stored here verbatim.
CREATE TABLE snippets (
    id          TEXT PRIMARY KEY NOT NULL,
    name        TEXT NOT NULL,
    command     TEXT NOT NULL,
    description TEXT,
    folder      TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX idx_snippets_name ON snippets(name COLLATE NOCASE);
