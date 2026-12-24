// The free sections of a page: a vendor (or their AI app) puts them together from elements, one
// inside the other, instead of filling in a section that is drawn already. This file lists the
// elements, what each can be told, and how it can look. frontend/components/site/FreeSection.jsx
// draws them and frontend/lib/site-nodes.js turns their look into CSS, so a new element or style
// needs all three. It is data like the rest of the page: no HTML, CSS or code gets through here.
//
//   node: { id, type, props?, style?, tablet?, mobile?, hover?, itemHover?, children? }
//
// `style` counts on every screen; `tablet` and `mobile` change it there. `hover` is for when the
// element is pointed at, and `itemHover` for when the product (or category, review) it is in is.
//
// What an element shows of the shop, it gets from the shop. A `product-price` has no field for a
// price, and `cart-button` none for what it adds: a design can place and paint them, not decide them.
import { AppError } from './http.js'
import { FONTS } from './site-design.js'
import { image } from './validate.js'

export const MAX_NODES = 300
export const MAX_COMPONENTS = 20
const MAX_TOKENS = 12
// Elements within elements, with reusable components unfolded.
const MAX_LEVELS = 10
// With components unfolded, and with every product of every list counted.
const MAX_UNFOLDED = 600
const MAX_DRAWN = 4000
const MAX_LISTS = 12
const MAX_MOVING = 24

const choice = (label, options, more) => ({ kind: 'choice', label, options, ...more })
const number = (label, min, max, more) => ({ kind: 'number', label, min, max, ...more })
const size = (label, units, more) => ({ kind: 'size', label, units, ...more })
const color = (label, more) => ({ kind: 'color', label, ...more })
const words = (label, max, more) => ({ kind: 'text', label, max, ...more })

// ---- Looks

