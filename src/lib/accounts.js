// The account of a shopper. There is one for all of Yetiwize: no store has accounts of its own.
// Somebody fills in the form, gets a code of six digits, and only the right code makes the account.
// Admins choose whether it comes by email or by SMS (lib/verification.js). Until then what was typed
// waits in PendingRegistration, whose id is a random secret that only their browser has.
//
// An SMS says nothing about the email address. So an account made that way sees no order that a
// guest placed with the address until it has proven that too, and an address that a guest has
// ordered with needs a second code, by email. Sign-in and password recovery are those of routes/auth.js.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { hashPassword, signToken } from './auth.js'
import { typedPlace } from './checkout.js'
import { realEmail } from './emails.js'
import { AppError } from './http.js'
import { countTry, forgetTries } from './limits.js'
import { sendOtpEmail } from './mail.js'
import { nepaliMobile, requireNepaliMobile, requirePhone, writtenPhone } from './phone.js'
import { prisma } from './prisma.js'
import { serializeUser } from './serialize.js'
import { limitSms, sendCodeBySms } from './sms.js'
import { staffInclude } from './staff.js'
import { bool, text } from './validate.js'
import { SUSPENDED } from './suspended.js'
import { registrationMethod } from './verification.js'

const MINUTE = 60 * 1000
const CODE_MINUTES = 10
const RESEND_MINUTES = 1
// How long the form waits for its code.
const KEEP_MINUTES = 60
const MAX_GUESSES = 5
const MIN_PASSWORD = 8

const hashOf = (id, code) => createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify(['register', id, code])).digest('hex')
const same = (a, b) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
const exists = () => new AppError(409, 'You already have a Yetiwize account with this email address. Sign in to continue.', 'account_exists')
const ended = () => new AppError(400, 'This took too long. Fill in the form again.', 'registration_ended')

// A row that nobody can sign in to yet: a guest's from an order, or a registration whose address
// was never proven. Whoever proves the address now may have it.
const unclaimed = { role: 'CUSTOMER', OR: [{ isGuest: true }, { emailVerified: false }] }

async function mailCode(id, email) {
  const wait = ['register-wait', email]
  try {
    await countTry(wait, 1, RESEND_MINUTES)
  } catch (error) {
    if (error.status !== 429) throw error
    const next = new AppError(429, `We just sent a code. You can ask for another one in ${error.retryAfter} seconds.`, 'wait')
    next.retryAfter = error.retryAfter
    throw next
  }
  await countTry(['register-send', email], 10, 60)
  const code = newCode()
  const { sent } = await sendOtpEmail(email, 'VERIFY_EMAIL', code).catch(() => ({ sent: false }))
  if (!sent) {
    await forgetTries(wait)
    throw new AppError(503, 'We could not send you an email right now. Try again in a moment.', 'mail_failed')
  }
  return waitFor(id, code, 'EMAIL')
}

async function textCode(id, phone) {
  const number = nepaliMobile(phone)
  const allowNow = await limitSms(number, RESEND_MINUTES)
  const code = newCode()
  const { sent, unsure, problem } = await sendCodeBySms(number, code, `register-${hashOf(id, code).slice(0, 32)}`)
  if (!sent) {
    // If it may have gone out, the minute has to pass before the next one.
    if (!unsure) await allowNow()
    if (problem === 'NO_VALID_RECIPIENTS') throw new AppError(400, 'This number cannot get an SMS. Check it, or use another one.', 'invalid_phone')
    throw new AppError(503, `We could not send you an SMS right now. Try again in a ${unsure ? 'minute' : 'moment'}.`, 'sms_failed')
  }
  return waitFor(id, code, 'SMS')
}

const newCode = () => String(randomInt(1_000_000)).padStart(6, '0')
// What a row keeps of a code that was just sent.
const waitFor = (id, code, channel) => ({ channel, codeHash: hashOf(id, code), attempts: 0, expiresAt: new Date(Date.now() + CODE_MINUTES * MINUTE) })
const sendTo = (channel, { id, email, phone }) => channel === 'SMS' ? textCode(id, phone) : mailCode(id, email)

const answer = ({ id, email, phone }, channel) => ({ registrationId: id, email, channel, ...(channel === 'SMS' && { phone }), expiresIn: CODE_MINUTES * 60, resendIn: RESEND_MINUTES * 60 })

