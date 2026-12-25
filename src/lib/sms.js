// SMS through EK Message: https://ekmessage.com/docs/send-message
// An admin fills in the account at /admin/settings/sms. Until they have, the EK_MESSAGE_ variables
// of the server count. The key is stored encrypted and stays on the server. Neither it nor a code
// nor a phone number is ever logged.
import { randomInt, randomUUID } from 'node:crypto'
import { AppError } from './http.js'
import { countTry, forgetTries } from './limits.js'
import { requireNepaliMobile } from './phone.js'
import { prisma } from './prisma.js'
import { decryptSecret, encryptSecret } from './secret.js'
import { bool, idList, optionalText } from './validate.js'

const TIMEOUT_MS = 8000
const TRIES = 2
const ID = 'default'

const fromServer = () => ({ key: process.env.EK_MESSAGE_API_KEY?.trim() || '', templateId: process.env.EK_MESSAGE_TEMPLATE_ID?.trim() || '' })
const findRow = () => prisma.smsSettings.findUnique({ where: { id: ID } })

// A key that was encrypted with another secret of the server cannot be read any more.
function readKey(row) {
  try {
    return decryptSecret(row.apiKeyEnc)
  } catch {
    return ''
  }
}

function accountOf(row) {
  const server = fromServer()
  return {
    // Only the server chooses where the key is sent.
    url: process.env.EK_MESSAGE_API_URL || 'https://sms-api.ekrasunya.com/v1/messages',
    enabled: row ? row.enabled : Boolean(server.key),
    key: row?.apiKeyEnc ? readKey(row) : server.key,
    // With the key of the server, its template counts until another one is entered.
    templateId: row?.apiKeyEnc ? row.templateId : row?.templateId || server.templateId,
    senderId: row?.senderId ?? '',
  }
}
const isReady = ({ enabled, key }) => Boolean(enabled && key)
export const smsReady = async () => isReady(accountOf(await findRow()))

// What to do about it, for whoever reads the log.
const advice = {
  NOT_SET_UP: 'SMS is off, or has no API key. Set it up at /admin/settings/integrations',
  INSUFFICIENT_CREDITS: 'top up the balance of the EK Message account: no SMS goes out until then',
  DAILY_SPEND_CAP_EXCEEDED: 'the daily spend limit of the account is reached',
  PROBATION_LIMIT_EXCEEDED: 'the daily limit of a new account is reached',
  PERSONAL_DAILY_LIMIT_EXCEEDED: 'the daily limit of a personal account is reached',
  RECIPIENT_NOT_VERIFIED: 'a new account can only send to numbers verified in the EK Message dashboard',
  KYC_NOT_APPROVED: 'the EK Message account is not approved yet',
  INVALID_API_KEY: 'the API key is wrong',
  API_KEY_REVOKED: 'this API key was revoked. Make a new one',
  API_KEY_SCOPE_DENIED: 'the API key needs the scope messages:send',
  API_KEY_IP_NOT_ALLOWED: 'add the address of this server to the allowlist of the API key',
  TEMPLATE_NOT_FOUND: 'there is no template with this ID in the account',
  TEMPLATE_NOT_APPROVED: 'the template is not approved yet',
  TEMPLATE_VALUES_INVALID: 'the template must have one variable, code, of 6 digits',
  TEMPLATE_REQUIRED: 'this sender ID only sends codes with an approved template. Fill in its ID',
  SENDER_ID_NOT_APPROVED: 'the sender ID is not approved for this account. Correct it, or leave it empty',
  NO_VALID_RECIPIENTS: 'this number cannot get an SMS',
  SKIPPED: 'EK Message left this number out',
  RATE_LIMITED: 'too many requests at once. Try again in a minute',
  SERVICE_UNAVAILABLE: 'EK Message is not available right now. Try again',
  PROVIDER_SEND_FAILED: 'EK Message could not reach the mobile network. Try again',
  TIMEOUT: 'EK Message did not answer in time',
  NO_CONNECTION: 'this server could not reach EK Message',
}
const explain = (problem) => advice[problem] ?? 'EK Message refused it'
const sentence = (words) => `${words[0].toUpperCase()}${words.slice(1)}.`

// With a template they approved, or without one as plain text.
const contentOf = ({ templateId, senderId }, code) => ({
  ...(templateId ? { templateId, variables: { code } } : { text: `Your Yetiwize code is ${code}. Do not share it with anyone.` }),
  ...(senderId && { senderId }),
})

async function post({ url, key }, phone, content, idempotencyKey) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ recipients: [phone], ...content }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const answer = await res.json().catch(() => null)
    if (res.ok) {
      if (answer?.data?.accepted >= 1) return { sent: true }
      // Accepted, but this number was left out. Or not an answer of theirs at all.
      return { sent: false, problem: answer?.data ? 'SKIPPED' : 'UNREADABLE_ANSWER', unsure: !answer?.data }
    }
    const problem = /^[A-Z_]{1,40}$/.test(answer?.code) ? answer.code : `HTTP_${res.status}`
    return { sent: false, problem, unsure: res.status >= 500 && problem !== 'SERVICE_UNAVAILABLE', retry: res.status >= 500 }
  } catch (error) {
    return { sent: false, problem: error.name === 'TimeoutError' ? 'TIMEOUT' : 'NO_CONNECTION', unsure: true, retry: true }
  }
}

