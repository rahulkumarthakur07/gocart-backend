// A demo business: a Kathmandu electronics shop with real products and five
// months of made-up trade. The people, orders and reviews are invented, and the prices are about
// what the products cost in Nepal. Run it again to start it over: it replaces its own store and
// shoppers and leaves every other store alone.
//   npm run db:seed:business        on this machine, with the passwords below
//   npm run db:seed:business:live   on the server: the store says that it is a demo, the passwords
//                                   are new and shown once, and nobody can sign in as a shopper
import 'dotenv/config'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomBytes, randomUUID } from 'node:crypto'
import { cpSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROLE_PERMISSIONS } from '../src/lib/staff.js'

const prisma = new PrismaClient()
const here = path.dirname(fileURLToPath(import.meta.url))

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const USERNAME = 'sagarmatha'
const LIVE = process.argv.includes('--live')
const passwordOr = (known) => (LIVE ? randomBytes(12).toString('base64url') : known)
const OWNER = { name: 'Pemba Sherpa', email: 'sagarmatha@gocart.local', password: passwordOr('Vendor123!') }
const STAFF_PASSWORD = passwordOr('Staff123!')
// Nobody receives mail at example.com.
const SHOPPERS = '@shoppers.example.com'
const WALK_INS = 'walkin.sagarmatha-'

const now = new Date()
const today = new Date(now.toISOString().slice(0, 10))
const start = new Date(today)
start.setUTCMonth(start.getUTCMonth() - 5)
const DAYS = Math.round((today - start) / DAY)

// The same shop every time, apart from the dates.
let state = 20260726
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
const chunks = (rows, size = 1000) => Array.from({ length: Math.ceil(rows.length / size) }, (_, n) => rows.slice(n * size, (n + 1) * size))

const photo = (name) => `/uploads/demo/gadgets/${name}.webp`

