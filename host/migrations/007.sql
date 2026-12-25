-- A reusable selection points to original Library revisions. Empty selections keep their version.
ALTER TABLE threads ADD COLUMN assets TEXT;
ALTER TABLE runs ADD COLUMN checkpoint TEXT;
