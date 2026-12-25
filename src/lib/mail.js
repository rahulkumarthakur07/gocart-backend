import nodemailer from 'nodemailer'
import { prisma } from './prisma.js'
import { decryptSecret } from './secret.js'
import { AppError } from './http.js'
import { accessForStore, getIntegration, serializeIntegration } from './integrations.js'

const SETTINGS_ID = 'default'

export async function getSmtpRecord() {
  return prisma.smtpSettings.findUnique({ where: { id: SETTINGS_ID } })
}

export async function getStoreSmtpRecord(storeId) {
  return prisma.storeSmtp.findUnique({ where: { storeId } })
}

export function parseSmtpBody(body, existing, defaultFromName = 'Yetiwize') {
  const port = Number(body.port ?? existing?.port ?? 587)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError(400, 'SMTP port must be between 1 and 65535')
  }

  const enabled = Boolean(body.enabled)
  const host = String(body.host ?? '').trim()
  const fromEmail = String(body.fromEmail ?? '').trim().toLowerCase()
  const username = String(body.username ?? '').trim()
  const fromName = String(body.fromName ?? defaultFromName).trim() || defaultFromName
  const password = body.password == null ? '' : String(body.password)

  if (enabled && (!host || !fromEmail)) {
    throw new AppError(400, 'Host and from email are required to enable SMTP')
  }
  if (fromEmail && !fromEmail.includes('@')) {
    throw new AppError(400, 'From email is invalid')
  }
  if (enabled && username && !password && !existing?.passwordEnc) {
    throw new AppError(400, 'SMTP password is required')
  }

  return {
    enabled,
    host,
    port,
    secure: Boolean(body.secure),
    username,
    fromEmail,
    fromName,
    password,
  }
}

export function publicSmtpSettings(record) {
  return {
    enabled: Boolean(record?.enabled),
    host: record?.host || '',
    port: record?.port || 587,
    secure: Boolean(record?.secure),
    username: record?.username || '',
    fromEmail: record?.fromEmail || '',
    fromName: record?.fromName || 'Yetiwize',
    hasPassword: Boolean(record?.passwordEnc),
    updatedAt: record?.updatedAt || null,
  }
}

function assertSmtpReady(record) {
  if (!record?.host || !record?.fromEmail) {
    throw new AppError(400, 'Save SMTP host and from email first')
  }
}

function createTransport(record) {
  const password = decryptSecret(record.passwordEnc)
  return nodemailer.createTransport({
    host: record.host,
    port: Number(record.port) || 587,
    secure: Boolean(record.secure),
    auth: record.username
      ? { user: record.username, pass: password }
      : undefined,
  })
}

export async function sendMail({ to, replyTo, subject, text, html, attachments, settings }) {
  const record = settings || (await getSmtpRecord())
  assertSmtpReady(record)

  try {
    const transporter = createTransport(record)
    await transporter.sendMail({
      from: record.fromName ? `"${record.fromName}" <${record.fromEmail}>` : record.fromEmail,
      to,
      replyTo,
      subject,
      text,
      html,
      attachments,
    })
    return { sent: true }
  } catch (error) {
    console.error('[Yetiwize SMTP]', error.message)
    throw new AppError(400, 'Could not send email with the saved SMTP settings')
  }
}

export const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

// The invite is already saved, so a mail problem is reported and not thrown: the owner
// can still pass the link on.
async function storeMailRecord(storeId) {
  if (!storeId) return null
  const storeRecord = await getStoreSmtpRecord(storeId)
  if (!storeRecord?.enabled) return null
  const access = await accessForStore(storeId)
  const item = serializeIntegration(getIntegration('smtp'), access)
  return item.allowed ? storeRecord : null
}

export async function sendStaffInvite(to, storeName, link, storeId) {
  const record = (await storeMailRecord(storeId)) || (await getSmtpRecord())
  if (!record?.enabled) return { sent: false }
  const name = storeName.replace(/\s+/g, ' ')
  try {
    return await sendMail({
      to,
      subject: `${name} invited you to its team on Yetiwize`,
      text: `${name} invited you to help run its store on Yetiwize. Sign in or create an account with this email address, then accept the invite: ${link}`,
      html: `
        <div style="font-family: Outfit, Arial, sans-serif; color: #334155;">
          <p><b>${escapeHtml(name)}</b> invited you to help run its store on Yetiwize.</p>
          <p>Sign in or create an account with this email address, then <a href="${escapeHtml(link)}">accept the invite</a>.</p>
          <p>If you do not know this store, you can ignore this email.</p>
        </div>
      `,
      settings: record,
    })
  } catch {
    return { sent: false }
  }
}

// Through the store's own mail server if it has one, else, or if that one fails, through the
// platform's. Without either nothing is sent.
export async function sendForStore(storeId, message) {
  const records = [await storeMailRecord(storeId), await getSmtpRecord()].filter((record) => record?.enabled)
  for (const settings of records) {
    try {
      return await sendMail({ ...message, settings })
    } catch {
      // sendMail has logged why.
    }
  }
  return { sent: false }
}

// The code to confirm an email address at checkout. It goes nowhere else: not into a log and not
// into an answer of the API. Without a mail server nothing is sent, and { sent: false } says so.
export async function sendCheckoutCode(to, code, minutes) {
  const settings = await getSmtpRecord()
  if (!settings?.enabled) return { sent: false }
  return sendMail({
    to,
    subject: 'Confirm your email to place your order',
    text: `Your Yetiwize checkout code is ${code}. It expires in ${minutes} minutes. Did you not order anything? Then ignore this email.`,
    html: `
      <div style="font-family: Outfit, Arial, sans-serif; color: #334155;">
        <p>Enter this code to place your order:</p>
        <p style="font-size: 28px; font-weight: 600; letter-spacing: 8px; color: #0f172a;">${code}</p>
        <p>It expires in ${minutes} minutes. Did you not order anything? Then ignore this email.</p>
      </div>
    `,
    settings,
  })
}

export async function sendOtpEmail(email, purpose, code) {
  const record = await getSmtpRecord()
  if (!record?.enabled) return { sent: false }

  const action = purpose === 'RESET_PASSWORD' ? 'reset your password' : 'verify your email'
  const subject = purpose === 'RESET_PASSWORD' ? 'Your Yetiwize password reset code' : 'Your Yetiwize verification code'
  const text = `Your Yetiwize code is ${code}. Use it to ${action}. It expires in 10 minutes.`
  const html = `
    <div style="font-family: Outfit, Arial, sans-serif; color: #334155;">
      <p>Your Yetiwize code is:</p>
      <p style="font-size: 28px; font-weight: 600; letter-spacing: 4px; color: #0f172a;">${code}</p>
      <p>Use it to ${action}. It expires in 10 minutes.</p>
    </div>
  `

  await sendMail({ to: email, subject, text, html, settings: record })
  return { sent: true }
}
