// How a new customer proves who they are: with a code by email or by SMS. Admins choose it at
// /admin/settings/verification, and the API holds every registration to it.
import { AppError } from './http.js'
import { getSmtpRecord } from './mail.js'
import { prisma } from './prisma.js'
import { smsReady } from './sms.js'

const ID = 'default'

export async function registrationMethod(client = prisma) {
  return (await client.verificationSettings.findUnique({ where: { id: ID } }))?.registrationMethod ?? 'EMAIL'
}

export async function verificationSettings() {
  const [method, sms, smtp] = await Promise.all([registrationMethod(), smsReady(), getSmtpRecord()])
  return { registrationMethod: method, smsReady: sms, emailReady: Boolean(smtp?.enabled) }
}

export async function saveVerification(body) {
  const { registrationMethod: method } = body
  if (!['EMAIL', 'SMS'].includes(method)) throw new AppError(400, 'Choose email or SMS')
  if (method === 'SMS' && !(await smsReady())) throw new AppError(409, 'Set up SMS and turn it on before you choose it', 'sms_not_ready')
  const data = { registrationMethod: method }
  await prisma.verificationSettings.upsert({ where: { id: ID }, create: { id: ID, ...data }, update: data })
  return verificationSettings()
}
