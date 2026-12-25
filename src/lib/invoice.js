// The PDFs of an order: the invoice of a whole purchase for the shopper, and the order slip of
// one store. Both are made from what the database holds, never from what a browser sent.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { money } from './order-mail.js'
import { sharedCurrency } from './purchases.js'
import { siteUrl } from './site-url.js'
import { optionLabel } from './variants.js'

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets')
// It has Latin and Devanagari letters and the signs of the currencies, which the fonts built into
// PDF do not.
const FONT = path.join(assets, 'fonts', 'NotoSansDevanagari-Regular.ttf')
const BOLD = path.join(assets, 'fonts', 'NotoSansDevanagari-SemiBold.ttf')
const LOGO = path.join(assets, 'mark.png')

const INK = '#1e293b'
const SOFT = '#64748b'
const LINE = '#e2e8f0'
const GREEN = '#15803d'
const LEFT = 48
const RIGHT = 547
const WIDTH = RIGHT - LEFT
const BOTTOM = 770
const COLUMNS = { quantity: 330, price: 375, total: 460 }

export const longDate = (date) => `${date.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`
export const addressLines = ({ street, city, state, zip, country }) => [street, [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', '), country]
export const paymentText = ({ paymentMethod }) => ({ COD: 'Cash on delivery', ESEWA: 'eSewa', KHALTI: 'Khalti', FONEPAY: 'Fonepay QR' })[paymentMethod] ?? 'Card'
export const itemsTotal = (order) => order.orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0)

// The lines under the products of one store. Its products are shown at the price that was paid
// for each, with offers taken off, so only the coupon is a line of its own.
export function sumsOf(order) {
  return [
    ['Subtotal', money(itemsTotal(order), order)],
    order.couponDiscount > 0 && ['Coupon', `-${money(order.couponDiscount, order)}`],
    ['Delivery', order.deliveryFee > 0 ? money(order.deliveryFee, order) : 'Free'],
  ].filter(Boolean)
}

// The totals of a purchase, added up the same way. Null when its stores use different currencies.
export function totalsOf(purchase) {
  const currency = sharedCurrency(purchase.orders)
  if (!currency) return null
  const coupons = purchase.orders.reduce((sum, order) => sum + order.couponDiscount, 0)
  const offers = purchase.discount - coupons
  const cancelled = purchase.orders.reduce((sum, order) => sum + (order.status === 'CANCELLED' ? order.total : 0), 0)
  return [
    ['Subtotal', money(purchase.orders.reduce((sum, order) => sum + itemsTotal(order), 0), currency)],
    coupons > 0 && ['Coupon', `-${money(coupons, currency)}`],
    ['Delivery', purchase.deliveryFee > 0 ? money(purchase.deliveryFee, currency) : 'Free'],
    // Not a sum of its own: the prices above are the lower ones.
    offers > 0.0001 && ['Saved with offers', money(offers, currency)],
    ['Grand total', money(purchase.total, currency)],
    // For an invoice that is opened later. The total stays what was ordered.
    cancelled > 0 && ['Cancelled', `-${money(cancelled, currency)}`],
    cancelled > 0 && ['New total', money(purchase.total - cancelled, currency)],
  ].filter(Boolean)
}