// needsAddress is false for a form that does not ask where to deliver.
export async function startRegistration(body, { needsAddress = true } = {}) {
  const channel = await registrationMethod()
  const email = realEmail(body.email)
  const name = text(body.name, 'Full name', 80)
  // An SMS only reaches a Nepali number.
  const phone = channel === 'SMS' ? writtenPhone(requireNepaliMobile(body.phone)) : requirePhone(body.phone)
  const whatsapp = bool(body.whatsapp ?? false, 'WhatsApp')
  const address = body.address || needsAddress ? typedPlace({ ...body.address, name }) : undefined
  const { password } = body
  // bcrypt reads no more than 72 bytes.
  if (typeof password !== 'string' || password.length < MIN_PASSWORD || Buffer.byteLength(password) > 72) throw new AppError(400, `The password needs ${MIN_PASSWORD} to 72 characters`, 'invalid_password')

  const found = await prisma.user.findUnique({ where: { email }, select: { role: true, isGuest: true, emailVerified: true } })
  if (found && !(found.role === 'CUSTOMER' && (found.isGuest || !found.emailVerified))) throw exists()

  await prisma.pendingRegistration.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_MINUTES * MINUTE) } } })
  const id = randomBytes(24).toString('base64url')
  const code = await sendTo(channel, { id, email, phone })
  await prisma.pendingRegistration.create({ data: { id, email, name, phone, whatsapp, address, password: await hashPassword(password), ...code } })
  return answer({ id, email, phone }, channel)
}

const pendingFor = async (id) => {
  const row = await prisma.pendingRegistration.findUnique({ where: { id: String(id ?? '') } })
  if (!row || row.createdAt < new Date(Date.now() - KEEP_MINUTES * MINUTE)) throw ended()
  return row
}

export async function resendCode(id) {
  const row = await pendingFor(id)
  const code = await sendTo(row.channel, row)
  const { count } = await prisma.pendingRegistration.updateMany({ where: { id: row.id }, data: code })
  if (!count) throw ended()
  return answer(row, row.channel)
}

// The right code makes the account and signs it in. Or, after the one by SMS, it can ask for
// another one by email: then the answer is like that of startRegistration.
export async function finishRegistration(id, code) {
  const digits = typeof code === 'string' ? code.trim() : ''
  if (!/^\d{6}$/.test(digits)) throw new AppError(400, 'Enter the 6 digits of the code', 'wrong_code')
  const row = await pendingFor(id)
  if (row.expiresAt <= new Date()) throw new AppError(400, 'This code has expired. Ask for a new one.', 'code_expired')
  const bySms = row.channel === 'SMS'
  const tries = ['register-guess', bySms ? row.phone : row.email]
  await countTry(tries, 40, 24 * 60)
  // Counted before the code is compared, so guesses sent at the same time count too.
  const { count } = await prisma.pendingRegistration.updateMany({
    where: { id: row.id, codeHash: row.codeHash, attempts: { lt: MAX_GUESSES } },
    data: { attempts: { increment: 1 } },
  })
  if (!count) {
    // Another click has just finished, or a new code was just sent.
    const now = await pendingFor(row.id)
    if (now.codeHash !== row.codeHash) throw new AppError(400, 'We just sent a newer code. Enter that one.', 'wrong_code')
    throw new AppError(429, 'Too many wrong codes. Ask for a new one.', 'too_many_tries')
  }
  if (!same(hashOf(row.id, digits), row.codeHash)) {
    const left = MAX_GUESSES - row.attempts - 1
    throw new AppError(400, left > 0 ? `That is not the right code. ${left === 1 ? 'One try is' : `${left} tries are`} left.` : 'Too many wrong codes. Ask for a new one.', left > 0 ? 'wrong_code' : 'too_many_tries')
  }

  const phoneVerifiedAt = bySms ? new Date() : row.phoneVerifiedAt
  const method = await registrationMethod()
  // An admin has chosen SMS since the form was sent.
  if (method === 'SMS' && !phoneVerifiedAt) throw ended()
  if (bySms && (method === 'EMAIL' || (await prisma.user.count({ where: { email: row.email } })))) {
    const next = await mailCode(row.id, row.email)
    const { count: kept } = await prisma.pendingRegistration.updateMany({ where: { id: row.id, codeHash: row.codeHash }, data: { ...next, phoneVerifiedAt } })
    if (!kept) throw ended()
    await forgetTries(tries)
    return answer(row, 'EMAIL')
  }

  const user = await prisma.$transaction(async (tx) => {
    // Two right answers at once: only one of them finds the row.
    const { email, name, password, phone, whatsapp, address } = row
    if (!(await tx.pendingRegistration.deleteMany({ where: { id: row.id } })).count) throw ended()
    await tx.pendingRegistration.deleteMany({ where: { email } })
    const data = { name, password, phone, whatsapp, phoneVerifiedAt, emailVerified: !bySms, isGuest: false }
    const made = await tx.user.createMany({ data: [{ ...data, email }], skipDuplicates: true })
    // Somebody ordered with the address a moment ago, and it is not proven.
    if (!made.count && bySms) throw ended()
    // The orders of a guest stay with the row, so the new account has them. Whoever had the row
    // before is signed out.
    if (!made.count && !(await tx.user.updateMany({ where: { email, ...unclaimed }, data: { ...data, createdAt: new Date(), sessionsFrom: new Date() } })).count) throw exists()
    const { id: userId, suspendedAt } = await tx.user.findUniqueOrThrow({ where: { email } })
    if (suspendedAt) throw new AppError(403, SUSPENDED)
    const addressId = address ? (await tx.address.create({ data: { ...address, phone, email, userId } })).id : null
    return tx.user.update({ where: { id: userId }, data: { addressId }, include: { store: true, staff: staffInclude } })
  })
  await forgetTries(tries)
  return { token: signToken(user), user: serializeUser(user) }
}