const px = { unit: 'px' }
export const NODE_STYLE = {
  layout: {
    label: 'Arrange what is inside',
    containers: true,
    fields: {
      layout: choice('Layout', { stack: 'Below each other', row: 'Beside each other', grid: 'Grid', overlap: 'On top of each other' }),
      columns: number('Columns', 1, 12),
      gap: number('Space between', 0, 160, px),
      rowGap: number('Space between rows', 0, 160, px),
      align: choice('Across', { stretch: 'Stretched', start: 'Start', center: 'Center', end: 'End' }),
      justify: choice('Along', { start: 'Start', center: 'Center', end: 'End', between: 'Spread out', around: 'Evenly' }),
      wrap: choice('Next line when full', { no: 'No', yes: 'Yes' }),
      clip: choice('What sticks out', { show: 'Shows', cut: 'Is cut off' }),
    },
  },
  size: {
    label: 'Size and place',
    fields: {
      hide: choice('Shown', { no: 'Yes', yes: 'No' }),
      width: size('Width', ['px', '%', 'vw']),
      maxWidth: size('Largest width', ['px', '%']),
      minHeight: size('Smallest height', ['px', 'vh']),
      height: size('Height', ['px', 'vh', '%']),
      ratio: choice('Shape', { auto: 'As it is', '1/1': 'Square', '4/5': 'Portrait 4:5', '3/4': 'Portrait 3:4', '9/16': 'Tall 9:16', '4/3': 'Landscape 4:3', '3/2': 'Landscape 3:2', '16/9': 'Wide 16:9', '21/9': 'Very wide 21:9' }),
      grow: choice('Takes the space left', { no: 'No', yes: 'Yes' }),
      span: number('Columns it takes', 1, 12),
      rowSpan: number('Rows it takes', 1, 6),
      order: number('Order', -10, 10),
      self: choice('Place across', { auto: 'As the others', start: 'Start', center: 'Center', end: 'End', stretch: 'Stretched' }),
      position: choice('Position', { normal: 'In the flow', free: 'Free, over the others' }),
      top: size('From the top', ['px', '%'], { negative: true }),
      right: size('From the right', ['px', '%'], { negative: true }),
      bottom: size('From the bottom', ['px', '%'], { negative: true }),
      left: size('From the left', ['px', '%'], { negative: true }),
      layer: number('Layer', 0, 20),
    },
  },
  space: {
    label: 'Space',
    fields: {
      padTop: number('Inside, top', 0, 300, px),
      padRight: number('Inside, right', 0, 300, px),
      padBottom: number('Inside, bottom', 0, 300, px),
      padLeft: number('Inside, left', 0, 300, px),
      marTop: number('Outside, top', -300, 300, px),
      marRight: number('Outside, right', -300, 300, px),
      marBottom: number('Outside, bottom', -300, 300, px),
      marLeft: number('Outside, left', -300, 300, px),
      center: choice('In the middle of the page', { no: 'No', yes: 'Yes' }),
    },
  },
  text: {
    label: 'Text',
    fields: {
      color: color('Color'),
      accent: color('Words in *stars*'),
      font: choice('Font', FONTS),
      size: number('Size', 12, 200, px),
      weight: choice('Weight', { 300: 'Light', 400: 'Normal', 500: 'Medium', 600: 'Semi-bold', 700: 'Bold', 800: 'Heavy' }, { free: true }),
      lineHeight: number('Line height', 0.8, 3, { step: 0.05 }),
      letters: number('Space between letters', -5, 20, { step: 0.5, unit: 'px' }),
      case: choice('Letters', { none: 'As written', uppercase: 'Capitals', lowercase: 'Small letters' }),
      italic: choice('Slanted', { no: 'No', yes: 'Yes' }),
      line: choice('Line', { none: 'None', underline: 'Underlined' }),
      textAlign: choice('Align', { left: 'Left', center: 'Center', right: 'Right' }, { free: true }),
      lines: number('At most this many lines', 1, 12),
    },
  },
  paint: {
    label: 'Background and shape',
    fields: {
      background: color('Background'),
      gradient: color('Fades into'),
      gradientAngle: number('Direction of the fade', 0, 360, { unit: '°', step: 5 }),
      gradientShape: choice('Kind of fade', { linear: 'Straight', radial: 'From the middle' }),
      radius: number('Corners', 0, 999, px),
      shape: choice('Cut out', { none: 'None', circle: 'Circle', blob: 'Blob', arch: 'Arch', slant: 'Slanted', 'slant-up': 'Slanted, other way', wave: 'Pointed', hexagon: 'Hexagon', ticket: 'Ticket' }),
      borderWidth: number('Line around', 0, 20, px),
      borderColor: color('Color of the line'),
      borderStyle: choice('Kind of line', { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted', double: 'Double' }),
      borderSide: choice('Line on', { all: 'Every side', top: 'Top', bottom: 'Bottom', left: 'Left', right: 'Right' }),
      shadow: choice('Shadow', { none: 'None', soft: 'Soft', medium: 'Medium', strong: 'Strong', hard: 'Hard edge' }),
      opacity: number('Opacity', 0, 100, { unit: '%', step: 5 }),
      blur: number('Blur', 0, 40, px),
      glass: number('Blur what is behind', 0, 40, px),
      fit: choice('Picture', { cover: 'Fills the shape', contain: 'Whole picture' }),
      focusX: number('Picture, left to right', 0, 100, { unit: '%', step: 5 }),
      focusY: number('Picture, top to bottom', 0, 100, { unit: '%', step: 5 }),
    },
  },
  effects: {
    label: 'Movement',
    fields: {
      rotate: number('Turn', -180, 180, { unit: '°' }),
      scale: number('Scale', 50, 200, { unit: '%', step: 5 }),
      moveX: number('Move sideways', -200, 200, px),
      moveY: number('Move up or down', -200, 200, px),
      motion: choice('Animation', { none: 'None', fade: 'Fades in', up: 'Slides up', left: 'Slides in from the left', right: 'Slides in from the right', zoom: 'Grows in', float: 'Floats', pulse: 'Pulses', spin: 'Turns around' }, { base: true }),
      motionTime: number('Seconds it takes', 0.5, 30, { step: 0.5, base: true }),
      speed: number('Speed of hover effects', 100, 1500, { unit: 'ms', step: 50, base: true }),
    },
  },
}
const STYLES = Object.assign({}, ...Object.values(NODE_STYLE).map(({ fields }) => fields))
// What an element can become while it is pointed at: nothing that moves the page around it.
export const HOVER_STYLES = ['color', 'background', 'gradient', 'borderColor', 'shadow', 'opacity', 'line', 'rotate', 'scale', 'moveX', 'moveY', 'radius']
export const LOOKS = { style: 'Every screen', tablet: 'Tablet', mobile: 'Phone', hover: 'When pointed at', itemHover: 'When its product is pointed at' }

// ---- Elements

export const ICONS = ['arrow-right', 'arrow-left', 'arrow-down', 'chevron-right', 'check', 'star', 'heart', 'truck', 'package', 'shield', 'refresh', 'credit-card', 'cart', 'bag', 'search', 'phone', 'mail', 'pin', 'clock', 'calendar', 'tag', 'percent', 'gift', 'sparkles', 'leaf', 'flame', 'zap', 'award', 'thumbs-up', 'user', 'home', 'menu', 'plus', 'globe', 'camera', 'headphones']
const icon = (label = 'Icon') => ({ kind: 'icon', label })
const level = choice('Heading level', { h2: 'Section', h1: 'Page', h3: 'Smaller', h4: 'Smallest', p: 'Not a heading' })
// Where a link to another site can lead. Any address would be a way to send shoppers to a copy
// of the checkout.
export const LINK_SITES = ['instagram.com', 'tiktok.com', 'youtube.com', 'facebook.com', 'x.com', 'pinterest.com', 'linkedin.com', 'threads.net', 'wa.me', 'whatsapp.com', 't.me', 'viber.com', 'maps.app.goo.gl', 'google.com']

const always = { '': 'Always' }
const show = (more = {}) => choice('Show it', {
  ...always, 'has-offers': 'While an offer runs', 'has-reviews': 'Once there are reviews', 'has-sales': 'Once something was sold',
  'cart-filled': 'With something in the cart', 'cart-empty': 'With an empty cart', narrowed: 'While searching or filtering', ...more,
})
const productShow = { 'on-sale': 'If the product is on offer', 'in-stock': 'If it is in stock', 'sold-out': 'If it is out of stock', rated: 'If it has reviews' }

export const NODES = {
  box: {
    label: 'Container', group: 'Layout', holds: true,
    hint: 'Holds other elements, and arranges them.',
    props: {
      tag: choice('Kind', { div: 'Plain', header: 'Header', nav: 'Menu', article: 'Article', aside: 'Aside', footer: 'Footer' }),
      image: { kind: 'image', label: 'Background picture' },
      overlay: color('Color over the picture'),
      overlayOpacity: number('How strong', 0, 100, { unit: '%', step: 5 }),
    },
  },
  heading: { label: 'Heading', group: 'Content', props: { text: words('Text', 200, { hint: 'Put *stars* around words to color them.' }), level } },
  text: { label: 'Text', group: 'Content', props: { text: words('Text', 3000, { multiline: true, hint: 'Put *stars* around words to color them.' }) } },
  image: { label: 'Picture', group: 'Content', props: { image: { kind: 'image', label: 'Picture' }, alt: words('What it shows, for people who cannot see it', 160) } },
  button: {
    label: 'Button or link', group: 'Content',
    props: {
      text: words('Text', 60),
      action: choice('It opens', { products: 'Your products', offers: 'Products on offer', category: 'One category', section: 'A section of this page', cart: 'The cart', email: 'An email to you', phone: 'A call to you', url: 'Your social media page' }),
      category: { kind: 'category', label: 'Category', max: 80, when: ['action', 'category'] },
      section: { kind: 'section', label: 'Section', when: ['action', 'section'] },
      url: { kind: 'url', label: 'Address', max: 300, when: ['action', 'url'] },
      look: choice('Look', { solid: 'Button', outline: 'Outline', soft: 'Soft', link: 'Plain link' }),
      icon: icon(),
      iconSide: choice('Icon', { after: 'After the text', before: 'Before the text' }),
    },
  },
  icon: { label: 'Icon', group: 'Content', props: { icon: icon() } },
  divider: { label: 'Line', group: 'Content', props: {} },

  logo: { label: 'Logo', group: 'Store', props: {} },
  store: {
    label: 'Store details', group: 'Store',
    props: { field: choice('Shows', { name: 'Name', description: 'Description', address: 'Address', email: 'Email', phone: 'Phone number', rating: 'Rating', delivery: 'Delivery cost', returns: 'Returns' }), level: { ...level, options: { p: 'Not a heading', h1: 'Page', h2: 'Section', h3: 'Smaller', h4: 'Smallest' } } },
  },
  cart: { label: 'Cart link', group: 'Store', props: { text: words('Text', 30), look: choice('Look', { both: 'Icon and text', icon: 'Icon', text: 'Text' }) } },
  newsletter: { label: 'Newsletter form', group: 'Store', props: { placeholder: words('In the empty field', 60), button: words('Button', 24) } },

  products: {
    label: 'Products', group: 'Products', holds: true, list: 'product',
    hint: 'What is inside is drawn once for each product. Everything, with search and filters, can be on a page once.',
    props: {
      source: choice('Which', { featured: 'Recommended', all: 'Everything, with search and filters', best: 'Best sellers', new: 'New arrivals', offers: 'On offer', category: 'One category', picked: 'The ones you pick' }),
      category: { kind: 'category', label: 'Category', max: 80, when: ['source', 'category'] },
      products: { kind: 'products', label: 'Products', max: 24, when: ['source', 'picked'] },
      count: number('How many', 1, 48, { value: 8 }),
      flow: choice('Shown as', { grid: 'As arranged', carousel: 'One row to swipe' }),
      empty: words('Without any', 120),
    },
  },
  'product-image': { label: 'Product picture', group: 'In a product', in: 'product', props: { second: choice('When pointed at', { no: 'Same picture', yes: 'Second picture' }) } },
  'product-name': { label: 'Product name', group: 'In a product', in: 'product', props: {} },
  'product-price': { label: 'Price', group: 'In a product', in: 'product', protected: true, hint: 'The price of the shop, with the old one while an offer runs, and whether it is sold out.', props: {} },
  'product-badge': { label: 'Offer label', group: 'In a product', in: 'product', props: {} },
  'product-rating': { label: 'Rating', group: 'In a product', in: 'product', props: { look: choice('Look', { stars: 'Stars', number: 'Number', both: 'Stars and number of reviews' }) } },
  'product-category': { label: 'Category', group: 'In a product', in: 'product', props: {} },
  'product-description': { label: 'Description', group: 'In a product', in: 'product', props: {} },
  'cart-button': { label: 'Add to cart', group: 'In a product', in: 'product', hint: 'With colors or sizes it opens the product, where they are chosen.', props: { text: words('Text', 30), look: choice('Look', { solid: 'Button', outline: 'Outline', soft: 'Soft', link: 'Plain link' }), icon: icon() } },

  search: { label: 'Search', group: 'Find products', needs: 'list', props: { placeholder: words('In the empty field', 60), button: words('Button', 24) } },
  filter: { label: 'Category filter', group: 'Find products', needs: 'list', props: { look: choice('Look', { chips: 'Buttons', list: 'List', select: 'Menu' }), all: words('For all of them', 30) } },
  sale: { label: 'Only on offer', group: 'Find products', needs: 'list', props: { text: words('Text', 40) } },
  sort: { label: 'Sort', group: 'Find products', needs: 'list', props: {} },
  count: { label: 'Number found', group: 'Find products', needs: 'list', props: {} },
  pages: { label: 'Page numbers', group: 'Find products', needs: 'list', props: {} },

  categories: { label: 'Categories', group: 'Lists', holds: true, list: 'category', hint: 'What is inside is drawn once for each category. A click shows its products.', props: { count: number('How many', 1, 24, { value: 6 }), flow: choice('Shown as', { grid: 'As arranged', carousel: 'One row to swipe' }) } },
  'category-image': { label: 'Category picture', group: 'In a category', in: 'category', props: {} },
  'category-name': { label: 'Category name', group: 'In a category', in: 'category', props: {} },
  'category-count': { label: 'Number of products', group: 'In a category', in: 'category', props: {} },
  reviews: { label: 'Reviews', group: 'Lists', holds: true, list: 'review', hint: 'What customers wrote, the best first. Without any, shoppers do not see it.', props: { count: number('How many', 1, 12, { value: 3 }), flow: choice('Shown as', { grid: 'As arranged', carousel: 'One row to swipe' }) } },
  review: { label: 'Part of a review', group: 'In a review', in: 'review', props: { field: choice('Shows', { text: 'What was written', author: 'Who wrote it', product: 'The product', rating: 'Stars', date: 'Date' }) } },
  offers: { label: 'Offers', group: 'Lists', holds: true, list: 'offer', hint: 'The offers running now. Without any, shoppers do not see it.', props: { count: number('How many', 1, 12, { value: 3 }) } },
  offer: { label: 'Part of an offer', group: 'In an offer', in: 'offer', props: { field: choice('Shows', { discount: 'Discount', name: 'Name', product: 'What it is for', ends: 'Last day' }) } },

  // A component made on this page. `values` are its own texts and pictures, by element id.
  component: { label: 'Your component', group: 'Yours', props: { component: { kind: 'component', label: 'Component' }, values: { kind: 'values', label: 'Texts and pictures' } } },
}
// Elements a component can be given other values for, and the field that changes.
export const VALUE_FIELDS = { heading: 'text', text: 'text', button: 'text', image: 'image', box: 'image' }
for (const [type, node] of Object.entries(NODES)) node.props = { ...node.props, ...(!node.protected && { show: show(node.in === 'product' ? productShow : type === 'component' || type === 'box' || ['heading', 'text', 'icon', 'button', 'image'].includes(type) ? productShow : {}) }) }

// ---- Checking

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i
const NAME = /^[a-z][a-z0-9-]{0,39}$/
export const PAGE_COLORS = ['primary', 'on-primary', 'background', 'surface', 'text', 'muted', 'line']

// Refused, and shown to admins: this is not a slip of the pen.
export function violation(message) {
  const error = new AppError(400, message)
  error.violation = true
  return error
}

export function plainText(value, label) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new AppError(400, `${label} is invalid`)
  const result = (value ?? '').trim()
  if (/<\/?[a-z]|javascript:|on\w+\s*=/i.test(result)) throw violation(`${label} must be plain text`)
  return result
}

const idOk = (id) => typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id) && !(id in {})

