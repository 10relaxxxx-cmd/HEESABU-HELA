# HESABU HELA SQLite-to-PostgreSQL schema map

> **Historical Supabase-candidate mapping — superseded and not executable.**
> This file describes an earlier, unapproved UUID/Supabase design. Use
> [Neon-Schema-Mapping.md](./Neon-Schema-Mapping.md) and
> [Neon-Migration-Plan.md](./Neon-Migration-Plan.md) for the approved integer-ID,
> Express-authenticated Neon target. Do not follow the Supabase Auth, RLS,
> Edge Function, UUID crosswalk, or branch-membership instructions below.

## Scope and cutover assumptions

This document records a previous candidate mapping from `server/db.js` to
`supabase/migrations/0001_initial_schema.sql`. That migration is reference
material only and is not the selected destination. The approved Neon mapping
uses integer identity IDs and retains Express-managed authentication. No
SQLite business rows were read, copied, or changed.

The supplied migration context states that the SQLite database has no
established business records, new registrations currently write to SQLite,
Supabase has no tables, and Supabase Auth is not configured. Any development
registrations created before cutover still need to be identified and handled
under the cutover approval process.

All SQLite integer primary keys are mapped to new UUIDs. Never cast an integer
ID to UUID. `public.legacy_id_map` stores `(entity_type, legacy_id, new_id)`
crosswalks for imported rows; parent rows must be mapped before child foreign
keys are populated. For polymorphic references, resolve the integer through
the source entity type as described below.

## SQLite table and column mappings

The historical proposal's source-column differences are retained below as
audit history. They do not define the Neon schema or approved cutover behavior.