// weight: how often it sells. batch: how many the shop buys at a time.
const CATALOG = [
  { sku: 'AUD-101', name: 'Apple AirPods', category: 'Earbuds', brand: 'Apple', mrp: 24500, price: 21900, weight: 7, batch: 20, images: ['airpods'], box: 'Earbuds, charging case', text: 'Open-fit wireless earbuds with a pocket charging case. They pair with an iPhone in one tap and switch between your Apple devices.' },
  { sku: 'AUD-102', name: 'Apple AirPods Pro', category: 'Earbuds', brand: 'Apple', mrp: 42500, price: 38900, weight: 5, batch: 12, images: ['airpods-pro'], box: 'Earbuds, charging case, ear tips', text: 'In-ear buds with active noise cancellation and a transparency mode for when you need to hear the street.' },
  { sku: 'AUD-103', name: 'Samsung Galaxy Buds2', category: 'Earbuds', brand: 'Samsung', mrp: 16999, price: 11999, weight: 8, batch: 24, images: ['samsung-galaxy-buds-2'], box: 'Earbuds, charging case, ear tips, USB-C cable', text: 'Small, light earbuds with active noise cancellation. They work with any Android phone or iPhone.' },
  { sku: 'AUD-201', name: 'Apple AirPods Max', category: 'Headphones', brand: 'Apple', mrp: 92000, price: 84900, weight: 1, batch: 4, images: ['airpods-max'], box: 'Headphones, Smart Case, cable', text: 'Over-ear headphones with an aluminium and steel frame, soft mesh cushions and active noise cancellation.' },
  { sku: 'AUD-301', name: 'JBL Charge 4', category: 'Speakers', brand: 'JBL', mrp: 21500, price: 17900, weight: 9, batch: 20, images: ['jbl-charge-4', 'jbl-charge-4-b'], box: 'Speaker, USB-C cable', text: 'Waterproof (IPX7) Bluetooth speaker that plays for up to 20 hours and can charge your phone on the way.' },
  { sku: 'AUD-302', name: 'Apple HomePod mini', category: 'Speakers', brand: 'Apple', mrp: 19500, price: 17500, weight: 3, batch: 8, images: ['homepod-mini'], box: 'Speaker, power adapter', text: 'A round smart speaker, 8.4 cm tall, with sound that fills a room and Siri built in.' },
  { sku: 'WCH-101', name: 'Casio F-91W', category: 'Watch', brand: 'Casio', mrp: 2800, price: 2250, weight: 15, batch: 60, images: ['casio-f-91w'], box: 'Watch, guide', text: 'The digital classic: alarm, stopwatch, calendar and a small light. The battery lasts about seven years.' },
  { sku: 'WCH-102', name: 'Xiaomi Smart Band 8', category: 'Watch', brand: 'Xiaomi', mrp: 6499, price: 4999, weight: 14, batch: 45, images: ['xiaomi-smart-band-8'], box: 'Band, strap, charging cable', text: 'A light fitness band with a 1.62 inch AMOLED screen, heart rate and sleep tracking, and 5 ATM water resistance.' },
  { sku: 'WCH-103', name: 'Xiaomi Mi Smart Band 6', category: 'Watch', brand: 'Xiaomi', mrp: 5499, price: 3499, weight: 8, batch: 30, images: ['xiaomi-mi-smart-band-6'], box: 'Band, strap, charging cable', text: 'Heart rate, blood oxygen and sleep tracking on a 1.56 inch AMOLED screen. 5 ATM water resistance.' },
  { sku: 'WCH-201', name: 'Apple Watch Series 10', category: 'Watch', brand: 'Apple', mrp: 68000, price: 62900, weight: 2, batch: 6, images: ['apple-watch'], box: 'Watch, sport band, charging cable', text: 'The thinnest Apple Watch of its time, with a wide OLED display, ECG and sleep tracking. Needs an iPhone.' },
  { sku: 'PHN-101', name: 'Xiaomi Redmi Note 12', category: 'Phones & Tablets', brand: 'Xiaomi', mrp: 24999, price: 21499, weight: 8, batch: 18, images: ['redmi-note-12'], box: 'Phone, charger, cable, case', text: 'A 6.67 inch 120 Hz AMOLED screen, a 5,000 mAh battery and a 50 MP main camera at a sensible price.' },
  { sku: 'PHN-102', name: 'Samsung Galaxy A54 5G', category: 'Phones & Tablets', brand: 'Samsung', mrp: 56999, price: 47999, weight: 6, batch: 14, images: ['samsung-galaxy-a54-5g'], box: 'Phone, USB-C cable', text: 'A 6.4 inch 120 Hz AMOLED screen, IP67 water resistance and a 50 MP camera with optical stabilisation.' },
  { sku: 'TAB-101', name: 'Samsung Galaxy Tab S8 Ultra', category: 'Phones & Tablets', brand: 'Samsung', mrp: 149999, price: 128900, weight: 1, batch: 3, images: ['samsung-galaxy-tab-s8'], box: 'Tablet, S Pen, USB-C cable', text: 'A 14.6 inch AMOLED tablet for drawing, notes and films. The S Pen is in the box.' },
  { sku: 'TAB-201', name: 'Amazon Kindle Paperwhite (11th generation)', category: 'Electronics', brand: 'Amazon', mrp: 25500, price: 22500, weight: 6, batch: 14, images: ['kindle-paperwhite'], box: 'Kindle, USB-C cable', text: 'A 6.8 inch, 300 ppi reading screen with a warm light. Waterproof, and the battery lasts for weeks. The cover in the photo is sold separately.' },
  { sku: 'CAM-101', name: 'Canon EOS 2000D with 18-55 mm lens', category: 'Camera', brand: 'Canon', mrp: 72000, price: 64900, weight: 3, batch: 7, images: ['canon-eos-2000d'], box: 'Camera, 18-55 mm lens, battery, charger, strap', text: 'A 24.1 MP DSLR for a first serious camera, with Wi-Fi to send photos to your phone.' },
  { sku: 'CAM-102', name: 'Canon EOS R50 with 18-45 mm lens', category: 'Camera', brand: 'Canon', mrp: 122000, price: 112900, weight: 2, batch: 5, images: ['canon-eos-r50'], box: 'Camera, 18-45 mm lens, battery, charger, strap', text: 'A small 24.2 MP mirrorless camera with quick subject tracking and 4K video.' },
  { sku: 'CAM-103', name: 'Nikon D3500 with 18-55 mm lens', category: 'Camera', brand: 'Nikon', mrp: 78000, price: 66500, weight: 2, batch: 5, images: ['nikon-d3500'], box: 'Camera, 18-55 mm lens, battery, charger, strap', text: 'A light 24.2 MP DSLR with a battery that lasts for about 1,500 photos.' },
  { sku: 'CAM-201', name: 'Sony ZV-1', category: 'Camera', brand: 'Sony', mrp: 112000, price: 99900, weight: 2, batch: 5, images: ['sony-zv-1'], box: 'Camera, wind screen, battery, USB cable', text: 'A pocket camera made for vlogs: a screen that turns to face you, a good microphone and 4K video.' },
  { sku: 'CAM-202', name: 'Fujifilm Instax Wide 300', category: 'Camera', brand: 'Fujifilm', mrp: 23500, price: 19900, weight: 4, batch: 10, images: ['instax'], box: 'Camera, batteries, close-up lens, strap', text: 'An instant camera that prints wide 62 x 99 mm pictures in minutes. Film is sold separately.' },
  { sku: 'CAM-301', name: 'DJI Mini 4 Pro', category: 'Camera', brand: 'DJI', mrp: 148000, price: 136900, weight: 1, batch: 3, images: ['dji-mini'], box: 'Drone, controller, battery, propellers, cable', text: 'A drone under 249 g with 4K HDR video and obstacle sensing on all sides. Check the local flying permits first.' },
  { sku: 'GAM-101', name: 'Sony PlayStation 5', category: 'Gaming', brand: 'Sony', mrp: 98000, price: 89900, weight: 3, batch: 8, images: ['playstation-5'], box: 'Console, DualSense controller, base, HDMI and power cables', text: 'The console with the disc drive and one DualSense controller, for games at up to 120 frames a second.' },
  { sku: 'GAM-102', name: 'Valve Steam Deck', category: 'Gaming', brand: 'Valve', mrp: 88000, price: 78900, weight: 2, batch: 5, images: ['steam-deck'], box: 'Console, carrying case, charger', text: 'Your Steam library in your hands, on a 7 inch screen with full controls.' },
  { sku: 'GAM-103', name: 'Meta Quest 2', category: 'Gaming', brand: 'Meta', mrp: 58000, price: 46900, weight: 2, batch: 5, images: ['quest-2'], box: 'Headset, two controllers, charger, cable', text: 'A virtual reality headset that needs no computer and no wires.' },
  { sku: 'GAM-201', name: 'Xbox One Wireless Controller', category: 'Gaming', brand: 'Microsoft', mrp: 9500, price: 7900, weight: 7, batch: 22, images: ['xbox-wireless-controller'], box: 'Controller, batteries', text: 'The Xbox controller in black. It works with Xbox consoles, and with a PC by USB cable.' },
  { sku: 'GAM-202', name: 'Nintendo Switch Pro Controller', category: 'Gaming', brand: 'Nintendo', mrp: 11500, price: 9900, weight: 4, batch: 12, images: ['nintendo-switch-pro-controller'], box: 'Controller, USB-C cable', text: 'A full-size controller for the Switch, with about 40 hours on one charge.' },
  { sku: 'GAM-203', name: 'Nintendo Switch Joy-Con pair', category: 'Gaming', brand: 'Nintendo', mrp: 12000, price: 10500, weight: 3, batch: 10, images: ['joy-con'], box: 'Left and right Joy-Con, two straps', text: 'A left and a right Joy-Con in gray, to replace a worn pair or to add a second player.' },
  { sku: 'PC-101', name: 'Apple Magic Mouse', category: 'Mouse', brand: 'Apple', mrp: 14500, price: 12500, weight: 4, batch: 12, images: ['magic-mouse'], box: 'Mouse, charging cable', text: 'A flat wireless mouse with a touch surface for scrolling and swiping.' },
  { sku: 'PC-201', name: 'SanDisk Ultra microSD 32 GB with adapter', category: 'Electronics', brand: 'SanDisk', mrp: 1300, price: 950, weight: 18, batch: 90, images: ['sandisk-ultra'], box: 'microSD card, SD adapter', text: 'A Class 10 memory card for phones, cameras and dash cams, with an SD adapter.' },
  { sku: 'DEV-101', name: 'Raspberry Pi 4 Model B', category: 'Electronics', brand: 'Raspberry Pi', mrp: 13500, price: 11900, weight: 5, batch: 16, images: ['raspberry-pi-4'], box: 'Board only', text: 'A computer the size of a card, with 4 GB of memory, two micro-HDMI ports, Wi-Fi and Gigabit Ethernet.' },
  { sku: 'DEV-102', name: 'ESP32 development board', category: 'Electronics', brand: 'Espressif', mrp: 1400, price: 990, weight: 10, batch: 60, images: ['esp32'], box: 'Board only', text: 'A microcontroller board with Wi-Fi and Bluetooth for student projects and home automation.' },
]

