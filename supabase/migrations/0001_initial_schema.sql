-- ============================================================================
-- HESABU HELA — Initial PostgreSQL schema
-- Review and apply manually only; this file is not applied automatically.
-- All business-owned tables carry business_id and are protected by RLS.
-- ============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm with schema public;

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
returns setof uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
  select bm.business_id from public.business_members bm
  where bm.user_id = auth.uid() and bm.status = 'active';
end;
$$;

-- Returns business_ids where the user is owner/admin.
create or replace function public.user_admin_business_ids()
returns setof uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return query
  select bm.business_id from public.business_members bm
  where bm.user_id = auth.uid() and bm.status = 'active' and bm.role in ('owner','admin');
end;
$$;

-- Internal authorization guard for privileged write functions. It verifies
-- both the caller's active role and the business subscription state.
create or replace function public.assert_business_write_access(p_business_id uuid, p_allowed_roles text[])
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if not exists (
    select 1 from public.business_members
    where business_id = p_business_id
      and user_id = auth.uid()
      and status = 'active'
      and role = any(p_allowed_roles)
  ) then
    raise exception 'Insufficient business role';
  end if;

  if not exists (
    select 1 from public.subscriptions
    where business_id = p_business_id
      and (
        (status = 'trial' and trial_ends_at > now())
        or (status = 'active' and (current_period_end is null or current_period_end > now()))
      )
  ) then
    raise exception 'Business subscription is not active';
  end if;
end;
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

insert into public.plans (name, description, monthly_price_kes, max_users, max_branches, storage_mb, support_level, sort_order) values
  ('Mwananchi Starter',  'For small shops getting started',             280, 1,   1,   1024,  'email',     1),
  ('Mwananchi Standard', 'For growing shops with credit and suppliers', 480, 1,   1,   2048,  'email',     2),
  ('Mwananchi Business', 'For multi-staff, multi-branch operations',    720, 5,   2,   5120,  'chat',      3),
  ('Mwananchi Premium',  'For chains that need it all',                1000, 999, 999, 50000, 'dedicated', 4)
on conflict (name) do update set
  description = excluded.description,
  monthly_price_kes = excluded.monthly_price_kes,
  max_users = excluded.max_users,
  max_branches = excluded.max_branches,
  storage_mb = excluded.storage_mb,
  support_level = excluded.support_level,
  sort_order = excluded.sort_order;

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

insert into public.plan_features (plan_id, feature_key, feature_value, is_enabled)
select p.id, f.feature_key, f.feature_value, true
from public.plans p
join (values
  ('Mwananchi Starter', 'cash_mpesa_sales', 'Cash na M-Pesa sales recording'),
  ('Mwananchi Starter', 'product_management', 'Product management'),
  ('Mwananchi Starter', 'stock_tracking', 'Stock tracking'),
  ('Mwananchi Starter', 'digital_receipts', 'Digital receipts'),
  ('Mwananchi Starter', 'basic_reports', 'Basic reports'),
  ('Mwananchi Standard', 'starter_features', 'Kila kitu cha Starter'),
  ('Mwananchi Standard', 'customer_management', 'Customer management'),
  ('Mwananchi Standard', 'credit_sales', 'Credit sales'),
  ('Mwananchi Standard', 'supplier_management', 'Supplier management'),
  ('Mwananchi Standard', 'expenses_tracking', 'Expenses tracking'),
  ('Mwananchi Standard', 'advanced_reports', 'Advanced reports'),
  ('Mwananchi Business', 'standard_features', 'Kila kitu cha Standard'),
  ('Mwananchi Business', 'multiple_employees', 'Multiple employees'),
  ('Mwananchi Business', 'employee_permissions', 'Employee permissions'),
  ('Mwananchi Business', 'stock_transfers', 'Stock transfers'),
  ('Mwananchi Business', 'limited_multiple_branches', 'Multiple branches (limited)'),
  ('Mwananchi Business', 'business_performance_reports', 'Business performance reports'),
  ('Mwananchi Premium', 'multiple_branches', 'Multiple branches'),
  ('Mwananchi Premium', 'advanced_management', 'Advanced management'),
  ('Mwananchi Premium', 'consolidated_reports', 'Consolidated reports'),
  ('Mwananchi Premium', 'priority_support', 'Priority support'),
  ('Mwananchi Premium', 'advanced_analytics', 'Advanced analytics')
) as f(plan_name, feature_key, feature_value) on p.name = f.plan_name
on conflict (plan_id, feature_key) do update set
  feature_value = excluded.feature_value,
  is_enabled = excluded.is_enabled;

-- ----------------------------------------------------------------------------
-- Businesses
-- ----------------------------------------------------------------------------
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  business_type text not null default 'general_retail',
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

-- ----------------------------------------------------------------------------
-- Business members & roles
-- ----------------------------------------------------------------------------
create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  email text not null,
  full_name text,
  phone text,
  role text not null default 'cashier'
    check (role in ('owner','admin','manager','cashier','inventory_manager','accountant')),
  status text not null default 'invited' check (status in ('invited','active','suspended')),
  invited_by uuid references auth.users(id),
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, email),
  unique (business_id, id)
);
create index idx_bm_user on public.business_members(user_id);
create index idx_bm_business on public.business_members(business_id);

alter table public.business_members enable row level security;
create policy "bm_select_member" on public.business_members for select
  using (business_id in (select public.user_business_ids()) or user_id = auth.uid());
create policy "plans_select_active" on public.plans for select
  using (is_active = true or exists (
    select 1 from public.business_members bm
    where bm.user_id = auth.uid() and bm.role = 'owner'
  ));

-- ----------------------------------------------------------------------------
-- Branches
-- ----------------------------------------------------------------------------
create table public.branches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  location text,
  phone text,
  manager_member_id uuid,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, manager_member_id)
    references public.business_members(business_id, id) on delete set null (manager_member_id)
);
create index idx_branches_business on public.branches(business_id);
create unique index uq_branch_default on public.branches(business_id) where is_default;
create trigger trg_branches_updated before update on public.branches
  for each row execute function public.set_updated_at();

alter table public.branches enable row level security;

create table public.branch_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid not null,
  member_id uuid not null,
  unique (branch_id, member_id),
  foreign key (business_id, branch_id)
    references public.branches(business_id, id) on delete cascade,
  foreign key (business_id, member_id)
    references public.business_members(business_id, id) on delete cascade
);
alter table public.branch_members enable row level security;
create policy "branch_members_select" on public.branch_members for select
  using (
    member_id in (
      select bm.id from public.business_members bm
      where bm.user_id = auth.uid() and bm.status = 'active'
    )
    or business_id in (select public.user_admin_business_ids())
  );

create or replace function public.user_branch_ids(p_business_id uuid)
returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select b.id
  from public.branches b
  join public.business_members bm on bm.business_id = b.business_id
  where b.business_id = p_business_id
    and bm.user_id = auth.uid()
    and bm.status = 'active'
    and (
      bm.role in ('owner','admin')
      or exists (
        select 1 from public.branch_members bmem
        where bmem.business_id = b.business_id
          and bmem.branch_id = b.id
          and bmem.member_id = bm.id
      )
    );
$$;

create policy "branches_select_member" on public.branches for select
  using (id in (select public.user_branch_ids(business_id)));