const profileSelect = { id: true, name: true, email: true, emailVerified: true, image: true, phone: true, phoneVerifiedAt: true, whatsapp: true, createdAt: true, suspendedAt: true, address: true }

export async function profileOf(id, client = prisma) {
  const { suspendedAt, phoneVerifiedAt, address, ...user } = await client.user.findUniqueOrThrow({ where: { id }, select: profileSelect })
  // Accounts from before there was a profile have addresses, but none of them is the first.
  const place = address ?? (await client.address.findFirst({ where: { userId: id, saved: true }, orderBy: { createdAt: 'desc' } }))
  return {
    ...user,
    phoneVerified: Boolean(phoneVerifiedAt),
    status: suspendedAt ? 'suspended' : 'active',
    address: place && { id: place.id, street: place.street, city: place.city, state: place.state, zip: place.zip, country: place.country },
  }
}

// Changes an address and returns its id. Orders show the address they went to, so one that was used
// stays as it is, out of the address book, and a new one takes its place.
async function saveAddress(tx, userId, id, place) {
  if (id) {
    if (await tx.address.count({ where: { id, ...place } })) return id
    const used = await tx.order.count({ where: { addressId: id } })
    await tx.address.update({ where: { id }, data: used ? { saved: false } : place })
    if (!used) return id
  }
  return (await tx.address.create({ data: { ...place, userId } })).id
}

// Any of { name, phone, whatsapp, address }. The email address is the account, so it stays.
export function updateProfile(id, body) {
  const data = {}
  if (body.name !== undefined) data.name = text(body.name, 'Full name', 80)
  if (body.phone !== undefined) data.phone = requirePhone(body.phone)
  if (body.whatsapp !== undefined) data.whatsapp = bool(body.whatsapp, 'WhatsApp')
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} FOR UPDATE`
    if (data.phone !== undefined) {
      const { phone: before } = await tx.user.findUniqueOrThrow({ where: { id }, select: { phone: true } })
      // A new number has not been proven. The next checkout asks for it.
      if (before.replace(/\D/g, '') !== data.phone.replace(/\D/g, '')) data.phoneVerifiedAt = null
    }
    const user = await tx.user.update({ where: { id }, data })
    if (body.address !== undefined) {
      const place = { ...typedPlace({ ...Object(body.address), name: user.name }), email: user.email, phone: user.phone }
      if (!place.phone) throw new AppError(400, 'Enter your mobile number', 'invalid_phone')
      const { address: before } = await profileOf(id, tx)
      await tx.user.update({ where: { id }, data: { addressId: await saveAddress(tx, id, before?.id, place) } })
    }
    return profileOf(id, tx)
  })
}