| SQLite table | Source columns and PostgreSQL mapping |
|---|---|
| `businesses` | `id` -> UUID `businesses.id` (crosswalk); `name`, `business_type`, `phone`, `email`, `location`, `currency`, `timezone`, `logo_url`, `tax_pin`, `receipt_footer`, `allow_negative_stock`, `created_at`, `updated_at` -> same-named columns. `allow_negative_stock` converts integer 0/1 to boolean. PostgreSQL adds `created_by`. |
| `business_members` | `id` -> UUID `business_members.id`; `business_id` -> mapped `businesses.id`; `email`, `full_name`, `phone`, `role`, `status`, `created_at` -> same-named columns. PostgreSQL `user_id` is resolved from the member email to the corresponding Supabase Auth UUID when available; invitation/acceptance metadata is PostgreSQL-only. |
| `branches` | `id` -> UUID `branches.id`; `business_id` -> mapped business UUID; `name`, `location`, `phone`, `is_default`, `is_active`, `created_at`, `updated_at` -> same-named columns, with booleans converted. PostgreSQL adds `manager_member_id`. |
| `plans` | `id` -> UUID `plans.id`; `name`, `description`, `monthly_price_kes`, `max_users`, `max_branches`, `storage_mb`, `support_level`, `is_active`, `sort_order` -> same-named columns. `features` JSON text is normalized into `plan_features(plan_id, feature_key, feature_value, is_enabled)` while retaining each existing feature label. PostgreSQL `billing_period` is an added defaulted field. Seeded plans retain the SQLite values exactly: Mwananchi Starter KES 280, Mwananchi Standard KES 480, Mwananchi Business KES 720, and Mwananchi Premium KES 1,000, with their existing limits and feature labels. |
| `subscriptions` | `id` -> UUID; `business_id` -> mapped business UUID; `plan_id` -> mapped plan UUID; `status`, `trial_ends_at`, `current_period_start`, `current_period_end`, `created_at`, `updated_at` -> same-named columns. |
| `payment_transactions` | `id` -> UUID; `business_id`, `subscription_id`, and `plan_id` -> mapped UUIDs; `amount_kes`, `method`, `status`, `mpesa_checkout_request_id`, `mpesa_receipt_number`, `phone_number`, `idempotency_key`, `created_at`, `updated_at` -> same-named columns. PostgreSQL adds `currency`, `mpesa_merchant_request_id`, and `raw_callback`; the latter must contain only provider callback data and must not expose credentials. |
| `product_categories` | `id` -> UUID; `business_id` -> mapped business UUID; `name`, `description` -> same-named columns. |
| `suppliers` | `id` -> UUID; `business_id` -> mapped business UUID; `business_name`, `contact_person`, `phone`, `email`, `location`, `payment_terms`, `notes`, `created_at`, `updated_at` -> same-named columns. |
| `products` | `id` -> UUID; `business_id` -> mapped business UUID; `category_id` and `supplier_id` -> same-business mapped UUIDs or null; `name`, `sku`, `barcode`, `description`, `cost_price`, `selling_price`, `stock_quantity`, `min_stock_level`, `unit`, `tax_rate`, `image_url`, `is_active`, `created_at`, `updated_at` -> same-named columns. PostgreSQL adds `created_by`. `stock_quantity` becomes a maintained total derived from `branch_stock`, not an independent balance. |
| `inventory_movements` | `id` -> UUID; `business_id`, `branch_id`, and `product_id` -> mapped UUIDs; `movement_type`, `quantity`, `previous_quantity`, `new_quantity`, `reference_type`, `notes`, `created_at` -> same-named columns. `reference_id` is resolved to the target UUID according to `reference_type` (`sale` -> `sales`, `purchase` -> `purchases`, `transfer` -> `inventory_transfers`); it is never directly cast. PostgreSQL adds typed `sale_id`, `purchase_id`, and `transfer_id` foreign keys plus `user_id`. Future `previous_quantity`/`new_quantity` values represent that branch's balance. |
| `purchases` | `id` -> UUID; `business_id`, `branch_id`, and `supplier_id` -> mapped UUIDs, enforcing same-business ownership; `purchase_reference`, `invoice_reference`, `status`, `payment_status`, `total_amount`, `amount_paid`, `received_date`, `created_at`, `updated_at` -> same-named columns. PostgreSQL adds `created_by`. |
| `purchase_items` | `id` -> UUID; `purchase_id` and `product_id` -> mapped UUIDs, both constrained to the same business as the row; `quantity`, `cost_price`, `line_total` -> same-named columns. PostgreSQL adds `business_id` for tenant-aware composite foreign keys. |
| `customers` | `id` -> UUID; `business_id` -> mapped business UUID; `name`, `phone`, `email`, `location`, `notes`, `credit_limit`, `outstanding_balance`, `total_purchases`, `last_purchase_at`, `created_at`, `updated_at` -> same-named columns. |
| `customer_payments` | `id` -> UUID; `business_id` and `customer_id` -> mapped UUIDs with a same-business constraint; `amount`, `method`, `reference`, `created_at` -> same-named columns. PostgreSQL adds optional `sale_id` and `received_by`. |
| `sales` | `id` -> UUID; `business_id`, `branch_id`, and `customer_id` -> mapped UUIDs, with same-business constraints; `receipt_number`, `subtotal`, `discount_amount`, `tax_amount`, `total`, `amount_paid`, `outstanding_balance`, `payment_status`, `status`, `idempotency_key`, `sale_date`, `created_at` -> same-named columns. PostgreSQL adds `cashier_id`. Idempotency is scoped to a business; receipt uniqueness remains per business. |
| `sale_items` | `id` -> UUID; `sale_id` and `product_id` -> mapped UUIDs constrained to the same business; `product_name`, `quantity`, `unit_price`, `cost_price`, `discount_amount`, `tax_amount`, `line_total` -> same-named columns. PostgreSQL adds `business_id`. Checkout continues to calculate prices/tax server-side and preserves the current distinction between line discount display and sale-level discount total. |
| `sale_payments` | `id` -> UUID; `sale_id` -> mapped UUID; `method`, `amount`, `reference`, `created_at` -> same-named columns. PostgreSQL adds `business_id` and requires it to match the sale. |
| `expense_categories` | `id` -> UUID; `business_id` -> mapped business UUID; `name` -> same-named column. |
| `expenses` | `id` -> UUID; `business_id`, `branch_id`, and `category_id` -> mapped UUIDs constrained to the same business; `description`, `amount`, `payment_method`, `expense_date`, `created_at` -> same-named columns. PostgreSQL adds `receipt_url` and `recorded_by`. |
| `notifications` | `id` -> UUID; `business_id` -> mapped business UUID; `type`, `title`, `message`, `is_read`, `created_at` -> same-named columns, with boolean conversion. PostgreSQL adds optional `user_id`. |
| `audit_logs` | `id` -> UUID; `business_id` -> mapped business UUID or null; `action`, `entity_type`, `details`, `created_at` -> same-named columns, with `details` converted from JSON text to `jsonb`; `entity_id` -> mapped UUID using the entity-type crosswalk, never a cast. PostgreSQL adds optional `user_id`. Unknown/unmappable legacy entity aliases must be reported and retained in migration diagnostics rather than guessed. |
| `users` | The old candidate proposed Supabase Auth UUIDs and omitted `password_hash`. This is not approved: Neon will retain Express users, integer identity IDs, and scrypt hashes. |
| `sessions` | The old candidate omitted sessions. This is not approved: Neon retains Express hashed bearer sessions, 30-day expiry, and adds a revocation timestamp; revoke old sessions at a separately approved cutover. |
| `branch_stock` | `id` -> UUID; `branch_id` and `product_id` -> mapped UUIDs constrained to the same business; `quantity` -> `numeric(12,3)`; `updated_at` -> same-named column. PostgreSQL adds `business_id` for same-tenant foreign keys. |
| `inventory_transfers` | The old candidate split each SQLite row into a transfer header and item. That redesign is not selected. Neon retains the one-row immediate transfer shape (`id`, `business_id`, `product_id`, `from_branch_id`, `to_branch_id`, `quantity`, `notes`, `created_at`) with same-business foreign keys and an atomic transfer operation. |