export function parseTokens(value) {
  if (value == null) return undefined
  if (!isObject(value) || Object.keys(value).length > MAX_TOKENS) throw new AppError(400, `A page can name up to ${MAX_TOKENS} colors of its own`)
  const tokens = Object.entries(value).map(([name, hex]) => {
    if (!NAME.test(name) || name in {} || PAGE_COLORS.includes(name)) throw new AppError(400, 'Name a color with small letters, digits and hyphens, and not like one the page has')
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new AppError(400, `${name} must be a color like #1e293b`)
    return [name, hex.toLowerCase()]
  })
  return tokens.length ? Object.fromEntries(tokens) : undefined
}

function parseColor(value, label, tokens) {
  if (typeof value === 'string' && value[0] === '$') {
    const name = value.slice(1)
    if (PAGE_COLORS.includes(name) || Object.hasOwn(tokens, name)) return value
    throw new AppError(400, `${label}: the page has no color called ${name.slice(0, 40)}`)
  }
  if (typeof value !== 'string' || !HEX.test(value)) throw new AppError(400, `${label} must be a color like #1e293b, or $primary`)
  return value.toLowerCase()
}

function parseNumber(field, value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max) throw new AppError(400, `${label} must be a number from ${field.min} to ${field.max}`)
  if (!field.step || field.step >= 1) {
    if (!Number.isInteger(value)) throw new AppError(400, `${label} must be a whole number`)
    return value
  }
  return Math.round(value * 100) / 100
}

