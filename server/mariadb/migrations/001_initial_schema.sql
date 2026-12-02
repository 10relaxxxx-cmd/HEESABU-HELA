CREATE TABLE IF NOT EXISTS businesses (
  id BIGINT NOT NULL AUTO_INCREMENT,
  name TEXT NOT NULL,
  business_type VARCHAR(191) NOT NULL DEFAULT 'general_retail',
  phone TEXT NULL,
  email TEXT NULL,
  location TEXT NULL,
  currency VARCHAR(16) NOT NULL DEFAULT 'KES',
  timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Nairobi',
  logo_url TEXT NULL,
  tax_pin VARCHAR(191) NULL,
  receipt_footer TEXT NULL DEFAULT 'Thank you for shopping with us!',
  allow_negative_stock TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT chk_businesses_allow_negative_stock CHECK (allow_negative_stock IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT NOT NULL AUTO_INCREMENT,
  email VARCHAR(320) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  full_name TEXT NULL,
  phone TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY users_email_uq (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS plans (
  id BIGINT NOT NULL AUTO_INCREMENT,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  monthly_price_kes BIGINT NOT NULL DEFAULT 0,
  max_users BIGINT NOT NULL DEFAULT 1,
  max_branches BIGINT NOT NULL DEFAULT 1,
  storage_mb BIGINT NOT NULL DEFAULT 100,
  support_level VARCHAR(191) NOT NULL DEFAULT 'email',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order BIGINT NOT NULL DEFAULT 0,
  features LONGTEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY plans_name_uq (name),
  CONSTRAINT chk_plans_is_active CHECK (is_active IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS business_members (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  email VARCHAR(320) NOT NULL,
  full_name TEXT NULL,
  phone TEXT NULL,
  role VARCHAR(191) NOT NULL DEFAULT 'cashier',
  status VARCHAR(191) NOT NULL DEFAULT 'invited',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY business_members_business_email_uq (business_id, email),
  KEY business_members_business_idx (business_id),
  CONSTRAINT fk_business_members_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS branches (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  name TEXT NOT NULL,
  location TEXT NULL,
  phone TEXT NULL,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY branches_business_id_uq (business_id, id),
  KEY branches_business_idx (business_id),
  CONSTRAINT chk_branches_is_default CHECK (is_default IN (0, 1)),
  CONSTRAINT chk_branches_is_active CHECK (is_active IN (0, 1)),
  CONSTRAINT fk_branches_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS subscriptions (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  plan_id BIGINT NOT NULL,
  status VARCHAR(64) NOT NULL DEFAULT 'trial',
  trial_ends_at DATETIME(3) NULL,
  current_period_start DATETIME(3) NULL,
  current_period_end DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY subscriptions_business_uq (business_id),
  UNIQUE KEY subscriptions_business_id_uq (business_id, id),
  KEY subscriptions_plan_idx (plan_id),
  CONSTRAINT fk_subscriptions_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_subscriptions_plan FOREIGN KEY (plan_id)
    REFERENCES plans (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS payment_transactions (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  subscription_id BIGINT NULL,
  plan_id BIGINT NULL,
  amount_kes BIGINT NOT NULL DEFAULT 0,
  method VARCHAR(64) NOT NULL DEFAULT 'mpesa',
  status VARCHAR(64) NOT NULL DEFAULT 'pending',
  mpesa_checkout_request_id VARCHAR(512) NULL,
  mpesa_checkout_request_id_normalized VARCHAR(512)
    GENERATED ALWAYS AS (NULLIF(TRIM(mpesa_checkout_request_id), '')) VIRTUAL,
  mpesa_merchant_request_id VARCHAR(512) NULL,
  mpesa_merchant_request_id_normalized VARCHAR(512)
    GENERATED ALWAYS AS (NULLIF(TRIM(mpesa_merchant_request_id), '')) VIRTUAL,
  mpesa_receipt_number VARCHAR(512) NULL,
  mpesa_receipt_number_normalized VARCHAR(512)
    GENERATED ALWAYS AS (NULLIF(TRIM(mpesa_receipt_number), '')) VIRTUAL,
  phone_number VARCHAR(64) NULL,
  idempotency_key VARCHAR(191) NULL,
  raw_callback LONGTEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY payment_transactions_idempotency_uq (idempotency_key),
  UNIQUE KEY payment_transactions_checkout_request_uq (mpesa_checkout_request_id_normalized),
  UNIQUE KEY payment_transactions_merchant_request_uq (mpesa_merchant_request_id_normalized),
  UNIQUE KEY payment_transactions_mpesa_receipt_uq (mpesa_receipt_number_normalized),
  KEY payment_transactions_business_created_idx (business_id, created_at),
  KEY payment_transactions_subscription_idx (subscription_id),
  KEY payment_transactions_plan_idx (plan_id),
  CONSTRAINT fk_payment_transactions_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_payment_transactions_subscription FOREIGN KEY (subscription_id)
    REFERENCES subscriptions (id) ON DELETE SET NULL,
  CONSTRAINT fk_payment_transactions_plan FOREIGN KEY (plan_id)
    REFERENCES plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS product_categories (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL,
  description TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY product_categories_business_name_uq (business_id, name),
  UNIQUE KEY product_categories_business_id_uq (business_id, id),
  CONSTRAINT fk_product_categories_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS suppliers (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  business_name TEXT NOT NULL,
  contact_person TEXT NULL,
  phone TEXT NULL,
  email TEXT NULL,
  location TEXT NULL,
  payment_terms TEXT NULL,
  notes LONGTEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY suppliers_business_id_uq (business_id, id),
  KEY suppliers_business_idx (business_id),
  CONSTRAINT fk_suppliers_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS products (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  category_id BIGINT NULL,
  supplier_id BIGINT NULL,
  name TEXT NOT NULL,
  sku VARCHAR(191) NOT NULL,
  barcode VARCHAR(512) NULL,
  description LONGTEXT NULL,
  cost_price DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  selling_price DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  stock_quantity DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  min_stock_level DECIMAL(38,12) NOT NULL DEFAULT 5.000000000000,
  unit VARCHAR(191) NOT NULL DEFAULT 'pcs',
  tax_rate DECIMAL(18,10) NOT NULL DEFAULT 0.0000000000,
  image_url TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY products_business_sku_uq (business_id, sku),
  UNIQUE KEY products_business_id_uq (business_id, id),
  KEY products_business_category_idx (business_id, category_id),
  KEY products_business_supplier_idx (business_id, supplier_id),
  CONSTRAINT chk_products_is_active CHECK (is_active IN (0, 1)),
  CONSTRAINT fk_products_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_products_category FOREIGN KEY (category_id)
    REFERENCES product_categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_products_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS inventory_movements (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  branch_id BIGINT NULL,
  product_id BIGINT NOT NULL,
  movement_type VARCHAR(64) NOT NULL,
  quantity DECIMAL(38,12) NOT NULL,
  previous_quantity DECIMAL(38,12) NOT NULL,
  new_quantity DECIMAL(38,12) NOT NULL,
  reference_type VARCHAR(64) NULL,
  reference_id BIGINT NULL,
  reversal_of_movement_id BIGINT NULL,
  notes LONGTEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY inventory_movements_business_product_created_idx (business_id, product_id, created_at),
  KEY inventory_movements_purchase_reference_idx (business_id, reference_type, reference_id),
  KEY inventory_movements_branch_idx (branch_id),
  KEY inventory_movements_reversal_idx (reversal_of_movement_id),
  CONSTRAINT fk_inventory_movements_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_inventory_movements_product_tenant FOREIGN KEY (business_id, product_id)
    REFERENCES products (business_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_movements_branch FOREIGN KEY (branch_id)
    REFERENCES branches (id) ON DELETE SET NULL,
  CONSTRAINT fk_inventory_movements_reversal FOREIGN KEY (reversal_of_movement_id)
    REFERENCES inventory_movements (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS purchases (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  branch_id BIGINT NULL,
  supplier_id BIGINT NULL,
  purchase_reference VARCHAR(191) NOT NULL,
  invoice_reference VARCHAR(191) NULL,
  status VARCHAR(64) NOT NULL DEFAULT 'received',
  payment_status VARCHAR(64) NOT NULL DEFAULT 'unpaid',
  total_amount DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  amount_paid DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  received_date DATE NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY purchases_business_id_uq (business_id, id),
  KEY purchases_business_date_idx (business_id, created_at),
  KEY purchases_branch_idx (branch_id),
  KEY purchases_supplier_idx (supplier_id),
  CONSTRAINT fk_purchases_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_purchases_branch FOREIGN KEY (branch_id)
    REFERENCES branches (id) ON DELETE SET NULL,
  CONSTRAINT fk_purchases_supplier FOREIGN KEY (supplier_id)
    REFERENCES suppliers (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS purchase_items (
  id BIGINT NOT NULL AUTO_INCREMENT,
  purchase_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity DECIMAL(38,12) NOT NULL,
  cost_price DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  previous_cost_price DECIMAL(38,12) NULL,
  line_total DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  PRIMARY KEY (id),
  KEY purchase_items_purchase_idx (purchase_id),
  KEY purchase_items_product_idx (product_id),
  CONSTRAINT fk_purchase_items_purchase FOREIGN KEY (purchase_id)
    REFERENCES purchases (id) ON DELETE CASCADE,
  CONSTRAINT fk_purchase_items_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS purchase_lifecycle_migrations (
  version INT UNSIGNED NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS customers (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NULL,
  email TEXT NULL,
  location TEXT NULL,
  notes LONGTEXT NULL,
  credit_limit DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  outstanding_balance DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  total_purchases DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  last_purchase_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY customers_business_id_uq (business_id, id),
  KEY customers_business_name_idx (business_id, name(191)),
  CONSTRAINT fk_customers_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS customer_payments (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  amount DECIMAL(38,12) NOT NULL,
  method VARCHAR(64) NOT NULL DEFAULT 'cash',
  reference VARCHAR(191) NULL,
  idempotency_key VARCHAR(191) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY customer_payments_business_id_uq (business_id, id),
  UNIQUE KEY customer_payments_business_idempotency_uq (business_id, idempotency_key),
  KEY customer_payments_customer_created_idx (business_id, customer_id, created_at DESC),
  CONSTRAINT fk_customer_payments_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_customer_payments_customer_tenant FOREIGN KEY (business_id, customer_id)
    REFERENCES customers (business_id, id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS sales (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  branch_id BIGINT NULL,
  customer_id BIGINT NULL,
  receipt_number VARCHAR(191) NOT NULL,
  subtotal DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  discount_amount DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  tax_amount DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  total DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  amount_paid DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  outstanding_balance DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  payment_status VARCHAR(64) NOT NULL DEFAULT 'paid',
  status VARCHAR(64) NOT NULL DEFAULT 'completed',
  idempotency_key VARCHAR(191) NULL,
  sale_date DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY sales_business_receipt_uq (business_id, receipt_number),
  UNIQUE KEY sales_idempotency_uq (idempotency_key),
  UNIQUE KEY sales_business_id_uq (business_id, id),
  KEY sales_business_date_idx (business_id, sale_date),
  KEY sales_customer_date_idx (business_id, customer_id, sale_date),
  KEY sales_branch_idx (branch_id),
  CONSTRAINT fk_sales_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_sales_branch FOREIGN KEY (branch_id)
    REFERENCES branches (id) ON DELETE SET NULL,
  CONSTRAINT fk_sales_customer FOREIGN KEY (customer_id)
    REFERENCES customers (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS sale_items (
  id BIGINT NOT NULL AUTO_INCREMENT,
  sale_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  product_name TEXT NOT NULL,
  quantity DECIMAL(38,12) NOT NULL,
  unit_price DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  cost_price DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  discount_amount DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  tax_amount DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  line_total DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000,
  PRIMARY KEY (id),
  KEY sale_items_sale_idx (sale_id),
  KEY sale_items_product_idx (product_id),
  CONSTRAINT fk_sale_items_sale FOREIGN KEY (sale_id)
    REFERENCES sales (id) ON DELETE CASCADE,
  CONSTRAINT fk_sale_items_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS sale_payments (
  id BIGINT NOT NULL AUTO_INCREMENT,
  sale_id BIGINT NOT NULL,
  method VARCHAR(64) NOT NULL,
  amount DECIMAL(38,12) NOT NULL,
  reference VARCHAR(191) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY sale_payments_sale_idx (sale_id),
  CONSTRAINT fk_sale_payments_sale FOREIGN KEY (sale_id)
    REFERENCES sales (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS customer_opening_balances (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  original_balance DECIMAL(38,12) NOT NULL,
  remaining_balance DECIMAL(38,12) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY customer_opening_balances_customer_uq (business_id, customer_id),
  UNIQUE KEY customer_opening_balances_business_id_uq (business_id, id),
  CONSTRAINT chk_customer_opening_original_nonnegative CHECK (original_balance >= 0),
  CONSTRAINT chk_customer_opening_remaining_nonnegative CHECK (remaining_balance >= 0),
  CONSTRAINT fk_customer_opening_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_customer_opening_customer_tenant FOREIGN KEY (business_id, customer_id)
    REFERENCES customers (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS customer_payment_allocations (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  customer_payment_id BIGINT NOT NULL,
  sale_id BIGINT NULL,
  opening_balance_id BIGINT NULL,
  amount DECIMAL(38,12) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY customer_payment_allocations_payment_sale_uq (customer_payment_id, sale_id),
  UNIQUE KEY customer_payment_allocations_payment_opening_uq (customer_payment_id, opening_balance_id),
  KEY customer_payment_allocations_customer_idx (business_id, customer_id, customer_payment_id),
  KEY customer_payment_allocations_sale_idx (business_id, sale_id),
  CONSTRAINT chk_customer_payment_allocations_positive CHECK (amount > 0),
  CONSTRAINT chk_customer_payment_allocations_one_target CHECK (
    (sale_id IS NOT NULL AND opening_balance_id IS NULL) OR
    (sale_id IS NULL AND opening_balance_id IS NOT NULL)
  ),
  CONSTRAINT fk_customer_allocations_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_customer_allocations_customer_tenant FOREIGN KEY (business_id, customer_id)
    REFERENCES customers (business_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_customer_allocations_payment_tenant FOREIGN KEY (business_id, customer_payment_id)
    REFERENCES customer_payments (business_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_customer_allocations_sale_tenant FOREIGN KEY (business_id, sale_id)
    REFERENCES sales (business_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_customer_allocations_opening_tenant FOREIGN KEY (business_id, opening_balance_id)
    REFERENCES customer_opening_balances (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS customer_credit_ledger_migrations (
  version INT UNSIGNED NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS expense_categories (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY expense_categories_business_name_uq (business_id, name),
  CONSTRAINT fk_expense_categories_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS expenses (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  branch_id BIGINT NULL,
  category_id BIGINT NULL,
  description TEXT NOT NULL,
  amount DECIMAL(38,12) NOT NULL,
  payment_method VARCHAR(64) NOT NULL DEFAULT 'cash',
  expense_date DATE NOT NULL DEFAULT (CURRENT_DATE),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY expenses_business_date_idx (business_id, expense_date),
  KEY expenses_branch_idx (branch_id),
  KEY expenses_category_idx (category_id),
  CONSTRAINT fk_expenses_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_expenses_branch FOREIGN KEY (branch_id)
    REFERENCES branches (id) ON DELETE SET NULL,
  CONSTRAINT fk_expenses_category FOREIGN KEY (category_id)
    REFERENCES expense_categories (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS notifications (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  type VARCHAR(64) NOT NULL,
  title TEXT NOT NULL,
  message LONGTEXT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY notifications_business_unread_idx (business_id, is_read, created_at),
  CONSTRAINT chk_notifications_is_read CHECK (is_read IN (0, 1)),
  CONSTRAINT fk_notifications_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NULL,
  action VARCHAR(191) NOT NULL,
  entity_type VARCHAR(191) NULL,
  entity_id BIGINT NULL,
  details LONGTEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY audit_logs_business_created_idx (business_id, created_at),
  CONSTRAINT fk_audit_logs_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS sessions (
  id BIGINT NOT NULL AUTO_INCREMENT,
  token_hash VARCHAR(191) NOT NULL,
  user_id BIGINT NOT NULL,
  business_id BIGINT NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY sessions_token_hash_uq (token_hash),
  KEY sessions_user_expiry_idx (user_id, expires_at),
  KEY sessions_business_idx (business_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_sessions_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS branch_stock (
  id BIGINT NOT NULL AUTO_INCREMENT,
  branch_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity BIGINT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY branch_stock_branch_product_uq (branch_id, product_id),
  KEY branch_stock_product_idx (product_id),
  CONSTRAINT fk_branch_stock_branch FOREIGN KEY (branch_id)
    REFERENCES branches (id) ON DELETE CASCADE,
  CONSTRAINT fk_branch_stock_product FOREIGN KEY (product_id)
    REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS inventory_transfers (
  id BIGINT NOT NULL AUTO_INCREMENT,
  business_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  from_branch_id BIGINT NOT NULL,
  to_branch_id BIGINT NOT NULL,
  quantity BIGINT NOT NULL,
  notes LONGTEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY inventory_transfers_business_created_idx (business_id, created_at),
  KEY inventory_transfers_business_product_idx (business_id, product_id),
  KEY inventory_transfers_from_branch_idx (business_id, from_branch_id),
  KEY inventory_transfers_to_branch_idx (business_id, to_branch_id),
  CONSTRAINT fk_inventory_transfers_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_inventory_transfers_product_tenant FOREIGN KEY (business_id, product_id)
    REFERENCES products (business_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_inventory_transfers_from_branch_tenant FOREIGN KEY (business_id, from_branch_id)
    REFERENCES branches (business_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_transfers_to_branch_tenant FOREIGN KEY (business_id, to_branch_id)
    REFERENCES branches (business_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS support_ticket_migrations (
  version INT UNSIGNED NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS support_tickets (
  id BIGINT NOT NULL AUTO_INCREMENT,
  ticket_ref VARCHAR(191) NOT NULL,
  business_id BIGINT NOT NULL,
  created_by_user_id BIGINT NOT NULL,
  contact_name TEXT NOT NULL,
  contact_email VARCHAR(320) NOT NULL,
  subject TEXT NOT NULL,
  message LONGTEXT NOT NULL,
  category VARCHAR(32) NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
  status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
  idempotency_key VARCHAR(191) NOT NULL,
  notification_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY support_tickets_ticket_ref_uq (ticket_ref),
  UNIQUE KEY support_tickets_business_actor_idempotency_uq (business_id, created_by_user_id, idempotency_key),
  UNIQUE KEY support_tickets_id_business_uq (id, business_id),
  KEY support_tickets_business_created_idx (business_id, created_at DESC),
  CONSTRAINT chk_support_tickets_category CHECK (category IN ('general', 'billing', 'technical', 'account', 'other')),
  CONSTRAINT chk_support_tickets_priority CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  CONSTRAINT chk_support_tickets_status CHECK (status IN ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED')),
  CONSTRAINT chk_support_tickets_notification CHECK (notification_status IN ('pending', 'sent', 'failed', 'not_configured')),
  CONSTRAINT fk_support_tickets_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE RESTRICT,
  CONSTRAINT fk_support_tickets_creator FOREIGN KEY (created_by_user_id)
    REFERENCES users (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS support_ticket_events (
  id BIGINT NOT NULL AUTO_INCREMENT,
  ticket_id BIGINT NOT NULL,
  business_id BIGINT NOT NULL,
  actor_user_id BIGINT NOT NULL,
  actor_role VARCHAR(191) NOT NULL,
  event_type VARCHAR(32) NOT NULL,
  previous_status VARCHAR(32) NULL,
  new_status VARCHAR(32) NULL,
  message LONGTEXT NULL,
  idempotency_key VARCHAR(191) NULL,
  notification_status VARCHAR(32) NOT NULL DEFAULT 'not_required',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY support_ticket_events_idempotency_uq (ticket_id, actor_user_id, idempotency_key),
  KEY support_ticket_events_history_idx (business_id, ticket_id, created_at, id),
  CONSTRAINT chk_support_ticket_events_type CHECK (event_type IN ('created', 'status_changed', 'response_added')),
  CONSTRAINT chk_support_ticket_events_notification CHECK (notification_status IN ('not_required', 'pending', 'sent', 'failed', 'not_configured')),
  CONSTRAINT fk_support_ticket_events_ticket_tenant FOREIGN KEY (ticket_id, business_id)
    REFERENCES support_tickets (id, business_id) ON DELETE RESTRICT,
  CONSTRAINT fk_support_ticket_events_business FOREIGN KEY (business_id)
    REFERENCES businesses (id) ON DELETE RESTRICT,
  CONSTRAINT fk_support_ticket_events_actor FOREIGN KEY (actor_user_id)
    REFERENCES users (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS payment_integrity_migrations (
  version INT UNSIGNED NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
