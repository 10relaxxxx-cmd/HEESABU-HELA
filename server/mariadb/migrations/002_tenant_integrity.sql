-- Additive tenant-ownership constraints and exact M-Pesa identifier keys.
-- MariaDB DDL auto-commits. Run with the application stopped and take a
-- verified backup first. The migration runner performs row-ID-only preflight
-- checks before this migration is allowed to execute.

ALTER TABLE expense_categories
  ADD UNIQUE KEY IF NOT EXISTS expense_categories_business_id_uq (business_id, id);

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS branch_business_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS customer_business_id BIGINT NULL;

UPDATE sales
SET branch_business_id = IF(branch_id IS NULL, NULL, business_id),
    customer_business_id = IF(customer_id IS NULL, NULL, business_id);

DROP TRIGGER IF EXISTS trg_mig002_sales_tenant_insert;
CREATE TRIGGER trg_mig002_sales_tenant_insert
BEFORE INSERT ON sales
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.customer_business_id = IF(NEW.customer_id IS NULL, NULL, NEW.business_id);

DROP TRIGGER IF EXISTS trg_mig002_sales_tenant_update;
CREATE TRIGGER trg_mig002_sales_tenant_update
BEFORE UPDATE ON sales
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.customer_business_id = IF(NEW.customer_id IS NULL, NULL, NEW.business_id);

ALTER TABLE sales
  DROP FOREIGN KEY IF EXISTS fk_sales_branch,
  DROP FOREIGN KEY IF EXISTS fk_sales_customer,
  DROP FOREIGN KEY IF EXISTS fk_sales_branch_tenant,
  DROP FOREIGN KEY IF EXISTS fk_sales_customer_tenant,
  ADD KEY IF NOT EXISTS sales_branch_tenant_idx (branch_business_id, branch_id),
  ADD KEY IF NOT EXISTS sales_customer_tenant_idx (customer_business_id, customer_id);

