-- ============================================================================
-- DUKA360 — Initial Schema (Phase 1 + Phase 2 foundation)
-- Run in Supabase SQL Editor or via `supabase db push`.
-- All business-owned tables carry business_id and are protected by RLS.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Helpers
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Returns the business_ids the current user belongs to (any role).
create or replace function public.user_business_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select business_id from public.business_members
  where user_id = auth.uid() and status = 'active';
$$;

-- Returns business_ids where the user is owner/admin.
create or replace function public.user_admin_business_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select business_id from public.business_members
  where user_id = auth.uid() and status = 'active' and role in ('owner','admin');
$$;

-- ----------------------------------------------------------------------------
-- Profiles (extends auth.users)
-- ----------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  phone text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_profiles_updated before update on public.profiles
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
create policy "profiles_select_own" on public.profiles for select
  using (id = auth.uid());
create policy "profiles_update_own" on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());
create policy "profiles_insert_own" on public.profiles for insert
  with check (id = auth.uid());

-- ----------------------------------------------------------------------------
-- SaaS plans (platform-managed; seeded below)
-- ----------------------------------------------------------------------------
create table public.plans (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  monthly_price_kes integer not null check (monthly_price_kes >= 0),
  billing_period text not null default 'monthly' check (billing_period in ('monthly','yearly')),
  max_users integer not null default 1 check (max_users >= 1),
  max_branches integer not null default 1 check (max_branches >= 1),
  storage_mb integer not null default 100 check (storage_mb >= 0),
  support_level text not null default 'email' check (support_level in ('email','chat','priority','dedicated')),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_plans_updated before update on public.plans
  for each row execute function public.set_updated_at();

alter table public.plans enable row level security;
create policy "plans_select_active" on public.plans for select
  using (is_active = true or exists (
    select 1 from public.business_members bm
    where bm.user_id = auth.uid() and bm.role = 'owner'
  ));

insert into public.plans (name, description, monthly_price_kes, max_users, max_branches, storage_mb, support_level, sort_order) values
  ('Basic',       'For small shops getting started',        499,  2,  1,  500,  'email',    1),
  ('Business',    'For growing retail operations',          999,  5,  3,  2000, 'chat',     2),
  ('Professional','For established multi-staff businesses', 1999, 15, 10, 10000,'priority', 3),
  ('Enterprise',  'For chains and large operations',        3999, 50, 50, 50000,'dedicated',4)
on conflict (name) do nothing;

create table public.plan_features (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.plans(id) on delete cascade,
  feature_key text not null,
  feature_value text,
  is_enabled boolean not null default true,
  unique (plan_id, feature_key)
);
alter table public.plan_features enable row level security;
create policy "plan_features_select" on public.plan_features for select using (true);

-- ----------------------------------------------------------------------------
-- Businesses
-- ----------------------------------------------------------------------------
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  business_type text not null default 'general_retail'
    check (business_type in ('general_retail','supermarket','electronics','clothing','hardware','wholesale','pharmacy','other')),
  phone text,
  email text,
  location text,
  currency text not null default 'KES',
  timezone text not null default 'Africa/Nairobi',
  logo_url text,
  tax_pin text,
  receipt_footer text default 'Thank you for shopping with us!',
  allow_negative_stock boolean not null default false,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_businesses_updated before update on public.businesses
  for each row execute function public.set_updated_at();

alter table public.businesses enable row level security;
create policy "businesses_select_member" on public.businesses for select
  using (id in (select public.user_business_ids()));
create policy "businesses_update_admin" on public.businesses for update
  using (id in (select public.user_admin_business_ids()))
  with check (id in (select public.user_admin_business_ids()));
create policy "businesses_insert_authenticated" on public.businesses for insert
  with check (auth.uid() is not null);

-- ----------------------------------------------------------------------------
-- Business members & roles
-- ----------------------------------------------------------------------------
create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  email text not null,
  full_name text,
  role text not null default 'cashier'
    check (role in ('owner','admin','manager','cashier','inventory_manager','accountant')),
  status text not null default 'invited' check (status in ('invited','active','suspended')),
  invited_by uuid references auth.users(id),
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  unique (business_id, email)
);
create index idx_bm_user on public.business_members(user_id);
create index idx_bm_business on public.business_members(business_id);

