CREATE TABLE memories (
  id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL,
  scope TEXT NOT NULL, target TEXT, status TEXT NOT NULL, text TEXT NOT NULL,
  sourceId TEXT REFERENCES messages(id), updatedAt INTEGER NOT NULL,
  PRIMARY KEY(id,version)
) STRICT;
CREATE VIEW current_memory AS SELECT m.* FROM memories m
  WHERE NOT EXISTS (SELECT 1 FROM memories n WHERE n.id=m.id AND n.version>m.version);
CREATE VIRTUAL TABLE memory_search USING fts5(id UNINDEXED, text, tokenize='porter unicode61');
ALTER TABLE messages ADD COLUMN memoryRefs TEXT;