create or replace function public.assert_branch_write_access(
  p_business_id uuid,
  p_branch_id uuid,
  p_allowed_roles text[]
) returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_business_write_access(p_business_id, p_allowed_roles);

  if p_branch_id is null or not exists (
    select 1 from public.branches
    where id = p_branch_id and business_id = p_business_id and is_active
  ) then
    raise exception 'Active branch not found';
  end if;

  if not exists (
    select 1
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.user_id = auth.uid()
      and bm.status = 'active'
      and bm.role = any(p_allowed_roles)
      and (
        bm.role in ('owner','admin')
        or exists (
          select 1 from public.branch_members bmem
          where bmem.business_id = p_business_id
            and bmem.branch_id = p_branch_id
            and bmem.member_id = bm.id
        )
      )
  ) then
    raise exception 'Not assigned to this branch';
  end if;
end;
$$;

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
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  check (status <> 'trial' or trial_ends_at is not null)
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
  subscription_id uuid,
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
  updated_at timestamptz not null default now(),
  foreign key (business_id, subscription_id)
    references public.subscriptions(business_id, id) on delete set null (subscription_id),
  unique (business_id, id)
);
create index idx_payments_business on public.payment_transactions(business_id);
create unique index uq_payment_checkout_request
  on public.payment_transactions(mpesa_checkout_request_id)
  where mpesa_checkout_request_id is not null;
create unique index uq_payment_mpesa_receipt
  on public.payment_transactions(mpesa_receipt_number)
  where mpesa_receipt_number is not null;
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
  unique (business_id, name),
  unique (business_id, id)
);
create index idx_categories_business on public.product_categories(business_id);
create trigger trg_categories_updated before update on public.product_categories
  for each row execute function public.set_updated_at();

alter table public.product_categories enable row level security;
create policy "categories_select_member" on public.product_categories for select
  using (business_id in (select public.user_business_ids()));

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
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);
create index idx_suppliers_business on public.suppliers(business_id);
create trigger trg_suppliers_updated before update on public.suppliers
  for each row execute function public.set_updated_at();

alter table public.suppliers enable row level security;
create policy "suppliers_select_member" on public.suppliers for select
  using (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Products
-- ----------------------------------------------------------------------------
create table public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  category_id uuid,
  supplier_id uuid,
  name text not null,
  sku text not null,
  barcode text,
  description text,
  cost_price numeric(12,2) not null default 0 check (cost_price >= 0),
  selling_price numeric(12,2) not null default 0 check (selling_price >= 0),
  stock_quantity numeric(12,3) not null default 0,
  min_stock_level numeric(12,3) not null default 5 check (min_stock_level >= 0),
  unit text not null default 'pcs',
  tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0 and tax_rate <= 100),
  image_url text,
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, sku),
  unique (business_id, id),
  foreign key (business_id, category_id)
    references public.product_categories(business_id, id) on delete set null (category_id),
  foreign key (business_id, supplier_id)
    references public.suppliers(business_id, id) on delete set null (supplier_id)
);
create index idx_products_business on public.products(business_id);
create index idx_products_category on public.products(category_id);
create index idx_products_barcode on public.products(business_id, barcode);
create index idx_products_name_trgm on public.products using gin (name public.gin_trgm_ops);
create trigger trg_products_updated before update on public.products
  for each row execute function public.set_updated_at();

alter table public.products enable row level security;
create policy "products_select_member" on public.products for select
  using (business_id in (select public.user_business_ids()));

-- Branch stock is the authoritative inventory balance. products.stock_quantity
-- is retained as a derived, business-wide total for existing reports and POS UI.
create table public.branch_stock (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid not null,
  product_id uuid not null,
  quantity numeric(12,3) not null default 0,
  updated_at timestamptz not null default now(),
  unique (branch_id, product_id),
  unique (business_id, branch_id, product_id),
  foreign key (business_id, branch_id)
    references public.branches(business_id, id) on delete cascade,
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete cascade
);
create index idx_branch_stock_business on public.branch_stock(business_id, branch_id);
create trigger trg_branch_stock_updated before update on public.branch_stock
for each row execute function public.set_updated_at();
alter table public.branch_stock enable row level security;
create policy "branch_stock_select_member" on public.branch_stock for select
  using (business_id in (select public.user_business_ids())
    and branch_id in (select public.user_branch_ids(business_id)));

create or replace function public.refresh_product_stock_total()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business_id uuid;
  v_product_id uuid;
begin
  if tg_op = 'UPDATE' and (
    old.business_id is distinct from new.business_id
    or old.product_id is distinct from new.product_id
  ) then
    update public.products p
    set stock_quantity = coalesce((
      select sum(bs.quantity)
      from public.branch_stock bs
      where bs.business_id = old.business_id and bs.product_id = old.product_id
    ), 0)
    where p.business_id = old.business_id and p.id = old.product_id;
  end if;

  if tg_op = 'DELETE' then
    v_business_id := old.business_id;
    v_product_id := old.product_id;
  else
    v_business_id := new.business_id;
    v_product_id := new.product_id;
  end if;

  update public.products p
  set stock_quantity = coalesce((
    select sum(bs.quantity)
    from public.branch_stock bs
    where bs.business_id = v_business_id and bs.product_id = v_product_id
  ), 0)
  where p.business_id = v_business_id and p.id = v_product_id;

  return null;
end;
$$;

create trigger trg_branch_stock_total
after insert or update or delete on public.branch_stock
for each row execute function public.refresh_product_stock_total();

-- A transfer header owns one or more whole-unit items. Transfers move stock
-- out on dispatch and into the destination only on receipt.
create table public.inventory_transfers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  from_branch_id uuid not null,
  to_branch_id uuid not null,
  status text not null default 'draft' check (status in ('draft','in_transit','received','cancelled')),
  notes text,
  created_by uuid references auth.users(id),
  dispatched_by uuid references auth.users(id),
  received_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  received_at timestamptz,
  unique (business_id, id),
  check (from_branch_id <> to_branch_id),
  foreign key (business_id, from_branch_id)
    references public.branches(business_id, id) on delete restrict,
  foreign key (business_id, to_branch_id)
    references public.branches(business_id, id) on delete restrict
);
create index idx_transfers_business on public.inventory_transfers(business_id, created_at desc);
alter table public.inventory_transfers enable row level security;
create policy "transfers_select_member" on public.inventory_transfers for select
  using (business_id in (select public.user_business_ids())
    and (
      from_branch_id in (select public.user_branch_ids(business_id))
      or to_branch_id in (select public.user_branch_ids(business_id))
    ));

create table public.inventory_transfer_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  transfer_id uuid not null,
  product_id uuid not null,
  quantity numeric(12,3) not null check (quantity > 0 and quantity = trunc(quantity)),
  created_at timestamptz not null default now(),
  unique (transfer_id, product_id),
  foreign key (business_id, transfer_id)
    references public.inventory_transfers(business_id, id) on delete cascade,
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict
);
create index idx_transfer_items_business on public.inventory_transfer_items(business_id, transfer_id);
alter table public.inventory_transfer_items enable row level security;
create policy "transfer_items_select_member" on public.inventory_transfer_items for select
  using (exists (
    select 1 from public.inventory_transfers t
    where t.id = inventory_transfer_items.transfer_id
      and t.business_id = inventory_transfer_items.business_id
      and (
        t.from_branch_id in (select public.user_branch_ids(t.business_id))
        or t.to_branch_id in (select public.user_branch_ids(t.business_id))
      )
  ));