alter table public.business_members enable row level security;
create policy "bm_select_member" on public.business_members for select
  using (business_id in (select public.user_business_ids()) or user_id = auth.uid());
create policy "bm_insert_admin" on public.business_members for insert
  with check (business_id in (select public.user_admin_business_ids()));
create policy "bm_update_admin" on public.business_members for update
  using (business_id in (select public.user_admin_business_ids()))
  with check (business_id in (select public.user_admin_business_ids()));

-- ----------------------------------------------------------------------------
-- Branches
-- ----------------------------------------------------------------------------
create table public.branches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  location text,
  phone text,
  manager_member_id uuid references public.business_members(id) on delete set null,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_branches_business on public.branches(business_id);
create trigger trg_branches_updated before update on public.branches
  for each row execute function public.set_updated_at();

alter table public.branches enable row level security;
create policy "branches_select_member" on public.branches for select
  using (business_id in (select public.user_business_ids()));
create policy "branches_write_admin" on public.branches for all
  using (business_id in (select public.user_admin_business_ids()))
  with check (business_id in (select public.user_admin_business_ids()));

create table public.branch_members (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id) on delete cascade,
  member_id uuid not null references public.business_members(id) on delete cascade,
  unique (branch_id, member_id)
);
alter table public.branch_members enable row level security;
create policy "branch_members_select" on public.branch_members for select
  using (exists (
    select 1 from public.branches b where b.id = branch_id
      and b.business_id in (select public.user_business_ids())
  ));
create policy "branch_members_write_admin" on public.branch_members for all
  using (exists (
    select 1 from public.branches b where b.id = branch_id
      and b.business_id in (select public.user_admin_business_ids())
  )) with check (exists (
    select 1 from public.branches b where b.id = branch_id
      and b.business_id in (select public.user_admin_business_ids())
  ));

-- ----------------------------------------------------------------------------
-- Subscriptions & trials
-- ----------------------------------------------------------------------------
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses(id) on delete cascade,
  plan_id uuid not null references public.plans(id),
  status text not null default 'trial'
    check (status in ('trial','active','past_due','expired','cancelled')),
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_subs_updated before update on public.subscriptions
  for each row execute function public.set_updated_at();

alter table public.subscriptions enable row level security;
create policy "subs_select_member" on public.subscriptions for select
  using (business_id in (select public.user_business_ids()));
-- Only server-side functions (service role) may write subscriptions.

create table public.subscription_trials (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  created_at timestamptz not null default now()
);
create unique index uq_trial_user on public.subscription_trials(user_id);
create unique index uq_trial_business on public.subscription_trials(business_id);

alter table public.subscription_trials enable row level security;
create policy "trials_select_member" on public.subscription_trials for select
  using (business_id in (select public.user_business_ids()));

create table public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  subscription_id uuid references public.subscriptions(id) on delete set null,
  plan_id uuid references public.plans(id) on delete set null,
  amount_kes integer not null check (amount_kes >= 0),
  currency text not null default 'KES',
  method text not null check (method in ('mpesa','card','bank','cash')),
  status text not null default 'pending'
    check (status in ('pending','processing','completed','failed','cancelled')),
  mpesa_checkout_request_id text,
  mpesa_merchant_request_id text,
  mpesa_receipt_number text,
  phone_number text,
  idempotency_key text unique,
  raw_callback jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_payments_business on public.payment_transactions(business_id);
create trigger trg_payments_updated before update on public.payment_transactions
  for each row execute function public.set_updated_at();

alter table public.payment_transactions enable row level security;
create policy "payments_select_member" on public.payment_transactions for select
  using (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Product categories
-- ----------------------------------------------------------------------------
create table public.product_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, name)
);
create index idx_categories_business on public.product_categories(business_id);
create trigger trg_categories_updated before update on public.product_categories
  for each row execute function public.set_updated_at();

alter table public.product_categories enable row level security;
create policy "categories_select_member" on public.product_categories for select
  using (business_id in (select public.user_business_ids()));
create policy "categories_write_member" on public.product_categories for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Suppliers (created before products so products can reference them)
-- ----------------------------------------------------------------------------
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  business_name text not null,
  contact_person text,
  phone text,
  email text,
  location text,
  payment_terms text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_suppliers_business on public.suppliers(business_id);
create trigger trg_suppliers_updated before update on public.suppliers
  for each row execute function public.set_updated_at();

