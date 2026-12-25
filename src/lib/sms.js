// SMS through EK Message: https://ekmessage.com/docs/send-message
// The text is a template they approved, with {{code}} in it. The key stays on the server. Neither
// it nor a code nor a phone number is ever logged.
const TIMEOUT_MS = 8000
const TRIES = 2

const settings = () => ({
  url: process.env.EK_MESSAGE_API_URL || 'https://sms-api.ekrasunya.com/v1/messages',
  key: process.env.EK_MESSAGE_API_KEY?.trim(),
  templateId: process.env.EK_MESSAGE_TEMPLATE_ID?.trim(),
})
export const smsReady = () => Boolean(settings().key && settings().templateId)

// What to do about it, for whoever reads the log.
const advice = {
  INSUFFICIENT_CREDITS: 'top up the balance: nobody can order until then',
  DAILY_SPEND_CAP_EXCEEDED: 'the daily spend limit of the account is reached',
  PROBATION_LIMIT_EXCEEDED: 'the daily limit of a new account is reached',
  PERSONAL_DAILY_LIMIT_EXCEEDED: 'the daily limit of a personal account is reached',
  RECIPIENT_NOT_VERIFIED: 'a new account can only send to numbers verified in the EK Message dashboard',
  KYC_NOT_APPROVED: 'the EK Message account is not approved yet',
  INVALID_API_KEY: 'check EK_MESSAGE_API_KEY',
  API_KEY_REVOKED: 'check EK_MESSAGE_API_KEY',
  API_KEY_SCOPE_DENIED: 'the API key needs the scope messages:send',
  API_KEY_IP_NOT_ALLOWED: 'add the address of this server to the allowlist of the API key',
  TEMPLATE_NOT_FOUND: 'check EK_MESSAGE_TEMPLATE_ID',
  TEMPLATE_NOT_APPROVED: 'the template is not approved yet',
  TEMPLATE_VALUES_INVALID: 'the template must have one variable, code, of 6 digits',
}

async function post({ url, key, templateId }, phone, code, idempotencyKey) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ recipients: [phone], templateId, variables: { code } }),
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
  const account = settings()
  if (!account.key || !account.templateId) {
    console.error('[Yetiwize SMS] EK_MESSAGE_API_KEY and EK_MESSAGE_TEMPLATE_ID are not set: nobody can order')
    return { sent: false, problem: 'NOT_SET_UP', unsure: false }
  }
  let result
  for (let n = 1; n <= TRIES; n += 1) {
    const last = await post(account, phone, code, idempotencyKey)
    // One lost answer stays unsure, whatever the next one says.
    result = { ...last, unsure: !last.sent && Boolean(last.unsure || result?.unsure) }
    if (result.sent || !result.retry) break
  }
  if (!result.sent) console.error(`[Yetiwize SMS] Not sent: ${result.problem}${advice[result.problem] ? ` (${advice[result.problem]})` : ''}`)
  return result
}
