ALTER TABLE agents ADD COLUMN tools TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agents ADD COLUMN toolVersion INTEGER NOT NULL DEFAULT 0;
UPDATE agents SET tools = '["read","cut"]';