## Relationship, identity, and inventory rules

- Every business-owned relationship is checked with composite `(business_id, id)`
  foreign keys where the relationship crosses business data. This prevents a
  valid UUID from another tenant being attached to a sale, stock row, expense,
  purchase, or transfer.
- `legacy_id_map` is a private migration crosswalk. Populate it per source table
  before importing dependent rows. Map legacy `inventory_movements.reference_id`
  by its declared reference type, and map `audit_logs.entity_id` only where its
  legacy `entity_type` has a verified table alias.
- SQLite has both `products.stock_quantity` and `branch_stock`. The Neon
  foundation retains both and does not declare either authoritative. Reconcile
  them before any future import; do not silently discard or manufacture stock.
- Transfers remain immediate: a PostgreSQL transaction deducts source stock,
  adds destination stock, and records the transfer and paired inventory
  movements together.
- Sales and purchases must be implemented as atomic Express/PostgreSQL
  transactions in a future phase. No `complete_sale` or `complete_purchase`
  function is part of the Neon foundation. Credit sales remain supported.
- Current SQLite purchase deletion deletes the purchase header and cascaded
  purchase items without reversing the stock movement. Generic movement rows
  may retain a dangling purchase reference. Preserve and flag this behavior;
  do not infer a reversal/cancellation rule.
- Branch access remains business-wide for authorized members; branch-specific
  membership restrictions are not introduced by the Neon schema.
- A default branch is required for registration and for branch-unspecified
  inventory operations. If a legacy business has zero or multiple defaults,
  flag it for explicit review before import.
- Trial onboarding creates the owner, branch membership, subscription, welcome
  notice, and one 30-day trial in one transaction. One trial per Auth user is
  enforced, and a trial subscription without an end timestamp is rejected.
  Branch/user limits are read from the unchanged plan values.

## Historical candidate-only concepts (not approved for Neon)

The old proposal treated `users.password_hash`, `sessions`, and integer IDs as
SQLite-only and proposed UUIDs, Supabase Auth profiles, branch members,
normalized plan features, transfer header/items, and typed movement references.
Those are historical design notes, not Neon requirements. Neon retains
Express-managed users/sessions, integer identities, JSONB plan feature arrays,
and one-row immediate transfers.

The Neon-specific additions are limited to tenant-safe composite constraints,
subscription/receipt/payment helpers, a migration version table, and
PostgreSQL-appropriate numeric/JSONB types. See the approved Neon mapping.

## Manual preparation still required

1. Do not enable Supabase Auth or apply the Supabase candidate migration.
2. Review and approve the Neon schema, mapping, tests, and unresolved decisions
   before any PostgreSQL execution.
3. Keep the SQLite database untouched as the rollback copy. At any future
   cutover, inventory existing users/sessions and revoke SQLite sessions only
   under explicit approval.
4. Keep database and payment credentials server-only. Browser code must never
   receive a PostgreSQL connection string or privileged database credentials.
