-- NULL means no workspace. Existing projects stay unassigned until the owner moves them.
ALTER TABLE threads ADD COLUMN workspaceId TEXT CHECK (workspaceId IS NULL OR kind = 'project');
