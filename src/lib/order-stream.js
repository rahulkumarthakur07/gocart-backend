// Tells open dashboards about new orders, as server-sent events. The orders are read from the
// database and not passed on in memory: the host may run several processes of this API, and the
// order may have come in at another one. A store only ever gets its own.
//
// This is a courtesy. The order is saved, mailed and in the list whether or not anybody listens.
import { orderCurrencySelect, serializeOrder } from './currency.js'
import { AppError } from './http.js'
import { prisma } from './prisma.js'

const LOOK_EVERY = 3_000
const PING_EVERY = 20_000
// An order can be saved a while after the time it carries, so the last minute is read again and
// again. Each browser gets an order once.
const OVERLAP = 60_000
// The browser then connects again, and its sign-in and permissions are checked again.
const LONGEST = 5 * 60_000
const DAY = 24 * 60 * 60_000
const MOST_PER_STORE = 25
const MOST_ORDERS = 20

const clients = new Set()
let looking = null
let lookAgain = false
let timer = null

const select = {
  id: true, number: true, storeId: true, total: true, createdAt: true, ...orderCurrencySelect,
  address: { select: { name: true } },
  orderItems: { select: { quantity: true } },
}

// Counter sales are left out: the store typed those in itself.
const newOrders = (storeIds, from) => prisma.order.findMany({
  where: { storeId: { in: storeIds }, purchaseId: { not: null }, status: { not: 'AWAITING_PAYMENT' }, createdAt: { gte: from } },
  select,
  orderBy: { createdAt: 'desc' },
  take: 200,
})

function brief(order) {
  const { id, number, total, createdAt, currency, address, orderItems } = serializeOrder(order)
  return { id, number, customer: address.name, items: orderItems.reduce((sum, item) => sum + item.quantity, 0), total, currency, createdAt }
}

// The start of what somebody missed since they were last told something.
function startFrom(since) {
  const time = new Date(String(since)).getTime()
  return Number.isNaN(time) ? null : new Date(Math.max(time, Date.now() - DAY) - OVERLAP)
}

// For a browser behind something that holds streams back. It knows which ones it has shown.
export async function recentOrders(storeId, since) {
  const now = new Date()
  const from = startFrom(since)
  const orders = from ? (await newOrders([storeId], from)).slice(0, MOST_ORDERS) : []
  return { now, orders: orders.reverse().map(brief) }
}

const write = (client, event, data) => client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

function tell(client, orders) {
  for (const order of orders) {
    if (order.storeId !== client.storeId || client.told.has(order.id)) continue
    client.told.add(order.id)
    write(client, 'order', brief(order))
  }
}

async function look() {
  do {
    lookAgain = false
    if (!clients.size) return
    const orders = await newOrders([...new Set([...clients].map(({ storeId }) => storeId))], new Date(Date.now() - OVERLAP))
    orders.reverse()
    for (const client of clients) tell(client, orders)
  } while (lookAgain)
}

// Looks now. Called when this process has saved an order, so its store hears of it at once.
export function lookForOrders() {
  if (looking) {
    lookAgain = true
    return
  }
  looking = look().catch((error) => console.error('[Yetiwize order stream]', error.message)).finally(() => { looking = null })
}

function leave(client) {
  if (!clients.delete(client)) return
  clearInterval(client.ping)
  clearTimeout(client.end)
  if (!clients.size) {
    clearInterval(timer)
    timer = null
  }
}

export async function streamOrders(req, res) {
  const storeId = req.store.id
  if ([...clients].filter((client) => client.storeId === storeId).length >= MOST_PER_STORE) {
    throw new AppError(429, 'Too many open dashboards')
  }
  const from = startFrom(req.query.since)
  const known = (await newOrders([storeId], from ?? new Date(Date.now() - OVERLAP))).slice(0, from ? MOST_ORDERS : undefined)
  if (res.destroyed) return

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    // Asks a proxy in front not to collect the answer first.
    'X-Accel-Buffering': 'no',
  })
  const client = { storeId, res, told: new Set() }
  // The time of the server is what the browser gives back as ?since=.
  const now = () => ({ now: new Date() })
  write(client, 'hello', now())
  // Without ?since= the page has just loaded its list, with these in it.
  if (from) tell(client, known.reverse())
  else for (const { id } of known) client.told.add(id)

  client.ping = setInterval(() => write(client, 'ping', now()), PING_EVERY)
  client.end = setTimeout(() => { leave(client); res.end() }, LONGEST)
  clients.add(client)
  timer ??= setInterval(lookForOrders, LOOK_EVERY)
  for (const each of [client.ping, client.end, timer]) each.unref()
  res.on('close', () => leave(client))
  res.on('error', () => leave(client))
}

// Open streams would keep the server from closing: both start files call this first.
export function endStreams() {
  for (const client of [...clients]) {
    leave(client)
    client.res.end()
  }
}