const MOST = { px: 2000, '%': 200, vw: 100, vh: 100 }
function parseSize(field, value, label) {
  const [, count, unit] = /^(-?\d{1,4}(?:\.\d{1,2})?)(px|%|vw|vh)$/.exec(typeof value === 'string' ? value : '') ?? []
  if (!field.units.includes(unit)) throw new AppError(400, `${label} must be a size like 320${field.units[0]}${field.units.length > 1 ? ` or 50${field.units[1]}` : ''}`)
  if (Math.abs(count) > MOST[unit] || (Number(count) < 0 && !field.negative)) throw new AppError(400, `${label} must be from ${field.negative ? -MOST[unit] : 0} to ${MOST[unit]}${unit}`)
  return `${Number(count)}${unit}`
}

function parseChoice(field, value, label) {
  if (!['string', 'number'].includes(typeof value) || !Object.hasOwn(field.options, String(value))) throw new AppError(400, `${label} is not one of the choices`)
  return String(value)
}

function parseStyle(value, look, name, type, tokens) {
  if (!isObject(value)) throw new AppError(400, `${name}: ${LOOKS[look]} is invalid`)
  const result = {}
  for (const [key, given] of Object.entries(value)) {
    const field = Object.hasOwn(STYLES, key) ? STYLES[key] : null
    if (!field) throw new AppError(400, `${name} has no style called ${key.slice(0, 40)}`)
    if (given === undefined || given === null || given === '') continue
    const label = `${name}: ${field.label}`
    if (look.toLowerCase().endsWith('hover') && !HOVER_STYLES.includes(key)) throw new AppError(400, `${label} cannot change when pointed at`)
    if (look !== 'style' && field.base) throw new AppError(400, `${label} is the same on every screen`)
    if (Object.hasOwn(NODE_STYLE.layout.fields, key) && !NODES[type].holds) throw new AppError(400, `${label} is for elements that hold others`)
    result[key] = field.kind === 'color' ? parseColor(given, label, tokens)
      : field.kind === 'number' ? parseNumber(field, given, label)
        : field.kind === 'size' ? parseSize(field, given, label) : parseChoice(field, given, label)
  }
  return Object.keys(result).length ? result : undefined
}

