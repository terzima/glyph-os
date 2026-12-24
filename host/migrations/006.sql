-- Append only. The highest version per project is its current state.
CREATE TABLE project_states (
  threadId TEXT NOT NULL REFERENCES threads(id), version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('finish', 'archive', 'unarchive', 'fresh', 'restore')),
  archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
  -- Prompts use only messages after contextAfter. NULL means the whole conversation.
  contextAfter TEXT REFERENCES messages(id),
  -- Carried forward from the finish that wrote it, so restoring a version brings both back.
  outcome TEXT,
  -- The version that restore returns to. 0 means the project before any change.
  undo INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (threadId, version),
  CHECK (action <> 'finish' OR (archived = 1 AND outcome IS NOT NULL AND contextAfter IS NOT NULL))
) STRICT;
