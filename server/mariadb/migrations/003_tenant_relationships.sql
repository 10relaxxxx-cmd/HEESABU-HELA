-- Add tenant-scoped foreign keys for relationships that could not be secured
-- by migrations 001 and 002. The runner must pass migration 003 preflight
-- checks before recording or executing this migration.

ALTER TABLE business_members
  ADD COLUMN IF NOT EXISTS user_id BIGINT NULL,
  ADD UNIQUE KEY IF NOT EXISTS business_members_business_user_uq (business_id, user_id),
  ADD KEY IF NOT EXISTS business_members_user_idx (user_id);

UPDATE business_members AS member
JOIN users AS user ON user.email = member.email
SET member.user_id = user.id
WHERE member.user_id IS NULL;

ALTER TABLE business_members
  DROP FOREIGN KEY IF EXISTS fk_business_members_user,
  ADD CONSTRAINT fk_business_members_user
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL;

DROP TRIGGER IF EXISTS trg_mig003_business_members_user_insert;
CREATE TRIGGER trg_mig003_business_members_user_insert
BEFORE INSERT ON business_members
FOR EACH ROW
SET NEW.user_id = (SELECT app_user.id FROM users AS app_user WHERE app_user.email = NEW.email);

DROP TRIGGER IF EXISTS trg_mig003_business_members_user_update;
CREATE TRIGGER trg_mig003_business_members_user_update
BEFORE UPDATE ON business_members
FOR EACH ROW
SET NEW.user_id = (SELECT app_user.id FROM users AS app_user WHERE app_user.email = NEW.email);

DROP TRIGGER IF EXISTS trg_mig003_users_member_insert;
CREATE TRIGGER trg_mig003_users_member_insert
AFTER INSERT ON users
FOR EACH ROW
UPDATE business_members
SET user_id = NEW.id
WHERE email = NEW.email AND user_id IS NULL;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS category_business_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS supplier_business_id BIGINT NULL;

UPDATE products
SET category_business_id = IF(category_id IS NULL, NULL, business_id),
    supplier_business_id = IF(supplier_id IS NULL, NULL, business_id);

DROP TRIGGER IF EXISTS trg_mig003_products_tenant_insert;
CREATE TRIGGER trg_mig003_products_tenant_insert
BEFORE INSERT ON products
FOR EACH ROW
SET NEW.category_business_id = IF(NEW.category_id IS NULL, NULL, NEW.business_id),
    NEW.supplier_business_id = IF(NEW.supplier_id IS NULL, NULL, NEW.business_id);

DROP TRIGGER IF EXISTS trg_mig003_products_tenant_update;
CREATE TRIGGER trg_mig003_products_tenant_update
BEFORE UPDATE ON products
FOR EACH ROW
SET NEW.category_business_id = IF(NEW.category_id IS NULL, NULL, NEW.business_id),
    NEW.supplier_business_id = IF(NEW.supplier_id IS NULL, NULL, NEW.business_id);

ALTER TABLE products
  DROP FOREIGN KEY IF EXISTS fk_products_category,
  DROP FOREIGN KEY IF EXISTS fk_products_supplier,
  ADD KEY IF NOT EXISTS products_category_tenant_idx (category_business_id, category_id),
  ADD KEY IF NOT EXISTS products_supplier_tenant_idx (supplier_business_id, supplier_id);