function parseUrl(value, label, max) {
  const text = plainText(value, label)
  if (!text) return ''
  let url
  try { url = new URL(text) } catch { throw new AppError(400, `${label} must start with https://`) }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || text.length > max) throw new AppError(400, `${label} must start with https://`)
  const host = url.hostname.replace(/^www\./, '')
  if (!LINK_SITES.some((site) => host === site || (site !== 'google.com' && host.endsWith(`.${site}`)))) throw new AppError(400, `${label}: links can go to ${LINK_SITES.slice(0, 6).join(', ')} and other social networks`)
  if (host === 'google.com' && !url.pathname.startsWith('/maps')) throw new AppError(400, `${label}: only Google Maps`)
  return url.href
}

// Only uploads: a picture on another server would tell that server who visits the store.
function parseImage(value, label) {
  const url = plainText(value, label)
  if (url && !url.startsWith('/uploads/')) throw new AppError(400, `${label}: upload the picture to your store first`)
  return url && image(url, label)
}

// A price or a stock level somebody typed, where the real one belongs.
const CLAIM = /[$€£¥₹₨]\s*\d|\d\s*[$€£¥₹₨]|\b(?:rs|npr|inr|usd|eur|gbp)\.?\s*\d|\d\s*(?:rs|npr|inr|usd|eur|gbp)\b|\d\s*%|\b(?:in|out of) stock\b|\bsold out\b/i

