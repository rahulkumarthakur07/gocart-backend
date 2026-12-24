// Confirming an email address before an order. A shopper gets a code of four digits by email and
// enters it. That opens one checkout: for this account, this address, and one order.
//
// Four digits are few, so what protects them is how seldom someone may guess: five tries per
// code, and a limit per account and per address each day. The hash is keyed with the server's
// secret, because every four digits could be tried against a plain one.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { asCart } from './cart.js'
import { normalizeEmail, realEmail } from './emails.js'
import { AppError } from './http.js'
import { countTry, forgetTries } from './limits.js'
import { sendCheckoutCode } from './mail.js'
import { prisma } from './prisma.js'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
export const CODE_MINUTES = 5
const RESEND_MINUTES = 1
// How long someone has to place the order after that, for example when a price has changed.
const OPEN_MINUTES = 30
const MAX_GUESSES = 5

const hashOf = (id, email, code) => createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify(['checkout', id, email, code])).digest('hex')
const same = (a, b) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

const again = (message, reason = 'verify_email') => new AppError(403, message, reason)

export async function sendCode(user, rawEmail) {
  const email = realEmail(rawEmail)
  if (!Object.keys(asCart(user.cart)).length) throw new AppError(400, 'Cart is empty')

  // Counted in one step, so a double click sends one mail.
  const wait = ['checkout-wait', user.id, email]
  try {
    await countTry(wait, 1, RESEND_MINUTES)
  } catch (error) {
    if (error.status !== 429) throw error
    const next = new AppError(429, `We just sent a code. You can ask for another one in ${error.retryAfter} seconds.`, 'wait')
    next.retryAfter = error.retryAfter
    throw next
  }
  // For one account, and for one inbox whoever writes to it.
  await countTry(['checkout-send', user.id], 10, 60)
  await countTry(['checkout-send-to', email], 10, 60)

  const code = String(randomInt(10_000)).padStart(4, '0')
  const { id } = await prisma.$transaction(async (tx) => {
    // The older codes stop working, and old checkouts are cleared away.
    await tx.checkoutVerification.deleteMany({
      where: { userId: user.id, OR: [{ verifiedAt: null }, { createdAt: { lt: new Date(Date.now() - DAY) } }] },
    })
    const row = await tx.checkoutVerification.create({
      data: { userId: user.id, email, codeHash: '', expiresAt: new Date(Date.now() + CODE_MINUTES * MINUTE) },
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
  if (!/^\d{4}$/.test(digits)) throw new AppError(400, 'Enter the 4 digits from the email', 'wrong_code')
  const row = await prisma.checkoutVerification.findFirst({ where: { id: String(id ?? ''), userId: user.id } })
  if (!row) throw new AppError(400, 'This code does not work any more. Ask for a new one.', 'code_expired')
  if (row.verifiedAt) throw new AppError(409, 'This code was already used', 'code_used')
  if (row.expiresAt <= new Date()) throw new AppError(400, 'This code has expired. Ask for a new one.', 'code_expired')

  const tries = [['checkout-guess', user.id], ['checkout-guess-for', row.email]]
  await countTry(tries[0], 20, 24 * 60)
  await countTry(tries[1], 40, 24 * 60)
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

// Uses up a checkout inside the transaction of its order, and returns the address. The shopper's
// row is locked by then. If the order fails, this is undone with it.
export async function useVerification(tx, { userId, id, email }) {
  if (!id) throw again('Confirm your email address to place the order')
  const row = await tx.checkoutVerification.findFirst({ where: { id: String(id), userId } })
  if (!row?.verifiedAt) throw again('Confirm your email address to place the order')
  if (row.consumedAt) throw new AppError(409, 'This order was already placed. You find it in My Orders.', 'already_placed')
  if (row.expiresAt <= new Date()) throw again('It has been a while. Confirm your email address again to place the order.')
  if (email != null && normalizeEmail(email) !== row.email) throw again('You confirmed another email address. Confirm this one to place the order.')
  const { count } = await tx.checkoutVerification.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } })
  if (!count) throw new AppError(409, 'This order was already placed. You find it in My Orders.', 'already_placed')
  return row.email
}