const FIRST = ['Aarav', 'Aayush', 'Anjali', 'Anil', 'Asmita', 'Bibek', 'Binita', 'Deepa', 'Dipesh', 'Gita', 'Ishwor', 'Kabita', 'Karan', 'Kritika', 'Laxmi', 'Manish', 'Milan', 'Nabin', 'Niruta', 'Pooja', 'Prakash', 'Prabin', 'Rabina', 'Rajesh', 'Ramesh', 'Rekha', 'Roshan', 'Sabina', 'Sagar', 'Samjhana', 'Sandip', 'Sarita', 'Shristi', 'Sujan', 'Sunita', 'Suraj', 'Tenzin', 'Umesh', 'Yogesh', 'Zenisha']
const LAST = ['Adhikari', 'Basnet', 'Bhandari', 'Bhattarai', 'Chaudhary', 'Dahal', 'Gautam', 'Ghimire', 'Gurung', 'Joshi', 'Karki', 'Khadka', 'KC', 'Koirala', 'Lama', 'Limbu', 'Magar', 'Maharjan', 'Neupane', 'Pandey', 'Poudel', 'Rai', 'Regmi', 'Shah', 'Sherpa', 'Shrestha', 'Subedi', 'Tamang', 'Thapa', 'Yadav']
// days: from leaving the shop to the door.
const PLACES = [
  { city: 'Kathmandu', state: 'Bagmati', zip: '44600', weight: 40, days: [0.2, 1.2], streets: ['Baneshwor', 'Baluwatar', 'Chabahil', 'Kalanki', 'Maharajgunj', 'Thamel', 'Koteshwor', 'Boudha'] },
  { city: 'Lalitpur', state: 'Bagmati', zip: '44700', weight: 20, days: [0.2, 1.2], streets: ['Jawalakhel', 'Kupondole', 'Patan Dhoka', 'Satdobato', 'Imadol'] },
  { city: 'Bhaktapur', state: 'Bagmati', zip: '44800', weight: 9, days: [0.3, 1.5], streets: ['Suryabinayak', 'Thimi', 'Kamalbinayak'] },
  { city: 'Pokhara', state: 'Gandaki', zip: '33700', weight: 11, days: [1.5, 3.5], streets: ['Lakeside', 'Chipledhunga', 'Mahendrapul', 'Bagar'] },
  { city: 'Bharatpur', state: 'Bagmati', zip: '44200', weight: 6, days: [1.5, 3.5], streets: ['Narayangadh', 'Hakim Chowk'] },
  { city: 'Butwal', state: 'Lumbini', zip: '32907', weight: 5, days: [2, 4], streets: ['Traffic Chowk', 'Golpark'] },
  { city: 'Biratnagar', state: 'Koshi', zip: '56613', weight: 5, days: [2, 4], streets: ['Traffic Chowk', 'Roadcess Chowk'] },
  { city: 'Dharan', state: 'Koshi', zip: '56700', weight: 4, days: [2, 4.5], streets: ['Bhanu Chowk', 'Putali Line'] },
]
const PRAISE = {
  Earbuds: ['Pairing took a few seconds and the sound is clean. Box was sealed.', 'Fits well, and calls are clear even in traffic.'],
  Headphones: ['Very comfortable, and the noise cancelling is worth it.'],
  Speakers: ['Loud enough for our roof party and the battery lasted all evening.', 'Good bass for the size. Delivered well packed.'],
  Watch: ['Light on the wrist and easy to read in the sun.', 'Exactly as in the photo. My brother wears it every day.', 'Battery is still going strong after weeks.'],
  Camera: ['Everything was in the box and the shop explained the settings on the phone.', 'Sharp pictures. Very happy with it for travel.'],
  Gaming: ['Sealed box, works perfectly. Delivery came before the weekend.', 'Feels solid and connected at the first try.'],
  Mouse: ['Smooth and quiet. Took a day to get used to the shape.'],
  'Phones & Tablets': ['Genuine phone with a warranty card. The screen is lovely.', 'Fast, and the battery gets me through the day.'],
  Electronics: ['Works as it should, and a fair price.', 'Came quickly and well wrapped. Will order again.', 'Used it for my college project without any trouble.'],
}
const FINE = ['Good product, but delivery took a day longer than promised.', 'Works well. The outer box had a dent.', 'Does the job. I expected a little more for the price.']
const POOR = ['It works, but the packaging was torn when it arrived.', 'Not what I had hoped for. The shop did answer my call.']
const REPLIES = ['Thank you for shopping with us!', 'Thank you. Call us any time if you need help with it.']
const SORRY = 'Sorry about that. We have changed how we pack parcels. Please call us and we will put it right.'

