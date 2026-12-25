import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { startMailServer } from './mail-server.js'
import { startSmsServer } from './sms-server.js'
import { call, login, placeOrder, prisma, stop } from './setup.js'

const form = (more) => ({
  name: 'Asha Rai', email: 'asha@example.com', phone: '+977 9841000001', whatsapp: true, password: 'Himal-2026',
  address: { street: 'Lakeside 6, near the temple', city: 'Pokhara', state: 'Gandaki', zip: '', country: 'Nepal' }, ...more,
})
let server, phones, lamp, headphones
const start = (more) => call('POST', '/api/account/register', { body: form(more) })
const verify = (registrationId, code) => call('POST', '/api/account/register/verify', { body: { registrationId, code } })
const resend = (registrationId) => call('POST', '/api/account/register/resend', { body: { registrationId } })
const wrong = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
const code = async () => (await server.mails(1))[0].text.match(/code is (\d{6})\./)[1]
const people = (email = 'asha@example.com') => prisma.user.count({ where: { email } })
const register = async (more) => {
  await prisma.rateLimit.deleteMany()
  const { status, data } = await start(more)
  assert.equal(status, 201, JSON.stringify(data))
  const made = await verify(data.registrationId, await code())
  assert.equal(made.status, 201, JSON.stringify(made.data))
  return made.data
}

before(async () => {
  server = await startMailServer()
  phones = await startSmsServer()
  const settings = { enabled: true, host: '127.0.0.1', port: server.port, fromEmail: 'shop@example.com', username: '', passwordEnc: '' }
  await prisma.smtpSettings.upsert({ where: { id: 'default' }, create: settings, update: settings })
  lamp = await prisma.product.findFirst({ where: { name: 'Modern table lamp' } })
  headphones = await prisma.product.findFirst({ where: { store: { username: 'techbazaar' }, published: true } })
  await prisma.product.updateMany({ where: { id: { in: [lamp.id, headphones.id] } }, data: { quantity: 100 } })
})
beforeEach(() => prisma.rateLimit.deleteMany())
after(async () => {
  server.close()
  phones.close()
  await stop()
})

test('there is no account before the right code, and it is signed in after it', async () => {
  const { status, data } = await start({ email: '  Asha@Example.com ' })
  assert.equal(status, 201)
  const { registrationId, ...rest } = data
  assert.deepEqual(rest, { email: 'asha@example.com', channel: 'EMAIL', expiresIn: 600, resendIn: 60 })
  assert.equal(await people(), 0)
  const row = await prisma.pendingRegistration.findUnique({ where: { id: registrationId } })
  assert.ok(row.password.startsWith('$2') && !JSON.stringify(row).includes('Himal'))
  const right = await code()
  assert.ok(!JSON.stringify(row).includes(right))
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'asha@example.com', password: 'Himal-2026' } })).status, 401)

  const bad = await verify(registrationId, wrong(right))
  assert.deepEqual([bad.status, bad.data.reason], [400, 'wrong_code'])
  assert.equal(await people(), 0)
  // Two clicks at once make one account.
  const both = await Promise.all([verify(registrationId, right), verify(registrationId, right)])
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 400])
  const { token, user } = both.find((answer) => answer.status === 201).data
  assert.deepEqual([user.email, user.role, user.emailVerified, user.password, user.codeHash], ['asha@example.com', 'CUSTOMER', true, undefined, undefined])
  assert.deepEqual([await people(), await prisma.pendingRegistration.count()], [1, 0])

  const { data: profile } = await call('GET', '/api/account', { token })
  const { id, createdAt, address, ...shown } = profile
  assert.deepEqual(shown, { name: 'Asha Rai', email: 'asha@example.com', emailVerified: true, image: '', phone: '+977 9841000001', phoneVerified: false, whatsapp: true, status: 'active' })
  assert.ok(id === user.id && Date.now() - new Date(createdAt) < 60_000)
  assert.deepEqual([address.street, address.city, address.zip], ['Lakeside 6, near the temple', 'Pokhara', ''])
  assert.equal((await call('GET', '/api/account')).status, 401)
})

