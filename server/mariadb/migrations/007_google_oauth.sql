ALTER TABLE users
  MODIFY COLUMN password_hash VARCHAR(255) NULL,
  ADD COLUMN IF NOT EXISTS google_sub VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE KEY IF NOT EXISTS users_google_sub_uq (google_sub);

CREATE TABLE google_oauth_states (
  state_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  nonce_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  code_verifier VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  intent VARCHAR(16) NOT NULL,
  user_id BIGINT NULL,
  session_id BIGINT NULL,
  business_name TEXT NULL,
  owner_name TEXT NULL,
  phone TEXT NULL,
  business_type VARCHAR(191) NULL,
  location TEXT NULL,
  frontend_origin VARCHAR(255) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (state_hash),
  KEY google_oauth_states_expiry_idx (expires_at),
  CONSTRAINT chk_google_oauth_states_intent CHECK (intent IN ('login', 'register', 'link')),
  CONSTRAINT fk_google_oauth_states_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_google_oauth_states_session FOREIGN KEY (session_id)
    REFERENCES sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