// Trade grows, and the festivals decide the autumn. Dates are those of 2026; in another year they
// are only roughly right.
const FESTIVALS = [
  { from: [10, 3], to: [10, 17], factor: 1.9 }, // before Dashain
  { from: [10, 18], to: [10, 23], factor: 0.35 }, // Dashain, when people are away
  { from: [11, 1], to: [11, 9], factor: 1.7 }, // Tihar
  { from: [12, 18], to: [12, 31], factor: 1.25 }, // Christmas and New Year
]
function demand(day) {
  const at = (day.getUTCMonth() + 1) * 100 + day.getUTCDate()
  const festival = FESTIVALS.find(({ from, to }) => at >= from[0] * 100 + from[1] && at <= to[0] * 100 + to[1])
  return (1 + (0.9 * (day - start)) / (DAYS * DAY)) * (festival?.factor ?? 1)
}

const FLOW = ['ORDER_PLACED', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']

function assertLocalDatabase() {
  if (LIVE) return
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed: on the server, use npm run db:seed:business:live')
  }
  let host = ''
  try {
    host = new URL(process.env.DATABASE_URL).hostname
  } catch {
    // An unreadable URL is not a local one.
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error('Refusing to seed: DATABASE_URL does not point at a local database. On the server, use npm run db:seed:business:live')
  }
}

function makeShoppers() {
  const names = FIRST.flatMap((first) => LAST.map((last) => [first, last]))
  return Array.from({ length: 420 }, (_, n) => {
    const [first, last] = names.splice(Math.floor(random() * names.length), 1)[0]
    const place = weighted(PLACES, (row) => row.weight)
    const userId = `sagarmatha-shopper-${n + 1}`
    // Numbers that start with 98000 are easy to tell from real ones.
    const phone = `+977 98000${String(n + 10001)}`
    const home = { street: `${pick(place.streets)}-${between(1, 32)}`, city: place.city, state: place.state, zip: place.zip, country: 'Nepal' }
    return {
      userId, addressId: `${userId}-home`, name: `${first} ${last}`, email: `${first}.${last}`.toLowerCase() + SHOPPERS, phone, home, days: place.days,
      member: chance(0.35),
      // A few come back often, most once or twice.
      loyalty: 1 / (1 + n * 0.02),
      since: null,
    }
  })
}