function parseProp(field, value, label, tokens) {
  switch (field.kind) {
    case 'choice': return parseChoice(field, value, label)
    case 'number': return parseNumber(field, value, label)
    case 'color': return value === '' ? '' : parseColor(value, label, tokens)
    case 'image': return parseImage(value, label)
    case 'url': return parseUrl(value, label, field.max)
    case 'icon':
      if (value !== '' && !ICONS.includes(value)) throw new AppError(400, `${label} is not one of the icons`)
      return value
    case 'products':
      if (!Array.isArray(value) || value.length > field.max || !value.every((id) => typeof id === 'string' && /^[\w-]{1,60}$/.test(id))) throw new AppError(400, `${label}: choose up to ${field.max}`)
      return [...new Set(value)]
    case 'section': case 'component':
      if (value !== '' && !idOk(value)) throw new AppError(400, `${label} is invalid`)
      return value
    case 'values': {
      if (!isObject(value) || Object.keys(value).length > 40) throw new AppError(400, `${label} is invalid`)
      return Object.fromEntries(Object.entries(value).map(([id, given]) => {
        if (!idOk(id)) throw new AppError(400, `${label} is invalid`)
        // Which of the two it is depends on the element: `checkFree` knows.
        const text = plainText(given, label)
        if (text.length > 3000) throw new AppError(400, `${label} is too long`)
        return [id, text]
      }))
    }
    default: {
      const text = plainText(value, label)
      if (text.length > field.max) throw new AppError(400, `${label} must be ${field.max} characters or fewer`)
      return text
    }
  }
}

const NODE_KEYS = new Set(['id', 'type', 'props', 'children', ...Object.keys(LOOKS)])

function parseNode(value, state, depth) {
  if (!isObject(value)) throw new AppError(400, 'An element of the page is invalid')
  const type = String(value.type)
  if (!Object.hasOwn(NODES, type)) throw new AppError(400, `Unknown element: ${type.slice(0, 40)}`)
  const spec = NODES[type]
  const name = spec.label
  for (const key of Object.keys(value)) if (!NODE_KEYS.has(key)) throw new AppError(400, `${name}: an element has no ${key.slice(0, 40)}`)
  if (!idOk(value.id) || state.ids.has(value.id)) throw new AppError(400, `${name}: each element needs its own id`)
  state.ids.add(value.id)
  if (state.ids.size > MAX_NODES) throw new AppError(400, `A page can have up to ${MAX_NODES} elements`)
  if (depth > MAX_LEVELS) throw violation(`Elements can be ${MAX_LEVELS} deep`)

  const given = value.props ?? {}
  if (!isObject(given)) throw new AppError(400, `${name}: the fields are invalid`)
  const props = {}
  for (const [key, field] of Object.entries(given)) {
    if (!Object.hasOwn(spec.props, key)) throw new AppError(400, `${name} has no field called ${key.slice(0, 40)}`)
    if (field === undefined || field === null) continue
    // Products belong to one store, so a template has none.
    if (spec.props[key].kind === 'products' && !state.storeId) continue
    const parsed = parseProp(spec.props[key], field, `${name}: ${spec.props[key].label}`, state.tokens)
    if (parsed !== '' && !(Array.isArray(parsed) && !parsed.length)) props[key] = parsed
  }
  const looks = Object.fromEntries(Object.keys(LOOKS).flatMap((look) => {
    const style = value[look] == null ? undefined : parseStyle(value[look], look, name, type, state.tokens)
    return style ? [[look, style]] : []
  }))
  if (value.children != null && (!Array.isArray(value.children) || (!spec.holds && value.children.length))) throw new AppError(400, `${name} cannot hold other elements`)
  const children = spec.holds ? (value.children ?? []).map((child) => parseNode(child, state, depth + 1)) : null
  return { id: value.id, type, ...(Object.keys(props).length ? { props } : {}), ...looks, ...(children ? { children } : {}) }
}

// The elements of one list. state: { ids, tokens, storeId }, shared by the whole page.
export function parseNodes(value, state) {
  if (value == null) return []
  if (!Array.isArray(value)) throw new AppError(400, 'The elements of a section are a list')
  return value.map((node) => parseNode(node, state, 1))
}

// { [id]: { name, node } }: made once, used in several places.
export function parseComponents(value, state) {
  if (value == null) return undefined
  if (!isObject(value) || Object.keys(value).length > MAX_COMPONENTS) throw new AppError(400, `A page can have up to ${MAX_COMPONENTS} components`)
  const list = Object.entries(value).map(([id, component]) => {
    if (!idOk(id) || !isObject(component) || Object.keys(component).some((key) => !['name', 'node'].includes(key))) throw new AppError(400, 'A component has a name and one element')
    const name = plainText(component.name, 'The name of a component').slice(0, 40)
    if (!name) throw new AppError(400, 'Give each component a name')
    return [id, { name, node: parseNode(component.node, state, 1) }]
  })
  return list.length ? Object.fromEntries(list) : undefined
}

