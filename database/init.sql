CREATE TABLE IF NOT EXISTS studios (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'independent' CHECK (account_type IN ('independent', 'studio')),
  currency CHAR(3) NOT NULL DEFAULT 'CLP',
  timezone TEXT NOT NULL DEFAULT 'America/Santiago',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_studio_id INTEGER REFERENCES studios(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS studio_memberships (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'resident', 'nomad')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  commission_percent NUMERIC(5, 2) NOT NULL DEFAULT 70.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, studio_id)
);

CREATE TABLE IF NOT EXISTS spaces (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_per_day NUMERIC(12, 2) NOT NULL DEFAULT 0,
  price_per_hour NUMERIC(12, 2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS guest_spot_requests (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  artist_name TEXT NOT NULL,
  artist_email TEXT NOT NULL,
  artist_instagram TEXT DEFAULT '',
  space_id INTEGER REFERENCES spaces(id) ON DELETE SET NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS commitment_categories (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom' CHECK (kind IN ('tattoo', 'marketing', 'meeting', 'space_rental', 'maintenance', 'personal', 'custom')),
  color TEXT NOT NULL DEFAULT '#7C3AED',
  icon TEXT NOT NULL DEFAULT 'calendar',
  requires_client BOOLEAN NOT NULL DEFAULT FALSE,
  requires_space BOOLEAN NOT NULL DEFAULT FALSE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  last_name TEXT DEFAULT '',
  rut TEXT,
  has_no_rut BOOLEAN NOT NULL DEFAULT FALSE,
  email TEXT,
  phone TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS appointments (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES commitment_categories(id) ON DELETE SET NULL,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  artist_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  space_id INTEGER REFERENCES spaces(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  work_details TEXT DEFAULT '',
  starts_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 180 CHECK (duration_minutes > 0),
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('inquiry', 'confirmed', 'deposit_paid', 'in_session', 'completed', 'cancelled', 'rescheduled', 'no_show', 'pending_client')),
  price NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  deposit NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (deposit >= 0),
  booking_token TEXT UNIQUE,
  token_expires_at TIMESTAMPTZ,
  token_views_count INTEGER NOT NULL DEFAULT 0,
  token_duration_hours NUMERIC(4, 1) DEFAULT 24,
  terms_accepted_at TIMESTAMPTZ,
  proposed_slots JSONB DEFAULT '[]'::jsonb,
  is_multi_session BOOLEAN DEFAULT FALSE,
  selected_slot_index INTEGER DEFAULT 0,
  external_source TEXT,
  external_uid TEXT,
  external_calendar_name TEXT,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transactions (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  artist_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  description TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  occurred_on DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS onboarding_profiles (
  id INTEGER PRIMARY KEY DEFAULT 1,
  role TEXT CHECK (role IN ('independent', 'studio_owner', 'apprentice')),
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  professional_name TEXT NOT NULL DEFAULT '',
  specialization TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  studio_name TEXT NOT NULL DEFAULT '',
  artist_count INTEGER,
  business_type TEXT,
  has_manager BOOLEAN NOT NULL DEFAULT FALSE,
  manager_name TEXT NOT NULL DEFAULT '',
  studio_location TEXT NOT NULL DEFAULT '',
  acquisition_source TEXT NOT NULL DEFAULT '',
  goals JSONB NOT NULL DEFAULT '[]'::jsonb,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER REFERENCES studios(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id INTEGER,
  details JSONB,
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS session_transcripts (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  session_kind TEXT NOT NULL DEFAULT 'custom' CHECK (session_kind IN ('custom', 'marketing', 'meeting', 'tattoo', 'space_rental', 'other')),
  title TEXT NOT NULL DEFAULT 'Apuntes de Sesión',
  raw_transcript TEXT NOT NULL DEFAULT '',
  structured_notes TEXT NOT NULL DEFAULT '',
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'needles' CHECK (category IN ('needles', 'inks', 'hygiene', 'aftercare', 'equipment', 'merch', 'other')),
  unit TEXT NOT NULL DEFAULT 'units' CHECK (unit IN ('units', 'boxes', 'bottles', 'packs', 'ml', 'rolls')),
  quantity NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  min_stock_alert NUMERIC(12, 2) NOT NULL DEFAULT 5,
  cost_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  sale_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  sku TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id SERIAL PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase', 'consumption', 'sale_external', 'transfer_internal', 'sale_internal', 'adjustment', 'request')),
  quantity NUMERIC(12, 2) NOT NULL,
  unit_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  from_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
  receipt_image_url TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS external_calendars (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple', 'custom_ics')),
  feed_url TEXT NOT NULL,
  calendar_name TEXT NOT NULL,
  last_synced_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduled_automations (
  id SERIAL PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('post_care_loyalty', 'confirmation_followup')),
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled', 'failed')),
  execution_log TEXT DEFAULT '',
  payload JSONB DEFAULT '{}'::jsonb,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Demo studio
INSERT INTO studios (id, name)
VALUES (1, 'Ink Sanctuary')
ON CONFLICT (id) DO NOTHING;

INSERT INTO onboarding_profiles (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- Demo spaces
INSERT INTO spaces (id, studio_id, name, description, price_per_day, price_per_hour, is_active)
VALUES 
  (1, 1, 'Box 1 · Luz Natural', 'Camilla ergonómica, lámpara de alta potencia y luz natural directa.', 45000, 10000, TRUE),
  (2, 1, 'Box 2 · Privado', 'Cabina cerrada acústicamente para piezas grandes o clientes reservados.', 55000, 12000, TRUE),
  (3, 1, 'Puesto Guest A', 'Estación flexible equipada para artistas visitantes.', 40000, 9000, TRUE)
ON CONFLICT (id) DO NOTHING;

-- Demo users
INSERT INTO users (id, email, password_hash, full_name)
VALUES 
  (1, 'owner@inksanctuary.com', 'a1b2c3d4e5f60718293a4b5c6d7e8f90:1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef', 'Marcus Creator'),
  (2, 'alex@inksanctuary.com', 'a1b2c3d4e5f60718293a4b5c6d7e8f90:1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef', 'Alex Rivera (Residente)'),
  (3, 'dani@nomadtattoo.com', 'a1b2c3d4e5f60718293a4b5c6d7e8f90:1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef', 'Dani Nomad (Visitante)')
ON CONFLICT (id) DO NOTHING;

-- Demo Memberships
INSERT INTO studio_memberships (user_id, studio_id, role, status)
VALUES 
  (1, 1, 'owner', 'active'),
  (2, 1, 'resident', 'active'),
  (3, 1, 'nomad', 'active')
ON CONFLICT (user_id, studio_id) DO NOTHING;

-- Demo Clients
INSERT INTO clients (id, studio_id, name, email, phone, notes)
VALUES 
  (1, 1, 'Julianne V.', 'julianne@example.com', '+56 9 5555 0101', 'Piel sensible en antebrazo. Prefiere tintas veganas sin níquel.'),
  (2, 1, 'Marcus R.', 'marcus@example.com', '+56 9 5555 0102', 'En proceso de manga completa estilo blackwork.')
ON CONFLICT (id) DO NOTHING;

-- Demo Appointments
INSERT INTO appointments (studio_id, client_id, artist_id, space_id, title, starts_at, duration_minutes, status, price, deposit)
SELECT 1, 1, 2, 1, 'Neo-traditional Rose', CURRENT_DATE + TIME '10:00', 180, 'deposit_paid', 180000, 60000
WHERE NOT EXISTS (SELECT 1 FROM appointments WHERE studio_id = 1 AND title = 'Neo-traditional Rose');

INSERT INTO appointments (studio_id, client_id, artist_id, space_id, title, starts_at, duration_minutes, status, price, deposit)
SELECT 1, 2, 3, 3, 'Fine Line Floral', CURRENT_DATE + TIME '15:30', 120, 'confirmed', 120000, 40000
WHERE NOT EXISTS (SELECT 1 FROM appointments WHERE studio_id = 1 AND title = 'Fine Line Floral');

-- Demo Transactions
INSERT INTO transactions (studio_id, kind, description, amount, occurred_on, artist_id)
SELECT 1, 'income', 'Seña - Neo-traditional Rose (Julianne V.)', 60000, CURRENT_DATE, 2
WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE studio_id = 1 AND description LIKE 'Seña - Neo-traditional Rose%');

INSERT INTO transactions (studio_id, kind, description, amount, occurred_on, artist_id)
SELECT 1, 'income', 'Seña - Fine Line Floral (Marcus R.)', 40000, CURRENT_DATE, 3
WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE studio_id = 1 AND description LIKE 'Seña - Fine Line Floral%');

INSERT INTO transactions (studio_id, kind, description, amount, occurred_on)
SELECT 1, 'expense', 'Insumos agujas y tintas', 35000, CURRENT_DATE
WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE studio_id = 1 AND description = 'Insumos agujas y tintas');

-- OAuth Linked Accounts (Google / Sign in with Apple)
CREATE TABLE IF NOT EXISTS user_oauth_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  provider_user_id TEXT NOT NULL,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_user_id)
);

CREATE INDEX IF NOT EXISTS idx_user_oauth_accounts_user_id ON user_oauth_accounts (user_id);

-- Sync SERIAL sequences after explicit ID seeds
SELECT setval(pg_get_serial_sequence('studios', 'id'), COALESCE((SELECT MAX(id) FROM studios), 1));
SELECT setval(pg_get_serial_sequence('spaces', 'id'), COALESCE((SELECT MAX(id) FROM spaces), 1));
SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1));
SELECT setval(pg_get_serial_sequence('clients', 'id'), COALESCE((SELECT MAX(id) FROM clients), 1));