test('one account for every store, and a change shows everywhere', async () => {
  const token = await login('asha@example.com', 'Himal-2026')
  const [{ id: addressId }] = (await call('GET', '/api/addresses', { token })).data
  for (const product of [lamp, headphones]) {
    const placed = await placeOrder(token, { addressId, cart: { [product.id]: 1 } })
    assert.equal(placed.status, 201, JSON.stringify(placed.data))
  }
  await server.mails(4)
  assert.equal(await people(), 1)
  const orders = await prisma.order.findMany({ where: { user: { email: 'asha@example.com' } } })
  assert.deepEqual([new Set(orders.map(({ storeId }) => storeId)).size, new Set(orders.map(({ userId }) => userId)).size], [2, 1])

  const changed = await call('PATCH', '/api/account', { token, body: { name: 'Asha K. Rai', phone: '+91 98765 43210', whatsapp: false, address: { street: 'Thamel 1', city: 'Kathmandu', state: 'Bagmati', country: 'Nepal' } } })
  assert.deepEqual([changed.status, changed.data.name, changed.data.phone, changed.data.whatsapp, changed.data.address.city], [200, 'Asha K. Rai', '+91 9876543210', false, 'Kathmandu'])
  assert.deepEqual((await call('GET', '/api/account', { token: await login('asha@example.com', 'Himal-2026') })).data, changed.data)
  const list = (await call('GET', '/api/addresses', { token })).data
  assert.deepEqual(list.map(({ city }) => city), ['Kathmandu'])
  // The order still shows where it went.
  const before = await prisma.order.findFirst({ where: { user: { email: 'asha@example.com' } }, include: { address: true }, orderBy: { createdAt: 'asc' } })
  assert.equal(before.address.city, 'Pokhara')
  // Again: nobody used this one, so it is changed in place.
  await call('PATCH', '/api/account', { token, body: { address: { street: 'Thamel 2', city: 'Kathmandu', state: 'Bagmati', country: 'Nepal' } } })
  assert.deepEqual((await call('GET', '/api/addresses', { token })).data.map(({ id, street }) => [id, street]), [[list[0].id, 'Thamel 2']])
  for (const body of [{ name: ' ' }, { phone: '12' }, { phone: '+977 014412345' }, { whatsapp: 'yes' }, { address: { street: 'x' } }, { address: null }]) assert.equal((await call('PATCH', '/api/account', { token, body })).status, 400, JSON.stringify(body))
  // What nobody may change here.
  await call('PATCH', '/api/account', { token, body: { email: 'x@example.com', role: 'ADMIN', isPlus: true, emailVerified: false } })
  const { email, role, isPlus, emailVerified } = await prisma.user.findUnique({ where: { email: 'asha@example.com' } })
  assert.deepEqual([email, role, isPlus, emailVerified], ['asha@example.com', 'CUSTOMER', false, true])
})

test('an address that has an account is told so, and nothing is sent', async () => {
  for (const email of ['asha@example.com', 'ASHA@example.com', 'customer@gocart.local', 'happyshop@gocart.local', 'admin@gocart.local']) {
    const { status, data } = await start({ email })
    assert.deepEqual([status, data.reason], [409, 'account_exists'], email)
  }
  await server.mails(0)
  // The account of a seller is as it was.
  await login('happyshop@gocart.local', 'Vendor123!')
})

test('two forms for one address: the first right code wins', async () => {
  const email = 'race@example.com'
  const one = (await start({ email, name: 'One' })).data
  const first = await code()
  await prisma.rateLimit.deleteMany()
  const two = (await start({ email, name: 'Two' })).data
  const second = await code()
  const answers = await Promise.all([verify(one.registrationId, first), verify(two.registrationId, second)])
  assert.equal(answers.filter(({ status }) => status === 201).length, 1, JSON.stringify(answers.map(({ data }) => data.reason)))
  assert.equal(await people(email), 1)
})

test('codes: wrong, too many, expired, sent again, and the wait', async () => {
  const email = 'codes@example.com'
  const { registrationId } = (await start({ email })).data
  const old = await code()
  const soon = await resend(registrationId)
  assert.deepEqual([soon.status, soon.data.reason, soon.data.retryAfter > 0], [429, 'wait', true])
  const tries = []
  for (let n = 0; n < 6; n += 1) tries.push((await verify(registrationId, wrong(old))).data.reason)
  assert.deepEqual(tries, [...Array(4).fill('wrong_code'), 'too_many_tries', 'too_many_tries'])
  assert.equal((await verify(registrationId, old)).status, 429, 'the right one is too late')

  await prisma.rateLimit.deleteMany()
  assert.equal((await resend(registrationId)).status, 200)
  const next = await code()
  if (next !== old) assert.equal((await verify(registrationId, old)).data.reason, 'wrong_code')
  await prisma.pendingRegistration.update({ where: { id: registrationId }, data: { expiresAt: new Date(Date.now() - 1) } })
  assert.equal((await verify(registrationId, next)).data.reason, 'code_expired')
  await prisma.rateLimit.deleteMany()
  await resend(registrationId)
  const last = await code()
  await prisma.pendingRegistration.update({ where: { id: registrationId }, data: { createdAt: new Date(Date.now() - 61 * 60_000) } })
  assert.equal((await verify(registrationId, last)).data.reason, 'registration_ended')
  for (const id of [undefined, null, '', 'x', { not: '' }]) assert.equal((await verify(id, '123456')).data.reason, 'registration_ended')
  assert.equal(await people(email), 0)
})