// Close enough to see that nobody can miss it.
const PLAIN = { opacity: [60, 100], scale: [80, 200], moveX: [-40, 40], moveY: [-40, 40], blur: [0, 0], marTop: [-60, 300], marLeft: [-60, 300], marBottom: [-60, 300], marRight: [-60, 300] }
function assertPlain(node, name) {
  const wrong = () => { throw violation(`${name}: the price of a product always has to be seen`) }
  if (node.props?.show) wrong()
  for (const look of Object.keys(LOOKS)) {
    const style = node[look]
    if (!style) continue
    if (style.hide === 'yes') wrong()
    for (const [key, [min, max]] of Object.entries(PLAIN)) if (style[key] !== undefined && (style[key] < min || style[key] > max)) wrong()
    for (const key of ['top', 'right', 'bottom', 'left']) if (style[key] && (parseFloat(style[key]) < (style[key].endsWith('%') ? 0 : -40) || parseFloat(style[key]) > (style[key].endsWith('%') ? 95 : 400))) wrong()
    if (/^\d/.test(style.height ?? '') && parseFloat(style.height) < 16) wrong()
  }
}

// Walks a page as it will be drawn, with components unfolded. visit(node, { list, levels, copies }).
export function walkFree(page, visit) {
  const components = page.components ?? {}
  const walk = (node, context, open) => {
    visit(node, context)
    if (node.type === 'component') {
      const id = node.props?.component
      if (!id || !Object.hasOwn(components, id)) return
      if (open.includes(id)) throw violation(`${components[id].name}: a component cannot hold itself`)
      walk(components[id].node, { ...context, levels: context.levels + 1, parents: [...context.parents, node] }, [...open, id])
      return
    }
    const spec = NODES[node.type]
    const inside = { ...context, levels: context.levels + 1, parents: [...context.parents, node], ...(spec.list ? { list: spec.list, listNode: node, copies: context.copies * (node.props?.count ?? spec.props.count.value) } : {}) }
    for (const child of node.children ?? []) walk(child, inside, open)
  }
  for (const section of page.sections) for (const node of section.nodes ?? []) walk(node, { section, list: null, levels: 1, copies: 1, parents: [] }, [])
}

// The rules that need the whole page: what stands inside what, how much is drawn, and that the
// price in a product is the shop's and can be seen.
export function checkFree(page) {
  const components = page.components ?? {}
  const count = { unfolded: 0, drawn: 0, lists: 0, moving: 0, listings: 0 }
  const priced = new Map()
  walkFree(page, (node, { list, listNode, levels, copies, parents }) => {
    const spec = NODES[node.type]
    count.unfolded += 1
    count.drawn += copies
    if (count.unfolded > MAX_UNFOLDED || count.drawn > MAX_DRAWN) throw violation('The page draws too many elements. Show fewer products, or use fewer elements in each')
    if (levels > MAX_LEVELS) throw violation(`Elements can be ${MAX_LEVELS} deep`)
    if (node.style?.motion && node.style.motion !== 'none' && (count.moving += copies) > MAX_MOVING * 2) throw new AppError(400, 'Too many elements move at once. Take some animations out')
    if (spec.in && spec.in !== list) throw new AppError(400, `${spec.label} only works inside ${{ product: 'Products', category: 'Categories', review: 'Reviews', offer: 'Offers' }[spec.in]}`)
    if (list && (spec.list || spec.needs || ['newsletter'].includes(node.type))) throw new AppError(400, `${spec.label} cannot be inside a list`)
    if (Object.hasOwn(productShow, node.props?.show ?? '') && list !== 'product') throw new AppError(400, `${spec.label}: that condition only works inside Products`)
    if (spec.list) {
      if ((count.lists += 1) > MAX_LISTS) throw new AppError(400, `A page can have up to ${MAX_LISTS} lists`)
      if (spec.list === 'product') priced.set(node, new Set())
      if (node.type === 'products' && node.props?.source === 'all' && (count.listings += 1) > 1) throw new AppError(400, 'Everything, with search and filters, can be on a page once')
    }
    if (node.type === 'component') {
      const id = node.props?.component
      if (id && !Object.hasOwn(components, id)) throw new AppError(400, 'This page has no such component')
      const targets = new Map()
      if (id) collect(components[id].node, targets)
      for (const [target, value] of Object.entries(node.props?.values ?? {})) {
        const at = targets.get(target)
        if (!at || !Object.hasOwn(VALUE_FIELDS, at.type)) throw new AppError(400, `${components[id]?.name ?? spec.label} has no text or picture called ${target}`)
        const field = NODES[at.type].props[VALUE_FIELDS[at.type]]
        parseProp(field, value, `${components[id].name}: ${field.label}`, {})
        if (list === 'product' && field.kind === 'text' && CLAIM.test(value)) throw violation('Prices, discounts and stock come from the shop. Use the elements for them instead of text')
      }
    }
    if (list === 'product') {
      if (['product-name', 'product-price'].includes(node.type)) priced.get(listNode).add(node.type)
      if (spec.protected) for (const one of [...parents.slice(parents.indexOf(listNode) + 1), node]) assertPlain(one, spec.label)
      const text = [node.props?.text, node.props?.alt].filter(Boolean).join(' ')
      if (text && CLAIM.test(text)) throw violation('Prices, discounts and stock come from the shop. Use the elements for them instead of text')
    }
  })
  for (const [, found] of priced) {
    if (found.size < 2) throw new AppError(400, 'Each product needs its name and its price. Put both elements inside Products')
  }
}