// { sent: true } only when EK Message took it. Otherwise { sent: false, problem, unsure }: unsure
// says that the SMS may be on its way all the same. The key makes a second try safe: with the
// same one they never send twice.
export async function sendCodeBySms(phone, code, idempotencyKey) {
  const account = accountOf(await findRow())
  return isReady(account) ? send(account, phone, contentOf(account, code), idempotencyKey) : failed({ sent: false, problem: 'NOT_SET_UP', unsure: false })
}

// Any other text, for lib/sms-news.js. EK Message takes up to 2000 characters.
export async function sendText(phone, text, idempotencyKey) {
  const account = accountOf(await findRow())
  return isReady(account) ? send(account, phone, { text, ...(account.senderId && { senderId: account.senderId }) }, idempotencyKey) : { sent: false }
}

function failed(result) {
  console.error(`[Yetiwize SMS] Not sent: ${result.problem} (${explain(result.problem)})`)
  return result
}

async function send(account, phone, content, idempotencyKey) {
  let result
  for (let n = 1; n <= TRIES; n += 1) {
    const last = await post(account, phone, content, idempotencyKey)
    // One lost answer stays unsure, whatever the next one says.
    result = { ...last, unsure: !last.sent && Boolean(last.unsure || result?.unsure) }
    if (result.sent || !result.retry) break
  }
  const now = new Date()
  // For the settings page. It must not stop an SMS that has gone out.
  // An account that is set up on the server has no row before its first SMS.
  const outcome = result.sent ? { lastSentAt: now, lastError: '', lastErrorAt: null } : { lastError: result.problem, lastErrorAt: now }
  await prisma.smsSettings.upsert({ where: { id: ID }, create: { id: ID, enabled: true, ...outcome }, update: outcome })
    .catch((error) => console.error('[Yetiwize SMS] The result was not saved:', error.message))
  return result.sent ? result : failed(result)
}

// ---- How often a number gets one. Every SMS costs money, whatever it is for.

// Counted in one step, so a double click sends one SMS. Returns what undoes the wait, for an SMS
// that was not sent.
export async function limitSms(phone, minutes) {
  const wait = ['sms-wait', phone]
  try {
    await countTry(wait, 1, minutes)
  } catch (error) {
    if (error.status !== 429) throw error
    const next = new AppError(429, `We just sent a code. You can ask for another one in ${error.retryAfter} seconds.`, 'wait')
    next.retryAfter = error.retryAfter
    throw next
  }
  await countTry(['checkout-send-to', phone], 5, 60)
  await countTry(['checkout-send-day', phone], 10, 24 * 60)
  return () => forgetTries(wait)
}

// ---- The settings page

// What an admin sees. Never the key, only whether there is one.
export async function publicSmsSettings() {
  const row = await findRow()
  const account = accountOf(row)
  return {
    enabled: account.enabled,
    ready: isReady(account),
    hasApiKey: Boolean(account.key),
    // The key was not entered here but is set on the server.
    keyFromServer: Boolean(account.key && !row?.apiKeyEnc),
    templateId: account.templateId,
    senderId: account.senderId,
    news: row?.news ?? [],
    adminPhone: row?.adminPhone ?? '',
    lastSentAt: row?.lastSentAt ?? null,
    lastErrorAt: row?.lastErrorAt ?? null,
    lastError: row?.lastError ? sentence(explain(row.lastError)) : '',
    updatedAt: row?.updatedAt ?? null,
  }
}

// { enabled, apiKey?, templateId, senderId }. An empty apiKey keeps the one that is saved.
export async function saveSmsSettings(body, isNeeded) {
  const row = await findRow()
  const apiKey = optionalText(body.apiKey, 'API key', 300)
  if (apiKey && /\s/.test(apiKey)) throw new AppError(400, 'The API key cannot have spaces in it')
  const templateId = optionalText(body.templateId, 'Template ID', 100) ?? ''
  const senderId = optionalText(body.senderId, 'Sender ID', 11) ?? ''
  const data = { enabled: bool(body.enabled, 'Enabled'), templateId, senderId, apiKeyEnc: apiKey ? encryptSecret(apiKey) : row?.apiKeyEnc ?? '' }
  // Which news also goes out by SMS. What is left out of the body stays.
  if (body.news !== undefined) data.news = idList(body.news, 'News')
  if (body.adminPhone !== undefined) data.adminPhone = body.adminPhone ? requireNepaliMobile(body.adminPhone) : ''
  const ready = isReady(accountOf({ ...row, ...data }))
  if (data.enabled && !ready) throw new AppError(400, 'Enter the API key to turn on SMS')
  if (!ready && (await isNeeded())) throw new AppError(409, 'New customers are verified by SMS. Choose email under Verification before you turn SMS off.', 'sms_in_use')
  // The last error was about the settings from before.
  const saved = { ...data, lastError: '', lastErrorAt: null }
  await prisma.smsSettings.upsert({ where: { id: ID }, create: { id: ID, ...saved }, update: saved })
  return publicSmsSettings()
}

// Sends a made-up code the way shoppers get theirs, so what works here works for them. The saved
// key counts, also while SMS is still off.
export async function sendTestSms(phone) {
  const account = accountOf(await findRow())
  if (!account.key) throw new AppError(400, 'Save the API key first')
  const { sent, unsure, problem } = await send(account, phone, contentOf(account, String(randomInt(1_000_000)).padStart(6, '0')), `test-${randomUUID()}`)
  if (!sent) throw new AppError(400, `${unsure ? 'It is not certain that the SMS went out' : 'The SMS was not sent'}. ${sentence(explain(problem))}`, problem)
}
