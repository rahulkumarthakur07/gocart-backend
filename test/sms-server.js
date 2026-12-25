// EK Message for the tests: it takes every SMS and keeps it. `next` holds what it does with the
// coming requests instead: { status, body }, 'hang' or 'drop'.
import http from 'node:http'

export async function startSmsServer() {
  const inbox = []
  const requests = []
  const batches = new Set()
  const next = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const key = req.headers['idempotency-key']
    requests.push({ method: req.method, url: req.url, headers: req.headers, body })
    const answer = next.shift()
    if (answer === 'drop') return req.socket.destroy()
    // The SMS goes out, but the answer never comes.
    const replayed = batches.has(key)
    if (!answer || answer === 'hang') {
      if (!replayed) inbox.push({ to: body.recipients[0], code: body.variables?.code ?? body.text.match(/\b\d{6}\b/)?.[0], text: body.text, key })
      batches.add(key)
      if (answer === 'hang') return req.socket.destroy()
    }
    res.writeHead(answer?.status ?? 201, { 'Content-Type': 'application/json' })
    res.end(typeof answer?.body === 'string' ? answer.body : JSON.stringify(answer?.body ?? { status: 'success', statusCode: 201, message: 'OK', data: { batchId: 'b', accepted: 1, status: 'QUEUED', replayed, skipped: [] } }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  Object.assign(process.env, {
    EK_MESSAGE_API_URL: `http://127.0.0.1:${server.address().port}/v1/messages`, EK_MESSAGE_API_KEY: 'eksms_test_key', EK_MESSAGE_TEMPLATE_ID: 'template-1',
  })
  return {
    next,
    requests,
    refuse: (status, code) => next.push({ status, body: { status: 'error', statusCode: status, code, message: 'No', data: null } }),
    // Takes out what was sent. An SMS is there before the API answers.
    sms(count = 1) {
      if (inbox.length !== count) throw new Error(`${inbox.length} SMS, not ${count}`)
      return inbox.splice(0)
    },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
