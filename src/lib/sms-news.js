// News by SMS, next to the emails. An admin chooses which: every one costs money, so none is on by
// itself. Like the mails they are sent afterwards, and one that fails is only logged.
import { nepaliMobile } from './phone.js'
import { prisma } from './prisma.js'
import { sendText } from './sms.js'

const order = (words) => ({ to: 'customer', text: ({ number, store }) => words(number, store.name.slice(0, 40)) })
export const NEWS = {
  order_placed: { label: 'Order confirmed', group: 'Customers', ...order((number, shop) => `Yetiwize: we have your order ${number} at ${shop}.`) },
  order_shipped: { label: 'Order shipped', group: 'Customers', to: 'customer', text: ({ number, store, courier, trackingNumber }) => `Yetiwize: ${store.name.slice(0, 40)} has shipped your order ${number}.${trackingNumber ? ` ${courier ? `${courier.slice(0, 30)} ` : ''}no. ${trackingNumber}.` : ''}` },
  order_out: { label: 'Out for delivery', group: 'Customers', ...order((number, shop) => `Yetiwize: your order ${number} from ${shop} arrives soon.`) },
  order_delivered: { label: 'Delivered', group: 'Customers', ...order((number, shop) => `Yetiwize: your order ${number} from ${shop} was delivered.`) },
  order_cancelled: { label: 'Order cancelled', group: 'Customers', ...order((number, shop) => `Yetiwize: your order ${number} from ${shop} was cancelled.`) },
  vendor_new_order: { label: 'New order', group: 'Vendors', to: 'store', text: ({ number, total, currencySymbol }) => `Yetiwize: new order ${number}, ${currencySymbol} ${total}. Open your dashboard to confirm it.` },
  admin_new_store: { label: 'A store applied', group: 'Admins' },
  admin_ticket: { label: 'New support ticket', group: 'Admins' },
}

async function settingsFor(event) {
  const row = await prisma.smsSettings.findUnique({ where: { id: 'default' }, select: { news: true, adminPhone: true, enabled: true } })
  return row?.enabled && row.news.includes(event) ? row : null
}
const log = (error) => console.error('[Yetiwize SMS news]', error.message)

async function deliver(event, orderId) {
  if (!(await settingsFor(event))) return
  const { to, text } = NEWS[event]
  const row = await prisma.order.findUnique({ where: { id: orderId }, include: { address: { select: { phone: true } }, store: { select: { name: true, contact: true } } } })
  // Counter sales are handed over at once.
  if (!row?.purchaseId) return
  const phone = nepaliMobile(to === 'store' ? row.store.contact : row.address.phone)
  // The same key for the same news: it goes out once, whoever asks again.
  if (phone) await sendText(phone, text(row), `${event}-${orderId}`)
}
export function smsNews(event, orderId) {
  deliver(event, orderId).catch(log)
}

async function deliverToAdmin(event, id, text) {
  const settings = await settingsFor(event)
  const phone = nepaliMobile(settings?.adminPhone)
  if (phone) await sendText(phone, `Yetiwize: ${text}`.slice(0, 300), `${event}-${id}`)
}
export function smsAdmin(event, id, text) {
  deliverToAdmin(event, id, text).catch(log)
}