test('every field is checked', async () => {
  const address = form().address
  for (const more of [{ name: '' }, { email: 'x' }, { email: 'a@yopmail.com' }, { phone: '' }, { phone: '9841000001' }, { phone: '+977 014412345' }, { phone: '+1 23' }, { phone: '+91 98765x' }, { whatsapp: 'yes' }, { password: 'short' }, { password: undefined }, { password: 'x'.repeat(73) },
    { address: undefined }, { address: 'Pokhara' }, { address: { ...address, street: '' } }, { address: { ...address, city: '' } }, { address: { ...address, country: '' } }]) assert.equal((await start({ email: 'fields@example.com', ...more })).status, 400, JSON.stringify(more))
  await server.mails(0)
  const abroad = await register({ email: 'abroad@example.com', phone: '+44 20 7946 0958', whatsapp: false, address: { street: '1 High St', city: 'London', state: 'Greater London', zip: 'N1 9GU', country: 'United Kingdom' } })
  assert.equal((await call('GET', '/api/account', { token: abroad.token })).data.phone, '+44 2079460958')
})

test('a guest keeps the orders, and a registration that was never proven does not block the owner', async () => {
  const guest = await prisma.user.create({ data: { name: 'G', email: 'guest@example.com', password: '', isGuest: true } })
  assert.equal((await register({ email: 'guest@example.com' })).user.id, guest.id)
  // Somebody else has taken the address, with a password of theirs.
  assert.equal((await call('POST', '/api/auth/register', { body: { name: 'Thief', email: 'mine@example.com', password: 'Stolen123' } })).status, 201)
  await server.mails(1)
  const { user } = await register({ email: 'mine@example.com' })
  assert.equal(user.name, 'Asha Rai')
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'mine@example.com', password: 'Stolen123' } })).status, 401)
  await login('mine@example.com', 'Himal-2026')
  await prisma.user.create({ data: { name: 'S', email: 'out@example.com', password: '', isGuest: true, suspendedAt: new Date() } })
  await prisma.rateLimit.deleteMany()
  const { data } = await start({ email: 'out@example.com' })
  assert.equal((await verify(data.registrationId, await code())).status, 403)
})

test('without email there is no account, and trying again works at once', async () => {
  await prisma.smtpSettings.update({ where: { id: 'default' }, data: { enabled: false } })
  const off = await start({ email: 'off@example.com' })
  assert.deepEqual([off.status, off.data.reason, off.data.devOtp], [503, 'mail_failed', undefined])
  await prisma.smtpSettings.update({ where: { id: 'default' }, data: { enabled: true } })
  assert.equal((await start({ email: 'off@example.com' })).status, 201)
  await server.mails(1)
})

test('a guest who signs in after the SMS needs no second one', async () => {
  const cart = { [lamp.id]: 1 }
  const { address, name } = form()
  const body = { phone: '9841000009', email: 'asha@example.com', cart, address: { ...address, name } }
  const { data } = await call('POST', '/api/checkout/phone', { body })
  assert.equal((await call('POST', '/api/checkout/phone/verify', { body: { verificationId: data.verificationId, code: phones.sms()[0].code } })).status, 200)
  const token = await login('asha@example.com', 'Himal-2026')
  const placed = await call('POST', '/api/orders', { token, body: { ...body, verificationId: data.verificationId, paymentMethod: 'COD' } })
  assert.equal(placed.status, 201, JSON.stringify(placed.data))
  await server.mails(2)
  // The other way round it belongs to the account.
  await prisma.rateLimit.deleteMany()
  const mine = (await call('POST', '/api/checkout/phone', { token, body })).data
  assert.equal((await call('POST', '/api/checkout/phone/verify', { body: { verificationId: mine.verificationId, code: phones.sms()[0].code } })).status, 400)
})

test('a forgotten password: reset by code, then signed in', async () => {
  const email = 'asha@example.com'
  await call('POST', '/api/auth/forgot-password', { body: { email } })
  const { data } = await call('POST', '/api/auth/verify-otp', { body: { email, purpose: 'RESET_PASSWORD', otp: await code() } })
  const reset = await call('POST', '/api/auth/reset-password', { body: { resetToken: data.resetToken, password: 'New-Himal-1' } })
  assert.equal(reset.status, 200)
  assert.equal((await call('GET', '/api/account', { token: reset.data.token })).data.email, email)
})
