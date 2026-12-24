// Points the app at a separate database, then migrates and seeds it. The seed deletes
// every row, so this never falls back to the DATABASE_URL in .env.
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const url =
  process.env.TEST_DATABASE_URL ||
  'postgresql://gocart:gocart@localhost:5434/gocart_saas_test?schema=public'
if (!new URL(url).pathname.endsWith('_test')) {
  throw new Error('The test database name must end in _test')
}
Object.assign(process.env, {
  DATABASE_URL: url,
  DIRECT_URL: url,
  JWT_SECRET: 'test-secret',
  SEED_YETIWISE: 'false',
  UPLOAD_DIR: mkdtempSync(path.join(os.tmpdir(), 'gocart-uploads-')),
})

const root = path.resolve(import.meta.dirname, '..')
const run = (args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'pipe' })
run(['node_modules/prisma/build/index.js', 'migrate', 'deploy'])
run(['prisma/seed.js'])

const { default: app } = await import('../src/app.js')
export const { prisma } = await import('../src/lib/prisma.js')
// The seed leaves these. Tries from the last run would count.
await prisma.rateLimit.deleteMany()

const server = app.listen(0)
await new Promise((resolve) => server.once('listening', resolve))
export const base = `http://127.0.0.1:${server.address().port}`

export async function call(method, url, { token, body, raw, type } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      'Content-Type': type || 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}

export async function login(email, password) {
  const { status, data } = await call('POST', '/api/auth/login', { body: { email, password } })
  if (status !== 200) throw new Error(`Login failed for ${email}: ${status}`)
  return data.token
}

// Orders with an email address that is confirmed already. checkout.test.js does it by mail.
export async function placeOrder(token, body) {
  const { sub: userId } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))
  const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId } })
  const { id: verificationId } = await prisma.checkoutVerification.create({
    data: { userId, email, codeHash: '', verifiedAt: new Date(), expiresAt: new Date(Date.now() + 60_000) },
  })
  return call('POST', '/api/orders', { token, body: { paymentMethod: 'COD', verificationId, ...body } })
}

export async function stop() {
  server.close()
  server.closeAllConnections()
  await prisma.$disconnect()
}
