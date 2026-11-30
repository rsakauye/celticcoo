-- Event and shop submissions from /submit. Apply by hand to the live
-- intake database before the form that writes this table is deployed.
-- A deploy does not apply this file. Safe to re-run: IF NOT EXISTS.
--
-- status stays pending until a person adds the event or shop in the
-- usual data file. This table has no public reader. Nothing here is
-- published, and the insert below always writes pending.

CREATE TABLE IF NOT EXISTS directory_submissions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('event', 'vendor')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending')),
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  province TEXT NOT NULL DEFAULT '',
  venue TEXT NOT NULL DEFAULT '',
  dates TEXT NOT NULL DEFAULT '',
  public_url TEXT NOT NULL,
  public_json TEXT NOT NULL,
  submitter_name TEXT NOT NULL,
  submitter_email TEXT NOT NULL,
  submitter_role TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS directory_submissions_created ON directory_submissions (created_at);
