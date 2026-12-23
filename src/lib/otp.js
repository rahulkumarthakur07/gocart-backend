import { randomInt } from 'crypto'
import { prisma } from './prisma.js'
import { comparePassword, hashPassword } from './auth.js'
import { AppError } from './http.js'
import { countTry } from './limits.js'
import { sendOtpEmail } from './mail.js'

const OTP_TTL_MS = 10 * 60 * 1000
const RESEND_WAIT_MS = 60 * 1000
const MAX_GUESSES = 5

export function generateOtp() {
  return String(randomInt(100000, 1000000))
}

export async function issueOtp(email, purpose) {
  const latest = await prisma.otpCode.findFirst({
    where: { email, purpose, consumed: false },
    orderBy: { createdAt: 'desc' },
  })

  if (latest && Date.now() - latest.createdAt.getTime() < RESEND_WAIT_MS) {
    throw new AppError(429, 'Please wait a minute before requesting another code')
  }

  await countTry(['otp', email], 10, 60)
  const code = generateOtp()
  const mail = await sendOtpEmail(email, purpose, code)

  await prisma.otpCode.updateMany({
    where: { email, purpose, consumed: false },
    data: { consumed: true },
  })

  await prisma.otpCode.create({
    data: {
      email,
      purpose,
      codeHash: await hashPassword(code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    },
  })

  if (!mail.sent) {
    console.log(`[Yetiwize OTP] ${purpose} for ${email}: ${code}`)
  }

  return {
    expiresIn: OTP_TTL_MS / 1000,
    emailSent: mail.sent,
    ...(!mail.sent && process.env.NODE_ENV !== 'production' ? { devOtp: code } : {}),
  }
}

export async function consumeOtp(email, purpose, code) {
  const record = await prisma.otpCode.findFirst({
    where: { email, purpose, consumed: false },
    orderBy: { createdAt: 'desc' },
  })

  if (!record || record.expiresAt < new Date()) {
    throw new AppError(400, 'OTP is invalid or has expired')
  }

  // Counted before the code is compared, so guesses sent at the same time count too.
  const { count } = await prisma.otpCode.updateMany({
    where: { id: record.id, consumed: false, attempts: { lt: MAX_GUESSES } },
    data: { attempts: { increment: 1 } },
  })
  if (!count) throw new AppError(429, 'Too many wrong codes. Request a new one.')

  const matches = await comparePassword(String(code), record.codeHash)
  if (!matches) throw new AppError(400, 'OTP is invalid or has expired')

  await prisma.otpCode.update({
    where: { id: record.id },
    data: { consumed: true },
  })
}