alter table public.suppliers enable row level security;
create policy "suppliers_select_member" on public.suppliers for select
  using (business_id in (select public.user_business_ids()));
create policy "suppliers_write_member" on public.suppliers for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Products
-- ----------------------------------------------------------------------------
create table public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  category_id uuid references public.product_categories(id) on delete set null,
  supplier_id uuid references public.suppliers(id) on delete set null,
  name text not null,
  sku text not null,
  barcode text,
  description text,
  cost_price numeric(12,2) not null default 0 check (cost_price >= 0),
  selling_price numeric(12,2) not null default 0 check (selling_price >= 0),
  stock_quantity numeric(12,3) not null default 0,
  min_stock_level numeric(12,3) not null default 0 check (min_stock_level >= 0),
  unit text not null default 'pcs',
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0 and tax_rate <= 100),
  image_url text,
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, sku)
);
create index idx_products_business on public.products(business_id);
create index idx_products_category on public.products(category_id);
create index idx_products_barcode on public.products(business_id, barcode);
create index idx_products_name_trgm on public.products using gin (name gin_trgm_ops);
create trigger trg_products_updated before update on public.products
  for each row execute function public.set_updated_at();

alter table public.products enable row level security;
create policy "products_select_member" on public.products for select
  using (business_id in (select public.user_business_ids()));
create policy "products_write_member" on public.products for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Inventory movements (the ledger — source of truth for stock history)
-- ----------------------------------------------------------------------------
create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  product_id uuid not null references public.products(id) on delete restrict,
  movement_type text not null check (movement_type in (
    'initial','received','sold','returned','damaged','adjustment','transfer_out','transfer_in','correction'
  )),
  quantity numeric(12,3) not null,
  previous_quantity numeric(12,3) not null,
  new_quantity numeric(12,3) not null,
  reference_type text,
  reference_id uuid,
  user_id uuid references auth.users(id),
  notes text,
  created_at timestamptz not null default now()
);
create index idx_movements_product on public.inventory_movements(product_id);
create index idx_movements_business on public.inventory_movements(business_id);
create index idx_movements_created on public.inventory_movements(created_at desc);

alter table public.inventory_movements enable row level security;
create policy "movements_select_member" on public.inventory_movements for select
  using (business_id in (select public.user_business_ids()));
-- Writes happen only through record_stock_movement() (security definer).

-- ----------------------------------------------------------------------------
-- Purchases
-- ----------------------------------------------------------------------------
create table public.purchases (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  supplier_id uuid references public.suppliers(id) on delete set null,
  purchase_reference text not null,
  invoice_reference text,
  status text not null default 'received' check (status in ('ordered','partial','received','cancelled')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','partial','paid')),
  total_amount numeric(14,2) not null default 0 check (total_amount >= 0),
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  received_date date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_purchases_business on public.purchases(business_id);
create trigger trg_purchases_updated before update on public.purchases
  for each row execute function public.set_updated_at();

alter table public.purchases enable row level security;
create policy "purchases_select_member" on public.purchases for select
  using (business_id in (select public.user_business_ids()));
create policy "purchases_write_member" on public.purchases for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

create table public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  quantity numeric(12,3) not null check (quantity > 0),
  cost_price numeric(12,2) not null check (cost_price >= 0),
  line_total numeric(14,2) not null default 0
);
alter table public.purchase_items enable row level security;
create policy "purchase_items_select_member" on public.purchase_items for select
  using (exists (
    select 1 from public.purchases p where p.id = purchase_id
      and p.business_id in (select public.user_business_ids())
  ));
create policy "purchase_items_write_member" on public.purchase_items for all
  using (exists (
    select 1 from public.purchases p where p.id = purchase_id
      and p.business_id in (select public.user_business_ids())
  )) with check (exists (
    select 1 from public.purchases p where p.id = purchase_id
      and p.business_id in (select public.user_business_ids())
  ));

-- ----------------------------------------------------------------------------
-- Customers
-- ----------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  phone text,
  email text,
  location text,
  notes text,
  credit_limit numeric(14,2) not null default 0 check (credit_limit >= 0),
  outstanding_balance numeric(14,2) not null default 0 check (outstanding_balance >= 0),
  total_purchases numeric(14,2) not null default 0 check (total_purchases >= 0),
  last_purchase_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_customers_business on public.customers(business_id);
create trigger trg_customers_updated before update on public.customers
  for each row execute function public.set_updated_at();

alter table public.customers enable row level security;
create policy "customers_select_member" on public.customers for select
  using (business_id in (select public.user_business_ids()));
create policy "customers_write_member" on public.customers for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

create table public.customer_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  sale_id uuid references public.sales(id) on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null default 'cash' check (method in ('cash','mpesa','bank','credit_note')),
  reference text,
  received_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index idx_cust_payments_customer on public.customer_payments(customer_id);
alter table public.customer_payments enable row level security;
create policy "cust_payments_select_member" on public.customer_payments for select
  using (business_id in (select public.user_business_ids()));
create policy "cust_payments_write_member" on public.customer_payments for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Sales
-- ----------------------------------------------------------------------------
create table public.sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  receipt_number text not null,
  subtotal numeric(14,2) not null default 0,
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),
  tax_amount numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  amount_paid numeric(14,2) not null default 0,
  outstanding_balance numeric(14,2) not null default 0,
  payment_status text not null default 'paid' check (payment_status in ('paid','partial','unpaid','refunded','voided')),
  status text not null default 'completed' check (status in ('completed','voided','returned')),
  idempotency_key text unique,
  cashier_id uuid references auth.users(id),
  sale_date timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index idx_sales_business on public.sales(business_id);
