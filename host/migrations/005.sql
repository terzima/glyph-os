-- Append only. The highest version per thread and kind is the current baseline.
CREATE TABLE approvals (
  threadId TEXT NOT NULL REFERENCES threads(id), kind TEXT NOT NULL CHECK (kind IN ('cut', 'document')),
  version INTEGER NOT NULL, name TEXT NOT NULL, revision TEXT NOT NULL,
  artifact TEXT, sourceId TEXT REFERENCES messages(id), text TEXT, approvedAt INTEGER NOT NULL,
  PRIMARY KEY (threadId, kind, version),
  CHECK ((kind = 'cut' AND artifact IS NOT NULL AND sourceId IS NOT NULL AND text IS NULL) OR
    (kind = 'document' AND artifact IS NULL AND sourceId IS NULL AND text IS NOT NULL))
) STRICT;
