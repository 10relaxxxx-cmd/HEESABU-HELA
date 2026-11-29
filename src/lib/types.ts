export type Role = 'owner' | 'admin' | 'manager' | 'cashier' | 'inventory_manager' | 'accountant'
export type EntityId = number | string

export interface Profile {
  id: EntityId
  full_name: string
  email: string
  phone: string | null
  avatar_url: string | null
}

export interface Business {
  id: EntityId
  name: string
  business_type: string
  phone: string | null
  email: string | null
  location: string | null
  currency: string
  timezone: string
  logo_url: string | null
  tax_pin: string | null
  receipt_footer: string | null
  allow_negative_stock: boolean
}

export interface BusinessMember {
  id: EntityId
  business_id: EntityId
  user_id: EntityId | null
  email: string
  full_name: string | null
  role: Role
  status: 'invited' | 'active' | 'suspended'
}

export interface Branch {
  id: EntityId
  business_id: EntityId
  name: string
  location: string | null
  phone: string | null
  is_default: boolean
  is_active: boolean
}

export interface Plan {
  id: EntityId
  name: string
  description: string | null
  monthly_price_kes: number
  max_users: number
  max_branches: number
  storage_mb: number
  support_level: string
  is_active: boolean
  features?: string | null
}

export interface Subscription {
  id: EntityId
  business_id: EntityId
  plan_id: EntityId
  status: 'trial' | 'active' | 'past_due' | 'expired' | 'cancelled'
  trial_ends_at: string | null
  current_period_start: string | null
  current_period_end: string | null
  created_at?: string
}

export interface ProductCategory {
  id: number
  business_id: number
  name: string
  description: string | null
}

export interface Product {
  id: number
  business_id: number
  category_id: number | null
  supplier_id: number | null
  name: string
  sku: string
  barcode: string | null
  description: string | null
  cost_price: number
  selling_price: number
  stock_quantity: number
  min_stock_level: number
  unit: string
  tax_rate: number
  image_url: string | null
  is_active: boolean
  created_at: string
}

export interface InventoryMovement {
  id: number
  business_id: number
  branch_id: EntityId | null
  product_id: number
  movement_type: string
  quantity: number
  previous_quantity: number
  new_quantity: number
  reference_type: string | null
  reference_id: number | null
  notes: string | null
  created_at: string
}

export interface Customer {
  id: number
  business_id: number
  name: string
  phone: string | null
  email: string | null
  location: string | null
  notes: string | null
  credit_limit: number
  outstanding_balance: number
  total_purchases: number
  last_purchase_at: string | null
}

export interface Sale {
  id: number
  business_id: number
  branch_id: EntityId | null
  customer_id: number | null
  receipt_number: string
  subtotal: number
  discount_amount: number
  tax_amount: number
  total: number
  amount_paid: number
  outstanding_balance: number
  payment_status: string
  status: string
  sale_date: string
}

export interface Supplier {
  id: number
  business_id: number
  business_name: string
  contact_person: string | null
  phone: string | null
  email: string | null
  location: string | null
  payment_terms: string | null
  notes: string | null
}

export interface Purchase {
  id: number
  business_id: number
  branch_id: EntityId | null
  supplier_id: number | null
  purchase_reference: string
  invoice_reference: string | null
  status: string
  payment_status: string
  total_amount: number
  amount_paid: number
  received_date: string | null
  created_at: string
}

export interface Expense {
  id: number
  business_id: number
  branch_id: EntityId | null
  category_id: number | null
  description: string
  amount: number
  payment_method: string
  expense_date: string
  receipt_url: string | null
  created_at: string
}

export interface AppNotification {
  id: number
  business_id: number
  user_id: number | null
  type: string
  title: string
  message: string | null
  is_read: boolean
  created_at: string
}
