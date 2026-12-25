import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { startMailServer } from './mail-server.js'
import { call, login, prisma, stop } from './setup.js'
import { isDisposable, normalizeEmail } from '../src/lib/emails.js'

const MINUTE = 60_000
let server, customer, vendor, admin, customerId, addressId, product, logs
const EMAIL = 'ann@example.com'

const send = (email = EMAIL, token = customer) => call('POST', '/api/checkout/email', { token, body: { email } })
const verify = (verificationId, code, token = customer) => call('POST', '/api/checkout/email/verify', { token, body: { verificationId, code } })
const order = (body, token = customer) => call('POST', '/api/orders', { token, body: { addressId, paymentMethod: 'COD', ...body } })
const fill = (token = customer) => call('PUT', '/api/cart', { token, body: { cart: { [product.id]: 1 } } })
const codeIn = (mail) => mail.text.match(/code is (\d{6})\./)[1]
const wrong = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
// A code for the shopper, as it came by mail.
const receive = async (email = EMAIL, token = customer) => {
  const { status, data } = await send(email, token)
  assert.equal(status, 201, JSON.stringify(data))
  const [mail] = await server.mails(1)
  assert.equal(mail.to, email.trim().toLowerCase())
  return { ...data, code: codeIn(mail) }
}
const orders = () => prisma.order.count()