// Everything the shop did, as rows for the database.
function trade({ storeId, currency, products, offers, links }) {
  const shoppers = makeShoppers()
  const rows = { orders: [], items: [], events: [], movements: [], purchases: [], ratings: [], returns: [], returnItems: [], visits: [], clicks: [], walkIns: [], walkInAddresses: [] }
  const stock = new Map(products.map((product) => [product.id, 0]))
  const uses = new Map(offers.map((offer) => [offer.id, 0]))
  // Goods that come back on a later day, and deliveries of new goods.
  const due = []
  const move = (product, type, change, createdAt, orderId = null) => {
    stock.set(product.id, stock.get(product.id) + change)
    rows.movements.push({ productId: product.id, orderId, type, change, quantityAfter: stock.get(product.id), createdAt })
  }
  const settle = (until) => {
    due.sort((a, b) => a.at - b.at)
    while (due.length && due[0].at <= until) {
      const { at, product, type, change, orderId, done } = due.shift()
      move(product, type, change, at, orderId)
      done?.()
    }
  }
  const ordered = new Set()
  const reorder = (product, at) => {
    if (product.discontinued || ordered.has(product.id) || stock.get(product.id) > product.lowStockThreshold) return
    ordered.add(product.id)
    const arrival = later(at, 2 * DAY, 6 * DAY)
    // The newest order from the supplier has not come in yet.
    if (arrival < now) due.push({ at: arrival, product, type: 'ADJUSTMENT', change: product.batch, done: () => ordered.delete(product.id) })
  }
  for (const product of products) move(product, 'ADJUSTMENT', Math.round(product.batch * 1.3), new Date(start.getTime() + 3 * HOUR))

  const priceOf = (product, at) => {
    let best = null
    let price = product.price
    for (const offer of offers) {
      if ((offer.productId && offer.productId !== product.id) || at < offer.startsAt || at >= offer.endsAt) continue
      const sale = money(product.price - (offer.type === 'PERCENT' ? money((product.price * offer.value) / 100) : offer.value))
      if (sale < price) [best, price] = [offer, sale]
    }
    return { price, offer: best }
  }

  // What someone buys at `at`, only from what is in stock.
  const basket = (at) => {
    const lines = []
    const wanted = chance(0.78) ? 1 : chance(0.75) ? 2 : 3
    for (let n = 0; n < wanted; n += 1) {
      const left = products.filter((product) => stock.get(product.id) > 0 && !lines.some((line) => line.product === product))
      if (!left.length) break
      const product = weighted(left, (row) => row.weight * (priceOf(row, at).offer?.productId ? 1.8 : 1))
      const quantity = product.price < 6000 && chance(0.16) ? Math.min(2, stock.get(product.id)) : 1
      lines.push({ product, quantity, ...priceOf(product, at) })
    }
    return lines
  }

  const placeOrder = (at, { userId, addressId, contactEmail, purchaseId = null, delivered, shareLinkId = null }) => {
    const lines = basket(at)
    if (!lines.length) return null
    const id = randomUUID()
    const subtotal = money(lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0))
    const goods = money(lines.reduce((sum, line) => sum + line.price * line.quantity, 0))
    const deliveryFee = delivered || goods >= 5000 ? 0 : 150
    const used = new Map(lines.filter((line) => line.offer).map(({ offer }) => [offer.id, { id: offer.id, name: offer.name, type: offer.type, value: offer.value }]))
    for (const offerId of used.keys()) uses.set(offerId, uses.get(offerId) + 1)
    const order = {
      id, purchaseId, userId, storeId, addressId, contactEmail, shareLinkId, paymentMethod: 'COD', isPaid: false,
      status: 'ORDER_PLACED', createdAt: at, updatedAt: at,
      currencyCode: currency.code, currencySymbol: currency.symbol, currencyDecimalPlaces: currency.decimalPlaces, currencyLocale: currency.locale,
      subtotal, offerDiscount: money(subtotal - goods), deliveryFee, total: money(goods + deliveryFee),
      offers: [...used.values()], returnDays: 7, refunded: 0, deliveryEstimate: delivered ? '' : '1–4 business days',
      deliveredAt: null, courier: null, trackingNumber: null,
    }
    rows.orders.push(order)
    for (const { product, quantity, price, offer } of lines) {
      rows.items.push({ orderId: id, productId: product.id, quantity, price, originalPrice: product.price, ...(offer && { offer: used.get(offer.id) }) })
      move(product, 'SALE', -quantity, at, id)
      reorder(product, at)
    }
    return { order, lines }
  }

  const step = (order, status, at) => {
    rows.events.push({ orderId: order.id, status, createdAt: at })
    order.status = status
    order.updatedAt = at
  }

  for (let n = 0; n <= DAYS; n += 1) {
    const day = new Date(start.getTime() + n * DAY)
    const saturday = day.getUTCDay() === 6
    const busy = demand(day)
    // Orders from the phone come in until late; the counter is open from 10 to 7 and closed on Saturday.
    const online = Math.round(3.3 * busy * (saturday ? 1.35 : 1) * (0.7 + random() * 0.6))
    const counter = saturday || busy < 0.6 ? 0 : Math.round(1.7 * busy * (0.5 + random()))
    const moments = [
      ...Array.from({ length: online }, () => ({ at: later(day, 2.5 * HOUR, 17 * HOUR) })),
      ...Array.from({ length: counter }, () => ({ at: later(day, 4.5 * HOUR, 13 * HOUR), counter: true })),
    ].filter(({ at }) => at < now).sort((a, b) => a.at - b.at)

    const buyers = []
    for (const moment of moments) {
      const { at } = moment
      settle(at)
      if (moment.counter) {
        const number = rows.walkIns.length + 1
        const userId = `sagarmatha-walkin-${number}`
        const name = `${pick(FIRST)} ${pick(LAST)}`
        const placed = placeOrder(at, { userId, addressId: `${userId}-till`, contactEmail: '', delivered: true })
        if (!placed) continue
        const email = `${WALK_INS}${number}@pos.yetiwize.local`
        rows.walkIns.push({ userId, name, email, createdAt: at })
        rows.walkInAddresses.push({ id: `${userId}-till`, userId, saved: false, name, email, phone: `98001${String(number).padStart(5, '0')}`, street: 'New Road, Kathmandu', city: 'In store', state: 'In store', zip: '00000', country: 'In store', createdAt: at })
        step(placed.order, 'ORDER_PLACED', at)
        step(placed.order, 'DELIVERED', at)
        Object.assign(placed.order, { isPaid: true, deliveredAt: at })
        continue
      }

      const shopper = weighted(shoppers.filter((row) => !buyers.includes(row)), (row) => row.loyalty)
      const visitorId = randomUUID()
      const link = chance(0.24) ? pick(links.filter((row) => row.createdAt <= at)) : null
      const purchaseId = randomUUID()
      const placed = placeOrder(at, { userId: shopper.userId, addressId: shopper.addressId, contactEmail: shopper.email, purchaseId, shareLinkId: link?.id })
      if (!placed) continue
      const { order, lines } = placed
      shopper.since ??= at
      buyers.push(shopper)
      rows.purchases.push({ id: purchaseId, checkoutId: `sagarmatha-${rows.purchases.length + 1}-${purchaseId}`, userId: shopper.userId, name: shopper.name, email: shopper.email, phone: shopper.phone, ...shopper.home, subtotal: order.subtotal, discount: order.offerDiscount, deliveryFee: order.deliveryFee, total: order.total, createdAt: at })
      if (link) rows.clicks.push({ linkId: link.id, visitorId, createdAt: new Date(Math.max(day.getTime(), at - between(3, 40) * MINUTE)), day })
      rows.visits.push({ storeId, visitorId, day, productId: null }, ...lines.map(({ product }) => ({ storeId, visitorId, day, productId: product.id })))

      step(order, 'ORDER_PLACED', at)
      if (chance(0.055)) {
        const cancelledAt = later(at, 20 * MINUTE, 14 * HOUR)
        if (cancelledAt < now) {
          step(order, 'CANCELLED', cancelledAt)
          for (const { product, quantity } of lines) due.push({ at: cancelledAt, product, type: 'CANCEL_RESTOCK', change: quantity, orderId: order.id })
        }
        continue
      }
      // Each step waits for the one before, and has only happened if its time has come.
      const waits = [[0.3 * HOUR, 5 * HOUR], [1 * HOUR, 8 * HOUR], [1 * HOUR, 10 * HOUR], [2 * HOUR, 18 * HOUR], [shopper.days[0] * DAY, shopper.days[1] * DAY], [2 * HOUR, 7 * HOUR]]
      let when = at
      for (const [position, [from, to]] of waits.entries()) {
        when = later(when, from, to)
        if (when > now) break
        step(order, FLOW[position + 1], when)
        if (order.status === 'SHIPPED') {
          const near = shopper.days[0] < 1
          Object.assign(order, near ? { courier: 'Shop rider' } : { courier: 'Courier', trackingNumber: `SG${String(100000 + rows.orders.length * 37)}` })
        }
      }
      if (order.status !== 'DELIVERED') continue
      Object.assign(order, { isPaid: true, deliveredAt: when })

      const returned = chance(0.035)
      if (returned) {
        const asked = later(when, 0.3 * DAY, 5 * DAY)
        if (asked < now) {
          const { product, quantity, price } = pick(lines)
          const answered = later(asked, 4 * HOUR, 40 * HOUR)
          const refundedAt = later(answered, 1 * DAY, 4 * DAY)
          const reason = pick(['DAMAGED', 'NOT_AS_DESCRIBED', 'CHANGED_MIND', 'WRONG_ITEM'])
          const note = { DAMAGED: 'It does not switch on any more.', NOT_AS_DESCRIBED: 'I expected something else from the photo.', CHANGED_MIND: 'It was a gift and they already have one. Still sealed.', WRONG_ITEM: 'This is not the one I ordered.' }[reason]
          const row = { id: randomUUID(), orderId: order.id, reason, note, status: 'REQUESTED', reply: null, refundAmount: null, restocked: false, createdAt: asked, updatedAt: asked }
          if (reason === 'CHANGED_MIND' && chance(0.3) && answered < now) Object.assign(row, { status: 'DECLINED', reply: 'The seal was open when we checked it, so we cannot take it back.', updatedAt: answered })
          else if (refundedAt < now) {
            const restocked = reason !== 'DAMAGED'
            Object.assign(row, { status: 'REFUNDED', reply: 'Received, thank you. The refund is on its way.', refundAmount: money(price * quantity), restocked, updatedAt: refundedAt })
            order.refunded = row.refundAmount
            order.updatedAt = refundedAt
            if (restocked) due.push({ at: refundedAt, product, type: 'RETURN_RESTOCK', change: quantity, orderId: order.id })
          } else if (answered < now) Object.assign(row, { status: 'APPROVED', reply: 'Please send it back with the box.', updatedAt: answered })
          rows.returns.push(row)
          rows.returnItems.push({ returnId: row.id, orderId: order.id, productId: product.id, quantity })
        }
      }
      if (chance(returned ? 0.3 : 0.34)) {
        const { product } = pick(lines)
        const wrote = later(when, 0.5 * DAY, 9 * DAY)
        const rating = returned ? between(2, 3) : weighted([[5, 58], [4, 29], [3, 10], [2, 3]], (row) => row[1])[0]
        if (wrote < now) {
          const answeredAt = later(wrote, 3 * HOUR, 3 * DAY)
          const reply = answeredAt < now && chance(rating < 4 ? 0.85 : 0.35) ? (rating < 4 ? SORRY : pick(REPLIES)) : null
          rows.ratings.push({ userId: shopper.userId, productId: product.id, orderId: order.id, rating, review: rating >= 4 ? pick(PRAISE[product.category]) : rating === 3 ? pick(FINE) : pick(POOR), createdAt: wrote, updatedAt: wrote, reply, repliedAt: reply ? answeredAt : null })
        }
      }
    }

    // Everyone who only looked. About 6 in 100 visitors buy.
    const lookers = Math.round(online * between(12, 17) + between(6, 14))
    const share = n === DAYS ? (now - day) / DAY : 1
    for (let v = 0; v < Math.round(lookers * share); v += 1) {
      const visitorId = randomUUID()
      const looked = new Set(Array.from({ length: weighted([[0, 30], [1, 38], [2, 20], [4, 12]], (row) => row[1])[0] }, () => weighted(products, (row) => row.weight + 3).id))
      rows.visits.push({ storeId, visitorId, day, productId: null }, ...[...looked].map((productId) => ({ storeId, visitorId, day, productId })))
      if (chance(0.17)) {
        const at = later(day, 2.5 * HOUR, 17 * HOUR)
        const open = links.filter((row) => row.createdAt <= at)
        if (at < now && open.length) rows.clicks.push({ linkId: pick(open).id, visitorId, createdAt: at, day })
      }
    }
  }
  settle(now)
  return { ...rows, stock, uses, shoppers: shoppers.filter((row) => row.since) }
}

