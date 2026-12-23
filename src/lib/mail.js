import nodemailer from 'nodemailer'
import { prisma } from './prisma.js'
import { decryptSecret } from './secret.js'
import { AppError } from './http.js'

const SETTINGS_ID = 'default'

export async function getSmtpRecord() {
  return prisma.smtpSettings.findUnique({ where: { id: SETTINGS_ID } })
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

export async function sendMail({ to, subject, text, html, settings }) {
  const record = settings || (await getSmtpRecord())
  assertSmtpReady(record)

  try {
    const transporter = createTransport(record)
    await transporter.sendMail({
      from: record.fromName ? `"${record.fromName}" <${record.fromEmail}>` : record.fromEmail,
      to,
      subject,
      text,
      html,
    })
    return { sent: true }
  } catch (error) {
    console.error('[Yetiwize SMTP]', error.message)
    throw new AppError(400, 'Could not send email with the saved SMTP settings')
  }
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

// The invite is already saved, so a mail problem is reported and not thrown: the owner
// can still pass the link on.
export async function sendStaffInvite(to, storeName, link) {
  const record = await getSmtpRecord()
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