before(async () => {
  server = await startMailServer()
  const settings = { enabled: true, host: '127.0.0.1', port: server.port, fromEmail: 'shop@example.com', username: '', passwordEnc: '' }
  await prisma.smtpSettings.upsert({ where: { id: 'default' }, create: settings, update: settings })
  ;[customer, vendor, admin] = await Promise.all([
    login('customer@gocart.local', 'Customer123!'), login('techbazaar@gocart.local', 'Vendor123!'), login('admin@gocart.local', 'Admin123!'),
  ])
  customerId = (await prisma.user.findUnique({ where: { email: 'customer@gocart.local' } })).id
  addressId = (await prisma.address.findFirst({ where: { userId: customerId } })).id
  product = await prisma.product.findFirst({ where: { name: 'Modern table lamp' } })
  await prisma.product.update({ where: { id: product.id }, data: { quantity: 500 } })
  // Everything the API writes to its log.
  logs = []
  for (const name of ['log', 'error', 'warn', 'info']) {
    const write = console[name]
    console[name] = (...args) => { logs.push(args.map((arg) => arg?.stack ?? (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')); write(...args) }
  }
})
beforeEach(async () => {
  await prisma.rateLimit.deleteMany()
  await prisma.checkoutVerification.deleteMany()
  await fill()
})
after(async () => {
  server.close()
  await stop()
})

test('a shopper confirms the address by mail, then orders once', async () => {
  const { verificationId, code, ...answer } = await receive('  Ann@Example.COM ')
  assert.deepEqual(answer, { email: EMAIL, expiresIn: 300, resendIn: 60 })
  const before = await orders()
  const row = await prisma.checkoutVerification.findUnique({ where: { id: verificationId } })
  assert.ok(!row.codeHash.includes(code) && row.codeHash.length === 64)
  const early = await order({ verificationId })
  assert.deepEqual([early.status, early.data.reason], [403, 'verify_email'])
  assert.equal(await orders(), before)

  const checked = await verify(verificationId, code)
  assert.equal(checked.status, 200)
  assert.ok(!JSON.stringify(checked.data).includes(row.codeHash))
  const placed = await order({ verificationId, email: 'ANN@example.com' })
  assert.equal(placed.status, 201, JSON.stringify(placed.data))
  assert.equal(placed.data.customer.email, EMAIL)
  const mails = await server.mails(2)
  assert.ok(mails.some(({ to, subject }) => to === EMAIL && /^Your Yetiwize order/.test(subject)), 'the order mail goes to the confirmed address')
  assert.equal(mails.find(({ to }) => to !== EMAIL).replyTo, EMAIL)

  // The same checkout again, also with a full cart.
  await fill()
  const twice = await order({ verificationId })
  assert.deepEqual([twice.status, twice.data.number, twice.data.key], [200, placed.data.number, placed.data.key], 'it gets the order it made')
  await prisma.checkoutVerification.update({ where: { id: verificationId }, data: { expiresAt: new Date(Date.now() - 1) } })
  const later = await order({ verificationId })
  assert.deepEqual([later.status, later.data.reason], [409, 'already_placed'])
  assert.equal((await verify(verificationId, code)).data.reason, 'code_used')
  assert.equal(await orders(), before + 1)
})

test('no order without a confirmed address, whatever is sent', async () => {
  const before = await orders()
  for (const verificationId of [undefined, null, '', 'nonsense', 0, true, { not: '' }, ['x']]) {
    const { status, data } = await order({ verificationId })
    assert.deepEqual([status, data.reason], [403, 'verify_email'], JSON.stringify(verificationId))
  }
  assert.equal((await call('POST', '/api/checkout/email/verify', { body: {} })).status, 400)
  assert.equal(await orders(), before)
})

test('ten clicks at once place one order', async () => {
  const { verificationId, code } = await receive()
  await verify(verificationId, code)
  const before = await orders()
  const stock = async () => (await prisma.product.findUnique({ where: { id: product.id } })).quantity
  const left = await stock()
  const answers = await Promise.all(Array.from({ length: 10 }, () => order({ verificationId })))
  assert.deepEqual(answers.map(({ status }) => status).sort(), [...Array(9).fill(200), 201])
  assert.equal(new Set(answers.map(({ data }) => data.number)).size, 1)
  assert.equal(await orders(), before + 1)
  assert.equal(await stock(), left - 1)
  await server.mails(2)
})

test('a checkout belongs to one account and one address', async () => {
  const { verificationId, code } = await receive()
  await fill(vendor)
  // Another account cannot enter the code, nor order with it once it was entered.
  assert.equal((await verify(verificationId, code, vendor)).status, 400)
  assert.equal((await prisma.checkoutVerification.findUnique({ where: { id: verificationId } })).attempts, 0)
  await verify(verificationId, code)
  const address = await prisma.address.create({ data: { userId: (await prisma.user.findUnique({ where: { email: 'techbazaar@gocart.local' } })).id, name: 'T', email: 't@example.com', street: 'S', city: 'C', state: 'S', zip: '1', country: 'NP', phone: '1' } })
  assert.equal((await order({ verificationId, addressId: address.id }, vendor)).status, 403)
  assert.equal((await order({ verificationId, email: 'other@example.com' })).data.reason, 'verify_email')
  // Somebody else's address is still refused, and the checkout stays good.
  assert.equal((await order({ verificationId, addressId: address.id })).status, 400)
  assert.equal((await order({ verificationId, email: EMAIL })).status, 201)
  await server.mails(2)
})

test('wrong codes: counted, limited, and the right one no longer helps', async () => {
  const { verificationId, code } = await receive()
  const first = await verify(verificationId, wrong(code))
  assert.deepEqual([first.status, first.data.reason], [400, 'wrong_code'])
  assert.match(first.data.error, /4 tries are left/)
  for (const bad of ['', '12', '12345', '1234567', 'abcdef', null, 123456, { a: 1 }]) assert.equal((await verify(verificationId, bad)).status, 400)
  assert.equal((await prisma.checkoutVerification.findUnique({ where: { id: verificationId } })).attempts, 1, 'only six digits count')
  const more = await Promise.all(Array.from({ length: 8 }, () => verify(verificationId, wrong(code))))
  assert.equal(more.filter(({ status }) => status === 400).length, 4)
  assert.equal(more.filter(({ status }) => status === 429).length, 4)
  const right = await verify(verificationId, code)
  assert.deepEqual([right.status, right.data.reason], [429, 'code_expired'])
  assert.equal((await order({ verificationId })).status, 403)
})

test('guessing over many codes stops for the day', async () => {
  const statuses = []
  for (let round = 0; round < 5; round += 1) {
    await prisma.rateLimit.deleteMany({ where: { count: { lte: 1 } } })
    const { verificationId, code } = await receive()
    for (let n = 0; n < 5; n += 1) statuses.push((await verify(verificationId, wrong(code))).status)
  }
  assert.equal(statuses.filter((status) => status === 400).length, 20)
  assert.deepEqual(statuses.slice(20), Array(5).fill(429))
})

test('a code expires, and so does a checkout nobody finished', async () => {
  const { verificationId, code } = await receive()
  const { expiresAt } = await prisma.checkoutVerification.findUnique({ where: { id: verificationId } })
  assert.ok(Math.abs(expiresAt - Date.now() - 5 * MINUTE) < 5000)
  await prisma.checkoutVerification.update({ where: { id: verificationId }, data: { expiresAt: new Date(Date.now() - 1) } })
  const late = await verify(verificationId, code)
  assert.deepEqual([late.status, late.data.reason], [400, 'code_expired'])

  await prisma.rateLimit.deleteMany()
  const next = await receive()
  await verify(next.verificationId, next.code)
  await prisma.checkoutVerification.update({ where: { id: next.verificationId }, data: { expiresAt: new Date(Date.now() - 1) } })
  assert.equal((await order({ verificationId: next.verificationId })).data.reason, 'verify_email')
})

test('asking again: a wait, a new code, and the old one is worth nothing', async () => {
  const [one, two] = await Promise.all([send(), send()])
  assert.deepEqual([one.status, two.status].sort(), [201, 429])
  const refused = [one, two].find(({ status }) => status === 429).data
  assert.equal(refused.reason, 'wait')
  assert.ok(refused.retryAfter > 0 && refused.retryAfter <= 60)
  const old = [one, two].find(({ status }) => status === 201).data.verificationId
  const oldCode = codeIn((await server.mails(1))[0])

  await prisma.rateLimit.updateMany({ where: { count: { gte: 2 } }, data: { resetAt: new Date(Date.now() - 1000) } })
  const { verificationId, code } = await receive()
  assert.notEqual(verificationId, old)
  assert.equal((await verify(old, oldCode)).data.reason, 'code_expired')
  assert.equal((await verify(verificationId, code)).status, 200)

  // Ten in an hour for one account, whichever addresses it writes to.
  await prisma.rateLimit.deleteMany()
  const many = []
  for (let n = 0; n < 12; n += 1) many.push((await send(`shopper${n}@example.com`)).status)
  assert.deepEqual(many, [...Array(10).fill(201), 429, 429])
  await server.mails(10)
})

test('an order that fails keeps the checkout and the cart', async () => {
  const { verificationId, code } = await receive()
  await verify(verificationId, code)
  assert.equal((await order({ verificationId, expectedTotal: 1 })).status, 409)
  assert.equal((await order({ verificationId, couponCode: 'NOPE' })).status, 400)
  const { data: cart } = await call('GET', '/api/cart', { token: customer })
  assert.deepEqual(cart.cart, { [product.id]: 1 })
  assert.equal((await order({ verificationId, expectedTotal: cart.total })).status, 201)
  await server.mails(2)
})

test('throwaway inboxes are refused, at the code and at the address', async () => {
  for (const email of ['a@mailinator.com', 'A@Mailinator.COM', 'a@sub.mailinator.com', ' a@yopmail.com ', 'a@guerrillamail.com', 'a@10minutemail.com', 'a@temp-mail.org', 'a@mailinator.com.', 'a@ｍailinator.com']) {
    const { status, data } = await send(email)
    assert.deepEqual([status, data.reason], [400, 'disposable_email'], email)
  }
  const address = { name: 'T', email: 'x@yopmail.com', street: 'S', city: 'C', state: 'S', zip: '1', country: 'NP', phone: '1' }
  assert.equal((await call('POST', '/api/addresses', { token: customer, body: address })).status, 400)
  assert.equal((await call('POST', '/api/addresses', { token: customer, body: { ...address, email: 'Fine@Example.com' } })).data.email, 'fine@example.com')
  for (const email of ['', 'x', 'x@', '@x.com', 'a b@x.com', 'a@x', 'a@@x.com', 'a@x..com', 'a@-x.com', 'a..b@x.com', 'a@1.2.3.4', 'a@x.com,b@y.com', '<a@x.com>', 'a@x.com\r\nBcc: b@y.com', { a: 1 }, ['a@x.com'], `${'a'.repeat(65)}@x.com`]) {
    assert.equal((await send(email)).status, 400, JSON.stringify(email))
  }
  for (const email of ['a@gmail.com', 'a.b+shop@gmail.com', 'a@outlook.com', 'a@yahoo.com', 'a@yahoo.co.uk', 'a@icloud.com', 'a@proton.me', 'a@privaterelay.appleid.com', 'a@ku.edu.np', 'a@wlink.com.np', 'a@mailinator.example.com', 'a@company.io', 'a@hotmail.fr', 'a@gmx.at', 'a@bücher.de', "o'brien@example.com"]) {
    assert.equal(isDisposable(normalizeEmail(email)), false, email)
  }
  assert.equal(normalizeEmail(' A.B+Shop@BÜCHER.de '), 'a.b+shop@xn--bcher-kva.de')
  assert.equal(await prisma.checkoutVerification.count(), 0)
})

test('without a mail server nothing is sent, logged or given away, and trying again works at once', async () => {
  await prisma.smtpSettings.update({ where: { id: 'default' }, data: { enabled: false } })
  assert.equal((await call('GET', '/api/admin/dashboard', { token: admin })).data.emailReady, false)
  const start = logs.length
  const off = await send()
  assert.deepEqual([off.status, off.data.reason], [503, 'mail_failed'])
  assert.deepEqual(Object.keys(off.data).sort(), ['error', 'reason'])
  await prisma.smtpSettings.update({ where: { id: 'default' }, data: { enabled: true, port: 1 } })
  assert.equal((await send()).status, 503)
  assert.equal(await prisma.checkoutVerification.count(), 0)
  await prisma.smtpSettings.update({ where: { id: 'default' }, data: { port: server.port } })
  const { verificationId, code } = await receive()
  assert.equal((await verify(verificationId, wrong(code))).status, 400)
  assert.equal((await verify(verificationId, code)).status, 200)
  const written = logs.slice(start).join('\n')
  assert.ok(!new RegExp(`\\b${code}\\b`).test(written) && !/OTP/.test(written))
  assert.equal((await call('GET', '/api/admin/dashboard', { token: admin })).data.emailReady, true)
})

test('an empty cart gets no code', async () => {
  await call('PUT', '/api/cart', { token: customer, body: { cart: {} } })
  assert.equal((await send()).status, 400)
})
