// Membership-scoped authorization: roles decide what each member may do.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

test('cashier is blocked from catalogue/admin writes but can check out', async () => {
  const owner = await register(base, { businessName: 'Role Test Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const bizId = boot.business.id
  const branchId = boot.branches[0].id

  // Owner invites a cashier
  const cashierEmail = `cashier${Date.now()}@test.co.ke`
  const invited = await api(base, 'POST', '/api/employees', {
    token: owner.token,
    body: { email: cashierEmail, full_name: 'Cashier One', role: 'cashier' },
  })
  assert.equal(invited.status, 201)
  assert.equal(invited.data.status, 'invited')

  // Owner activates the invitation (invited → active)
  const toggled = await api(base, 'POST', `/api/employees/${invited.data.id}/toggle-status`, { token: owner.token })
  assert.equal(toggled.data.status, 'active')

  // The cashier gets their own account (password) but opens OUR business
  await register(base, { email: cashierEmail, businessName: 'Cashier Personal Biz' })
  const login = await api(base, 'POST', '/api/auth/login', {
    body: { email: cashierEmail, password: 'secret123', businessId: bizId },
  })
  assert.equal(login.status, 200, 'cashier can log into the inviting business')
  const cashierToken = login.data.token
  assert.equal(login.data.business.name, 'Role Test Mart')

  // Cashier CANNOT create products, manage employees, or change settings
  const denied = await api(base, 'POST', '/api/products', {
    token: cashierToken,
    body: { name: 'Nope', sku: 'NOPE-1', cost_price: 1, selling_price: 2 },
  })
  assert.equal(denied.status, 403)
  assert.equal((await api(base, 'POST', '/api/employees', { token: cashierToken, body: { email: 'x@y.z', role: 'admin' } })).status, 403)
  assert.equal((await api(base, 'PUT', '/api/settings/business', { token: cashierToken, body: { name: 'Hijack' } })).status, 403)

  // Cashier CAN create customers and check out
  const prod = await createProduct(base, owner.token, { name: 'Sellable', sku: 'SELL-1' })
  await setStock(base, owner.token, prod.id, 5)
  const cust = await api(base, 'POST', '/api/customers', { token: cashierToken, body: { name: 'Walk-in' } })
  assert.equal(cust.status, 201)
  const sale = await api(base, 'POST', '/api/sales/checkout', {
    token: cashierToken,
    body: {
      branchId,
      customerId: cust.data.id,
      items: [{ product_id: prod.id, quantity: 1, discount_amount: 0 }],
      payments: [{ method: 'cash', amount: 100 }],
      discountTotal: 0,
      idempotencyKey: 'role-1',
    },
  })
  assert.equal(sale.status, 201)

  // Owner CAN manage the catalogue (createProduct throws on failure)
  const ownerProduct = await createProduct(base, owner.token, { name: 'Owner Product', sku: 'OWN-1' })
  assert.ok(ownerProduct.id, 'owner can create products')
})

test('suspended members lose access', async () => {
  const owner = await register(base, { businessName: 'Suspension Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const bizId = boot.business.id
  const empEmail = `susp${Date.now()}@test.co.ke`

  const invited = await api(base, 'POST', '/api/employees', {
    token: owner.token,
    body: { email: empEmail, full_name: 'Soon Suspended', role: 'manager' },
  })
  await api(base, 'POST', `/api/employees/${invited.data.id}/toggle-status`, { token: owner.token }) // → active
  await register(base, { email: empEmail, businessName: 'Member Personal Biz' })
  const login = await api(base, 'POST', '/api/auth/login', { body: { email: empEmail, password: 'secret123', businessId: bizId } })
  const memberToken = login.data.token

  // Owner suspends them
  const sus = await api(base, 'POST', `/api/employees/${invited.data.id}/toggle-status`, { token: owner.token })
  assert.equal(sus.data.status, 'suspended')

  // Their existing session now has no active membership → 403
  const r = await api(base, 'GET', '/api/products', { token: memberToken })
  assert.equal(r.status, 403)

  // And they cannot log back into this business
  const relogin = await api(base, 'POST', '/api/auth/login', { body: { email: empEmail, password: 'secret123', businessId: bizId } })
  assert.equal(relogin.status, 403)
})

test('employee management cannot assign or promote a member to owner', async () => {
  const owner = await register(base, { businessName: 'Owner Role Mart' })
  const invalidInvite = await api(base, 'POST', '/api/employees', {
    token: owner.token,
    body: { email: 'owner-injection@test.co.ke', role: 'owner' },
  })
  assert.equal(invalidInvite.status, 400)

  const invited = await api(base, 'POST', '/api/employees', {
    token: owner.token,
    body: { email: 'manager-role@test.co.ke', role: 'manager' },
  })
  assert.equal(invited.status, 201)
  const promotion = await api(base, 'PUT', `/api/employees/${invited.data.id}`, {
    token: owner.token,
    body: { role: 'owner' },
  })
  assert.equal(promotion.status, 400)
})
