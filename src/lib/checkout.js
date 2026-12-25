// Confirming an email address before an order. A shopper gets a code of six digits by email and
// enters it. That opens one checkout: for this address, and for one order. No account is needed.
// The id of a checkout is a long random secret, so only the browser that asked for the code can
// use it. For somebody who is signed in it also belongs to their account.
//
// What protects the digits is how seldom someone may guess: five tries per code, and a limit per
// account and per address each day. The hash is keyed with the server's secret, because every
// code could be tried against a plain one.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { asCart } from './cart.js'
import { purchaseFor } from './purchases.js'
import { normalizeEmail, realEmail } from './emails.js'
import { AppError } from './http.js'
import { countTry, forgetTries } from './limits.js'
import { sendCheckoutCode } from './mail.js'
import { prisma } from './prisma.js'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
export const CODE_MINUTES = 5
const RESEND_MINUTES = 1
const DIGITS = 6
// How long someone has to place the order after that, for example when a price has changed.
const OPEN_MINUTES = 30
const MAX_GUESSES = 5

const hashOf = (id, email, code) => createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify(['checkout', id, email, code])).digest('hex')
const same = (a, b) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

const again = (message, reason = 'verify_email') => new AppError(403, message, reason)

// user is null for a guest. cart is what they are about to order. previousId is the checkout of
// the code they had before, which stops working.
export async function sendCode(user, { email: rawEmail, cart, previousId }) {
  const email = realEmail(rawEmail)
  if (!Object.keys(asCart(cart ?? user?.cart)).length) throw new AppError(400, 'Cart is empty')
  const userId = user?.id ?? null

  // Counted in one step, so a double click sends one mail.
  const wait = ['checkout-wait', userId, email]
  try {
    await countTry(wait, 1, RESEND_MINUTES)
  } catch (error) {
    if (error.status !== 429) throw error
    const next = new AppError(429, `We just sent a code. You can ask for another one in ${error.retryAfter} seconds.`, 'wait')
    next.retryAfter = error.retryAfter
    throw next
  }
  // For one account, and for one inbox whoever writes to it.
  if (user) await countTry(['checkout-send', userId], 10, 60)
  await countTry(['checkout-send-to', email], 10, 60)

  const code = String(randomInt(10 ** DIGITS)).padStart(DIGITS, '0')
  const { id } = await prisma.$transaction(async (tx) => {
    // The older codes stop working, and old checkouts are cleared away. A guest can only end
    // their own: otherwise anybody could keep somebody else's address from ordering.
    const older = user ? { userId } : { id: String(previousId ?? ''), userId: null, email }
    await tx.checkoutVerification.deleteMany({
      where: { OR: [{ ...older, verifiedAt: null }, { createdAt: { lt: new Date(Date.now() - DAY) } }] },
    })
    const row = await tx.checkoutVerification.create({
      data: { id: randomBytes(24).toString('base64url'), userId, email, codeHash: '', expiresAt: new Date(Date.now() + CODE_MINUTES * MINUTE) },
    })
    return tx.checkoutVerification.update({ where: { id: row.id }, data: { codeHash: hashOf(row.id, email, code) } })
  })

  const { sent } = await sendCheckoutCode(email, code, CODE_MINUTES).catch(() => ({ sent: false }))
  if (!sent) {
    await prisma.checkoutVerification.deleteMany({ where: { id } })
    await forgetTries(wait)
    throw new AppError(503, 'We could not send you an email right now. Your cart is saved. Check the address, or try again in a moment.', 'mail_failed')
  }
  return { verificationId: id, email, expiresIn: CODE_MINUTES * 60, resendIn: RESEND_MINUTES * 60 }
}

export async function checkCode(user, id, code) {
  const digits = typeof code === 'string' ? code.trim() : ''
  if (!new RegExp(`^\\d{${DIGITS}}$`).test(digits)) throw new AppError(400, `Enter the ${DIGITS} digits from the email`, 'wrong_code')
  const row = await prisma.checkoutVerification.findFirst({ where: { id: String(id ?? ''), userId: user?.id ?? null } })
  if (!row) throw new AppError(400, 'This code does not work any more. Ask for a new one.', 'code_expired')
  if (row.verifiedAt) throw new AppError(409, 'This code was already used', 'code_used')
  if (row.expiresAt <= new Date()) throw new AppError(400, 'This code has expired. Ask for a new one.', 'code_expired')

  const tries = [['checkout-guess-for', row.email], ...(user ? [['checkout-guess', user.id]] : [])]
  await countTry(tries[0], 40, 24 * 60)
  if (user) await countTry(tries[1], 20, 24 * 60)
  // Counted before the code is compared, so guesses sent at the same time count too.
  const { count } = await prisma.checkoutVerification.updateMany({
    where: { id: row.id, verifiedAt: null, attempts: { lt: MAX_GUESSES } },
    data: { attempts: { increment: 1 } },
  })
  if (!count) throw new AppError(429, 'Too many wrong codes. Ask for a new one.', 'code_expired')
  if (!same(hashOf(row.id, row.email, digits), row.codeHash)) {
    const left = MAX_GUESSES - row.attempts - 1
    throw new AppError(400, left > 0 ? `That is not the right code. ${left === 1 ? 'One try is' : `${left} tries are`} left.` : 'That is not the right code. Ask for a new one.', left > 0 ? 'wrong_code' : 'code_expired')
  }

  const expiresAt = new Date(Date.now() + OPEN_MINUTES * MINUTE)
  // Only one of two right answers at the same time opens the checkout. The hash goes with it.
  const opened = await prisma.checkoutVerification.updateMany({
    where: { id: row.id, verifiedAt: null },
    data: { verifiedAt: new Date(), expiresAt, codeHash: '' },
  })
  if (!opened.count) throw new AppError(409, 'This code was already used', 'code_used')
  await forgetTries(...tries)
  return { verificationId: row.id, email: row.email, verified: true, expiresAt }
}

// Uses up a checkout inside the transaction of its order. If the order fails, this is undone with
// it. The row is locked, so of two orders sent at once the second waits, and then gets the
// purchase of the first: { email } for a new order, { purchase } for one that was placed already.
export async function useVerification(tx, { userId, id, email }) {
  if (!id) throw again('Confirm your email address to place the order')
  await tx.$queryRaw`SELECT "id" FROM "CheckoutVerification" WHERE "id" = ${String(id)} FOR UPDATE`
  const row = await tx.checkoutVerification.findFirst({ where: { id: String(id), userId } })
  if (!row?.verifiedAt) throw again('Confirm your email address to place the order')
  if (row.consumedAt) {
    const purchase = row.expiresAt > new Date() ? await purchaseFor({ checkoutId: row.id }, tx) : null
    if (purchase) return { purchase }
    throw new AppError(409, 'This order was already placed. Look for the confirmation in your email.', 'already_placed')
  }
  if (row.expiresAt <= new Date()) throw again('It has been a while. Confirm your email address again to place the order.')
  if (email != null && normalizeEmail(email) !== row.email) throw again('You confirmed another email address. Confirm this one to place the order.')
  await tx.checkoutVerification.update({ where: { id: row.id }, data: { consumedAt: new Date() } })
  return { email: row.email }
}
