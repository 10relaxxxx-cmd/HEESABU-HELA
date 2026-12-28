CREATE TABLE IF NOT EXISTS assistant_operations (
  id BIGINT NOT NULL AUTO_INCREMENT,
  operation_id CHAR(36) NOT NULL,
  business_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  request_id CHAR(36) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  proposal_json LONGTEXT NOT NULL,
  result_json LONGTEXT NULL,
  expires_at DATETIME(3) NOT NULL,
  completed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY assistant_operations_operation_id_uq (operation_id),
  UNIQUE KEY assistant_operations_request_uq (business_id, user_id, request_id),
  KEY assistant_operations_status_expiry_idx (status, expires_at),
  CONSTRAINT chk_assistant_operations_status
    CHECK (status IN ('pending', 'completed', 'cancelled', 'expired')),
  CONSTRAINT fk_assistant_operations_membership
    FOREIGN KEY (business_id, user_id)
    REFERENCES business_members (business_id, user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