async function draw({ title, facts, people, orders, totals, note }) {
  // Loaded on first use, like sharp: an API that never makes a PDF stays small.
  const { default: PDFDocument } = await import('pdfkit')
  const doc = new PDFDocument({ size: 'A4', margin: LEFT, bufferPages: true, info: { Title: `${title} ${facts[0][1]}`, Author: 'Yetiwize' } })
  const chunks = []
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
  doc.registerFont('text', FONT).registerFont('bold', BOLD)

  let y = LEFT
  const height = (value, width, size, font = 'text') => doc.font(font).fontSize(size).heightOfString(String(value), { width })
  // Writes in a box and gives back how tall it was. The page is only turned by room().
  const put = (value, x, width, { size = 9.5, font = 'text', color = INK, align = 'left', at = y } = {}) => {
    const tall = height(value, width, size, font)
    doc.fillColor(color).text(String(value), x, at, { width, align })
    return tall
  }
  const room = (needed) => {
    if (y + needed <= BOTTOM) return
    doc.addPage()
    y = LEFT
  }
  const rule = () => doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.7).strokeColor(LINE).stroke()
  const sum = ([label, value], strong) => {
    room(18)
    const style = strong ? { font: 'bold', size: 11 } : { color: SOFT }
    put(label, 330, 120, style)
    put(value, 420, RIGHT - 420, { ...style, color: INK, align: 'right' })
    y += strong ? 19 : 16
  }

  doc.image(LOGO, LEFT, y, { height: 30 })
  put('Yetiwize', LEFT + 38, 200, { font: 'bold', size: 17, at: y + 2 })
  put(title, 300, RIGHT - 300, { font: 'bold', size: 17, align: 'right', at: y + 2 })
  y += 46
  rule()
  y += 14

  // The facts on the left, who it is for on the right.
  const top = y
  for (const [label, value] of facts) {
    put(label, LEFT, 85, { color: SOFT })
    y += Math.max(put(value, LEFT + 88, 165), 13) + 3
  }
  const factsEnd = y
  y = top
  for (const [index, line] of people.entries()) y += put(line, 320, RIGHT - 320, index ? {} : { font: 'bold', size: 10.5 }) + 2
  y = Math.max(y, factsEnd) + 16

  for (const { heading, details, order } of orders) {
    const describe = (item) => [item.product.name, optionLabel(item.color, item.size)].filter(Boolean).join(' - ')
    // The name of the store is not left alone at the end of a page.
    room(140)
    y += put(heading, LEFT, WIDTH, { font: 'bold', size: 12, color: GREEN }) + 2
    for (const line of details) y += put(line, LEFT, WIDTH, { size: 8.5, color: SOFT }) + 1
    y += 7
    const labels = () => {
      put('Product', LEFT, 260, { size: 8.5, color: SOFT })
      put('Qty', COLUMNS.quantity, 35, { size: 8.5, color: SOFT, align: 'right' })
      put('Price', COLUMNS.price, 80, { size: 8.5, color: SOFT, align: 'right' })
      put('Amount', COLUMNS.total, RIGHT - COLUMNS.total, { size: 8.5, color: SOFT, align: 'right' })
      y += 15
      rule()
      y += 6
    }
    labels()
    for (const item of order.orderItems) {
      const name = describe(item)
      const page = doc.bufferedPageRange().count
      room(height(name, 270, 9.5) + 8)
      if (doc.bufferedPageRange().count > page) labels()
      const tall = put(name, LEFT, 270)
      put(item.quantity, COLUMNS.quantity, 35, { align: 'right' })
      put(money(item.price, order), COLUMNS.price, 80, { align: 'right' })
      put(money(item.price * item.quantity, order), COLUMNS.total, RIGHT - COLUMNS.total, { align: 'right' })
      y += Math.max(tall, 13) + 6
    }
    rule()
    y += 8
    room(70)
    for (const line of sumsOf(order)) sum(line)
    sum([totals ? 'Store total' : 'Total', money(order.total, order)], true)
    y += 14
  }

  if (totals?.length) {
    room(95)
    rule()
    y += 10
    for (const [index, line] of totals.entries()) sum(line, index === totals.length - 1)
    y += 8
  }
  if (note) {
    room(height(note, WIDTH, 8.5) + 4)
    put(note, LEFT, WIDTH, { size: 8.5, color: SOFT })
  }

  const { count } = doc.bufferedPageRange()
  for (let page = 0; page < count; page += 1) {
    doc.switchToPage(page)
    // Below the margin, where a text would start a page of its own.
    doc.page.margins.bottom = 0
    put(siteUrl().replace(/^https?:\/\//, ''), LEFT, 300, { size: 8, color: SOFT, at: 800 })
    put(`Page ${page + 1} of ${count}`, 400, RIGHT - 400, { size: 8, color: SOFT, align: 'right', at: 800 })
  }
  doc.end()
  return done
}

// purchase is what purchaseFor() gives.
export const invoicePdf = (purchase) => draw({
  title: 'Invoice',
  facts: [
    ['Order', purchase.number],
    ['Date', longDate(purchase.createdAt)],
    ['Payment', paymentText(purchase.orders[0])],
  ],
  people: [purchase.name, purchase.email, purchase.phone, ...addressLines(purchase)],
  orders: purchase.orders.map((order) => ({
    heading: order.store.name,
    details: [
      `Store order ${order.number}`,
      [order.store.email, order.store.contact].filter(Boolean).join('  ·  '),
      order.deliveryEstimate && `Estimated delivery: ${order.deliveryEstimate}`,
      order.status === 'CANCELLED' && 'This order was cancelled.',
    ].filter(Boolean),
    order,
  })),
  totals: totalsOf(purchase) ?? [],
  note: totalsOf(purchase) ? null : 'The stores use different currencies, so each has its own total.',
})

// For one store, with nothing about the others: not even that there are any.
export const orderPdf = (purchase, order) => draw({
  title: 'Order',
  facts: [
    ['Order', order.number],
    ['Date', longDate(order.createdAt)],
    ['Payment', paymentText(order)],
    order.deliveryEstimate && ['Delivery', order.deliveryEstimate],
  ].filter(Boolean),
  people: [purchase.name, purchase.email, purchase.phone, ...addressLines(purchase)],
  orders: [{ heading: order.store.name, details: [], order }],
})