ALTER TABLE sales
  ADD CONSTRAINT fk_sales_branch_tenant
    FOREIGN KEY (branch_business_id, branch_id)
    REFERENCES branches (business_id, id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_sales_customer_tenant
    FOREIGN KEY (customer_business_id, customer_id)
    REFERENCES customers (business_id, id) ON DELETE SET NULL;

ALTER TABLE purchases
  ADD COLUMN IF NOT EXISTS branch_business_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS supplier_business_id BIGINT NULL;

UPDATE purchases
SET branch_business_id = IF(branch_id IS NULL, NULL, business_id),
    supplier_business_id = IF(supplier_id IS NULL, NULL, business_id);

DROP TRIGGER IF EXISTS trg_mig002_purchases_tenant_insert;
CREATE TRIGGER trg_mig002_purchases_tenant_insert
BEFORE INSERT ON purchases
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.supplier_business_id = IF(NEW.supplier_id IS NULL, NULL, NEW.business_id);

DROP TRIGGER IF EXISTS trg_mig002_purchases_tenant_update;
CREATE TRIGGER trg_mig002_purchases_tenant_update
BEFORE UPDATE ON purchases
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.supplier_business_id = IF(NEW.supplier_id IS NULL, NULL, NEW.business_id);

ALTER TABLE purchases
  DROP FOREIGN KEY IF EXISTS fk_purchases_branch,
  DROP FOREIGN KEY IF EXISTS fk_purchases_supplier,
  DROP FOREIGN KEY IF EXISTS fk_purchases_branch_tenant,
  DROP FOREIGN KEY IF EXISTS fk_purchases_supplier_tenant,
  ADD KEY IF NOT EXISTS purchases_branch_tenant_idx (branch_business_id, branch_id),
  ADD KEY IF NOT EXISTS purchases_supplier_tenant_idx (supplier_business_id, supplier_id);

ALTER TABLE purchases
  ADD CONSTRAINT fk_purchases_branch_tenant
    FOREIGN KEY (branch_business_id, branch_id)
    REFERENCES branches (business_id, id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_purchases_supplier_tenant
    FOREIGN KEY (supplier_business_id, supplier_id)
    REFERENCES suppliers (business_id, id) ON DELETE SET NULL;

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS business_id BIGINT NULL;

UPDATE sale_items AS item
JOIN sales AS sale ON sale.id = item.sale_id
SET item.business_id = sale.business_id;

DROP TRIGGER IF EXISTS trg_mig002_sale_items_tenant_insert;
CREATE TRIGGER trg_mig002_sale_items_tenant_insert
BEFORE INSERT ON sale_items
FOR EACH ROW
SET NEW.business_id = (SELECT sale.business_id FROM sales AS sale WHERE sale.id = NEW.sale_id);

DROP TRIGGER IF EXISTS trg_mig002_sale_items_tenant_update;
CREATE TRIGGER trg_mig002_sale_items_tenant_update
BEFORE UPDATE ON sale_items
FOR EACH ROW
SET NEW.business_id = (SELECT sale.business_id FROM sales AS sale WHERE sale.id = NEW.sale_id);

ALTER TABLE sale_items
  MODIFY COLUMN business_id BIGINT NOT NULL,
  DROP FOREIGN KEY IF EXISTS fk_sale_items_sale,
  DROP FOREIGN KEY IF EXISTS fk_sale_items_product,
  DROP FOREIGN KEY IF EXISTS fk_sale_items_sale_tenant,
  DROP FOREIGN KEY IF EXISTS fk_sale_items_product_tenant,
  ADD KEY IF NOT EXISTS sale_items_sale_tenant_idx (business_id, sale_id),
  ADD KEY IF NOT EXISTS sale_items_product_tenant_idx (business_id, product_id);

ALTER TABLE sale_items
  ADD CONSTRAINT fk_sale_items_sale_tenant
    FOREIGN KEY (business_id, sale_id)
    REFERENCES sales (business_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_sale_items_product_tenant
    FOREIGN KEY (business_id, product_id)
    REFERENCES products (business_id, id) ON DELETE RESTRICT;

ALTER TABLE purchase_items
  ADD COLUMN IF NOT EXISTS business_id BIGINT NULL;

UPDATE purchase_items AS item
JOIN purchases AS purchase ON purchase.id = item.purchase_id
SET item.business_id = purchase.business_id;

DROP TRIGGER IF EXISTS trg_mig002_purchase_items_tenant_insert;
CREATE TRIGGER trg_mig002_purchase_items_tenant_insert
BEFORE INSERT ON purchase_items
FOR EACH ROW
SET NEW.business_id = (SELECT purchase.business_id FROM purchases AS purchase WHERE purchase.id = NEW.purchase_id);

DROP TRIGGER IF EXISTS trg_mig002_purchase_items_tenant_update;
CREATE TRIGGER trg_mig002_purchase_items_tenant_update
BEFORE UPDATE ON purchase_items
FOR EACH ROW
SET NEW.business_id = (SELECT purchase.business_id FROM purchases AS purchase WHERE purchase.id = NEW.purchase_id);

ALTER TABLE purchase_items
  MODIFY COLUMN business_id BIGINT NOT NULL,
  DROP FOREIGN KEY IF EXISTS fk_purchase_items_purchase,
  DROP FOREIGN KEY IF EXISTS fk_purchase_items_product,
  DROP FOREIGN KEY IF EXISTS fk_purchase_items_purchase_tenant,
  DROP FOREIGN KEY IF EXISTS fk_purchase_items_product_tenant,
  ADD KEY IF NOT EXISTS purchase_items_purchase_tenant_idx (business_id, purchase_id),
  ADD KEY IF NOT EXISTS purchase_items_product_tenant_idx (business_id, product_id);

ALTER TABLE purchase_items
  ADD CONSTRAINT fk_purchase_items_purchase_tenant
    FOREIGN KEY (business_id, purchase_id)
    REFERENCES purchases (business_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_purchase_items_product_tenant
    FOREIGN KEY (business_id, product_id)
    REFERENCES products (business_id, id) ON DELETE RESTRICT;

ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS branch_business_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS category_business_id BIGINT NULL;

UPDATE expenses
SET branch_business_id = IF(branch_id IS NULL, NULL, business_id),
    category_business_id = IF(category_id IS NULL, NULL, business_id);

DROP TRIGGER IF EXISTS trg_mig002_expenses_tenant_insert;
CREATE TRIGGER trg_mig002_expenses_tenant_insert
BEFORE INSERT ON expenses
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.category_business_id = IF(NEW.category_id IS NULL, NULL, NEW.business_id);

DROP TRIGGER IF EXISTS trg_mig002_expenses_tenant_update;
CREATE TRIGGER trg_mig002_expenses_tenant_update
BEFORE UPDATE ON expenses
FOR EACH ROW
SET NEW.branch_business_id = IF(NEW.branch_id IS NULL, NULL, NEW.business_id),
    NEW.category_business_id = IF(NEW.category_id IS NULL, NULL, NEW.business_id);

ALTER TABLE expenses
  DROP FOREIGN KEY IF EXISTS fk_expenses_branch,
  DROP FOREIGN KEY IF EXISTS fk_expenses_category,
  DROP FOREIGN KEY IF EXISTS fk_expenses_branch_tenant,
  DROP FOREIGN KEY IF EXISTS fk_expenses_category_tenant,
  ADD KEY IF NOT EXISTS expenses_branch_tenant_idx (branch_business_id, branch_id),
  ADD KEY IF NOT EXISTS expenses_category_tenant_idx (category_business_id, category_id);

ALTER TABLE expenses
  ADD CONSTRAINT fk_expenses_branch_tenant
    FOREIGN KEY (branch_business_id, branch_id)
    REFERENCES branches (business_id, id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_expenses_category_tenant
    FOREIGN KEY (category_business_id, category_id)
    REFERENCES expense_categories (business_id, id) ON DELETE SET NULL;

ALTER TABLE branch_stock
  ADD COLUMN IF NOT EXISTS business_id BIGINT NULL;

UPDATE branch_stock AS stock
JOIN branches AS branch ON branch.id = stock.branch_id
SET stock.business_id = branch.business_id;

DROP TRIGGER IF EXISTS trg_mig002_branch_stock_tenant_insert;
CREATE TRIGGER trg_mig002_branch_stock_tenant_insert
BEFORE INSERT ON branch_stock
FOR EACH ROW
SET NEW.business_id = (SELECT branch.business_id FROM branches AS branch WHERE branch.id = NEW.branch_id);

DROP TRIGGER IF EXISTS trg_mig002_branch_stock_tenant_update;
CREATE TRIGGER trg_mig002_branch_stock_tenant_update
BEFORE UPDATE ON branch_stock
FOR EACH ROW
SET NEW.business_id = (SELECT branch.business_id FROM branches AS branch WHERE branch.id = NEW.branch_id);

ALTER TABLE branch_stock
  MODIFY COLUMN business_id BIGINT NOT NULL,
  DROP FOREIGN KEY IF EXISTS fk_branch_stock_branch,
  DROP FOREIGN KEY IF EXISTS fk_branch_stock_product,
  DROP FOREIGN KEY IF EXISTS fk_branch_stock_branch_tenant,
  DROP FOREIGN KEY IF EXISTS fk_branch_stock_product_tenant,
  ADD KEY IF NOT EXISTS branch_stock_business_branch_idx (business_id, branch_id),
  ADD KEY IF NOT EXISTS branch_stock_business_product_idx (business_id, product_id);

ALTER TABLE branch_stock
  ADD CONSTRAINT fk_branch_stock_branch_tenant
    FOREIGN KEY (business_id, branch_id)
    REFERENCES branches (business_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_branch_stock_product_tenant
    FOREIGN KEY (business_id, product_id)
    REFERENCES products (business_id, id) ON DELETE CASCADE;

DROP TRIGGER IF EXISTS trg_mig002_payment_identifiers_insert;
DROP TRIGGER IF EXISTS trg_mig002_payment_identifiers_update;

ALTER TABLE payment_transactions
  DROP INDEX IF EXISTS payment_transactions_checkout_request_uq,
  DROP INDEX IF EXISTS payment_transactions_merchant_request_uq,
  DROP INDEX IF EXISTS payment_transactions_mpesa_receipt_uq,
  DROP COLUMN IF EXISTS mpesa_checkout_request_id_normalized,
  DROP COLUMN IF EXISTS mpesa_merchant_request_id_normalized,
  DROP COLUMN IF EXISTS mpesa_receipt_number_normalized;

ALTER TABLE payment_transactions
  ADD COLUMN IF NOT EXISTS mpesa_checkout_request_id_normalized VARCHAR(512) NULL,
  ADD COLUMN IF NOT EXISTS mpesa_merchant_request_id_normalized VARCHAR(512) NULL,
  ADD COLUMN IF NOT EXISTS mpesa_receipt_number_normalized VARCHAR(512) NULL;

UPDATE payment_transactions
SET mpesa_checkout_request_id_normalized = mpesa_checkout_request_id,
    mpesa_merchant_request_id_normalized = mpesa_merchant_request_id,
    mpesa_receipt_number_normalized = mpesa_receipt_number;

CREATE TRIGGER trg_mig002_payment_identifiers_insert
BEFORE INSERT ON payment_transactions
FOR EACH ROW
SET NEW.mpesa_checkout_request_id_normalized = NEW.mpesa_checkout_request_id,
    NEW.mpesa_merchant_request_id_normalized = NEW.mpesa_merchant_request_id,
    NEW.mpesa_receipt_number_normalized = NEW.mpesa_receipt_number;

CREATE TRIGGER trg_mig002_payment_identifiers_update
BEFORE UPDATE ON payment_transactions
FOR EACH ROW
SET NEW.mpesa_checkout_request_id_normalized = NEW.mpesa_checkout_request_id,
    NEW.mpesa_merchant_request_id_normalized = NEW.mpesa_merchant_request_id,
    NEW.mpesa_receipt_number_normalized = NEW.mpesa_receipt_number;

ALTER TABLE payment_transactions
  ADD UNIQUE KEY IF NOT EXISTS payment_transactions_checkout_request_uq (mpesa_checkout_request_id_normalized),
  ADD UNIQUE KEY IF NOT EXISTS payment_transactions_merchant_request_uq (mpesa_merchant_request_id_normalized),
  ADD UNIQUE KEY IF NOT EXISTS payment_transactions_mpesa_receipt_uq (mpesa_receipt_number_normalized);