ALTER TABLE products
  ADD CONSTRAINT fk_products_category_tenant
    FOREIGN KEY (category_business_id, category_id)
    REFERENCES product_categories (business_id, id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_products_supplier_tenant
    FOREIGN KEY (supplier_business_id, supplier_id)
    REFERENCES suppliers (business_id, id) ON DELETE SET NULL;

ALTER TABLE inventory_movements
  ADD COLUMN IF NOT EXISTS branch_business_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS reversal_business_id BIGINT NULL,
  ADD UNIQUE KEY IF NOT EXISTS inventory_movements_business_id_uq (business_id, id);

UPDATE inventory_movements
SET branch_business_id = IF(branch_id IS NULL, NULL, business_id),
    reversal_business_id = IF(reversal_of_movement_id IS NULL, NULL, business_id);

DROP TRIGGER IF EXISTS trg_mig003_inventory_movements_tenant_insert;
CREATE TRIGGER trg_mig003_inventory_movements_tenant_insert
BEFORE INSERT ON inventory_movements
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.reversal_business_id = IF(NEW.reversal_of_movement_id IS NULL, NULL, NEW.business_id);

DROP TRIGGER IF EXISTS trg_mig003_inventory_movements_tenant_update;
CREATE TRIGGER trg_mig003_inventory_movements_tenant_update
BEFORE UPDATE ON inventory_movements
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.reversal_business_id = IF(NEW.reversal_of_movement_id IS NULL, NULL, NEW.business_id);

ALTER TABLE inventory_movements
  DROP FOREIGN KEY IF EXISTS fk_inventory_movements_branch,
  DROP FOREIGN KEY IF EXISTS fk_inventory_movements_reversal,
  ADD KEY IF NOT EXISTS inventory_movements_branch_tenant_idx (branch_business_id, branch_id),
  ADD KEY IF NOT EXISTS inventory_movements_reversal_tenant_idx (reversal_business_id, reversal_of_movement_id);

ALTER TABLE inventory_movements
  ADD CONSTRAINT fk_inventory_movements_branch_tenant
    FOREIGN KEY (branch_business_id, branch_id)
    REFERENCES branches (business_id, id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_inventory_movements_reversal_tenant
    FOREIGN KEY (reversal_business_id, reversal_of_movement_id)
    REFERENCES inventory_movements (business_id, id) ON DELETE RESTRICT;

ALTER TABLE payment_transactions
  ADD COLUMN IF NOT EXISTS subscription_business_id BIGINT NULL;

UPDATE payment_transactions
SET subscription_business_id = IF(subscription_id IS NULL, NULL, business_id);

DROP TRIGGER IF EXISTS trg_mig003_payment_subscription_insert;
CREATE TRIGGER trg_mig003_payment_subscription_insert
BEFORE INSERT ON payment_transactions
FOR EACH ROW
SET NEW.subscription_business_id = IF(NEW.subscription_id IS NULL, NULL, NEW.business_id);

DROP TRIGGER IF EXISTS trg_mig003_payment_subscription_update;
CREATE TRIGGER trg_mig003_payment_subscription_update
BEFORE UPDATE ON payment_transactions
FOR EACH ROW
SET NEW.subscription_business_id = IF(NEW.subscription_id IS NULL, NULL, NEW.business_id);

ALTER TABLE payment_transactions
  DROP FOREIGN KEY IF EXISTS fk_payment_transactions_subscription,
  ADD KEY IF NOT EXISTS payment_transactions_subscription_tenant_idx (subscription_business_id, subscription_id);

ALTER TABLE payment_transactions
  ADD CONSTRAINT fk_payment_transactions_subscription_tenant
    FOREIGN KEY (subscription_business_id, subscription_id)
    REFERENCES subscriptions (business_id, id) ON DELETE SET NULL;

ALTER TABLE sessions
  DROP FOREIGN KEY IF EXISTS fk_sessions_business_membership,
  ADD KEY IF NOT EXISTS sessions_business_user_idx (business_id, user_id);

ALTER TABLE sessions
  ADD CONSTRAINT fk_sessions_business_membership
    FOREIGN KEY (business_id, user_id)
    REFERENCES business_members (business_id, user_id) ON DELETE CASCADE;

ALTER TABLE support_tickets
  DROP FOREIGN KEY IF EXISTS fk_support_tickets_creator_membership,
  ADD CONSTRAINT fk_support_tickets_creator_membership
    FOREIGN KEY (business_id, created_by_user_id)
    REFERENCES business_members (business_id, user_id) ON DELETE RESTRICT;

ALTER TABLE support_ticket_events
  DROP FOREIGN KEY IF EXISTS fk_support_ticket_events_actor_membership,
  ADD KEY IF NOT EXISTS support_ticket_events_actor_tenant_idx (business_id, actor_user_id);

ALTER TABLE support_ticket_events
  ADD CONSTRAINT fk_support_ticket_events_actor_membership
    FOREIGN KEY (business_id, actor_user_id)
    REFERENCES business_members (business_id, user_id) ON DELETE RESTRICT;
