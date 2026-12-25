// Confirming a phone number before an order. A shopper gets a code of six digits by SMS and enters
// it. That opens one checkout: for this number, and for one order, whatever stores it goes to.
// Somebody who is signed in and has confirmed the number of their account gets no SMS again. No
// account is needed. The id of a checkout is a long random secret, so only the browser that asked
// for the code can use it. For somebody who is signed in it also belongs to their account.
//
// What protects the digits is how seldom someone may guess: five tries per code, and a limit per
// account and per number each day. The hash is keyed with the server's secret, because every
// code could be tried against a plain one.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { asCart, quoteCart } from './cart.js'
import { purchaseFor } from './purchases.js'
import { realEmail } from './emails.js'
import { AppError } from './http.js'
import { countTry, forgetTries } from './limits.js'
import { nepaliMobile, requireNepaliMobile, writtenPhone } from './phone.js'
import { prisma } from './prisma.js'
import { limitSms, sendCodeBySms } from './sms.js'
import { optionalText, text } from './validate.js'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const CODE_MINUTES = 5
const RESEND_MINUTES = 1
const DIGITS = 6
// How long someone has to place the order after that, for example when a price has changed.
const OPEN_MINUTES = 30
const MAX_GUESSES = 5

const hashOf = (id, phone, code) => createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify(['checkout', id, phone, code])).digest('hex')
const same = (a, b) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

// A guest who signs in half way keeps the checkout: only their browser knows its id.
const mine = (userId, id) => ({ id: String(id), OR: [{ userId: null }, ...(userId ? [{ userId }] : [])] })

// Whether the account has confirmed this number, and still has it.
async function hasProvenPhone(userId, phone) {
  const known = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true, phoneVerifiedAt: true } })
  return Boolean(known?.phoneVerifiedAt) && nepaliMobile(known.phone) === phone
}

// Somebody who is signed in and confirms the number of their account does so once. An account
// without a number gets this one. Another number, such as that of a friend, counts for this order.
async function keepProven(userId, phone) {
  const { phone: before } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { phone: true } })
  if (before && nepaliMobile(before) !== phone) return
  await prisma.user.updateMany({ where: { id: userId, phone: before }, data: { phone: writtenPhone(phone), phoneVerifiedAt: new Date() } })
}

const again = (message, reason = 'verify_phone') => new AppError(403, message, reason)

// Where an order goes: { addressId } of a saved address, or { address } as it was typed. A saved
// one has an id, and the phone number it was saved with.
export async function placeOf(user, { addressId, address }) {
  if (user && addressId) {
    const saved = await prisma.address.findFirst({ where: { id: String(addressId), userId: user.id, saved: true } })
    if (!saved) throw new AppError(400, 'Address not found')
    const { id, name, phone, street, city, state, zip, country } = saved
    return { id, name, phone, street, city, state, zip, country }
  }
  return typedPlace(address)
}

export function typedPlace(address) {
  if (!address || typeof address !== 'object') throw new AppError(400, 'A delivery address is required')
  return {
    name: text(address.name, 'Name', 80),
    street: text(address.street, 'Street', 200),
    city: text(address.city, 'City', 80),
    state: text(address.state, 'State', 80),
    // Not every country uses them.
    zip: optionalText(address.zip, 'Zip', 20) ?? '',
    country: text(address.country, 'Country', 80),
  }
}

export const emailOf = (user, { email }) => realEmail(email ?? user?.email)

// user is null for a guest. body has what they are about to order, { phone, email, cart, address
// or addressId }, so that no SMS is sent for an order that cannot be placed. previousId is the
// checkout of the code they had before.
export async function sendCode(user, body) {
  const phone = requireNepaliMobile(body.phone ?? body.address?.phone)
  emailOf(user, body)
  await placeOf(user, body)
  const cart = asCart(body.cart ?? user?.cart)
  if (!Object.keys(cart).length) throw new AppError(400, 'Cart is empty')
  if (!(await quoteCart(cart)).canCheckout) throw new AppError(409, 'Some items are not available. Update your cart first.', 'cart_changed')
  const userId = user?.id ?? null

  // The number of the account was confirmed before: no SMS this time.
  if (user && (await hasProvenPhone(user.id, phone))) {
    const id = randomBytes(24).toString('base64url')
    const expiresAt = new Date(Date.now() + OPEN_MINUTES * MINUTE)
    await prisma.checkoutVerification.create({ data: { id, userId, phone, codeHash: '', verifiedAt: new Date(), expiresAt } })
    return { verificationId: id, phone, verified: true, expiresIn: OPEN_MINUTES * 60, resendIn: 0 }
  }

  // For one account, and for one phone whoever writes to it.
  if (user) await countTry(['checkout-send', userId], 10, 60)
  const allowNow = await limitSms(phone, RESEND_MINUTES)

  const code = String(randomInt(10 ** DIGITS)).padStart(DIGITS, '0')
  const id = randomBytes(24).toString('base64url')
  const expires = () => new Date(Date.now() + CODE_MINUTES * MINUTE)
  await prisma.checkoutVerification.create({ data: { id, userId, phone, codeHash: hashOf(id, phone, code), expiresAt: expires() } })

  // The key of this one SMS. It is not the id, which nobody else may know.
  const { sent, unsure, problem } = await sendCodeBySms(phone, code, `checkout-${hashOf(id, phone, 'sms').slice(0, 32)}`)
  if (!sent) {
    await prisma.checkoutVerification.deleteMany({ where: { id } })
    // If it may have gone out, the minute has to pass before the next one.
    if (!unsure) await allowNow()
    if (problem === 'NO_VALID_RECIPIENTS') throw new AppError(400, 'This number cannot get an SMS. Check it, or use another one.', 'invalid_phone')
    throw new AppError(503, `We could not send you an SMS right now. Your cart is saved. Try again in a ${unsure ? 'minute' : 'moment'}.`, 'sms_failed')
  }
  const expiresAt = expires()
  await prisma.$transaction([
    // The codes from before stop working, and old checkouts are cleared away.
    prisma.checkoutVerification.deleteMany({
      where: { id: { not: id }, OR: [{ phone, verifiedAt: null }, { id: String(body.previousId ?? ''), userId, verifiedAt: null }, { createdAt: { lt: new Date(Date.now() - DAY) } }] },
    }),
    prisma.checkoutVerification.update({ where: { id }, data: { sentAt: new Date(), expiresAt } }),
  ])
  return { verificationId: id, phone, expiresIn: CODE_MINUTES * 60, resendIn: RESEND_MINUTES * 60 }
}