create index idx_sales_date on public.sales(business_id, sale_date desc);
create unique index uq_receipt on public.sales(business_id, receipt_number);

alter table public.sales enable row level security;
create policy "sales_select_member" on public.sales for select
  using (business_id in (select public.user_business_ids()));
-- Writes happen only through complete_sale() (security definer).

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  product_name text not null,
  quantity numeric(12,3) not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  cost_price numeric(12,2) not null default 0,
  discount_amount numeric(14,2) not null default 0,
  tax_amount numeric(14,2) not null default 0,
  line_total numeric(14,2) not null default 0
);
create index idx_sale_items_sale on public.sale_items(sale_id);
alter table public.sale_items enable row level security;
create policy "sale_items_select_member" on public.sale_items for select
  using (exists (
    select 1 from public.sales s where s.id = sale_id
      and s.business_id in (select public.user_business_ids())
  ));

create table public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  method text not null check (method in ('cash','mpesa','credit','bank')),
  amount numeric(14,2) not null check (amount > 0),
  reference text,
  created_at timestamptz not null default now()
);
alter table public.sale_payments enable row level security;
create policy "sale_payments_select_member" on public.sale_payments for select
  using (exists (
    select 1 from public.sales s where s.id = sale_id
      and s.business_id in (select public.user_business_ids())
  ));

-- ----------------------------------------------------------------------------
-- Expenses
-- ----------------------------------------------------------------------------
create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  unique (business_id, name)
);
alter table public.expense_categories enable row level security;
create policy "exp_cat_select_member" on public.expense_categories for select
  using (business_id in (select public.user_business_ids()));
create policy "exp_cat_write_member" on public.expense_categories for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  category_id uuid references public.expense_categories(id) on delete set null,
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null default 'cash' check (payment_method in ('cash','mpesa','bank','card')),
  expense_date date not null default current_date,
  receipt_url text,
  recorded_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index idx_expenses_business on public.expenses(business_id);
create index idx_expenses_date on public.expenses(business_id, expense_date desc);
alter table public.expenses enable row level security;
create policy "expenses_select_member" on public.expenses for select
  using (business_id in (select public.user_business_ids()));
create policy "expenses_write_member" on public.expenses for all
  using (business_id in (select public.user_business_ids()))
  with check (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Notifications & audit logs
-- ----------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  type text not null,
  title text not null,
  message text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index idx_notifications_user on public.notifications(user_id, is_read);
alter table public.notifications enable row level security;
create policy "notifications_select_own" on public.notifications for select
  using (user_id = auth.uid() or business_id in (select public.user_business_ids()));
create policy "notifications_update_own" on public.notifications for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_type text,
  entity_id uuid,
  details jsonb,
  created_at timestamptz not null default now()
);
create index idx_audit_business on public.audit_logs(business_id, created_at desc);
alter table public.audit_logs enable row level security;
create policy "audit_select_admin" on public.audit_logs for select
  using (business_id in (select public.user_admin_business_ids()));

-- ============================================================================
-- SECURITY DEFINER FUNCTIONS (atomic financial & inventory operations)
-- ============================================================================

