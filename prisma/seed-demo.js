// Two demo stores for trying things out on this machine: General Footwear and Urban Wear, with
// about 30 days of made-up trade. The people, orders and tickets are invented. Run it again to start
// them over with today as the last day: it replaces these two stores and their shoppers, also what
// was ordered there while testing, and leaves every other store alone.
//   npm run db:seed:demo
// It never runs in production: the passwords below are known to everybody.
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { drawLogo, drawProduct } from './demo-pictures.js'

const prisma = new PrismaClient()
const here = path.dirname(fileURLToPath(import.meta.url))

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const DAYS = 30
const VENDOR_PASSWORD = 'Vendor123!'
const SHOPPER_PASSWORD = 'Customer123!'
// Nobody receives mail at example.com.
const SHOPPERS = '@demo.example.com'
const SHOP_MAIL = '@demo-stores.example.com'

const now = new Date()
// Midnight in Nepal, which is 5:45 ahead.
const NEPAL = 5.75 * HOUR
const today = new Date(Math.floor((now.getTime() + NEPAL) / DAY) * DAY - NEPAL)
const start = new Date(today.getTime() - (DAYS - 1) * DAY)
const daysAgo = (days, hour = 11) => new Date(today.getTime() - days * DAY + hour * HOUR)

// The same trade every time, apart from the dates.
let state = 20261226
function random() {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const between = (low, high) => low + Math.floor(random() * (high - low + 1))
const pick = (list) => list[Math.floor(random() * list.length)]
const chance = (share) => random() < share
function weighted(list, weight) {
  let left = random() * list.reduce((sum, row) => sum + weight(row), 0)
  for (const row of list) if ((left -= weight(row)) < 0) return row
  return list.at(-1)
}
const later = (date, from, to) => new Date(date.getTime() + from + random() * (to - from))
const money = (value) => Math.round(value * 100) / 100

const MEN = ['39', '40', '41', '42', '43', '44']
const WOMEN = ['36', '37', '38', '39', '40']
const KIDS = ['30', '31', '32', '33', '34']
const WEAR = ['S', 'M', 'L', 'XL']
const WAIST = ['30', '32', '34', '36']

// [name, category, shape, color, list price, price, sizes, how often it sells, description]
const STORES = [
  {
    username: 'general-footwear', name: 'General Footwear', letters: 'GF', color: '#92400e', background: '#fef3e2',
    description: 'A growing footwear store selling casual shoes, sneakers, formal shoes, sandals and other footwear.',
    owner: { name: 'Ramesh Shrestha', email: 'generalfootwear@gocart.local' },
    address: 'Bagbazar, Kathmandu 44600, Nepal', contact: '+977 9800200001', latitude: 27.7056, longitude: 85.3188,
    deliveryFee: 100, freeDeliveryFrom: 4000, deliveryEstimate: '1–3 business days', since: 62,
    // Growing: the last week is about twice as busy as the first.
    perDay: 4.6, growth: 0.9, prefix: 'GF',
    plans: [{ id: 'growth', from: 47, to: 17 }, { id: 'growth', from: 17, to: -13, isRenewal: true }],
    products: [
      ["Men's Casual Sneakers", 'Sneakers', 'sneaker', '#475569', 3200, 2650, MEN, 14, 'Everyday sneakers with a padded collar and a rubber sole.'],
      ["Women's Running Shoes", 'Sports Shoes', 'sneaker', '#db2777', 4200, 3490, WOMEN, 12, 'Light running shoes with a breathable mesh upper and a cushioned heel.'],
      ['Classic Formal Shoes', 'Formal Shoes', 'formal', '#1f2937', 4800, 3990, MEN, 9, 'Lace-up formal shoes for the office and for weddings.'],
      ['Leather Sandals', 'Sandals & Slippers', 'sandal', '#78350f', 2200, 1790, MEN, 6, 'Leather straps on a soft sole, for warm days.'],
      ['Sports Shoes', 'Sports Shoes', 'sneaker', '#2563eb', 3900, 3250, MEN, 11, 'For the gym, a run or a game of futsal.'],
      ['High-Top Sneakers', 'Sneakers', 'hightop', '#dc2626', 3800, 3190, MEN, 8, 'High-top canvas sneakers that hold the ankle.'],
      ["Women's Casual Flats", "Women's Shoes", 'flat', '#be185d', 1900, 1490, WOMEN, 9, 'Soft flats that go with a kurta or with jeans.'],
      ["Men's Loafers", 'Formal Shoes', 'loafer', '#7c2d12', 3600, 2990, MEN, 7, 'Slip-on loafers with a stitched front.'],
      ["Kids' School Shoes", "Kids' Shoes", 'formal', '#0f172a', 1800, 1450, KIDS, 10, 'Black school shoes that take a beating.'],
      ['Summer Slippers', 'Sandals & Slippers', 'slipper', '#0891b2', 750, 550, MEN, 5, 'Quick-drying slippers for home and the bathroom.'],
      ["Women's White Sneakers", 'Sneakers', 'sneaker', '#cbd5e1', 3400, 2790, WOMEN, 13, 'Plain white sneakers that go with everything.'],
      ["Women's Block Heel Sandals", "Women's Shoes", 'sandal', '#9d174d', 2900, 2390, WOMEN, 5, 'Sandals with a low, steady heel for parties.'],
      ["Men's Trekking Shoes", 'Sports Shoes', 'hightop', '#4d7c0f', 6500, 5490, MEN, 6, 'Ankle-high shoes with a deep profile for the hills.'],
      ["Kids' Velcro Sneakers", "Kids' Shoes", 'sneaker', '#f59e0b', 1950, 1590, KIDS, 6, 'Sneakers that children close by themselves.'],
      ['Brown Derby Shoes', 'Formal Shoes', 'formal', '#92400e', 5200, 4390, MEN, 4, 'Brown derby shoes with a cushioned insole.'],
      ['Slip-On Canvas Shoes', 'Sneakers', 'loafer', '#0f766e', 1900, 1550, MEN, 8, 'Canvas shoes without laces.'],
      ["Women's Ankle Boots", "Women's Shoes", 'hightop', '#57534e', 5200, 4290, WOMEN, 5, 'Warm ankle boots for the winter in Kathmandu.'],
      ['Winter Indoor Slippers', 'Sandals & Slippers', 'slipper', '#7c3aed', 950, 720, WOMEN, 7, 'Lined slippers for cold floors.'],
    ],
  },
  {
    username: 'urban-wear', name: 'Urban Wear', letters: 'UW', color: '#1e3a8a', background: '#eef2ff',
    description: "A growing fashion store selling men's and women's clothing, casual wear and everyday fashion essentials.",
    owner: { name: 'Sabina Gurung', email: 'urbanwear@gocart.local' },
    address: 'Lakeside, Pokhara 33700, Nepal', contact: '+977 9800200002', latitude: 28.2096, longitude: 83.9586,
    deliveryFee: 120, freeDeliveryFrom: 3000, deliveryEstimate: '2–4 business days', since: 34,
    perDay: 7.4, growth: 0.35, prefix: 'UW',
    // Bigger, with a period that ends in a few days.
    plans: [{ id: 'business', from: 25, to: -5 }],
    products: [
      ["Men's Oversized T-Shirt", 'T-Shirts & Tops', 'tshirt', '#334155', 1300, 990, WEAR, 15, 'Heavy cotton with dropped shoulders.'],
      ["Women's Casual T-Shirt", 'T-Shirts & Tops', 'tshirt', '#ec4899', 1100, 850, WEAR, 12, 'A soft cotton T-shirt with a regular fit.'],
      ["Men's Slim Fit Jeans", 'Jeans & Pants', 'pants', '#1d4ed8', 2900, 2390, WAIST, 11, 'Slim jeans with a little stretch.'],
      ["Women's Wide-Leg Jeans", 'Jeans & Pants', 'wide', '#3b82f6', 3100, 2590, WAIST, 10, 'High waist and a wide leg.'],
      ['Cotton Hoodie', 'Hoodies & Jackets', 'hoodie', '#15803d', 2800, 2290, WEAR, 14, 'A brushed cotton hoodie with a front pocket.'],
      ['Casual Sweatshirt', 'Hoodies & Jackets', 'hoodie', '#a16207', 2300, 1890, WEAR, 9, 'A plain sweatshirt for every day.'],
      ["Women's Summer Dress", 'Dresses', 'dress', '#f97316', 2600, 2150, WEAR, 5, 'A light dress with a gathered waist.'],
      ["Men's Formal Shirt", 'Shirts', 'shirt', '#0ea5e9', 2100, 1750, WEAR, 8, 'A crease-resistant shirt for the office.'],
      ["Women's Jacket", 'Hoodies & Jackets', 'jacket', '#9f1239', 4500, 3790, WEAR, 10, 'A padded jacket for cold mornings.'],
      ["Men's Cargo Pants", 'Jeans & Pants', 'cargo', '#4d7c0f', 2700, 2250, WAIST, 9, 'Loose pants with pockets on the legs.'],
      ['Traditional Kurta', 'Traditional Wear', 'kurta', '#b91c1c', 2900, 2450, WEAR, 6, 'A cotton kurta for festivals and family days.'],
      ["Women's Casual Top", 'T-Shirts & Tops', 'top', '#8b5cf6', 1400, 1150, WEAR, 9, 'A loose top with short sleeves.'],
      ["Men's Denim Jacket", 'Hoodies & Jackets', 'jacket', '#1e40af', 3900, 3290, WEAR, 7, 'A classic denim jacket.'],
      ['Checked Flannel Shirt', 'Shirts', 'shirt', '#b45309', 2000, 1650, WEAR, 8, 'Warm flannel, open or buttoned.'],
      ["Women's Kurta Set", 'Traditional Wear', 'kurta', '#0f766e', 3800, 3190, WEAR, 7, 'Kurta and trousers with a printed border.'],
      ['Jogger Pants', 'Jeans & Pants', 'pants', '#6b7280', 1900, 1550, WAIST, 10, 'Soft joggers with a drawstring.'],
      ["Women's Party Dress", 'Dresses', 'dress', '#4c1d95', 4200, 3490, WEAR, 3, 'A long dress for weddings and parties.'],
      ['Polo T-Shirt', 'T-Shirts & Tops', 'tshirt', '#0f766e', 1500, 1190, WEAR, 10, 'A polo with a soft collar.'],
      ['Long Sleeve Thermal Top', 'T-Shirts & Tops', 'top', '#475569', 1200, 950, WEAR, 11, 'Thin and warm, to wear under a jacket.'],
    ],
  },
]

const FIRST = ['Aarav', 'Asmita', 'Bibek', 'Bimala', 'Deepak', 'Dipika', 'Ganesh', 'Gita', 'Hari', 'Isha', 'Kiran', 'Kopila', 'Laxmi', 'Manish', 'Mina', 'Nabin', 'Nisha', 'Prakash', 'Pratima', 'Rajan', 'Ritika', 'Roshan', 'Sagar', 'Sarita', 'Sunil', 'Sushma', 'Umesh', 'Yamuna']
const LAST = ['Adhikari', 'Bhandari', 'Chaudhary', 'Dahal', 'Gurung', 'Karki', 'Khadka', 'Lama', 'Magar', 'Maharjan', 'Poudel', 'Rai', 'Shakya', 'Sharma', 'Shrestha', 'Tamang', 'Thapa', 'Yadav']
const PLACES = [
  { city: 'Kathmandu', state: 'Bagmati', zip: '44600', streets: ['Baneshwor', 'Kalanki', 'Maharajgunj', 'Koteshwor', 'Chabahil'], weight: 40 },
  { city: 'Lalitpur', state: 'Bagmati', zip: '44700', streets: ['Jawalakhel', 'Kupondole', 'Satdobato'], weight: 18 },
  { city: 'Bhaktapur', state: 'Bagmati', zip: '44800', streets: ['Suryabinayak', 'Thimi'], weight: 8 },
  { city: 'Pokhara', state: 'Gandaki', zip: '33700', streets: ['Lakeside', 'Chipledhunga', 'Bagar'], weight: 14 },
  { city: 'Chitwan', state: 'Bagmati', zip: '44200', streets: ['Narayangadh', 'Ratnanagar'], weight: 7 },
  { city: 'Butwal', state: 'Lumbini', zip: '32907', streets: ['Traffic Chowk', 'Golpark'], weight: 6 },
  { city: 'Biratnagar', state: 'Koshi', zip: '56613', streets: ['Traffic Chowk', 'Bargachhi'], weight: 5 },
  { city: 'Dharan', state: 'Koshi', zip: '56700', streets: ['Bhanu Chowk', 'Putali Line'], weight: 4 },
]
const REVIEWS = {
  5: ['Fits as expected and looks like the picture.', 'Very good quality for the price.', 'Came in two days. I will order again.'],
  4: ['Good, but the box was a little bent.', 'Nice. Take one size up.'],
  3: ['It is fine. The color is darker than in the picture.'],
}
const FLOW = ['ORDER_PLACED', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']

function assertLocalDatabase() {
  let host = ''
  try {
    host = new URL(process.env.DATABASE_URL).hostname
  } catch {
    // An unreadable URL is not a local one.
  }
  if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error('Refusing to seed: the demo stores are only for a database on this machine')
  }
}

function makeShoppers() {
  const names = FIRST.flatMap((first) => LAST.map((last) => [first, last]))
  return Array.from({ length: 150 }, (_, n) => {
    const [first, last] = names.splice(Math.floor(random() * names.length), 1)[0]
    const place = weighted(PLACES, (row) => row.weight)
    // The first one is documented, to sign in with. A third has an account, the others are guests.
    const member = n === 0 || chance(0.35)
    return {
      userId: `demo-shopper-${n + 1}`, addressId: `demo-shopper-${n + 1}-home`, member, since: null,
      name: `${first} ${last}`, email: n === 0 ? `customer${SHOPPERS}` : `${first}.${last}`.toLowerCase() + SHOPPERS,
      // Numbers that start with 98002 are easy to tell from real ones.
      phone: `+977 98002${String(n + 10001)}`,
      home: { street: `${pick(place.streets)}-${between(1, 32)}`, city: place.city, state: place.state, zip: place.zip, country: 'Nepal' },
      loyalty: 1 / (1 + n * 0.03),
    }
  })
}

// Everything that happened in the stores, as rows for the database.
function trade(stores, currency) {
  const shoppers = makeShoppers()
  const rows = { purchases: [], orders: [], items: [], events: [], movements: [], ratings: [], returns: [], returnItems: [], visits: [] }
  const products = stores.flatMap((store) => store.items)
  const total = (product) => product.variants.reduce((sum, variant) => sum + variant.quantity, 0)
  const move = (product, variant, type, change, createdAt, orderId = null) => {
    variant.quantity += change
    rows.movements.push({ productId: product.id, orderId, type, change, quantityAfter: total(product), variant: variant.size, createdAt })
  }
  // Goods that come later: from a supplier, or back from a customer.
  const due = []
  const settle = (until) => {
    due.sort((a, b) => a.at - b.at)
    while (due.length && due[0].at <= until) {
      const row = due.shift()
      move(row.product, row.variant, row.type, row.change, row.at, row.orderId)
      if (row.type === 'ADJUSTMENT') row.product.waiting = false
    }
  }
  for (const product of products) {
    for (const variant of product.variants) move(product, variant, 'ADJUSTMENT', Math.max(2, Math.round(product.weight / 2.2)), new Date(start.getTime() + 8 * HOUR))
  }

  // One part of a purchase, from one store.
  const orderFrom = (store, at, purchaseId, shopper) => {
    const lines = []
    for (let left = chance(0.72) ? 1 : 2; left; left -= 1) {
      const open = store.items.filter((product) => total(product) > 0 && !lines.some((line) => line.product === product))
      if (!open.length) break
      const product = weighted(open, (row) => row.weight)
      const variant = pick(product.variants.filter(({ quantity }) => quantity > 0))
      lines.push({ product, variant, quantity: product.price < 1600 && variant.quantity > 1 && chance(0.2) ? 2 : 1 })
    }
    if (!lines.length) return null
    const subtotal = money(lines.reduce((sum, { product, quantity }) => sum + product.price * quantity, 0))
    const deliveryFee = subtotal >= store.freeDeliveryFrom ? 0 : store.deliveryFee
    const order = {
      id: randomUUID(), purchaseId, storeId: store.id, userId: shopper.userId, addressId: shopper.addressId, contactEmail: shopper.email,
      paymentMethod: 'COD', isPaid: false, status: 'ORDER_PLACED', createdAt: at, updatedAt: at,
      currencyCode: currency.code, currencySymbol: currency.symbol, currencyDecimalPlaces: currency.decimalPlaces, currencyLocale: currency.locale,
      subtotal, deliveryFee, total: money(subtotal + deliveryFee), returnDays: 7, refunded: 0, deliveryEstimate: store.deliveryEstimate,
      deliveredAt: null, courier: null, trackingNumber: null,
    }
    rows.orders.push(order)
    for (const { product, variant, quantity } of lines) {
      rows.items.push({ orderId: order.id, productId: product.id, quantity, price: product.price, originalPrice: product.price, variantId: variant.id, size: variant.size, image: product.image })
      move(product, variant, 'SALE', -quantity, at, order.id)
      // Popular products are ordered again before they are gone.
      if (!product.waiting && total(product) <= product.lowStockThreshold && product.weight > 4) {
        product.waiting = true
        const arrives = later(at, 1.5 * DAY, 4 * DAY)
        for (const each of product.variants) due.push({ at: arrives, product, variant: each, type: 'ADJUSTMENT', change: Math.max(2, Math.round(product.weight / 2.5)) })
      }
    }
    return { order, lines, store, shopper }
  }

  const placed = []
  for (let n = 0; n < DAYS; n += 1) {
    const day = new Date(start.getTime() + n * DAY)
    const weekday = new Date(day.getTime() + NEPAL).getUTCDay()
    // Friday and Saturday are busy, Sunday and Monday quiet, and some days nothing goes right.
    const mood = [0.7, 0.65, 0.9, 1, 1.1, 1.45, 1.6][weekday] * (chance(0.12) ? 0.3 : 0.75 + random() * 0.5)
    const moments = stores.flatMap((store) => Array.from({ length: Math.round(store.perDay * mood * (1 + (store.growth * n) / DAYS)) }, () => ({ store, at: later(day, 8 * HOUR, 22 * HOUR) })))
    for (const { store, at } of moments.filter((row) => row.at < now).sort((a, b) => a.at - b.at)) {
      settle(at)
      const shopper = weighted(shoppers, (row) => row.loyalty)
      const purchaseId = randomUUID()
      // Some carts hold products of both stores: one purchase, and an order for each store.
      const from = chance(0.08) ? stores : [store]
      const parts = from.map((each) => orderFrom(each, at, purchaseId, shopper)).filter(Boolean)
      if (!parts.length) continue
      shopper.since ??= at
      const sum = (field) => money(parts.reduce((value, { order }) => value + order[field], 0))
      rows.purchases.push({ id: purchaseId, checkoutId: `demo-${purchaseId}`, userId: shopper.userId, name: shopper.name, email: shopper.email, phone: shopper.phone, ...shopper.home, byGuest: !shopper.member, subtotal: sum('subtotal'), discount: 0, deliveryFee: sum('deliveryFee'), total: sum('total'), createdAt: at })
      placed.push(...parts)
      const visitorId = randomUUID()
      for (const { store: { id: storeId }, lines } of parts) rows.visits.push({ storeId, visitorId, day: visitDay(at), productId: null }, ...lines.map(({ product }) => ({ storeId, visitorId, day: visitDay(at), productId: product.id })))
    }
    // Everyone who only looked.
    for (const store of stores) {
      for (let v = between(14, 30) + Math.round(store.perDay * mood * 9); v; v -= 1) {
        const visitorId = randomUUID()
        const at = later(day, 8 * HOUR, 22 * HOUR)
        if (at > now) continue
        rows.visits.push({ storeId: store.id, visitorId, day: visitDay(at), productId: null })
        if (chance(0.65)) rows.visits.push({ storeId: store.id, visitorId, day: visitDay(at), productId: weighted(store.items, (row) => row.weight).id })
      }
    }
  }
  settle(now)

  // How far each order got. Old ones are finished. The newest of each store are spread over the
  // steps, so that every status is there on any day.
  const step = (order, status, at) => {
    rows.events.push({ orderId: order.id, status, createdAt: at })
    Object.assign(order, { status, updatedAt: at })
  }
  for (const store of stores) {
    const list = placed.filter((row) => row.store === store).sort((a, b) => b.order.createdAt - a.order.createdAt)
    for (const [index, { order, lines, shopper }] of list.entries()) {
      const at = order.createdAt
      step(order, 'ORDER_PLACED', at)
      const last = index < 14 ? Math.floor(index / 2.4) : FLOW.length - 1
      if (index === 3 || (index > 14 && chance(0.075))) {
        const cancelled = new Date(Math.min(later(at, 20 * MINUTE, 10 * HOUR), now - MINUTE))
        step(order, 'CANCELLED', cancelled)
        for (const { product, variant, quantity } of lines) move(product, variant, 'CANCEL_RESTOCK', quantity, cancelled, order.id)
        continue
      }
      // Up to four days for all steps, or the time there has been since.
      const whole = Math.min((1.2 + random() * 2.6) * DAY, (now - at) * 0.95)
      for (let n = 1; n <= last; n += 1) {
        const when = new Date(at.getTime() + whole * (n / (FLOW.length - 1)))
        step(order, FLOW[n], when)
        if (FLOW[n] === 'SHIPPED') Object.assign(order, { courier: pick(['Nepal Can Move', 'Pathao', 'Shop rider']), trackingNumber: `${store.prefix}${100000 + rows.events.length}` })
        if (FLOW[n] === 'DELIVERED') Object.assign(order, { deliveredAt: when, isPaid: true })
      }
      if (!order.deliveredAt) continue
      const [{ product, variant, quantity }] = lines
      const back = later(order.deliveredAt, 0.5 * DAY, 3 * DAY)
      if (chance(0.045) && back < now) {
        const refundAmount = money(product.price * quantity)
        const id = randomUUID()
        rows.returns.push({ id, orderId: order.id, reason: 'CHANGED_MIND', note: 'The size does not fit.', status: 'REFUNDED', reply: 'Received, thank you.', refundAmount, restocked: true, createdAt: new Date(back - 6 * HOUR), updatedAt: back })
        rows.returnItems.push({ returnId: id, orderId: order.id, productId: product.id, quantity })
        Object.assign(order, { refunded: refundAmount, updatedAt: back })
        move(product, variant, 'RETURN_RESTOCK', quantity, back, order.id)
      } else if (chance(0.3) && back < now) {
        const rating = weighted([[5, 6], [4, 3], [3, 1]], (row) => row[1])[0]
        rows.ratings.push({ userId: shopper.userId, productId: product.id, orderId: order.id, rating, review: pick(REVIEWS[rating]), createdAt: back, updatedAt: back })
      }
    }
  }
  // Cancelled orders and returns came back in between: put in order, and count the stock again.
  rows.movements.sort((a, b) => a.createdAt - b.createdAt)
  const counted = new Map()
  for (const row of rows.movements) {
    row.quantityAfter = (counted.get(row.productId) ?? 0) + row.change
    counted.set(row.productId, row.quantityAfter)
  }
  rows.events.sort((a, b) => a.createdAt - b.createdAt)
  return { ...rows, shoppers: shoppers.filter((row) => row.since), total }
}
const visitDay = (at) => new Date(at.toISOString().slice(0, 10))

const tickets = (store, owner, admin) => {
  const support = { author: admin?.name ?? 'Yetiwize support', authorId: admin?.id ?? null, fromSupport: true }
  const seller = { author: owner.name, authorId: owner.id, fromSupport: false }
  const row = (subject, category, status, days, messages) => ({
    storeId: store.id, openedById: owner.id, assignedToId: status === 'OPEN' ? null : admin?.id ?? null, subject, category, status,
    unreadByAdmin: status === 'OPEN', unreadByStore: status === 'WAITING_FOR_VENDOR', createdAt: daysAgo(days), updatedAt: new Date(daysAgo(days).getTime() + (messages.length - 1) * 3 * HOUR),
    messages: { create: messages.map(([from, body, event], n) => ({ ...(from === 'us' ? support : seller), body: body ?? '', event: event ?? null, createdAt: new Date(daysAgo(days).getTime() + n * 3 * HOUR) })) },
  })
  return store.prefix === 'GF' ? [
    row('How do I add half sizes?', 'PRODUCTS', 'RESOLVED', 19, [['me', 'Some of my shoes come in 41.5. Can I add that size?'], ['us', 'Yes. Open the product, choose Sizes and type 41.5. It shows up in the shop at once.'], ['me', 'Works, thank you.'], ['us', null, 'RESOLVED']]),
    row('My logo is cut off on the store page', 'TECHNICAL', 'WAITING_FOR_VENDOR', 4, [['me', 'The letters at the side of my logo are missing.'], ['us', 'Please send us the picture you uploaded, then we have a look.', null]]),
    row('I would like to connect a courier', 'ORDERS', 'OPEN', 1, [['me', 'Which details do I need from the courier before I can book parcels here?']]),
  ] : [
    row('Invoice for my Business plan', 'BILLING', 'CLOSED', 21, [['me', 'I need an invoice for my accountant.'], ['us', 'We sent it to your email address.'], ['us', null, 'CLOSED']]),
    row('Import stops at row 40', 'PRODUCTS', 'IN_PROGRESS', 2, [['me', 'My price list stops at row 40 with an error about the size.'], ['us', 'Thank you, we are looking into it.']]),
  ]
}

async function clear(tx) {
  const mine = { email: { endsWith: SHOPPERS } }
  for (const { username, owner } of STORES) {
    const taken = await tx.store.findUnique({ where: { username }, include: { user: true } })
    if (!taken) continue
    if (taken.user.email !== owner.email) throw new Error(`The store name ${username} belongs to another account`)
    const purchases = await tx.order.findMany({ where: { storeId: taken.id, purchaseId: { not: null } }, select: { purchaseId: true } })
    await tx.rating.deleteMany({ where: { product: { storeId: taken.id } } })
    await tx.order.deleteMany({ where: { storeId: taken.id } })
    await tx.purchase.deleteMany({ where: { id: { in: purchases.map(({ purchaseId }) => purchaseId) }, orders: { none: {} } } })
    await tx.store.delete({ where: { id: taken.id } })
  }
  // Fails, and changes nothing, if a demo shopper has since ordered from another store.
  await tx.user.deleteMany({ where: mine })
}

async function seed(tx) {
  await clear(tx)
  const currency = await tx.currency.upsert({ where: { code: 'NPR' }, update: {}, create: { code: 'NPR', name: 'Nepalese Rupee', symbol: 'Rs' } })
  const money = await tx.currency.findFirst({ where: { isDefault: true } }) ?? currency
  const plans = new Map((await tx.plan.findMany()).map((plan) => [plan.id, plan]))
  const admin = await tx.user.findFirst({ where: { role: 'ADMIN' }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const password = await bcrypt.hash(VENDOR_PASSWORD, 10)

  const stores = []
  for (const row of STORES) {
    const { owner, prefix, username } = row
    const image = (file) => `/uploads/demo/${username}/${file}.webp`
    const createdAt = daysAgo(row.since)
    const data = { name: owner.name, password, role: 'VENDOR', emailVerified: true, phone: row.contact }
    const user = await tx.user.upsert({ where: { email: owner.email }, update: data, create: { email: owner.email, ...data, createdAt } })
    const current = row.plans.at(-1)
    const store = await tx.store.create({
      data: {
        userId: user.id, currencyId: currency.id, name: row.name, username, description: row.description, address: row.address, latitude: row.latitude, longitude: row.longitude,
        status: 'approved', isActive: true, logo: image('logo'), email: `${username}${SHOP_MAIL}`, contact: row.contact,
        deliveryFee: row.deliveryFee, freeDeliveryFrom: row.freeDeliveryFrom, deliveryEstimate: row.deliveryEstimate, returnDays: 7, createdAt,
        subscription: { create: { planId: current.id, status: 'active', currentPeriodEnd: daysAgo(current.to), createdAt } },
        periods: { create: row.plans.map(({ id, from, to, isRenewal = false }) => ({ planId: id, planName: plans.get(id).name, price: plans.get(id).price, currencyCode: money.code, isRenewal, startsAt: daysAgo(from), endsAt: daysAgo(to), createdAt: daysAgo(from) })) },
      },
    })
    const items = row.products.map(([name, category, , , mrp, price, sizes, weight, text], n) => {
      const id = randomUUID()
      return { id, sku: `${prefix}-${101 + n}`, name, category, mrp, price, weight, text, sizes, image: image(n + 1), lowStockThreshold: Math.max(3, Math.round(weight * 0.8)), variants: sizes.map((size) => ({ id: randomUUID(), productId: id, size, quantity: 0 })) }
    })
    const categories = [...new Set(items.map(({ category }) => category))]
    await tx.category.createMany({ data: categories.map((name) => ({ name, isShared: false, sizes: [...new Set(items.filter((item) => item.category === name).flatMap(({ sizes }) => sizes))] })), skipDuplicates: true })
    await tx.storeCategory.createMany({ data: categories.map((name) => ({ storeId: store.id, name, image: items.find(({ category }) => category === name).image, createdAt })) })
    await tx.product.createMany({ data: items.map(({ id, sku, name, category, mrp, price, text, sizes, image: src, lowStockThreshold }, n) => ({ id, storeId: store.id, sku, name, category, mrp, price, description: text, images: [src], sizes, lowStockThreshold, createdAt: new Date(createdAt.getTime() + (n + 1) * HOUR) })) })
    await tx.productVariant.createMany({ data: items.flatMap(({ variants }) => variants) })
    for (const ticket of tickets({ id: store.id, prefix }, user, admin)) await tx.supportTicket.create({ data: ticket })
    stores.push({ ...row, id: store.id, items })
  }

  const rows = trade(stores, currency)
  const [known, unusable] = await Promise.all([bcrypt.hash(SHOPPER_PASSWORD, 10), bcrypt.hash(randomUUID(), 10)])
  const insert = async (model, data) => {
    for (let from = 0; from < data.length; from += 1000) await model.createMany({ data: data.slice(from, from + 1000) })
  }
  await insert(tx.user, rows.shoppers.map(({ userId, name, email, phone, member, since }) => ({ id: userId, name, email, phone, password: member ? known : unusable, emailVerified: member, phoneVerifiedAt: since, isGuest: !member, createdAt: since })))
  await insert(tx.address, rows.shoppers.map(({ userId, addressId, name, email, phone, home, member, since }) => ({ id: addressId, userId, name, email, phone, ...home, saved: member, createdAt: since })))
  for (const { userId, addressId, member } of rows.shoppers) if (member) await tx.user.update({ where: { id: userId }, data: { addressId } })
  await insert(tx.purchase, rows.purchases)
  await insert(tx.order, rows.orders)
  await insert(tx.orderItem, rows.items)
  await insert(tx.orderEvent, rows.events)
  await insert(tx.stockMovement, rows.movements)
  await insert(tx.rating, rows.ratings)
  await insert(tx.orderReturn, rows.returns)
  const items = await tx.orderItem.findMany({ where: { orderId: { in: rows.returns.map((row) => row.orderId) } }, select: { id: true, orderId: true, productId: true } })
  await insert(tx.orderReturnItem, rows.returnItems.map(({ returnId, orderId, productId, quantity }) => ({ returnId, quantity, orderItemId: items.find((item) => item.orderId === orderId && item.productId === productId).id })))
  await insert(tx.storeVisit, rows.visits)
  for (const product of stores.flatMap((store) => store.items)) {
    for (const { id, quantity } of product.variants) await tx.productVariant.update({ where: { id }, data: { quantity } })
    await tx.product.update({ where: { id: product.id }, data: { quantity: rows.total(product) } })
  }

  return Object.fromEntries(stores.map((store) => {
    const orders = rows.orders.filter(({ storeId }) => storeId === store.id)
    const sold = orders.filter(({ status }) => status !== 'CANCELLED')
    return [store.name, { products: store.items.length, orders: orders.length, cancelled: orders.length - sold.length, delivered: orders.filter(({ status }) => status === 'DELIVERED').length, sales: Math.round(sold.reduce((sum, order) => sum + order.total - order.refunded, 0)) }]
  }))
}

assertLocalDatabase()
const uploads = path.join(process.env.UPLOAD_DIR || path.join(here, '..', 'uploads'), 'demo')
for (const { username, letters, color, background, products } of STORES) {
  mkdirSync(path.join(uploads, username), { recursive: true })
  await drawLogo(letters, color, path.join(uploads, username, 'logo.webp'))
  await Promise.all(products.map(([, , shape, paint], n) => drawProduct(shape, paint, background, path.join(uploads, username, `${n + 1}.webp`))))
}
try {
  // All of it or none of it.
  console.table(await prisma.$transaction(seed, { maxWait: 10_000, timeout: 120_000 }))
  console.log(STORES.map(({ name, username, owner }) => `${name.padEnd(17)} /b/${username.padEnd(17)} ${owner.email} / ${VENDOR_PASSWORD}`).join('\n'))
  console.log(`Customer          customer${SHOPPERS} / ${SHOPPER_PASSWORD}`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