export async function checkCode(user, id, code) {
  const digits = typeof code === 'string' ? code.trim() : ''
  if (!new RegExp(`^\\d{${DIGITS}}$`).test(digits)) throw new AppError(400, `Enter the ${DIGITS} digits from the SMS`, 'wrong_code')
  const row = await prisma.checkoutVerification.findFirst({ where: mine(user?.id, id ?? '') })
  if (!row?.sentAt) throw new AppError(400, 'This code does not work any more. Ask for a new one.', 'code_expired')
  if (row.verifiedAt) throw new AppError(409, 'This code was already used', 'code_used')
  if (row.expiresAt <= new Date()) throw new AppError(400, 'This code has expired. Ask for a new one.', 'code_expired')

  const tries = [['checkout-guess-for', row.phone], ...(user ? [['checkout-guess', user.id]] : [])]
  await countTry(tries[0], 40, 24 * 60)
  if (user) await countTry(tries[1], 20, 24 * 60)
  // Counted before the code is compared, so guesses sent at the same time count too.
  const { count } = await prisma.checkoutVerification.updateMany({
    where: { id: row.id, verifiedAt: null, attempts: { lt: MAX_GUESSES } },
    data: { attempts: { increment: 1 } },
  })
  if (!count) throw new AppError(429, 'Too many wrong codes. Ask for a new one.', 'too_many_tries')
  if (!same(hashOf(row.id, row.phone, digits), row.codeHash)) {
    const left = MAX_GUESSES - row.attempts - 1
    throw new AppError(400, left > 0 ? `That is not the right code. ${left === 1 ? 'One try is' : `${left} tries are`} left.` : 'Too many wrong codes. Ask for a new one.', left > 0 ? 'wrong_code' : 'too_many_tries')
  }

  const expiresAt = new Date(Date.now() + OPEN_MINUTES * MINUTE)
  // Only one of two right answers at the same time opens the checkout. The hash goes with it.
  const opened = await prisma.checkoutVerification.updateMany({
    where: { id: row.id, verifiedAt: null },
    data: { verifiedAt: new Date(), expiresAt, codeHash: '' },
  })
  if (!opened.count) throw new AppError(409, 'This code was already used', 'code_used')
  await forgetTries(...tries)
  if (user) await keepProven(user.id, row.phone)
  return { verificationId: row.id, phone: row.phone, verified: true, expiresAt }
}

// Uses up a checkout inside the transaction of its order. If the order fails, this is undone with
// it. The row is locked, so of two orders sent at once the second waits, and then gets the
// purchase of the first: { phone } for a new order, { purchase } for one that was placed already.
export async function useVerification(tx, { userId, id, phone }) {
  if (!id) throw again('Confirm your phone number to place the order')
  await tx.$queryRaw`SELECT "id" FROM "CheckoutVerification" WHERE "id" = ${String(id)} FOR UPDATE`
  const row = await tx.checkoutVerification.findFirst({ where: mine(userId, id) })
  if (!row?.verifiedAt) throw again('Confirm your phone number to place the order')
  if (row.consumedAt) {
    const purchase = row.expiresAt > new Date() ? await purchaseFor({ checkoutId: row.id }, tx) : null
    if (purchase) return { purchase }
    throw new AppError(409, 'This order was already placed. Look for the confirmation in your email.', 'already_placed')
  }
  if (row.expiresAt <= new Date()) throw again('It has been a while. Confirm your phone number again to place the order.')
  if (phone != null && nepaliMobile(phone) !== row.phone) throw again('You confirmed another phone number. Confirm this one to place the order.')
  await tx.checkoutVerification.update({ where: { id: row.id }, data: { consumedAt: new Date() } })
  return { phone: row.phone }
}
