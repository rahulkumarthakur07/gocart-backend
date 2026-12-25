// The emails about a new order: one to the shopper from Yetiwize with everything they bought, and
// one to each store with its own part. Like in order-mail.js they are sent after the request is
// answered, and one that fails is only logged.
import { thumbOf } from './images.js'
import { addressLines, invoicePdf, longDate, orderPdf, paymentText, sumsOf, totalsOf } from './invoice.js'
import { escapeHtml, getSmtpRecord, sendForStore, sendMail } from './mail.js'
import { money } from './order-mail.js'
import { prisma } from './prisma.js'
import { trackPath } from './purchases.js'
import { apiUrl, siteUrl } from './site-url.js'
import { optionLabel } from './variants.js'

const GREEN = '#15803d'
const SOFT = '#64748b'
const LINE = '#e2e8f0'
const h = escapeHtml

// Uploaded pictures are served by the API.
const pictureUrl = (src) => (/^https?:\/\//.test(src ?? '') ? src : src?.startsWith('/uploads/') ? apiUrl(thumbOf(src)) : null)
const optionOf = (item) => optionLabel(item.color, item.size)
const several = (count, word) => `${count} ${count === 1 ? word : `${word}s`}`
const log = (error) => console.error('[Yetiwize order mail]', error.message)
const oneLine = (value) => value.replace(/\s+/g, ' ')

// Mail programs know tables and inline styles, and little else. A column of at most 600 pixels
// that is as wide as the screen on a phone.
const page = (preview, body) => `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin: 0; padding: 0; background: #f1f5f9;">
<div style="display: none; max-height: 0; overflow: hidden;">${h(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: #f1f5f9;"><tr><td align="center" style="padding: 24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background: #ffffff; border-radius: 12px; font-family: Outfit, Arial, sans-serif; font-size: 15px; line-height: 1.5; color: #334155;">
<tr><td style="padding: 24px 24px 0; font-size: 22px; font-weight: 600; color: #334155;"><span style="color: ${GREEN};">yeti</span>wize<span style="color: ${GREEN};">.</span></td></tr>
<tr><td style="padding: 16px 24px 28px;">${body}</td></tr>
</table>
<p style="font-family: Outfit, Arial, sans-serif; font-size: 12px; color: ${SOFT};">Sent by Yetiwize, <a href="${h(siteUrl())}" style="color: ${SOFT};">${h(siteUrl().replace(/^https?:\/\//, ''))}</a></p>
</td></tr></table>
</body></html>`

const button = (href, label) => `<p style="margin: 20px 0;"><a href="${h(href)}" style="display: inline-block; background: #1e293b; color: #ffffff; padding: 12px 22px; border-radius: 8px; text-decoration: none; font-weight: 500;">${h(label)}</a></p>`
const small = (text) => `<p style="margin: 0; font-size: 13px; color: ${SOFT};">${text}</p>`
const table = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">${rows}</table>`
const sumRow = ([label, value], strong) => `<tr><td style="padding: 4px 0; ${strong ? 'font-weight: 600; color: #0f172a;' : `color: ${SOFT};`}">${h(label)}</td><td align="right" style="padding: 4px 0; ${strong ? 'font-weight: 600; color: #0f172a;' : ''}">${h(value)}</td></tr>`

function itemRow(item, order) {
  const picture = pictureUrl(item.product.images[0])
  const option = optionOf(item)
  return `<tr>
<td width="56" valign="top" style="padding: 8px 12px 8px 0;">${picture ? `<img src="${h(picture)}" width="56" height="56" alt="" style="display: block; border-radius: 8px; background: #f1f5f9; object-fit: contain;">` : ''}</td>
<td valign="top" style="padding: 8px 8px 8px 0;"><span style="font-weight: 500; color: #0f172a;">${h(item.product.name)}</span><br><span style="font-size: 13px; color: ${SOFT};">${option ? `${h(option)}, ` : ''}${item.quantity} × ${h(money(item.price, order))}</span></td>
<td valign="top" align="right" style="padding: 8px 0; white-space: nowrap;">${h(money(item.price * item.quantity, order))}</td></tr>`
}
const itemText = (item, order) => `${item.quantity} × ${item.product.name}${optionOf(item) ? ` (${optionOf(item)})` : ''}, ${money(item.price, order)} each: ${money(item.price * item.quantity, order)}`

const deliverTo = (purchase) => `${small('Deliver to')}<p style="margin: 2px 0 0;">${[purchase.name, ...addressLines(purchase)].map(h).join('<br>')}</p>`

function customerMail(purchase) {
  const { orders, number } = purchase
  const totals = totalsOf(purchase)
  const track = siteUrl(trackPath(purchase))
  const parcels = orders.length > 1 ? `It has products from ${orders.length} stores. Each store handles its own part, so deliveries may arrive separately.` : 'The store will get it ready for you.'
  const storeLink = ({ store }) => siteUrl(`/b/${store.username}`)

  const block = (order) => `
<div style="margin-top: 20px; border: 1px solid ${LINE}; border-radius: 10px; padding: 16px;">
<p style="margin: 0; font-size: 17px; font-weight: 600;"><a href="${h(storeLink(order))}" style="color: ${GREEN}; text-decoration: none;">${h(order.store.name)}</a></p>
${small(`Store order ${h(order.number)}`)}
${small([order.store.email, order.store.contact].filter(Boolean).map(h).join(' · '))}
${order.deliveryEstimate ? small(`Estimated delivery: <b>${h(order.deliveryEstimate)}</b>`) : ''}
<div style="margin: 10px 0; border-top: 1px solid ${LINE}; border-bottom: 1px solid ${LINE};">${table(order.orderItems.map((item) => itemRow(item, order)).join(''))}</div>
${table([...sumsOf(order).map((row) => sumRow(row)), sumRow(['Store total', money(order.total, order)], true)].join(''))}
</div>`

  return {
    subject: `Your Yetiwize order ${number}`,
    text: [
      `Hi ${purchase.name},`,
      '',
      `Thank you for your order. ${parcels}`,
      '',
      `Order: ${number}`,
      `Date: ${longDate(purchase.createdAt)}`,
      `Payment: ${paymentText(orders[0])}`,
      `Track it: ${track}`,
      ...orders.flatMap((order) => [
        '',
        `${order.store.name} (${storeLink(order)})`,
        `Store order: ${order.number}`,
        `Contact: ${[order.store.email, order.store.contact].filter(Boolean).join(', ')}`,
        order.deliveryEstimate ? `Estimated delivery: ${order.deliveryEstimate}` : null,
        ...order.orderItems.map((item) => itemText(item, order)),
        ...sumsOf(order).map(([label, value]) => `${label}: ${value}`),
        `Store total: ${money(order.total, order)}`,
      ]),
      '',
      ...(totals ? ['Your whole order', ...totals.map(([label, value]) => `${label}: ${value}`)] : ['The stores use different currencies, so each has its own total.']),
      '',
      'Deliver to:',
      purchase.name,
      ...addressLines(purchase),
      purchase.phone,
      purchase.email,
    ].filter((line) => line !== null).join('\n'),
    html: page(`Order ${number}, ${several(orders.length, 'store')}`, `
<h1 style="margin: 0 0 8px; font-size: 22px; color: #0f172a;">Thank you, ${h(purchase.name)}</h1>
<p style="margin: 0;">We have your order. ${h(parcels)}</p>
${button(track, 'Track my order')}
${table([['Order', number], ['Date', longDate(purchase.createdAt)], ['Payment', paymentText(orders[0])]].map((row) => sumRow(row)).join(''))}
${orders.map(block).join('')}
<div style="margin-top: 20px;">${totals ? table(totals.map((row, index) => sumRow(row, index === totals.length - 1)).join('')) : small('The stores use different currencies, so each has its own total.')}</div>
<div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid ${LINE};">${deliverTo(purchase)}${small([purchase.phone, purchase.email].map(h).join(' · '))}</div>
<p style="margin: 20px 0 0; font-size: 13px; color: ${SOFT};">Your invoice is attached. Anyone with the tracking link can see this order, so keep this email to yourself.</p>`),
  }
}

// Says nothing about other stores in the same purchase.
function storeMail(purchase, order) {
  const link = siteUrl(`/store/orders?open=${order.id}`)
  const facts = [
    ['Order', order.number],
    ['Date', longDate(order.createdAt)],
    ['Payment', paymentText(order)],
    order.deliveryEstimate && ['Promised delivery', order.deliveryEstimate],
  ].filter(Boolean)
  const units = order.orderItems.reduce((sum, item) => sum + item.quantity, 0)
  return {
    subject: `New order ${order.number} from ${oneLine(purchase.name)}`,
    text: [
      `${purchase.name} has placed an order at ${order.store.name}.`,
      '',
      ...facts.map(([label, value]) => `${label}: ${value}`),
      '',
      ...order.orderItems.map((item) => itemText(item, order)),
      ...sumsOf(order).map(([label, value]) => `${label}: ${value}`),
      `Total: ${money(order.total, order)}`,
      '',
      'Deliver to:',
      purchase.name,
      ...addressLines(purchase),
      purchase.phone,
      purchase.email,
      '',
      `Open the order: ${link}`,
    ].join('\n'),
    html: page(`${several(units, 'item')}, ${money(order.total, order)}`, `
<h1 style="margin: 0 0 8px; font-size: 22px; color: #0f172a;">New order for ${h(order.store.name)}</h1>
<p style="margin: 0;">${h(purchase.name)} has ordered ${several(units, 'item')}.</p>
${button(link, 'Open the order')}
${table(facts.map((row) => sumRow(row)).join(''))}
<div style="margin: 12px 0; border-top: 1px solid ${LINE}; border-bottom: 1px solid ${LINE};">${table(order.orderItems.map((item) => itemRow(item, order)).join(''))}</div>
${table([...sumsOf(order).map((row) => sumRow(row)), sumRow(['Total', money(order.total, order)], true)].join(''))}
<div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid ${LINE};">${deliverTo(purchase)}${small([purchase.phone, purchase.email].map(h).join(' · '))}</div>
<p style="margin: 20px 0 0; font-size: 13px; color: ${SOFT};">Reply to this email to write to your customer.</p>`),
  }
}

// A mail without its PDF is better than none.
async function pdf(filename, make) {
  try {
    return [{ filename, content: await make(), contentType: 'application/pdf' }]
  } catch (error) {
    console.error('[Yetiwize invoice]', error.message)
    return undefined
  }
}

async function toCustomer(purchase) {
  const attachments = await pdf(`invoice-${purchase.number}.pdf`, () => invoicePdf(purchase))
  // From Yetiwize itself. With one store in it a reply goes to that store.
  const replyTo = purchase.orders.length === 1 ? purchase.orders[0].store.email : undefined
  await sendMail({ to: purchase.email, replyTo, attachments, ...customerMail(purchase) })
}

async function toStore(purchase, order) {
  const attachments = await pdf(`order-${order.number}.pdf`, () => orderPdf(purchase, order))
  await sendForStore(order.storeId, { to: order.store.email, replyTo: purchase.email, attachments, ...storeMail(purchase, order) })
}

// purchase is what purchaseFor() gives.
export function mailPurchase(purchase) {
  toCustomer(purchase).catch(log)
  for (const order of purchase.orders) toStore(purchase, order).catch(log)
}

const MOST_LINKS = 20

async function sendLinks(email) {
  const settings = await getSmtpRecord()
  if (!settings?.enabled) return
  const found = await prisma.purchase.findMany({ where: { email }, select: { id: true, number: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: MOST_LINKS })
  if (!found.length) return
  const rows = found.map((purchase) => ({ link: siteUrl(trackPath(purchase)), label: `${purchase.number}, ${longDate(purchase.createdAt)}` }))
  await sendMail({
    to: email,
    subject: 'Your orders on Yetiwize',
    text: ['Open these links to see your orders:', '', ...rows.map(({ link, label }) => `${label}: ${link}`), '', 'Did you not ask for this? Then ignore this email.'].join('\n'),
    html: page('The links to your orders', `
<h1 style="margin: 0 0 8px; font-size: 22px; color: #0f172a;">Your orders</h1>
<p style="margin: 0 0 12px;">Open an order to follow it. This browser then remembers it.</p>
${rows.map(({ link, label }) => `<p style="margin: 6px 0;"><a href="${h(link)}" style="color: ${GREEN};">${h(label)}</a></p>`).join('')}
<p style="margin: 20px 0 0; font-size: 13px; color: ${SOFT};">Did you not ask for this? Then ignore this email.</p>`),
    settings,
  })
}

// For a shopper who has lost their links.
export function mailOrderLinks(email) {
  sendLinks(email).catch(log)
}