-- Complete onboarding: create business + owner membership + default branch +
-- 30-day trial. One trial per user, enforced here (not in the frontend).
create or replace function public.complete_onboarding(
  p_business_name text,
  p_business_type text,
  p_phone text,
  p_email text,
  p_location text,
  p_currency text,
  p_plan_id uuid,
  p_branch_count integer
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_business_id uuid;
  v_member_id uuid;
  v_trial_ends timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  -- One trial per user — prevents repeated trial abuse.
  if exists (select 1 from public.subscription_trials where user_id = auth.uid()) then
    raise exception 'A trial has already been used for this account';
  end if;

  insert into public.businesses (name, business_type, phone, email, location, currency, created_by)
  values (p_business_name, p_business_type, p_phone, p_email, p_location, coalesce(p_currency,'KES'), auth.uid())
  returning id into v_business_id;

  insert into public.business_members (business_id, user_id, email, full_name, role, status, accepted_at)
  select v_business_id, auth.uid(), email, full_name, 'owner', 'active', now()
  from public.profiles where id = auth.uid()
  returning id into v_member_id;

  insert into public.branches (business_id, name, location, phone, is_default)
  values (v_business_id, 'Main Branch', p_location, p_phone, true)
  returning id into v_member_id; -- reuse var for branch id

  -- Assign owner to the default branch.
  insert into public.branch_members (branch_id, member_id)
  select b.id, bm.id from public.branches b
  join public.business_members bm on bm.business_id = v_business_id and bm.user_id = auth.uid()
  where b.id = v_member_id;

  v_trial_ends := now() + interval '30 days';

  insert into public.subscriptions (business_id, plan_id, status, trial_ends_at, current_period_start, current_period_end)
  values (v_business_id, p_plan_id, 'trial', v_trial_ends, now(), v_trial_ends);

  insert into public.subscription_trials (business_id, user_id, ends_at)
  values (v_business_id, auth.uid(), v_trial_ends);

  return v_business_id;
end;
$$;

-- Record a stock movement atomically. Returns the new quantity.
create or replace function public.record_stock_movement(
  p_business_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_movement_type text,
  p_quantity numeric,
  p_reference_type text default null,
  p_reference_id uuid default null,
  p_notes text default null
) returns numeric language plpgsql security definer set search_path = public as $$
declare
  v_prev numeric;
  v_new numeric;
  v_allow_negative boolean;
begin
  if p_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;

  select stock_quantity into v_prev from public.products where id = p_product_id;
  if v_prev is null then raise exception 'Product not found'; end if;

  select allow_negative_stock into v_allow_negative from public.businesses where id = p_business_id;

  if p_movement_type in ('sold','damaged','transfer_out') then
    v_new := v_prev - abs(p_quantity);
  else
    v_new := v_prev + abs(p_quantity);
  end if;

  if v_new < 0 and not coalesce(v_allow_negative, false) then
    raise exception 'Insufficient stock: would go negative';
  end if;

  update public.products set stock_quantity = v_new where id = p_product_id;

  insert into public.inventory_movements
    (business_id, branch_id, product_id, movement_type, quantity, previous_quantity, new_quantity, reference_type, reference_id, user_id, notes)
  values
    (p_business_id, p_branch_id, p_product_id, p_movement_type, abs(p_quantity), v_prev, v_new, p_reference_type, p_reference_id, auth.uid(), p_notes);

  return v_new;
end;
$$;

-- Complete a sale atomically: validates stock, writes sale + items + payments,
-- reduces inventory, updates customer balances. Idempotent via idempotency_key.
create or replace function public.complete_sale(
  p_business_id uuid,
  p_branch_id uuid,
  p_customer_id uuid,
  p_items jsonb,          -- [{product_id, quantity, unit_price, discount_amount}]
  p_payments jsonb,       -- [{method, amount, reference}]
  p_discount_total numeric default 0,
  p_idempotency_key text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_sale_id uuid;
  v_receipt text;
  v_subtotal numeric := 0;
  v_tax numeric := 0;
  v_total numeric := 0;
  v_paid numeric := 0;
  v_item jsonb;
  v_pay jsonb;
  v_product record;
  v_status text;
  v_seq bigint;
begin
  if p_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;

  -- Idempotency: return existing sale if this key was already processed.
  if p_idempotency_key is not null then
    select id into v_sale_id from public.sales where idempotency_key = p_idempotency_key;
    if v_sale_id is not null then return v_sale_id; end if;
  end if;

  -- Compute totals server-side from authoritative product prices.
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and business_id = p_business_id;
    if v_product is null then raise exception 'Product not found'; end if;
    if v_product.stock_quantity < (v_item->>'quantity')::numeric then
      raise exception 'Insufficient stock for %', v_product.name;
    end if;
    v_subtotal := v_subtotal + ((v_item->>'quantity')::numeric * v_product.selling_price);
    v_tax := v_tax + ((v_item->>'quantity')::numeric * v_product.selling_price * (v_product.tax_rate / 100.0));
  end loop;

  v_total := v_subtotal - coalesce(p_discount_total, 0) + v_tax;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_paid := v_paid + (v_pay->>'amount')::numeric;
  end loop;

  if v_paid < v_total then
    raise exception 'Payment does not cover total';
  end if;

  select count(*) + 1 into v_seq from public.sales where business_id = p_business_id;
  v_receipt := 'RCP-' || to_char(now(), 'YYYYMMDD') || '-' || lpad(v_seq::text, 5, '0');

  if v_paid >= v_total then v_status := 'paid';
  elsif v_paid > 0 then v_status := 'partial';
  else v_status := 'unpaid'; end if;

  insert into public.sales
    (business_id, branch_id, customer_id, receipt_number, subtotal, discount_amount, tax_amount, total, amount_paid, outstanding_balance, payment_status, idempotency_key, cashier_id)
  values
    (p_business_id, p_branch_id, p_customer_id, v_receipt, v_subtotal, coalesce(p_discount_total,0), v_tax, v_total, v_paid, v_total - v_paid, v_status, p_idempotency_key, auth.uid())
  returning id into v_sale_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    insert into public.sale_items
      (sale_id, product_id, product_name, quantity, unit_price, cost_price, discount_amount, tax_amount, line_total)
    values
      (v_sale_id, v_product.id, v_product.name, (v_item->>'quantity')::numeric,
       v_product.selling_price, v_product.cost_price,
       coalesce((v_item->>'discount_amount')::numeric, 0),
       (v_item->>'quantity')::numeric * v_product.selling_price * (v_product.tax_rate / 100.0),
       (v_item->>'quantity')::numeric * v_product.selling_price - coalesce((v_item->>'discount_amount')::numeric, 0));

    perform public.record_stock_movement(
      p_business_id, p_branch_id, v_product.id, 'sold',
      (v_item->>'quantity')::numeric, 'sale', v_sale_id, null
    );
  end loop;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    insert into public.sale_payments (sale_id, method, amount, reference)
    values (v_sale_id, v_pay->>'method', (v_pay->>'amount')::numeric, v_pay->>'reference');
  end loop;

  if p_customer_id is not null then
    update public.customers
    set outstanding_balance = outstanding_balance + (v_total - v_paid),
        total_purchases = total_purchases + v_total,
        last_purchase_at = now()
    where id = p_customer_id;
  end if;

  return v_sale_id;
end;
$$;

-- Record a customer credit repayment atomically.
create or replace function public.record_customer_payment(
  p_customer_id uuid,
  p_amount numeric,
  p_method text default 'cash',
  p_reference text default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_business_id uuid;
  v_balance numeric;
begin
  select business_id, outstanding_balance into v_business_id, v_balance
  from public.customers where id = p_customer_id;
  if v_business_id is null then raise exception 'Customer not found'; end if;
  if v_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;
  if p_amount <= 0 then raise exception 'Amount must be positive'; end if;
  if p_amount > v_balance then raise exception 'Payment exceeds outstanding balance'; end if;

  insert into public.customer_payments (business_id, customer_id, amount, method, reference, received_by)
  values (v_business_id, p_customer_id, p_amount, p_method, p_reference, auth.uid());

  update public.customers set outstanding_balance = outstanding_balance - p_amount
  where id = p_customer_id;
end;
$$;

-- Generate a unique SKU for a business.
create or replace function public.generate_sku(p_business_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_sku text;
begin
  loop
    v_sku := 'SKU-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    exit when not exists (select 1 from public.products where business_id = p_business_id and sku = v_sku);
  end loop;
  return v_sku;
end;
$$;

-- Auto-create profile on signup.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email,'@',1)), new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