-- ----------------------------------------------------------------------------
-- Inventory movement ledger (append-only history for branch_stock changes)
-- ----------------------------------------------------------------------------
create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid,
  product_id uuid not null,
  movement_type text not null check (movement_type in (
    'initial','received','sold','returned','damaged','adjustment','transfer_out','transfer_in','correction','purchase_reversal'
  )),
  quantity numeric(12,3) not null check (quantity > 0),
  previous_quantity numeric(12,3) not null,
  new_quantity numeric(12,3) not null,
  reference_type text,
  reference_id uuid,
  sale_id uuid,
  purchase_id uuid,
  transfer_id uuid,
  user_id uuid references auth.users(id),
  notes text,
  created_at timestamptz not null default now(),
  check (
    (reference_type is null and reference_id is null and sale_id is null and purchase_id is null and transfer_id is null)
    or (reference_type = 'sale' and reference_id = sale_id and sale_id is not null and purchase_id is null and transfer_id is null)
    or (reference_type = 'purchase' and reference_id = purchase_id and purchase_id is not null and sale_id is null and transfer_id is null)
    or (reference_type = 'transfer' and reference_id = transfer_id and transfer_id is not null and sale_id is null and purchase_id is null)
  ),
  foreign key (business_id, branch_id)
    references public.branches(business_id, id) on delete set null (branch_id),
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict
);
create index idx_movements_product on public.inventory_movements(product_id);
create index idx_movements_business on public.inventory_movements(business_id);
create index idx_movements_created on public.inventory_movements(created_at desc);
create index idx_movements_reference on public.inventory_movements(business_id, reference_type, reference_id);

alter table public.inventory_movements enable row level security;
create policy "movements_select_member" on public.inventory_movements for select
  using (
    business_id in (select public.user_business_ids())
    and (branch_id is null or branch_id in (select public.user_branch_ids(business_id)))
  );

-- ----------------------------------------------------------------------------
-- Purchases
-- ----------------------------------------------------------------------------
create table public.purchases (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid,
  supplier_id uuid,
  purchase_reference text not null,
  invoice_reference text,
  status text not null default 'received' check (status in ('ordered','partial','received','cancelled')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','partial','paid')),
  total_amount numeric(14,2) not null default 0 check (total_amount >= 0),
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  received_date date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, branch_id)
    references public.branches(business_id, id) on delete set null (branch_id),
  foreign key (business_id, supplier_id)
    references public.suppliers(business_id, id) on delete set null (supplier_id)
);
create index idx_purchases_business on public.purchases(business_id);
create trigger trg_purchases_updated before update on public.purchases
  for each row execute function public.set_updated_at();

alter table public.purchases enable row level security;
create policy "purchases_select_member" on public.purchases for select
  using (
    business_id in (select public.user_business_ids())
    and (branch_id is null or branch_id in (select public.user_branch_ids(business_id)))
  );

create table public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  purchase_id uuid not null,
  product_id uuid not null,
  quantity numeric(12,3) not null check (quantity > 0),
  cost_price numeric(12,2) not null check (cost_price >= 0),
  line_total numeric(14,2) not null default 0,
  foreign key (business_id, purchase_id)
    references public.purchases(business_id, id) on delete cascade,
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict
);
alter table public.purchase_items enable row level security;
create policy "purchase_items_select_member" on public.purchase_items for select
  using (exists (
    select 1 from public.purchases p
    where p.id = purchase_items.purchase_id
      and p.business_id = purchase_items.business_id
      and (p.branch_id is null or p.branch_id in (select public.user_branch_ids(p.business_id)))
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
  outstanding_balance numeric(14,2) not null default 0,
  total_purchases numeric(14,2) not null default 0 check (total_purchases >= 0),
  last_purchase_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);
create index idx_customers_business on public.customers(business_id);
create trigger trg_customers_updated before update on public.customers
  for each row execute function public.set_updated_at();

alter table public.customers enable row level security;
create policy "customers_select_member" on public.customers for select
  using (business_id in (select public.user_business_ids()));

create table public.customer_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null,
  sale_id uuid,
  amount numeric(14,2) not null check (amount > 0),
  method text not null default 'cash' check (method in ('cash','mpesa','bank','credit_note')),
  reference text,
  received_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (business_id, customer_id)
    references public.customers(business_id, id) on delete cascade
);
create index idx_cust_payments_customer on public.customer_payments(customer_id);
create index idx_cust_payments_business on public.customer_payments(business_id, created_at desc);
alter table public.customer_payments enable row level security;
create policy "cust_payments_select_member" on public.customer_payments for select
  using (business_id in (select public.user_business_ids()));

-- ----------------------------------------------------------------------------
-- Sales
-- ----------------------------------------------------------------------------
create table public.sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid,
  customer_id uuid,
  receipt_number text not null,
  subtotal numeric(14,2) not null default 0,
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),
  tax_amount numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  amount_paid numeric(14,2) not null default 0,
  outstanding_balance numeric(14,2) not null default 0,
  payment_status text not null default 'paid' check (payment_status in ('paid','partial','unpaid','refunded','voided')),
  status text not null default 'completed' check (status in ('completed','voided','returned')),
  idempotency_key text,
  cashier_id uuid references auth.users(id),
  sale_date timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, branch_id)
    references public.branches(business_id, id) on delete set null (branch_id),
  foreign key (business_id, customer_id)
    references public.customers(business_id, id) on delete set null (customer_id),
  unique (business_id, idempotency_key)
);
create index idx_sales_business on public.sales(business_id);
create index idx_sales_date on public.sales(business_id, sale_date desc);
create unique index uq_receipt on public.sales(business_id, receipt_number);

alter table public.customer_payments
  add constraint customer_payments_sale_tenant_fk
  foreign key (business_id, sale_id)
  references public.sales(business_id, id) on delete set null (sale_id);

alter table public.inventory_movements
  add constraint movements_sale_tenant_fk
    foreign key (business_id, sale_id)
    references public.sales(business_id, id) on delete set null (sale_id, reference_id, reference_type),
  add constraint movements_purchase_tenant_fk
    foreign key (business_id, purchase_id)
    references public.purchases(business_id, id) on delete set null (purchase_id, reference_id, reference_type),
  add constraint movements_transfer_tenant_fk
    foreign key (business_id, transfer_id)
    references public.inventory_transfers(business_id, id) on delete set null (transfer_id, reference_id, reference_type);

alter table public.sales enable row level security;
create policy "sales_select_member" on public.sales for select
  using (
    business_id in (select public.user_business_ids())
    and (branch_id is null or branch_id in (select public.user_branch_ids(business_id)))
  );
-- Writes happen only through complete_sale() (security definer).

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  sale_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  quantity numeric(12,3) not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  cost_price numeric(12,2) not null default 0,
  discount_amount numeric(14,2) not null default 0,
  tax_amount numeric(14,2) not null default 0,
  line_total numeric(14,2) not null default 0,
  foreign key (business_id, sale_id)
    references public.sales(business_id, id) on delete cascade,
  foreign key (business_id, product_id)
    references public.products(business_id, id) on delete restrict
);
create index idx_sale_items_sale on public.sale_items(sale_id);
alter table public.sale_items enable row level security;
create policy "sale_items_select_member" on public.sale_items for select
  using (exists (
    select 1 from public.sales s
    where s.id = sale_items.sale_id
      and s.business_id = sale_items.business_id
      and (s.branch_id is null or s.branch_id in (select public.user_branch_ids(s.business_id)))
  ));