function collect(node, into) {
  into.set(node.id, node)
  for (const child of node.children ?? []) collect(child, into)
}

const TEXT_NODES = new Set(['heading', 'text', 'store', 'product-name', 'product-price', 'product-category', 'product-description', 'category-name', 'category-count', 'review', 'offer', 'count'])

// What stands in the way of publishing, or looks like a mistake. `colors` are those of the page:
// { background, text, primary }, and `ratio` compares two. [{ level, message }]
export function freeProblems(page, colors, ratio) {
  const problems = new Map()
  const add = (level, message) => problems.set(message, { level, message })
  const sections = new Set(page.sections.map(({ id }) => id))
  const listing = page.sections.some(({ type }) => type === 'products')
  let all = listing
  const needs = []
  const texts = []
  const known = { background: colors.background, text: colors.text, primary: colors.primary, ...page.tokens }
  // null: a gradient, a picture or something see-through. Nobody can tell from here.
  const resolve = (value) => (value[0] === '$' ? known[value.slice(1)] ?? null : value.length === 7 ? value : null)

  walkFree(page, (node, { list, parents, section }) => {
    const props = node.props ?? {}
    if (node.type === 'products' && props.source === 'all') all = true
    if (NODES[node.type].needs) needs.push(NODES[node.type].label)
    if (node.type === 'button') {
      if (props.action === 'section' && !sections.has(props.section)) add('warning', `The button "${props.text ?? ''}" leads to a section that is gone`)
      if (props.action === 'url' && !props.url) add('warning', `The button "${props.text ?? ''}" has no address`)
    }
    if (!list && props.text && CLAIM.test(props.text)) texts.push(props.text)
    if (!TEXT_NODES.has(node.type)) return
    for (const screen of ['', 'tablet', 'mobile']) {
      let back = section.style?.background || colors.background
      // Words in stars have the main color, if nothing else is said.
      let accent = known.primary ?? null
      let front = section.style?.text || (section.style?.background ? null : colors.text)
      for (const one of [...parents, node]) {
        const style = { ...one.style, ...(screen && one[screen]) }
        if (style.background) back = resolve(style.background)
        if (style.gradient || style.glass || one.props?.image || style.position === 'free' || style.layout === 'overlap') back = null
        if (style.color) front = resolve(style.color)
        if (style.accent) accent = resolve(style.accent)
      }
      if (!back || !front) continue
      const value = Math.min(ratio(front, back), accent && props.text?.includes('*') ? ratio(accent, back) : 21)
      const name = props.text ? `"${props.text.slice(0, 30)}"` : NODES[node.type].label
      if (value < 2.5) add('error', `${name} cannot be read: its color is almost that of its background`)
      else if (value < 4.5) add('warning', `${name} is hard to read. Choose colors that differ more`)
    }
  })
  if (needs.length && !all) add('error', `${needs[0]} needs the list it works on. Add Products and choose "Everything, with search and filters"`)
  for (const text of texts.slice(0, 3)) add('warning', `Check that this is still true: "${text.slice(0, 60)}"`)
  return [...problems.values()].slice(0, 12)
}

// Whether a section shows products on this screen ('desktop' or 'mobile').
export function showsProducts(page, section, screen) {
  let found = false
  walkFree({ ...page, sections: [section] }, (node, { parents }) => {
    if (node.type !== 'products') return
    const hidden = [...parents, node].some((one) => one.props?.show || (screen === 'mobile' ? one.mobile?.hide ?? one.tablet?.hide ?? one.style?.hide : one.style?.hide) === 'yes')
    if (!hidden) found = true
  })
  return found
}
