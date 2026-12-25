// eSewa, Khalti, Fonepay and Nepal Can Move for the tests, answering as their documentation says.
// `state` is what each payment looks like at the provider: tests change it. No real money, no network.
import { createHmac } from 'node:crypto'
import http from 'node:http'

export const KEYS = { esewa: 'esewa-secret', khalti: 'khalti-secret', fonepay: 'fonepay-secret', ncm: 'ncm-token' }
const hex = (message) => createHmac('sha512', KEYS.fonepay).update(message).digest('hex')

export async function startProviderServer() {
  const requests = []
  const state = { esewa: {}, khalti: {}, fonepay: {}, ncm: {}, down: false }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const { pathname: path, searchParams } = new URL(req.url, 'http://x')
    requests.push({ method: req.method, path, body, auth: req.headers.authorization })
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
    if (state.down) return req.socket.destroy()

    if (path === '/api/epay/transaction/status/') {
      const { product_code, total_amount, transaction_uuid } = Object.fromEntries(searchParams)
      const known = state.esewa[transaction_uuid]
      return send(200, { product_code, transaction_uuid, total_amount: known?.amount ?? Number(total_amount), status: known?.status ?? 'NOT_FOUND', ref_id: known?.ref ?? null })
    }
    if (path.startsWith('/api/v2/epayment') || path.startsWith('/api/merchant-transaction')) {
      if (req.headers.authorization !== `Key ${KEYS.khalti}`) return send(401, { detail: 'Invalid token.', status_code: 401 })
      if (path.endsWith('/initiate/')) {
        const pidx = `pidx${Object.keys(state.khalti).length + 1}`
        state.khalti[pidx] = { pidx, total_amount: body.amount, status: 'Initiated', transaction_id: null, fee: 0, refunded: false }
        return send(200, { pidx, payment_url: `https://test-pay.khalti.com/?pidx=${pidx}`, expires_at: '2027-01-01', expires_in: 1800 })
      }
      if (path.endsWith('/lookup/')) {
        const known = state.khalti[body.pidx]
        return known ? send(['Expired', 'User canceled'].includes(known.status) ? 400 : 200, known) : send(404, { detail: 'Not found.', error_key: 'validation_error' })
      }
      if (path.endsWith('/refund/')) {
        const known = Object.values(state.khalti).find((row) => path.includes(`/${row.transaction_id}/`))
        known.status = 'Refunded'
        return send(200, { detail: 'Transaction refund successful.' })
      }
    }
    if (path.includes('/thirdPartyDynamicQr')) {
      const { prn, merchantCode, dataValidation, amount, remarks1, remarks2 } = body
      const message = path.endsWith('Download') ? [amount, prn, merchantCode, remarks1, remarks2] : [prn, merchantCode]
      if (dataValidation !== hex(message.join(','))) return send(406, { documentation: 'Merchant request Exception', errorCode: 406, message: 'Data Validation Failed' })
      if (path.endsWith('Download')) return send(201, { message: 'successfull', qrMessage: `QR ${prn} ${amount}`, status: 'CREATED', statusCode: 201, success: true })
      return send(200, { fonepayTraceId: 17404, merchantCode, paymentStatus: state.fonepay[prn] ?? 'failed', prn })
    }
    if (path === '/api/v2/branches') return send(200, [{ name: 'TINKUNE', district_name: 'KATHMANDU', areas_covered: 'KOTESHWOR' }, { name: 'POKHARA', district_name: 'KASKI', areas_covered: 'LAKESIDE' }])
    if (req.headers.authorization !== `Token ${KEYS.ncm}`) return send(401, { detail: 'Invalid token.' })
    if (path === '/api/v2/vendor/assigned-branches') return send(200, ['TINKUNE'])
    if (path === '/api/v1/order/create') {
      const orderid = 7000 + Object.keys(state.ncm).length
      state.ncm[orderid] = 'Pickup Order Created'
      return send(200, { Message: 'Order Successfully Created', orderid, delivery_charge: 150 })
    }
    if (path === '/api/v1/orders/statuses') return send(200, { result: Object.fromEntries(body.orders.filter((id) => state.ncm[id]).map((id) => [id, state.ncm[id]])), errors: [] })
    send(404, { detail: 'Not found.' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  Object.assign(process.env, { ESEWA_FORM_URL: url, ESEWA_STATUS_URL: url, KHALTI_API_URL: url, FONEPAY_API_URL: url, NCM_API_URL: url })
  return { requests, state, close: () => { server.close(); server.closeAllConnections() } }
}

// What eSewa adds to the address it sends the browser back to.
export function esewaAnswer({ reference, amount, code = 'EPAYTEST', ref = '000AWEO', key = KEYS.esewa }) {
  const names = 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names'
  const values = { transaction_code: ref, status: 'COMPLETE', total_amount: amount.toFixed(1), transaction_uuid: reference, product_code: code, signed_field_names: names }
  const signature = createHmac('sha256', key).update(names.split(',').map((name) => `${name}=${values[name]}`).join(',')).digest('base64')
  // They write the amount as a number: 1000.0
  const json = JSON.stringify({ ...values, signature }).replace(`"total_amount":"${values.total_amount}"`, `"total_amount":${values.total_amount}`)
  return Buffer.from(json).toString('base64')
}