create table public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  sale_id uuid not null,
  method text not null check (method in ('cash','mpesa','credit','bank')),
  amount numeric(14,2) not null check (amount > 0),
  reference text,
  created_at timestamptz not null default now(),
  foreign key (business_id, sale_id)
    references public.sales(business_id, id) on delete cascade
);
alter table public.sale_payments enable row level security;
create policy "sale_payments_select_member" on public.sale_payments for select
  using (exists (
    select 1 from public.sales s
    where s.id = sale_payments.sale_id
      and s.business_id = sale_payments.business_id
      and (s.branch_id is null or s.branch_id in (select public.user_branch_ids(s.business_id)))
  ));

-- ----------------------------------------------------------------------------
-- Expenses
-- ----------------------------------------------------------------------------
create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  unique (business_id, name),
  unique (business_id, id)
);
alter table public.expense_categories enable row level security;
create policy "exp_cat_select_member" on public.expense_categories for select
  using (business_id in (select public.user_business_ids()));

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid,
  category_id uuid,
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null default 'cash' check (payment_method in ('cash','mpesa','bank','card')),
  expense_date date not null default current_date,
  receipt_url text,
  recorded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (business_id, branch_id)
    references public.branches(business_id, id) on delete set null (branch_id),
  foreign key (business_id, category_id)
    references public.expense_categories(business_id, id) on delete set null (category_id)
);
create index idx_expenses_business on public.expenses(business_id);
create index idx_expenses_date on public.expenses(business_id, expense_date desc);
alter table public.expenses enable row level security;
create policy "expenses_select_member" on public.expenses for select
  using (
    business_id in (select public.user_business_ids())
    and (branch_id is null or branch_id in (select public.user_branch_ids(business_id)))
  );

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

-- Integer IDs from SQLite are never cast to UUIDs. The cutover loader records
-- an explicit per-table ID mapping and resolves all foreign keys through it.
create table public.legacy_id_map (
  entity_type text not null check (entity_type in (
    'businesses','business_members','branches','plans','subscriptions',
    'payment_transactions','product_categories','suppliers','products',
    'inventory_movements','purchases','purchase_items','customers',
    'customer_payments','sales','sale_items','sale_payments',
    'expense_categories','expenses','notifications','audit_logs','users',
    'branch_stock','inventory_transfers'
  )),
  legacy_id bigint not null,
  new_id uuid not null,
  business_id uuid,
  mapped_at timestamptz not null default now(),
  primary key (entity_type, legacy_id),
  unique (entity_type, new_id)
);
alter table public.legacy_id_map enable row level security;

-- ============================================================================
-- SECURITY DEFINER FUNCTIONS (atomic financial & inventory operations)
-- ============================================================================

