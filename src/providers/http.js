// How every provider is called. A provider that says no throws a ProviderError with words for the
// settings page. Never put a key, or a whole answer, in one: it is shown and logged.
const TIMEOUT_MS = 10_000

export class ProviderError extends Error {
  // unreachable: nobody knows whether the provider did what it was asked.
  constructor(message, { status, unreachable = false } = {}) {
    super(message)
    Object.assign(this, { status, unreachable })
  }
}

const short = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : '')

// { ok, status, data }. data is null when the answer is not JSON.
export async function call(name, url, { method = 'GET', headers = {}, body } = {}) {
  let res
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    throw new ProviderError(error.name === 'TimeoutError' ? `${name} did not answer in time` : `This server could not reach ${name}`, { unreachable: true })
  }
  const data = await res.json().catch(() => null)
  if (res.status >= 500) throw new ProviderError(`${name} is not available right now`, { status: res.status, unreachable: true })
  return { ok: res.ok, status: res.status, data }
}

export const said = (data) => short(data?.detail ?? data?.message ?? data?.Error ?? data?.error_message)
