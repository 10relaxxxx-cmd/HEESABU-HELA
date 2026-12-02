-- Branch stock follows products.stock_quantity and inventory movement
-- quantities, which are decimal-capable in the existing application.
ALTER TABLE branch_stock
  MODIFY COLUMN quantity DECIMAL(38,12) NOT NULL DEFAULT 0.000000000000;
