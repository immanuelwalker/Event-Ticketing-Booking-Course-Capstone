-- THE DATABASE SCHEMA
--
-- The services already check every rule in JavaScript. So why repeat rules
-- here? Because the DATABASE is the last line of defence. Code has bugs, and a
-- bug cannot be allowed to leave a negative price or a booking for an event
-- that does not exist in the data. Constraints make the database refuse
-- impossible data no matter which code tried to write it.
--
--   PRIMARY KEY  each row has its own unique id
--   FOREIGN KEY  a row may only point at a row that really exists
--   UNIQUE       no two rows may share this value
--   CHECK        the value must satisfy a rule
--
-- Money is a whole number of kobo (INTEGER), never a decimal. Dates are ISO
-- text in UTC. Text in SQL goes in 'single quotes'; "double quotes" mean a
-- column name.

-- Users: not used by the API yet. Until real login arrives (Build 7), callers
-- only send an x-user-id header, which is why events.organizer_id and
-- bookings.user_id below are plain text and NOT foreign keys to this table.
-- Build 7 will connect them.
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  role          TEXT NOT NULL CHECK (role IN ('organizer', 'attendee', 'staff')),
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id           TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL CHECK (length(organizer_id) BETWEEN 1 AND 64),
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  city         TEXT NOT NULL CHECK (length(city)  BETWEEN 1 AND 80),
  venue        TEXT NOT NULL CHECK (length(venue) BETWEEN 1 AND 120),
  date         TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('draft', 'published'))
);

CREATE TABLE IF NOT EXISTS ticket_tiers (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL REFERENCES events (id),
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  price_kobo INTEGER NOT NULL CHECK (price_kobo BETWEEN 0 AND 1000000000),
  capacity   INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 1000000),
  sold       INTEGER NOT NULL DEFAULT 0,
  -- THE RULE THAT MATTERS MOST FOR S08: seats sold can never be negative and
  -- can never exceed the capacity, whatever the code above tries to do.
  CHECK (sold >= 0 AND sold <= capacity)
);

CREATE TABLE IF NOT EXISTS bookings (
  id         TEXT PRIMARY KEY,
  reference  TEXT NOT NULL UNIQUE,
  event_id   TEXT NOT NULL REFERENCES events (id),
  tier_id    TEXT NOT NULL REFERENCES ticket_tiers (id),
  user_id    TEXT NOT NULL CHECK (length(user_id) BETWEEN 1 AND 64),
  quantity   INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  total_kobo INTEGER NOT NULL CHECK (total_kobo >= 0),
  status     TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded', 'checked_in')),
  created_at TEXT NOT NULL,
  paid_at    TEXT,
  charge_id  TEXT
);

-- Looking things up by these columns is common, so give them an index.
CREATE INDEX IF NOT EXISTS idx_tiers_event     ON ticket_tiers (event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_tier   ON bookings (tier_id);
CREATE INDEX IF NOT EXISTS idx_bookings_user   ON bookings (user_id);