-- Complete onboarding atomically. The default call creates the same single
-- Main Branch used by SQLite, and the trial does not require a payment method.
create or replace function public.complete_onboarding(
  p_business_name text,
  p_business_type text,
  p_phone text,
  p_email text,
  p_location text,
  p_currency text,
  p_plan_id uuid,
  p_branch_count integer
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business_id uuid;
  v_member_id uuid;
  v_branch_id uuid;
  v_trial_ends timestamptz;
  v_branch_index integer;
  v_max_branches integer;
  v_plan_active boolean;
  v_email text;
  v_full_name text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if nullif(trim(p_business_name), '') is null then
    raise exception 'Business name is required';
  end if;
  if p_branch_count is null or p_branch_count < 1 then
    raise exception 'At least one branch is required';
  end if;
  select max_branches, is_active into v_max_branches, v_plan_active
  from public.plans where id = p_plan_id;
  if not found or not v_plan_active then
    raise exception 'Active subscription plan not found';
  end if;
  if p_branch_count > v_max_branches then
    raise exception 'Requested branch count exceeds plan limit';
  end if;

  perform pg_advisory_xact_lock(hashtext(auth.uid()::text)::bigint);
  if exists (select 1 from public.subscription_trials where user_id = auth.uid()) then
    raise exception 'A trial has already been used for this account';
  end if;

  select email, full_name into v_email, v_full_name
  from public.profiles where id = auth.uid();
  if v_email is null then
    raise exception 'User profile not found';
  end if;

  insert into public.businesses (name, business_type, phone, email, location, currency, created_by)
  values (p_business_name, p_business_type, p_phone, p_email, p_location, coalesce(p_currency,'KES'), auth.uid())
  returning id into v_business_id;

  insert into public.business_members (business_id, user_id, email, full_name, role, status, accepted_at)
  values (v_business_id, auth.uid(), lower(v_email), v_full_name, 'owner', 'active', now())
  returning id into v_member_id;

  for v_branch_index in 1..p_branch_count loop
    insert into public.branches (business_id, name, location, phone, is_default)
    values (
      v_business_id,
      case when v_branch_index = 1 then 'Main Branch' else 'Branch ' || v_branch_index end,
      p_location,
      p_phone,
      v_branch_index = 1
    )
    returning id into v_branch_id;

    insert into public.branch_members (business_id, branch_id, member_id)
    values (v_business_id, v_branch_id, v_member_id);
  end loop;

  v_trial_ends := now() + interval '30 days';

  insert into public.subscriptions (business_id, plan_id, status, trial_ends_at)
  values (v_business_id, p_plan_id, 'trial', v_trial_ends);

  insert into public.subscription_trials (business_id, user_id, ends_at)
  values (v_business_id, auth.uid(), v_trial_ends);

  insert into public.notifications (business_id, user_id, type, title, message)
  values (
    v_business_id, auth.uid(), 'welcome', 'Welcome to HESABU HELA',
    'Your 30-day free trial has started. Add your products to begin selling.'
  );

  return v_business_id;
end;
$$;

create or replace function public.create_business_branch(
  p_business_id uuid,
  p_name text,
  p_location text default null,
  p_phone text default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_branch_id uuid;
  v_branch_limit integer;
begin
  perform public.assert_business_write_access(p_business_id, array['owner','admin']::text[]);
  if nullif(trim(p_name), '') is null then raise exception 'Branch name is required'; end if;
  perform pg_advisory_xact_lock(hashtext(p_business_id::text || ':branches')::bigint);

  select pl.max_branches into v_branch_limit
  from public.subscriptions s join public.plans pl on pl.id = s.plan_id
  where s.business_id = p_business_id;
  if not found then raise exception 'Subscription not found'; end if;
  if (select count(*) from public.branches where business_id = p_business_id) >= v_branch_limit then
    raise exception 'Branch limit reached for this plan';
  end if;

  insert into public.branches (business_id, name, location, phone, is_default)
  values (
    p_business_id,
    trim(p_name),
    p_location,
    p_phone,
    not exists (select 1 from public.branches where business_id = p_business_id)
  )
  returning id into v_branch_id;
  return v_branch_id;
end;
$$;

create or replace function public.invite_business_member(
  p_business_id uuid,
  p_email text,
  p_full_name text,
  p_role text,
  p_branch_ids uuid[] default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_member_id uuid;
  v_user_limit integer;
  v_branch_id uuid;
  v_branch_ids uuid[];
begin
  perform public.assert_business_write_access(p_business_id, array['owner','admin']::text[]);
  if nullif(trim(p_email), '') is null then raise exception 'Email is required'; end if;
  if p_role is null or p_role not in ('admin','manager','cashier','inventory_manager','accountant') then
    raise exception 'Invalid employee role';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_business_id::text || ':members')::bigint);

  select pl.max_users into v_user_limit
  from public.subscriptions s join public.plans pl on pl.id = s.plan_id
  where s.business_id = p_business_id;
  if not found then raise exception 'Subscription not found'; end if;
  if (select count(*) from public.business_members where business_id = p_business_id) >= v_user_limit then
    raise exception 'User limit reached for this plan';
  end if;

  v_branch_ids := coalesce(p_branch_ids, array[]::uuid[]);
  if cardinality(v_branch_ids) = 0 then
    select array[br.id] into v_branch_ids
    from public.branches br
    where br.business_id = p_business_id and br.is_default and br.is_active;
  end if;
  if cardinality(v_branch_ids) = 0 then raise exception 'An active branch assignment is required'; end if;
  if exists (
    select 1 from unnest(v_branch_ids) assigned(id)
    where not exists (
      select 1 from public.branches br
      where br.id = assigned.id and br.business_id = p_business_id and br.is_active
    )
  ) then
    raise exception 'Branch assignment is outside this business';
  end if;

  insert into public.business_members (business_id, email, full_name, role, status, invited_by)
  values (p_business_id, lower(trim(p_email)), nullif(trim(p_full_name), ''), p_role, 'invited', auth.uid())
  returning id into v_member_id;

  foreach v_branch_id in array v_branch_ids loop
    insert into public.branch_members (business_id, branch_id, member_id)
    values (p_business_id, v_branch_id, v_member_id);
  end loop;
  return v_member_id;
end;
$$;

-- Update one branch balance; branch_stock is authoritative and its trigger
-- refreshes the product-wide total used by current reports and POS screens.
create or replace function public.apply_stock_movement(
  p_business_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_movement_type text,
  p_quantity numeric,
  p_reference_type text,
  p_reference_id uuid,
  p_notes text
) returns numeric language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_branch_id uuid;
  v_prev numeric;
  v_new numeric;
  v_allow_negative boolean;
  v_delta numeric;
  v_sale_id uuid;
  v_purchase_id uuid;
  v_transfer_id uuid;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Quantity must be positive';
  end if;
  v_branch_id := p_branch_id;
  if v_branch_id is null then
    select id into v_branch_id from public.branches
    where business_id = p_business_id and is_default and is_active;
    if v_branch_id is null then raise exception 'Default branch not found'; end if;
  end if;

  if not exists (
    select 1 from public.products where id = p_product_id and business_id = p_business_id
  ) then
    raise exception 'Product not found';
  end if;
  if not exists (
    select 1 from public.branches where id = v_branch_id and business_id = p_business_id and is_active
  ) then
    raise exception 'Active branch not found';
  end if;

  insert into public.branch_stock (business_id, branch_id, product_id, quantity)
  values (p_business_id, v_branch_id, p_product_id, 0)
  on conflict (branch_id, product_id) do nothing;
  select quantity into v_prev
  from public.branch_stock
  where business_id = p_business_id and branch_id = v_branch_id and product_id = p_product_id
  for update;

  select allow_negative_stock into v_allow_negative from public.businesses where id = p_business_id;
  v_delta := abs(p_quantity);
  if p_movement_type in ('sold','damaged','transfer_out','purchase_reversal') then
    v_delta := -v_delta;
  end if;
  v_new := v_prev + v_delta;
  if v_new < 0 and not coalesce(v_allow_negative, false) then
    raise exception 'Insufficient stock at branch: would go negative';
  end if;

  update public.branch_stock
  set quantity = v_new, updated_at = now()
  where business_id = p_business_id and branch_id = v_branch_id and product_id = p_product_id;

  if p_reference_type = 'sale' then
    v_sale_id := p_reference_id;
  elsif p_reference_type = 'purchase' then
    v_purchase_id := p_reference_id;
  elsif p_reference_type = 'transfer' then
    v_transfer_id := p_reference_id;
  elsif p_reference_type is not null or p_reference_id is not null then
    raise exception 'Invalid inventory reference';
  end if;

  insert into public.inventory_movements
    (business_id, branch_id, product_id, movement_type, quantity, previous_quantity, new_quantity,
     reference_type, reference_id, sale_id, purchase_id, transfer_id, user_id, notes)
  values
    (p_business_id, v_branch_id, p_product_id, p_movement_type, abs(p_quantity), v_prev, v_new,
     p_reference_type, p_reference_id, v_sale_id, v_purchase_id, v_transfer_id, auth.uid(), p_notes);

  return v_new;
end;
$$;

create or replace function public.record_stock_movement(
  p_business_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_movement_type text,
  p_quantity numeric,
  p_reference_type text default null,
  p_reference_id uuid default null,
  p_notes text default null
) returns numeric language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_branch_id uuid := p_branch_id;
begin
  if p_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;
  if v_branch_id is null then
    select id into v_branch_id from public.branches
    where business_id = p_business_id and is_default and is_active;
  end if;

  perform public.assert_branch_write_access(
    p_business_id, v_branch_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  return public.apply_stock_movement(
    p_business_id, v_branch_id, p_product_id, p_movement_type,
    p_quantity, p_reference_type, p_reference_id, p_notes
  );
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
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sale_id uuid;
  v_branch_id uuid := p_branch_id;
  v_receipt text;
  v_subtotal numeric := 0;
  v_tax numeric := 0;
  v_total numeric := 0;
  v_paid numeric := 0;
  v_discount numeric := 0;
  v_qty numeric;
  v_line numeric;
  v_item_discount numeric;
  v_item jsonb;
  v_pay jsonb;
  v_product record;
  v_status text;
  v_seq bigint;
begin
  if p_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one sale item';
  end if;
  if jsonb_typeof(coalesce(p_payments, '[]'::jsonb)) <> 'array' then
    raise exception 'Payments must be an array';
  end if;
  if v_branch_id is null then
    select id into v_branch_id from public.branches
    where business_id = p_business_id and is_default and is_active;
  end if;
  perform public.assert_branch_write_access(
    p_business_id, v_branch_id, array['owner','admin','manager','cashier']::text[]
  );
  if p_customer_id is not null and not exists (
    select 1 from public.customers where id = p_customer_id and business_id = p_business_id
  ) then
    raise exception 'Customer not found';
  end if;

  -- Idempotency: return existing sale if this key was already processed.
  if p_idempotency_key is not null then
    perform pg_advisory_xact_lock(hashtext(p_business_id::text || ':' || p_idempotency_key)::bigint);
    select id into v_sale_id from public.sales
    where business_id = p_business_id and idempotency_key = p_idempotency_key;
    if v_sale_id is not null then return v_sale_id; end if;
  end if;

  -- Compute totals server-side from authoritative product prices.
  for v_item in
    select item from jsonb_array_elements(p_items) as sale_items(item)
    order by (item->>'product_id')::uuid
  loop
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Invalid quantity'; end if;
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and business_id = p_business_id
    for update;
    if not found then raise exception 'Product not found'; end if;
    v_line := v_qty * v_product.selling_price;
    v_subtotal := v_subtotal + v_line;
    v_tax := v_tax + (v_line * (v_product.tax_rate / 100.0));
  end loop;

  v_discount := least(greatest(coalesce(p_discount_total, 0), 0), v_subtotal);
  v_total := greatest(0, v_subtotal - v_discount + v_tax);

  for v_pay in select * from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    if v_pay->>'method' is null or v_pay->>'method' not in ('cash','mpesa','credit','bank') then
      raise exception 'Invalid payment method';
    end if;
    if (v_pay->>'amount')::numeric is null or (v_pay->>'amount')::numeric <= 0 then
      raise exception 'Payment amount must be positive';
    end if;
    v_paid := v_paid + (v_pay->>'amount')::numeric;
  end loop;

  if jsonb_array_length(coalesce(p_payments, '[]'::jsonb)) > 0 and v_paid < v_total then
    raise exception 'Payment does not cover total';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_business_id::text)::bigint);
  select count(*) + 1 into v_seq from public.sales where business_id = p_business_id;
  v_receipt := 'RCP-' || to_char(now(), 'YYYYMMDD') || '-' || lpad(v_seq::text, 5, '0');

  if v_paid >= v_total then v_status := 'paid';
  elsif v_paid > 0 then v_status := 'partial';
  else v_status := 'unpaid'; end if;

  insert into public.sales
    (business_id, branch_id, customer_id, receipt_number, subtotal, discount_amount, tax_amount, total, amount_paid, outstanding_balance, payment_status, idempotency_key, cashier_id)
  values
    (p_business_id, v_branch_id, p_customer_id, v_receipt, v_subtotal, v_discount, v_tax, v_total, v_paid, v_total - v_paid, v_status, p_idempotency_key, auth.uid())
  returning id into v_sale_id;

  for v_item in select item from jsonb_array_elements(p_items) as sale_items(item) loop
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and business_id = p_business_id;
    v_qty := (v_item->>'quantity')::numeric;
    v_line := v_qty * v_product.selling_price;
    v_item_discount := coalesce((v_item->>'discount_amount')::numeric, 0);
    insert into public.sale_items
      (business_id, sale_id, product_id, product_name, quantity, unit_price, cost_price, discount_amount, tax_amount, line_total)
    values
      (p_business_id, v_sale_id, v_product.id, v_product.name, v_qty,
       v_product.selling_price, v_product.cost_price,
       v_item_discount,
       v_line * (v_product.tax_rate / 100.0),
       v_line - v_item_discount);

    perform public.apply_stock_movement(
      p_business_id, v_branch_id, v_product.id, 'sold',
      v_qty, 'sale', v_sale_id, null
    );
  end loop;

  for v_pay in select * from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    insert into public.sale_payments (business_id, sale_id, method, amount, reference)
    values (p_business_id, v_sale_id, v_pay->>'method', (v_pay->>'amount')::numeric, v_pay->>'reference');
  end loop;

  if p_customer_id is not null then
    update public.customers
    set outstanding_balance = outstanding_balance + (v_total - v_paid),
        total_purchases = total_purchases + v_total,
        last_purchase_at = now()
    where id = p_customer_id and business_id = p_business_id;
    if not found then raise exception 'Customer not found'; end if;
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
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_business_id uuid;
  v_balance numeric;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be positive'; end if;

  select c.business_id, c.outstanding_balance into v_business_id, v_balance
  from public.customers c
  where c.id = p_customer_id
    and exists (
      select 1 from public.business_members bm
      where bm.business_id = c.business_id
        and bm.user_id = auth.uid()
        and bm.status = 'active'
    )
  for update of c;
  if v_business_id is null then raise exception 'Customer not found'; end if;
  perform public.assert_business_write_access(
    v_business_id, array['owner','admin','manager','cashier']::text[]
  );
  if p_amount > v_balance then raise exception 'Payment exceeds outstanding balance'; end if;

  insert into public.customer_payments (business_id, customer_id, amount, method, reference, received_by)
  values (v_business_id, p_customer_id, p_amount, p_method, p_reference, auth.uid());

  update public.customers set outstanding_balance = outstanding_balance - p_amount
  where id = p_customer_id and business_id = v_business_id;