async function clear(tx) {
  const owner = await tx.user.findUnique({ where: { email: OWNER.email }, include: { store: true } })
  const taken = await tx.store.findUnique({ where: { username: USERNAME } })
  if (taken && taken.userId !== owner?.id) throw new Error(`The store name ${USERNAME} belongs to another account`)
  const mine = { OR: [{ email: { endsWith: SHOPPERS } }, { email: { startsWith: WALK_INS } }] }
  if (LIVE && taken) {
    const real = await tx.order.count({ where: { storeId: taken.id, user: { NOT: mine } } })
    if (real) throw new Error(`Nothing was changed: the store has ${real} orders from real people, and starting over would delete them`)
  }
  if (taken) {
    await tx.rating.deleteMany({ where: { product: { storeId: taken.id } } })
    await tx.order.deleteMany({ where: { storeId: taken.id } })
    await tx.store.delete({ where: { id: taken.id } })
  }
  // Fails, and changes nothing, if a demo shopper has since ordered from another store.
  await tx.purchase.deleteMany({ where: { user: mine, orders: { none: {} } } })
  await tx.user.deleteMany({ where: mine })
}

async function seed(tx) {
  await clear(tx)
  const currency = await tx.currency.upsert({ where: { code: 'NPR' }, update: {}, create: { code: 'NPR', name: 'Nepalese Rupee', symbol: 'Rs' } })
  await tx.plan.findUniqueOrThrow({ where: { id: 'business' } })

  const people = await Promise.all([
    [OWNER, 'VENDOR'],
    [{ name: 'Dolma Lama', email: 'manager.sagarmatha@gocart.local', password: STAFF_PASSWORD }, 'CUSTOMER'],
    [{ name: 'Sushil Karki', email: 'orders.sagarmatha@gocart.local', password: STAFF_PASSWORD }, 'CUSTOMER'],
  ].map(async ([{ name, email, password }, role]) => ({ email, data: { name, role, password: await bcrypt.hash(password, 10), emailVerified: true } })))
  const users = []
  for (const { email, data } of people) users.push(await tx.user.upsert({ where: { email }, update: data, create: { email, ...data, createdAt: start } }))

  const store = await tx.store.create({
    data: {
      userId: users[0].id, currencyId: currency.id, name: LIVE ? 'Sagarmatha Gadgets (Demo)' : 'Sagarmatha Gadgets', username: USERNAME,
      description: `${LIVE ? 'This is a demo store: orders are not delivered, and its reviews are examples. ' : ''}Phones, cameras, sound and gaming from the brands you know, on New Road in Kathmandu. Pay cash when it arrives.`,
      address: 'New Road, Kathmandu 44600, Nepal', latitude: 27.7037, longitude: 85.3096,
      status: 'approved', isActive: true, logo: photo('logo'), email: 'hello@sagarmatha.example.com', contact: '+977 9800000001',
      deliveryFee: 150, freeDeliveryFrom: 5000, deliveryEstimate: '1–4 business days', returnDays: 7, createdAt: start,
      subscription: { create: { planId: 'business', status: 'active', currentPeriodEnd: new Date(today.getTime() + 30 * DAY), createdAt: start } },
      staff: {
        create: [[users[1], 'MANAGER'], [users[2], 'ORDERS']].map(([user, role]) => ({ userId: user.id, email: user.email, role, permissions: ROLE_PERMISSIONS[role], createdAt: start, joinedAt: start })),
      },
    },
  })

  const categories = [...new Set(CATALOG.map((row) => row.category))]
  await tx.category.createMany({ data: categories.map((name) => ({ name, isShared: false })), skipDuplicates: true })
  await tx.storeCategory.createMany({ data: categories.map((name) => ({ storeId: store.id, name, image: photo(CATALOG.find((row) => row.category === name).images[0]), createdAt: start })) })

  const products = CATALOG.map((row) => ({ ...row, id: randomUUID(), lowStockThreshold: Math.max(2, Math.round(row.batch / 5)), discontinued: row.sku === 'WCH-103' }))
  await tx.product.createMany({
    data: products.map(({ id, sku, name, category, brand, mrp, price, images, box, text, lowStockThreshold }, n) => ({
      id, storeId: store.id, sku, name, category, mrp, price, description: LIVE ? `${text} (Demo product. It is not for sale, and its reviews are examples.)` : text, images: images.map(photo), lowStockThreshold,
      details: { brand, inTheBox: box }, createdAt: new Date(start.getTime() + 2 * HOUR + n * MINUTE),
    })),
  })
  const bySku = (sku) => products.find((row) => row.sku === sku)

  // In the year of `start`, or the next one for a date that has passed by then.
  const on = (month, date) => {
    const day = new Date(Date.UTC(start.getUTCFullYear(), month - 1, date))
    return day < start ? new Date(Date.UTC(start.getUTCFullYear() + 1, month - 1, date)) : day
  }
  const offers = [
    { name: 'Dashain sale', type: 'PERCENT', value: 10, startsAt: on(10, 3), endsAt: on(10, 18) },
    { name: 'Tihar lights and sound', type: 'PERCENT', value: 15, startsAt: on(11, 1), endsAt: on(11, 10), productId: bySku('AUD-301').id },
    { name: 'New Year price', type: 'PERCENT', value: 12, startsAt: new Date(today.getTime() - 6 * DAY), endsAt: new Date(today.getTime() + 14 * DAY), productId: bySku('WCH-102').id },
    { name: 'Rs 1,500 off', type: 'FIXED', value: 1500, startsAt: new Date(today.getTime() - 3 * DAY), endsAt: new Date(today.getTime() + 11 * DAY), productId: bySku('AUD-103').id },
  ].filter((offer) => offer.startsAt <= now).map((offer) => ({ id: randomUUID(), storeId: store.id, productId: null, createdAt: offer.startsAt, ...offer }))
  const links = [
    { name: 'Instagram bio', kind: 'STORE', since: 4 }, { name: 'Facebook page', kind: 'STORE', since: 11 },
    { name: 'TikTok: JBL on the roof', kind: 'PRODUCT', sku: 'AUD-301', since: 58 }, { name: 'YouTube: best band under Rs 5,000', kind: 'PRODUCT', sku: 'WCH-102', since: 96 },
  ].map(({ sku, since, ...link }, n) => ({ id: randomUUID(), storeId: store.id, code: `${randomUUID().replaceAll('-', '').slice(0, 9)}${n}`, productId: sku ? bySku(sku).id : null, createdAt: new Date(start.getTime() + since * DAY), ...link }))

  const rows = trade({ storeId: store.id, currency, products, offers, links })
  const unusable = await bcrypt.hash(randomUUID(), 10)
  const known = LIVE ? unusable : await bcrypt.hash('Customer123!', 10)
  const insert = async (model, data, options) => {
    for (const part of chunks(data)) await model.createMany({ data: part, ...options })
  }
  await insert(tx.offer, offers.map((offer) => ({ ...offer, usedCount: rows.uses.get(offer.id) })))
  await insert(tx.shareLink, links)
  await insert(tx.user, [
    ...rows.shoppers.map(({ userId, name, email, phone, member, since }) => ({ id: userId, name, email, phone, password: member ? known : unusable, emailVerified: member, isGuest: !member, createdAt: since })),
    ...rows.walkIns.map(({ userId, name, email, createdAt }) => ({ id: userId, name, email, password: unusable, createdAt })),
  ])
  await insert(tx.address, [
    ...rows.shoppers.map(({ userId, addressId, name, email, phone, home, member, since }) => ({ id: addressId, userId, name, email, phone, ...home, saved: member, createdAt: since })),
    ...rows.walkInAddresses,
  ])
  for (const { userId, addressId, member } of rows.shoppers) if (member) await tx.user.update({ where: { id: userId }, data: { addressId } })
  await insert(tx.purchase, rows.purchases)
  await insert(tx.order, rows.orders)
  await insert(tx.orderItem, rows.items)
  // By time, because the timeline and the stock list are shown in the order of their ids.
  await insert(tx.orderEvent, rows.events)
  await insert(tx.stockMovement, rows.movements)
  await insert(tx.rating, rows.ratings)
  await insert(tx.orderReturn, rows.returns)
  const items = await tx.orderItem.findMany({ where: { orderId: { in: rows.returns.map((row) => row.orderId) } }, select: { id: true, orderId: true, productId: true } })
  await insert(tx.orderReturnItem, rows.returnItems.map(({ returnId, orderId, productId, quantity }) => ({ returnId, quantity, orderItemId: items.find((item) => item.orderId === orderId && item.productId === productId).id })))
  await insert(tx.storeVisit, rows.visits)
  await insert(tx.shareLinkClick, rows.clicks)
  await insert(tx.storeSubscriber, rows.shoppers.filter(() => chance(0.22)).map(({ email, since }) => ({ storeId: store.id, email, createdAt: since })))
  for (const product of products) await tx.product.update({ where: { id: product.id }, data: { quantity: rows.stock.get(product.id) } })

  const sold = rows.orders.filter((order) => order.status !== 'CANCELLED')
  return { products: products.length, orders: rows.orders.length, atTheCounter: rows.walkIns.length, shoppers: rows.shoppers.length, reviews: rows.ratings.length, returns: rows.returns.length, visits: rows.visits.length, sales: Math.round(sold.reduce((sum, order) => sum + order.total - order.refunded, 0)) }
}

assertLocalDatabase()
const uploads = path.join(process.env.UPLOAD_DIR || path.join(here, '..', 'uploads'), 'demo', 'gadgets')
mkdirSync(uploads, { recursive: true })
cpSync(path.join(here, 'demo-images', 'gadgets'), uploads, { recursive: true })
try {
  // All of it or none of it.
  const counts = await prisma.$transaction(seed, { maxWait: 10_000, timeout: 120_000 })
  console.log(`Seeded Sagarmatha Gadgets, ${start.toISOString().slice(0, 10)} to ${today.toISOString().slice(0, 10)}`)
  console.table(counts)
  console.log(`Store    /b/${USERNAME}\nOwner    ${OWNER.email} / ${OWNER.password}\nStaff    manager.sagarmatha@gocart.local, orders.sagarmatha@gocart.local / ${STAFF_PASSWORD}`)
  if (LIVE) console.log('Write the passwords down. They are not shown again.')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
