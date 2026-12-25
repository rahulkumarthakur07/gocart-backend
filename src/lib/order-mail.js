// Emails about orders. They are sent after the request is answered: a slow or broken mail
// server never stops an order, and a mail that cannot be sent is only logged.
import { paymentText } from './invoice.js'
import { escapeHtml, sendForStore } from './mail.js'
import { prisma } from './prisma.js'
import { trackPath } from './purchases.js'
import { siteUrl } from './site-url.js'
import { optionLabel } from './variants.js'

// The same rules as formatMoney() in the frontend.
export function money(value, { currencySymbol: symbol, currencyDecimalPlaces: places, currencyLocale: locale }) {
  const amount = Number(value.toFixed(places))
  const digits = Number.isInteger(amount) ? 0 : places
  const space = /[\p{L}.]$/u.test(symbol) ? '\u00a0' : ''
  return symbol + space + amount.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

// Each one: who gets it, the subject, the first lines and the button. The mails about a new order
// are in purchase-mail.js. A customer's button opens their order page, which needs no account.
const customer = { to: 'customer', button: 'Track my order', path: '/orders' }
const store = { to: 'store', button: 'Open orders', path: '/store/orders' }
const MAILS = {
  SHIPPED: [{ ...customer, subject: ({ shop }) => `Your order from ${shop} is on its way`, lines: ({ shop }) => [`${shop} has shipped your order.`], tracking: true }],
  OUT_FOR_DELIVERY: [{ ...customer, subject: ({ shop }) => `Your order from ${shop} arrives soon`, lines: ({ shop }) => [`Your order from ${shop} is out for delivery.`], tracking: true }],
  DELIVERED: [{ ...customer, subject: ({ shop }) => `Your order from ${shop} was delivered`, lines: () => ['Your order was marked as delivered. You can now rate the products on your order page.', 'Not received it? Reply to this email to reach the store.'] }],
  cancelledByStore: [{ ...customer, subject: ({ shop }) => `${shop} cancelled your order`, lines: ({ shop }) => [`${shop} had to cancel your order. Reply to this email to ask why.`] }],
  returnRequested: [{ ...store, subject: ({ buyer }) => `${buyer} wants to return an order`, lines: () => ['Approve or decline this return in your dashboard.'], button: 'Open returns', path: '/store/returns' }],
  returnApproved: [{ ...customer, subject: ({ shop }) => `${shop} approved your return`, lines: () => ['Your return was approved. Reply to this email to arrange how the items go back.'] }],
  returnDeclined: [{ ...customer, subject: ({ shop }) => `${shop} declined your return`, lines: () => ['Your return was declined.'] }],
  returnRefunded: [{ ...customer, subject: ({ shop }) => `Your refund from ${shop}`, lines: ({ shop }) => [`${shop} has settled your return.`] }],
  cancelledByCustomer: [
    { ...customer, subject: ({ shop }) => `Your order at ${shop} is cancelled`, lines: () => ['You cancelled this order.'] },
    { ...store, subject: ({ buyer }) => `${buyer} cancelled an order`, lines: ({ buyer }) => [`${buyer} cancelled this order. The items are back in stock.`] },
  ],
}

function compose(mail, order, names, more = []) {
  const { address } = order
  const items = order.orderItems.map((item) => [
    `${item.quantity} × ${item.product.name}${optionLabel(item.color, item.size) ? ` (${optionLabel(item.color, item.size)})` : ''}`,
    money(item.price * item.quantity, order),
  ])
  const sums = [
    order.offerDiscount + order.couponDiscount > 0 && ['Discounts already taken off', money(order.offerDiscount + order.couponDiscount, order)],
    ['Delivery', order.deliveryFee > 0 ? money(order.deliveryFee, order) : 'Free'],
    ['Total', money(order.total, order)],
    ['Payment', paymentText(order)],
  ].filter(Boolean)
  const place = [address.name, address.street, `${address.city}, ${address.state} ${address.zip}`.trim(), address.country, address.phone]
  const carrier = mail.tracking ? [order.courier, order.trackingNumber].filter(Boolean).join(': ') : ''
  const trackingUrl = mail.tracking && order.trackingUrl
  const lines = [...mail.lines(names), ...more]
  const link = siteUrl(mail.to === 'customer' && order.purchase ? trackPath(order.purchase) : mail.path)

  const row = ([label, value]) => `<tr><td style="padding: 6px 0;">${escapeHtml(label)}</td><td style="padding: 6px 0; text-align: right;">${escapeHtml(value)}</td></tr>`
  return {
    text: [
      ...lines,
      carrier ? `Courier: ${carrier}` : null,
      trackingUrl ? `Track it: ${trackingUrl}` : null,
      '',
      `Order ${order.number}`,
      ...[...items, ...sums].map(([label, value]) => `${label}: ${value}`),
      '',
      'Deliver to:',
      ...place,
      '',
      `${mail.button}: ${link}`,
    ].filter((line) => line != null).join('\n'),
    html: `
      <div style="font-family: Outfit, Arial, sans-serif; color: #334155; max-width: 520px;">
        ${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}
        ${carrier ? `<p>Courier: <b>${escapeHtml(carrier)}</b></p>` : ''}
        ${trackingUrl ? `<p><a href="${escapeHtml(trackingUrl)}">Track your parcel</a></p>` : ''}
        <p style="color: #64748b; font-size: 13px;">Order ${escapeHtml(order.number)}</p>
        <table style="width: 100%; border-collapse: collapse; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">${[...items, ...sums].map(row).join('')}</table>
        <p style="color: #64748b; font-size: 13px; margin-bottom: 0;">Deliver to</p>
        <p style="margin-top: 4px;">${place.map(escapeHtml).join('<br>')}</p>
        <p><a href="${escapeHtml(link)}" style="display: inline-block; background: #1e293b; color: #ffffff; padding: 10px 20px; border-radius: 8px; text-decoration: none;">${mail.button}</a></p>
      </div>`,
  }
}

async function deliver(mails, orderId, more) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      orderItems: { include: { product: { select: { name: true } } } },
      address: true,
      user: { select: { name: true, email: true } },
      store: { select: { id: true, name: true, email: true } },
      purchase: { select: { id: true, number: true } },
    },
  })
  if (!order) return
  const names = { shop: order.store.name.replace(/\s+/g, ' '), buyer: order.user.name.replace(/\s+/g, ' ') }
  // The address the shopper confirmed for this order.
  const buyer = order.contactEmail ?? order.user.email
  await Promise.all(mails.map((mail) => {
    const [to, replyTo] = mail.to === 'store' ? [order.store.email, buyer] : [buyer, order.store.email]
    return sendForStore(order.store.id, { to, replyTo, subject: mail.subject(names), ...compose(mail, order, names, more?.(order)) })
  }))
}

// more(order) returns further lines for the top of the mail.
export function mailOrder(event, orderId, more) {
  deliver(MAILS[event], orderId, more).catch((error) => console.error('[Yetiwize order mail]', error.message))
}

// order has its items with their products, and its returns with the newest first.
export function mailReturnRequest(order) {
  const [{ reason, note, items }] = order.returns
  mailOrder('returnRequested', order.id, () => [
    `Items: ${items.map((item) => `${item.quantity} × ${order.orderItems.find(({ id }) => id === item.orderItemId).product.name}`).join(', ')}`,
    `Reason: ${reason.replaceAll('_', ' ').toLowerCase()}${note ? `. ${note}` : ''}`,
  ])
}