end;
$$;

-- Generate a unique SKU for a business.
create or replace function public.generate_sku(p_business_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sku text;
begin
  perform public.assert_business_write_access(
    p_business_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  loop
    v_sku := 'SKU-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    exit when not exists (select 1 from public.products where business_id = p_business_id and sku = v_sku);
  end loop;
  return v_sku;
end;
$$;

create or replace function public.complete_purchase(
  p_business_id uuid,
  p_branch_id uuid,
  p_supplier_id uuid,
  p_purchase_reference text,
  p_invoice_reference text,
  p_payment_status text,
  p_received_date date,
  p_items jsonb
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_purchase_id uuid;
  v_branch_id uuid := p_branch_id;
  v_item jsonb;
  v_product public.products%rowtype;
  v_quantity numeric;
  v_cost numeric;
  v_line_total numeric;
  v_total numeric := 0;
begin
  if p_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;
  if v_branch_id is null then
    select id into v_branch_id from public.branches
    where business_id = p_business_id and is_default and is_active;
  end if;
  perform public.assert_branch_write_access(
    p_business_id, v_branch_id, array['owner','admin','manager','accountant','inventory_manager']::text[]
  );
  if nullif(trim(p_purchase_reference), '') is null then
    raise exception 'Purchase reference is required';
  end if;
  if p_payment_status is null or p_payment_status not in ('unpaid','partial','paid') then
    raise exception 'Invalid purchase payment status';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one purchase item';
  end if;
  if p_supplier_id is not null and not exists (
    select 1 from public.suppliers where id = p_supplier_id and business_id = p_business_id
  ) then
    raise exception 'Supplier not found';
  end if;

  for v_item in
    select item from jsonb_array_elements(p_items) as purchase_items(item)
    order by (item->>'product_id')::uuid
  loop
    v_quantity := (v_item->>'quantity')::numeric;
    v_cost := (v_item->>'cost_price')::numeric;
    if v_quantity is null or v_quantity <= 0 or v_cost is null or v_cost < 0 then
      raise exception 'Invalid purchase quantity or cost';
    end if;
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and business_id = p_business_id
    for update;
    if not found then raise exception 'Product not found'; end if;
    v_total := v_total + v_quantity * v_cost;
  end loop;

  insert into public.purchases (
    business_id, branch_id, supplier_id, purchase_reference, invoice_reference,
    status, payment_status, total_amount, received_date, created_by
  ) values (
    p_business_id, v_branch_id, p_supplier_id, trim(p_purchase_reference),
    nullif(trim(p_invoice_reference), ''), 'received', p_payment_status,
    v_total, p_received_date, auth.uid()
  ) returning id into v_purchase_id;

  for v_item in
    select item from jsonb_array_elements(p_items) as purchase_items(item)
    order by (item->>'product_id')::uuid
  loop
    v_quantity := (v_item->>'quantity')::numeric;
    v_cost := (v_item->>'cost_price')::numeric;
    select * into v_product from public.products
    where id = (v_item->>'product_id')::uuid and business_id = p_business_id
    for update;
    v_line_total := v_quantity * v_cost;

    insert into public.purchase_items (
      business_id, purchase_id, product_id, quantity, cost_price, line_total
    ) values (
      p_business_id, v_purchase_id, v_product.id, v_quantity, v_cost, v_line_total
    );
    perform public.apply_stock_movement(
      p_business_id, v_branch_id, v_product.id, 'received',
      v_quantity, 'purchase', v_purchase_id, 'Purchase ' || trim(p_purchase_reference)
    );
    update public.products set cost_price = v_cost
    where id = v_product.id and business_id = p_business_id;
  end loop;
  return v_purchase_id;
end;
$$;

create or replace function public.cancel_purchase(
  p_business_id uuid,
  p_purchase_id uuid
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_purchase public.purchases%rowtype;
  v_item record;
begin
  perform public.assert_business_write_access(
    p_business_id, array['owner','admin','manager','accountant','inventory_manager']::text[]
  );
  select * into v_purchase from public.purchases
  where id = p_purchase_id and business_id = p_business_id
  for update;
  if not found then raise exception 'Purchase not found'; end if;
  if v_purchase.status = 'cancelled' then return true; end if;
  if v_purchase.branch_id is null then raise exception 'Purchase has no branch to reverse'; end if;

  perform public.assert_branch_write_access(
    p_business_id, v_purchase.branch_id, array['owner','admin','manager','accountant','inventory_manager']::text[]
  );
  if v_purchase.status = 'received' then
    for v_item in
      select product_id, quantity from public.purchase_items
      where business_id = p_business_id and purchase_id = p_purchase_id
      order by product_id
    loop
      perform public.apply_stock_movement(
        p_business_id, v_purchase.branch_id, v_item.product_id, 'purchase_reversal',
        v_item.quantity, 'purchase', p_purchase_id, 'Purchase cancelled'
      );
    end loop;
  end if;
  update public.purchases set status = 'cancelled'
  where id = p_purchase_id and business_id = p_business_id;
  return true;
end;
$$;

create or replace function public.create_inventory_transfer(
  p_business_id uuid,
  p_from_branch_id uuid,
  p_to_branch_id uuid,
  p_items jsonb,
  p_notes text default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_transfer_id uuid;
  v_item jsonb;
  v_product_id uuid;
  v_quantity numeric;
begin
  if p_business_id not in (select public.user_business_ids()) then
    raise exception 'Not a member of this business';
  end if;
  if p_from_branch_id = p_to_branch_id then raise exception 'Source and destination branches must differ'; end if;
  perform public.assert_branch_write_access(
    p_business_id, p_from_branch_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  perform public.assert_branch_write_access(
    p_business_id, p_to_branch_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one transfer item';
  end if;

  insert into public.inventory_transfers (
    business_id, from_branch_id, to_branch_id, notes, created_by
  ) values (
    p_business_id, p_from_branch_id, p_to_branch_id, nullif(trim(p_notes), ''), auth.uid()
  ) returning id into v_transfer_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::numeric;
    if v_quantity is null or v_quantity <= 0 or v_quantity <> trunc(v_quantity) then
      raise exception 'Transfer quantity must be a positive whole number';
    end if;
    if not exists (
      select 1 from public.products where id = v_product_id and business_id = p_business_id
    ) then
      raise exception 'Product not found';
    end if;
    insert into public.inventory_transfer_items (business_id, transfer_id, product_id, quantity)
    values (p_business_id, v_transfer_id, v_product_id, v_quantity);
  end loop;
  return v_transfer_id;
end;
$$;

create or replace function public.dispatch_inventory_transfer(
  p_business_id uuid,
  p_transfer_id uuid
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_transfer public.inventory_transfers%rowtype;
  v_item record;
  v_available numeric;
begin
  perform public.assert_business_write_access(
    p_business_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  select * into v_transfer from public.inventory_transfers
  where id = p_transfer_id and business_id = p_business_id
  for update;
  if not found then raise exception 'Transfer not found'; end if;
  perform public.assert_branch_write_access(
    p_business_id, v_transfer.from_branch_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  if v_transfer.status in ('in_transit','received') then return true; end if;
  if v_transfer.status <> 'draft' then raise exception 'Transfer is not dispatchable'; end if;
  if not exists (
    select 1 from public.branches
    where id = v_transfer.to_branch_id and business_id = p_business_id and is_active
  ) then raise exception 'Active destination branch not found'; end if;

  for v_item in
    select product_id, quantity from public.inventory_transfer_items
    where business_id = p_business_id and transfer_id = p_transfer_id
    order by product_id
  loop
    insert into public.branch_stock (business_id, branch_id, product_id, quantity)
    values (p_business_id, v_transfer.from_branch_id, v_item.product_id, 0)
    on conflict (branch_id, product_id) do nothing;
    select quantity into v_available from public.branch_stock
    where business_id = p_business_id
      and branch_id = v_transfer.from_branch_id
      and product_id = v_item.product_id
    for update;
    if v_available < v_item.quantity then
      raise exception 'Insufficient stock at source branch';
    end if;
  end loop;

  for v_item in
    select product_id, quantity from public.inventory_transfer_items
    where business_id = p_business_id and transfer_id = p_transfer_id
    order by product_id
  loop
    perform public.apply_stock_movement(
      p_business_id, v_transfer.from_branch_id, v_item.product_id, 'transfer_out',
      v_item.quantity, 'transfer', p_transfer_id, v_transfer.notes
    );
  end loop;
  update public.inventory_transfers
  set status = 'in_transit', dispatched_by = auth.uid(), dispatched_at = now()
  where id = p_transfer_id and business_id = p_business_id;
  return true;
end;
$$;

create or replace function public.receive_inventory_transfer(
  p_business_id uuid,
  p_transfer_id uuid
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_transfer public.inventory_transfers%rowtype;
  v_item record;
begin
  perform public.assert_business_write_access(
    p_business_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  select * into v_transfer from public.inventory_transfers
  where id = p_transfer_id and business_id = p_business_id
  for update;
  if not found then raise exception 'Transfer not found'; end if;
  perform public.assert_branch_write_access(
    p_business_id, v_transfer.to_branch_id, array['owner','admin','manager','inventory_manager']::text[]
  );
  if v_transfer.status = 'received' then return true; end if;
  if v_transfer.status <> 'in_transit' then raise exception 'Transfer is not awaiting receipt'; end if;

  if not exists (
    select 1 from public.branches
    where id = v_transfer.from_branch_id and business_id = p_business_id and is_active
  ) then raise exception 'Active source branch not found'; end if;

  for v_item in
    select product_id, quantity from public.inventory_transfer_items
    where business_id = p_business_id and transfer_id = p_transfer_id
    order by product_id
  loop
    perform public.apply_stock_movement(
      p_business_id, v_transfer.to_branch_id, v_item.product_id, 'transfer_in',
      v_item.quantity, 'transfer', p_transfer_id, v_transfer.notes
    );
  end loop;
  update public.inventory_transfers
  set status = 'received', received_by = auth.uid(), received_at = now()
  where id = p_transfer_id and business_id = p_business_id;
  return true;
end;
$$;

-- Existing HESABU HELA transfers complete immediately. This RPC retains that
-- behavior while the separate lifecycle RPCs support dispatch/receipt.
create or replace function public.transfer_inventory_now(
  p_business_id uuid,
  p_from_branch_id uuid,
  p_to_branch_id uuid,
  p_items jsonb,
  p_notes text default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_transfer_id uuid;
begin
  v_transfer_id := public.create_inventory_transfer(
    p_business_id, p_from_branch_id, p_to_branch_id, p_items, p_notes
  );
  perform public.dispatch_inventory_transfer(p_business_id, v_transfer_id);
  perform public.receive_inventory_transfer(p_business_id, v_transfer_id);
  return v_transfer_id;
end;
$$;

-- Complete a provider-verified M-Pesa payment exactly once. Only the
-- server-side service role may call this function.
create or replace function public.complete_mpesa_payment(
  p_checkout_request_id text,
  p_amount_kes integer,
  p_receipt text,
  p_raw_callback jsonb
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_payment public.payment_transactions%rowtype;
  v_period_start timestamptz := now();
  v_period_end timestamptz;
  v_plan_name text;
  v_owner record;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if nullif(trim(p_checkout_request_id), '') is null
    or p_amount_kes is null
    or p_amount_kes <= 0
    or nullif(trim(p_receipt), '') is null then
    raise exception 'Invalid payment confirmation fields';
  end if;

  select * into v_payment
  from public.payment_transactions
  where mpesa_checkout_request_id = p_checkout_request_id
  for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_payment.status = 'completed' then return true; end if;
  if v_payment.status in ('failed','cancelled') then return false; end if;
  if v_payment.status not in ('pending','processing') then
    raise exception 'Payment is not awaiting confirmation';
  end if;

  if v_payment.amount_kes <> p_amount_kes then
    update public.payment_transactions
    set status = 'failed', raw_callback = p_raw_callback
    where id = v_payment.id and status in ('pending','processing');
    return false;
  end if;
  if v_payment.subscription_id is null or v_payment.plan_id is null then
    raise exception 'Payment is missing its subscription or plan';
  end if;

  select name into v_plan_name from public.plans where id = v_payment.plan_id;
  if v_plan_name is null then raise exception 'Payment plan not found'; end if;

  v_period_end := v_period_start + interval '1 month';
  update public.subscriptions
  set plan_id = v_payment.plan_id,
      status = 'active',
      current_period_start = v_period_start,
      current_period_end = v_period_end
  where id = v_payment.subscription_id and business_id = v_payment.business_id;
  if not found then raise exception 'Payment subscription not found'; end if;

  update public.payment_transactions
  set status = 'completed',
      mpesa_receipt_number = trim(p_receipt),
      raw_callback = p_raw_callback
  where id = v_payment.id and status in ('pending','processing');
  if not found then raise exception 'Payment state changed before completion'; end if;

  for v_owner in
    select user_id from public.business_members
    where business_id = v_payment.business_id
      and role = 'owner' and status = 'active' and user_id is not null
  loop
    insert into public.notifications (business_id, user_id, type, title, message)
    values (
      v_payment.business_id,
      v_owner.user_id,
      'payment_confirmation',
      'Subscription payment confirmed',
      'M-Pesa receipt ' || trim(p_receipt) || ' — your ' || v_plan_name ||
        ' subscription is active until ' ||
        to_char(v_period_end at time zone 'Africa/Nairobi', 'DD Mon YYYY') || '.'
    );
  end loop;

  return true;
end;
$$;

-- Auto-create profile on signup.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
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

-- PostgreSQL grants EXECUTE to PUBLIC by default. Remove that default from
-- every privileged helper and grant only the callers that need it.
-- Table mutations are reserved for the Express server (service role) and the
-- narrow authenticated RPCs below; browser clients receive read-only access.
revoke insert, update, delete on table
  public.profiles,
  public.plans,
  public.plan_features,
  public.businesses,
  public.business_members,
  public.branches,
  public.branch_members,
  public.subscriptions,
  public.subscription_trials,
  public.payment_transactions,
  public.product_categories,
  public.suppliers,
  public.products,
  public.inventory_movements,
  public.branch_stock,
  public.inventory_transfers,
  public.inventory_transfer_items,
  public.purchases,
  public.purchase_items,
  public.customers,
  public.customer_payments,
  public.sales,
  public.sale_items,
  public.sale_payments,
  public.expense_categories,
  public.expenses,
  public.notifications,
  public.audit_logs,
  public.legacy_id_map
from public, anon, authenticated;

revoke all on function public.user_business_ids() from public, anon, authenticated, service_role;
revoke all on function public.user_admin_business_ids() from public, anon, authenticated, service_role;
revoke all on function public.user_branch_ids(uuid) from public, anon, authenticated, service_role;
revoke all on function public.assert_business_write_access(uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.assert_branch_write_access(uuid, uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.refresh_product_stock_total() from public, anon, authenticated, service_role;
revoke all on function public.apply_stock_movement(uuid, uuid, uuid, text, numeric, text, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.complete_onboarding(text, text, text, text, text, text, uuid, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.record_stock_movement(uuid, uuid, uuid, text, numeric, text, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.complete_sale(uuid, uuid, uuid, jsonb, jsonb, numeric, text)
  from public, anon, authenticated, service_role;
revoke all on function public.record_customer_payment(uuid, numeric, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.generate_sku(uuid) from public, anon, authenticated, service_role;
revoke all on function public.create_business_branch(uuid, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.invite_business_member(uuid, text, text, text, uuid[])
  from public, anon, authenticated, service_role;
revoke all on function public.complete_purchase(uuid, uuid, uuid, text, text, text, date, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.cancel_purchase(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.create_inventory_transfer(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function public.dispatch_inventory_transfer(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.receive_inventory_transfer(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.transfer_inventory_now(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function public.complete_mpesa_payment(text, integer, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.handle_new_user() from public, anon, authenticated, service_role;
revoke all on function public.set_updated_at() from public, anon, authenticated, service_role;

grant execute on function public.user_business_ids() to authenticated;
grant execute on function public.user_admin_business_ids() to authenticated;
grant execute on function public.user_branch_ids(uuid) to authenticated;
grant execute on function public.complete_onboarding(text, text, text, text, text, text, uuid, integer) to authenticated;
grant execute on function public.record_stock_movement(uuid, uuid, uuid, text, numeric, text, uuid, text) to authenticated;
grant execute on function public.complete_sale(uuid, uuid, uuid, jsonb, jsonb, numeric, text) to authenticated;
grant execute on function public.record_customer_payment(uuid, numeric, text, text) to authenticated;
grant execute on function public.generate_sku(uuid) to authenticated;
grant execute on function public.create_business_branch(uuid, text, text, text) to authenticated;
grant execute on function public.invite_business_member(uuid, text, text, text, uuid[]) to authenticated;
grant execute on function public.complete_purchase(uuid, uuid, uuid, text, text, text, date, jsonb) to authenticated;
grant execute on function public.cancel_purchase(uuid, uuid) to authenticated;
grant execute on function public.create_inventory_transfer(uuid, uuid, uuid, jsonb, text) to authenticated;
grant execute on function public.dispatch_inventory_transfer(uuid, uuid) to authenticated;
grant execute on function public.receive_inventory_transfer(uuid, uuid) to authenticated;
grant execute on function public.transfer_inventory_now(uuid, uuid, uuid, jsonb, text) to authenticated;
grant execute on function public.complete_mpesa_payment(text, integer, text, jsonb) to service_role;
