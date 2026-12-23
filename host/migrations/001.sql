CREATE TABLE meta (revision INTEGER NOT NULL) STRICT;
INSERT INTO meta VALUES (0);

CREATE TABLE agents (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL, avatar TEXT NOT NULL
) STRICT;

CREATE TABLE threads (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('dm', 'chat', 'project')),
  agentId TEXT REFERENCES agents(id), model TEXT NOT NULL,
  sourceMessageId TEXT UNIQUE REFERENCES messages(id)
) STRICT;

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, threadId TEXT NOT NULL REFERENCES threads(id),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), text TEXT NOT NULL, createdAt INTEGER NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'canceled', 'unknown'))
) STRICT;
CREATE INDEX messages_thread ON messages(threadId, seq);

CREATE TABLE drafts (threadId TEXT PRIMARY KEY REFERENCES threads(id), text TEXT NOT NULL) STRICT;

-- hash binds a command ID to its payload without keeping the payload.
CREATE TABLE receipts (commandId TEXT PRIMARY KEY, hash TEXT NOT NULL, receipt TEXT NOT NULL) STRICT;

-- The dispatch outbox. 'launching' is committed before the provider is called.
CREATE TABLE runs (
  messageId TEXT PRIMARY KEY REFERENCES messages(id),
  phase TEXT NOT NULL CHECK (phase IN ('queued', 'launching', 'attached', 'reconcile', 'canceling', 'done'))
) STRICT;
CREATE INDEX runs_active ON runs(phase) WHERE phase <> 'done';

CREATE TABLE events (
  seq INTEGER PRIMARY KEY, messageId TEXT NOT NULL REFERENCES messages(id), at INTEGER NOT NULL, kind TEXT NOT NULL
) STRICT;

INSERT INTO agents (id, name, role, avatar) VALUES
  ('doug', 'Doug', 'Chief of staff', '🧭'),
  ('lola', 'Lola', 'Creative direction', '🎨'),
  ('felix', 'Felix', 'Analytics', '📊'),
  ('stella', 'Stella', 'Marketing', '📣');
INSERT INTO threads (id, title, kind, agentId, model)
  SELECT 'dm-' || id, name, 'dm', id, 'Claude · Opus' FROM agents ORDER BY seq;
