// The sections a store page is made of. A page is { theme?, look?, design?, css?, sections:
// [{ id, type, props, style?, nodes? }], components?, tokens? }: plain data, never HTML or React.
// `design` and `style` are in site-design.js, `css` in site-css.js. A `free` section is made of
// `nodes`, which site-nodes.js describes, with the page's own `components` and color `tokens`. The editor builds its form from this list, and
// frontend/components/site/StoreSite.jsx draws each type, so a new one needs both.
//
// `layout` fields belong to the page and not to its content: they are changed where sections are.
// `fallback` names the store data shown while the field is empty. `ask` is the question the
// setup puts to a vendor when neither the template nor the store has a value, and `example`
// an answer. `products` fields hold product ids: only vendors fill them in, and a page cannot be
// published without them, unless the field is `optional`. A block with a `theme` only fits pages
// with that theme. `lists`: it shows products. `always`: it cannot be hidden. `designed`: only
// drawn on pages with a design (DesignSite.jsx), so a page that has one always gets a design.
import { AppError } from './http.js'
import { SHOP_THEMES, shopBlocks } from './shop-blocks.js'
import { parseCss } from './site-css.js'
import { parseDesign, parseSectionStyle } from './site-design.js'
import { checkFree, parseComponents, parseNodes, parseTokens, plainText, violation } from './site-nodes.js'
import { image } from './validate.js'

export const MAX_SECTIONS = 20
// A page and its texts together, without its CSS and what is designed freely.
const MAX_PAGE = 60_000
// With that. A request can hold 100 KB, and the CSS has to fit too.
const MAX_FREE_PAGE = 75_000
// Elements stand in elements, two levels of data each.
const MAX_DEPTH = 28
const MAX_VALUES = 8000
const heading = { kind: 'text', label: 'Heading', max: 120 }
const intro = { kind: 'text', label: 'Text', max: 300, multiline: true }
const pill = { kind: 'text', label: 'Label', max: 30 }
const STARS = 'Put *stars* around words to color them.'
const socials = {
  instagram: { kind: 'link', label: 'Instagram link', max: 300, ask: 'Where can shoppers follow you?', example: 'https://instagram.com/yourstore' },
  tiktok: { kind: 'link', label: 'TikTok link', max: 300, example: 'https://tiktok.com/@yourstore' },
  youtube: { kind: 'link', label: 'YouTube link', max: 300, example: 'https://youtube.com/@yourstore' },
  facebook: { kind: 'link', label: 'Facebook link', max: 300, example: 'https://facebook.com/yourstore' },
}

// Where a button of the page leads.
const target = { kind: 'choice', label: 'It opens', options: { products: 'Your products', offers: 'Your offers', categories: 'Your categories', contact: 'Your contact details' }, layout: true }
const amount = { kind: 'choice', label: 'Products', options: { 4: '4', 8: '8', 12: '12' }, layout: true }

export const THEMES = { playful: 'Playful', loom: 'Loom', ...SHOP_THEMES }

export const BLOCKS = {
  header: {
    label: 'Header',
    hint: 'Your logo and store name come from My Store.',
    once: true,
    fields: {
      tagline: { kind: 'text', label: 'Tagline', max: 120 },
      size: { kind: 'choice', label: 'Size', options: { standard: 'Standard', compact: 'Compact' }, layout: true },
    },
  },
  hero: {
    label: 'Hero',
    fields: {
      image: { kind: 'image', label: 'Image', aspect: 16 / 9 },
      heading: { ...heading, fallback: 'Your store name' },
      text: intro,
      button: { kind: 'text', label: 'Button label', max: 40, hint: 'The button goes to your products. Leave it empty for no button.' },
      style: { kind: 'choice', label: 'Layout', options: { cover: 'Full width', split: 'Image beside text' }, layout: true },
    },
  },
  about: {
    label: 'About',
    fields: {
      image: { kind: 'image', label: 'Image', aspect: 4 / 3 },
      heading,
      text: { kind: 'text', label: 'Text', max: 3000, multiline: true, fallback: 'Your store description' },
    },
  },
  offers: {
    label: 'Offers',
    hint: 'Shows the offers running now. Without any, shoppers do not see this section.',
    fields: { heading },
  },
  categories: {
    label: 'Categories',
    hint: 'Shows the categories of your products. Picking one filters the product grid.',
    once: true,
    fields: { heading },
  },
  featured: {
    label: 'Featured products',
    lists: true,
    hint: 'Shows products on offer first, then the best rated.',
    fields: {
      heading,
      text: intro,
      count: { kind: 'choice', label: 'Products', options: { 4: '4', 8: '8' }, layout: true },
    },
  },
  products: {
    label: 'All products',
    lists: true,
    hint: 'Shows every published product.',
    once: true,
    fields: {
      heading,
      text: intro,
      density: { kind: 'choice', label: 'Grid', options: { standard: 'Standard', dense: 'Dense' }, layout: true },
    },
  },
  contact: {
    label: 'Contact',
    hint: 'The address, email and phone number come from My Store.',
    fields: { heading, text: intro },
  },
  footer: {
    label: 'Footer',
    once: true,
    fields: { text: { kind: 'text', label: 'Text', max: 300, multiline: true } },
  },
  announcement: {
    label: 'Announcement',
    designed: true,
    hint: 'A thin strip. Without text it is not shown.',
    fields: {
      text: { kind: 'text', label: 'Text', max: 120, example: 'Free delivery this week' },
      button: { kind: 'text', label: 'Link text', max: 30 },
      target,
    },
  },
  banner: {
    label: 'Promotional banner',
    designed: true,
    hint: 'For a sale or a season. Without a heading it shows your first running offer.',
    fields: {
      image: { kind: 'image', label: 'Image', aspect: 16 / 7 },
      label: pill,
      heading: { ...heading, fallback: 'Your first running offer' },
      text: intro,
      button: { kind: 'text', label: 'Button label', max: 40 },
      target,
      style: { kind: 'choice', label: 'Layout', options: { cover: 'Text over the image', split: 'Image beside text', card: 'Colored panel' }, layout: true },
    },
  },
  'best-sellers': {
    label: 'Best sellers',
    designed: true,
    lists: true,
    hint: 'Shows what sold most. It appears with your first order.',
    fields: { heading, text: intro, count: amount },
  },
  'new-arrivals': {
    label: 'New arrivals',
    designed: true,
    lists: true,
    hint: 'Shows the products you added last.',
    fields: { heading, text: intro, count: amount },
  },
  collection: {
    label: 'Product collection',
    designed: true,
    lists: true,
    hint: 'Shows the products you pick, or else those of a category.',
    fields: {
      heading,
      text: intro,
      products: { kind: 'products', label: 'Products', max: 12, optional: true },
      category: { kind: 'category', label: 'Category', max: 80 },
      count: amount,
    },
  },
  gallery: {
    label: 'Image gallery',
    designed: true,
    fields: {
      heading,
      ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((number) => [`image${number}`, { kind: 'image', label: `Image ${number}`, aspect: 1 }])),
      layout: { kind: 'choice', label: 'Layout', options: { grid: 'Grid', mosaic: 'First one large', row: 'One row' }, layout: true },
    },
  },
  testimonials: {
    label: 'Customer reviews',
    designed: true,
    hint: 'Shows what your customers wrote, the best first. It appears with your first review.',
    fields: { heading, text: intro, count: { ...amount, options: { 3: '3', 6: '6' } } },
  },
  newsletter: {
    label: 'Newsletter',
    designed: true,
    once: true,
    hint: 'Sign-ups are listed on your Template page.',
    fields: { heading, text: intro, button: { kind: 'text', label: 'Button label', max: 24 } },
  },
  text: {
    label: 'Text',
    designed: true,
    fields: { heading, text: { kind: 'text', label: 'Text', max: 3000, multiline: true }, button: { kind: 'text', label: 'Button label', max: 40 }, target },
  },
  image: {
    label: 'Image',
    designed: true,
    fields: {
      image: { kind: 'image', label: 'Image', aspect: 16 / 9 },
      caption: { kind: 'text', label: 'Caption', max: 160 },
      size: { kind: 'choice', label: 'Size', options: { page: 'As wide as the page', small: 'Small', medium: 'Medium' }, layout: true },
    },
  },
  social: {
    label: 'Social links',
    designed: true,
    once: true,
    fields: { heading, ...socials },
  },
  // Made of elements by the vendor: site-nodes.js. `title` names it in the editor.
  free: {
    label: 'Free design',
    designed: true,
    hint: 'Built from elements you arrange yourself.',
    fields: {
      title: { kind: 'text', label: 'Name, for you', max: 40, layout: true },
      place: { kind: 'choice', label: 'Used as', options: { content: 'Part of the page', header: 'Header, also on product pages', footer: 'Footer, also on product pages' }, layout: true },
    },
  },
  // The Playful look, drawn by frontend/components/site/PlayfulSite.jsx.
  'play-bar': {
    label: 'Announcement',
    theme: 'playful',
    hint: 'The strip above everything. Without text it is not shown.',
    once: true,
    fields: {
      text: { kind: 'text', label: 'Announcement', max: 80, example: 'Free delivery over $35' },
      text2: { kind: 'text', label: 'Second announcement', max: 80, example: 'New: the autumn collection is here' },
    },
  },
  'play-nav': {
    label: 'Menu',
    always: true,
    theme: 'playful',
    hint: 'Your logo, store name and categories come from your store.',
    once: true,
    fields: {},
  },
  'play-hero': {
    label: 'Hero',
    theme: 'playful',
    hint: 'The rating comes from your reviews. Empty images show your products.',
    once: true,
    fields: {
      heading: { ...heading, max: 60, hint: STARS, fallback: 'Your store name', ask: 'What is your store about, in a few words?', example: 'Happy pets, *happier* homes.' },
      text: { ...intro, fallback: 'Your store description' },
      image: { kind: 'image', label: 'Large image', aspect: 1, hint: 'A picture without a background (PNG) looks best.', ask: 'Which picture shows your store best?' },
      image2: { kind: 'image', label: 'Small image', aspect: 1 },
      button: { kind: 'text', label: 'Button label', max: 24 },
      button2: { kind: 'text', label: 'Second button label', max: 24 },
      sticker: { kind: 'text', label: 'Pink sticker', max: 24, ask: 'What is new in your store?', example: 'New autumn box' },
      sticker2: { kind: 'text', label: 'Green sticker', max: 24, example: 'Vet approved' },
      proof: { kind: 'text', label: 'Trust line', max: 40, ask: 'What makes shoppers trust you? Only write what is true.', example: 'Family business since 2012' },
      proofText: { kind: 'text', label: 'Below the trust line', max: 60, example: 'Packed by hand in our own shop' },
    },
  },
  'play-categories': {
    label: 'Category circles',
    theme: 'playful',
    hint: 'Shows your categories, with a product picture and the number of products.',
    once: true,
    fields: {},
  },
  'play-products': {
    label: 'Products',
    lists: true,
    theme: 'playful',
    hint: 'Shows the products you pick. A button opens all of them.',
    once: true,
    fields: {
      products: { kind: 'products', label: 'Favorite products', max: 8, ask: 'Which products are your favorites?' },
      label: pill,
      heading: { ...heading, max: 60, hint: STARS },
    },
  },
  'play-promo': {
    label: 'Promotion',
    theme: 'playful',
    hint: 'Without a heading it shows your first running offer.',
    fields: {
      label: pill,
      heading: { ...heading, max: 80, hint: STARS, ask: 'You have no offer running. What do you want to promote?', example: 'Build their monthly box.' },
      text: { ...intro, example: 'Pick 5 favorites and choose how often.' },
      button: { kind: 'text', label: 'Button label', max: 24 },
      image: { kind: 'image', label: 'Image', aspect: 1, hint: 'Without one it shows your products.' },
      sticker: { kind: 'text', label: 'Pink sticker', max: 24, example: '1st toy free' },
      sticker2: { kind: 'text', label: 'Yellow sticker', max: 24, example: '$39 / month' },
    },
  },
  'play-collections': {
    label: 'Two categories',
    theme: 'playful',
    hint: 'Your two largest categories, unless you pick others.',
    fields: {
      category1: { kind: 'category', label: 'First category', max: 80 },
      heading1: { ...heading, label: 'First heading', max: 40, fallback: 'The category' },
      text1: { ...intro, label: 'First text', max: 120, ask: 'What do shoppers find in your first category?', example: 'Food, chews, walk gear and the comfiest beds.' },
      image1: { kind: 'image', label: 'First image', aspect: 1 },
      category2: { kind: 'category', label: 'Second category', max: 80 },
      heading2: { ...heading, label: 'Second heading', max: 40, fallback: 'The category' },
      text2: { ...intro, label: 'Second text', max: 120, ask: 'And in your second category?', example: 'Scratchers, wet food and sunny-spot beds.' },
      image2: { kind: 'image', label: 'Second image', aspect: 1 },
    },
  },
  'play-perks': {
    label: 'Promises',
    theme: 'playful',
    hint: 'Up to four reasons to buy from you. One without a title is not shown.',
    fields: Object.assign({}, ...[
      ['100%', 'Human-grade food', 'Real meat first. No fillers.'],
      ['48h', 'Fast delivery', 'On orders over $35, straight to your door.'],
      ['30 day', 'Money-back guarantee', 'Not happy? Full refund, no questions asked.'],
      ['Vet', 'Checked by vets', 'Every recipe is signed off by our team.'],
    ].map(([badge, title, text], index) => ({
      [`badge${index + 1}`]: { kind: 'text', label: `${index + 1}. Badge`, max: 10, example: badge },
      [`title${index + 1}`]: { kind: 'text', label: `${index + 1}. Title`, max: 40, example: title, ask: `Promise ${index + 1}: what can shoppers count on?` },
      [`text${index + 1}`]: { kind: 'text', label: `${index + 1}. Text`, max: 100, example: text },
    }))),
  },
  'play-reviews': {
    label: 'Reviews',
    theme: 'playful',
    hint: 'Shows what your customers wrote. It appears with your first review.',
    once: true,
    fields: { label: pill, heading: { ...heading, max: 60, hint: STARS } },
  },
  'play-footer': {
    label: 'Newsletter and footer',
    theme: 'playful',
    hint: 'Sign-ups are listed on your Template page. The contact details come from My Store.',
    once: true,
    fields: {
      heading: { ...heading, max: 40, hint: STARS },
      text: { ...intro, max: 160 },
      button: { kind: 'text', label: 'Button label', max: 24 },
      image: { kind: 'image', label: 'Mascot', aspect: 1, hint: 'Without one it shows your logo.' },
      ...socials,
    },
  },
  // The Loom look, drawn by frontend/components/site/LoomSite.jsx.
  'loom-nav': {
    label: 'Menu and colors',
    always: true,
    theme: 'loom',
    hint: 'The pattern is woven from your store name. Your logo and name come from My Store.',
    once: true,
    fields: {
      color: { kind: 'choice', label: 'Color of the cloth', options: { pine: 'Pine', indigo: 'Indigo', plum: 'Plum', soot: 'Soot' } },
    },
  },
  'loom-hero': {
    label: 'Hero',
    theme: 'loom',
    hint: 'Without an image it shows one of your products, with its price.',
    once: true,
    fields: {
      heading: { ...heading, max: 60, hint: STARS, fallback: 'Your store name', ask: 'What do you sell, in a few words?', example: 'Things made to be *used daily*' },
      text: { ...intro, max: 200, fallback: 'Your store description' },
      image: { kind: 'image', label: 'Image', aspect: 4 / 5 },
      button: { kind: 'text', label: 'Button label', max: 24 },
    },
  },
  'loom-categories': {
    label: 'Category shelf',
    theme: 'loom',
    hint: 'Your six largest categories, side by side like rolls of cloth.',
    once: true,
    fields: {},
  },
  'loom-products': {
    label: 'Products',
    lists: true,
    theme: 'loom',
    hint: 'Shows the products you pick. With five or seven, the first one is shown large.',
    once: true,
    fields: {
      products: { kind: 'products', label: 'Favorite products', max: 8, ask: 'Which products are your favorites?' },
      heading: { ...heading, max: 60, hint: STARS },
      text: { ...intro, max: 160 },
    },
  },
  'loom-offer': {
    label: 'Offer',
    theme: 'loom',
    hint: 'Without a heading it shows your first running offer. Without one of those, shoppers do not see it.',
    fields: {
      heading: { ...heading, max: 80, hint: STARS },
      text: { ...intro, max: 160 },
      button: { kind: 'text', label: 'Button label', max: 24 },
    },
  },
  'loom-story': {
    label: 'Story',
    theme: 'loom',
    hint: 'Without an image or text of its own, shoppers do not see it while the hero shows your store description.',
    once: true,
    fields: {
      image: { kind: 'image', label: 'Image', aspect: 1, ask: 'Do you have a picture of your shop, your work or yourself?' },
      heading: { ...heading, max: 60, hint: STARS, fallback: 'About and your store name' },
      text: { kind: 'text', label: 'Text', max: 1200, multiline: true, fallback: 'Your store description' },
    },
  },
  'loom-promises': {
    label: 'Promises',
    theme: 'loom',
    hint: 'Up to three things shoppers can count on. One without a title is not shown.',
    once: true,
    fields: Object.assign({}, ...[
      ['Cash on delivery', 'Pay when your order arrives.'],
      ['Packed the same day', 'Order before noon and it leaves in the afternoon.'],
      ['Repairs for life', 'Bring it back and we mend it.'],
    ].map(([title, text], index) => ({
      [`title${index + 1}`]: { kind: 'text', label: `${index + 1}. Title`, max: 40, example: title, ask: `Promise ${index + 1}: what can shoppers count on? Only write what is true.` },
      [`text${index + 1}`]: { kind: 'text', label: `${index + 1}. Text`, max: 120, example: text },
    }))),
  },
  'loom-reviews': {
    label: 'Reviews',
    theme: 'loom',
    hint: 'Shows what your customers wrote. It appears with your first review.',
    once: true,
    fields: { heading: { ...heading, max: 60, hint: STARS } },
  },
  'loom-footer': {
    label: 'Newsletter and footer',
    theme: 'loom',
    hint: 'Sign-ups are listed on your Template page. The contact details come from My Store.',
    once: true,
    fields: {
      heading: { ...heading, max: 40, hint: STARS },
      text: { ...intro, max: 160 },
      button: { kind: 'text', label: 'Button label', max: 24 },
      ...socials,
    },
  },
  // Stride, Blocks, Notch, Bloom, Market and Drop.
  ...shopBlocks({ heading, intro, socials, STARS }),
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

// Before anything walks through it: how deep it is, and how much it holds.
export function assertShape(value) {
  let count = 0
  let level = [value]
  for (let depth = 0; level.length; depth += 1) {
    if (depth > MAX_DEPTH) throw violation('The page is nested too deeply')
    count += level.length
    if (count > MAX_VALUES) throw violation('The page holds too much')
    level = level.flatMap((item) => (item && typeof item === 'object' ? Object.values(item) : []))
  }
}

export function assertSize(page, content = {}) {
  const { css: _css, components, ...rest } = page
  const plain = { ...rest, sections: page.sections.map(({ nodes: _nodes, ...section }) => section) }
  const weigh = (value) => Buffer.byteLength(JSON.stringify(value))
  if (weigh([plain, content]) > MAX_PAGE || weigh([rest, components ?? {}, content]) > MAX_FREE_PAGE) throw new AppError(400, 'The page is too large. Shorten its texts or take out a section')
}

function parseField(field, value, label) {
  if (field.kind === 'products') {
    const ids = value ?? []
    if (!Array.isArray(ids) || !ids.every((id) => /^[\w-]{1,60}$/.test(id))) throw new AppError(400, `${label} is invalid`)
    if (ids.length > field.max) throw new AppError(400, `${label}: choose up to ${field.max}`)
    return [...new Set(ids)]
  }
  if (field.kind === 'choice') {
    const choice = value === undefined ? Object.keys(field.options)[0] : String(value)
    if (!Object.hasOwn(field.options, choice)) throw new AppError(400, `${label} is not one of the choices`)
    return choice
  }
  const result = plainText(value, label)
  if (field.kind === 'image') return result && image(result, label)
  if (result.length > field.max) throw new AppError(400, `${label} must be ${field.max} characters or fewer`)
  if (field.kind === 'link' && result && !/^https:\/\/[^\s/]+\.[^\s]+$/.test(result)) throw new AppError(400, `${label} must start with https://`)
  return result
}

const HEX = /^#[0-9A-Fa-f]{6}$/
function parseLook(value) {
  if (value == null) return undefined
  if (!isObject(value)) throw new AppError(400, 'The page look is invalid')
  for (const key of Object.keys(value)) {
    if (!['background', 'text', 'accent'].includes(key)) throw new AppError(400, 'Look can have background, text and accent only')
  }
  const look = {}
  for (const key of ['background', 'text', 'accent']) {
    if (value[key] == null || value[key] === '') continue
    if (!HEX.test(String(value[key]))) throw new AppError(400, `${key} must be a color like #1e293b`)
    look[key] = String(value[key]).toLowerCase()
  }
  return Object.keys(look).length ? look : undefined
}

const PAGE_KEYS = new Set(['theme', 'look', 'design', 'css', 'sections', 'components', 'tokens'])
const SECTION_KEYS = new Set(['id', 'type', 'props', 'style', 'nodes'])

// A page from the editor, an AI app or an admin. Unknown sections are refused. Unknown fields are
// dropped. Never HTML or code. limits: { maxSections, blocked: [type], storeId, maxCssBytes }.
// CSS belongs to one store, so without a storeId a page cannot have any.
export function parsePage(value, { maxSections = MAX_SECTIONS, blocked = [], storeId, maxCssBytes } = {}) {
  if (!isObject(value) || !Array.isArray(value.sections)) throw new AppError(400, 'The page is invalid')
  if (value.sections.length > maxSections) throw new AppError(400, `A page can have up to ${maxSections} sections`)
  assertShape(value)
  for (const key of Object.keys(value)) {
    if (!PAGE_KEYS.has(key)) throw new AppError(400, 'Send a page with theme, look, design, tokens, components, css and sections only')
  }
  const { theme } = value
  if (theme !== undefined && !Object.hasOwn(THEMES, String(theme))) throw new AppError(400, 'Unknown theme')
  if (theme && (value.components || value.tokens)) throw new AppError(400, 'A page with a theme has no free sections')
  const tokens = parseTokens(value.tokens)
  const free = { ids: new Set(), tokens: tokens ?? {}, storeId }
  const components = parseComponents(value.components, free)
  const ids = new Set()
  const types = new Set()
  const sections = value.sections.map((section) => {
    if (!isObject(section)) throw new AppError(400, 'The page is invalid')
    for (const key of Object.keys(section)) {
      if (!SECTION_KEYS.has(key)) throw new AppError(400, 'Each section has an id, a type, props, a style and, if it is free, nodes')
    }
    const type = String(section?.type)
    if (!Object.hasOwn(BLOCKS, type)) throw new AppError(400, `Unknown section: ${type.slice(0, 40)}`)
    const block = BLOCKS[type]
    if (block.theme !== theme) throw new AppError(400, `${block.label} does not fit this theme`)
    if (blocked.includes(type)) throw new AppError(403, `${block.label} sections are turned off at the moment`)
    const id = String(section.id ?? '')
    if (!/^[a-z0-9-]{1,40}$/.test(id) || id in {} || ids.has(id)) throw new AppError(400, 'Each section needs its own id')
    if (block.once && types.has(type)) throw new AppError(400, `A page can have one ${block.label} section`)
    ids.add(id)
    types.add(type)
    const given = isObject(section.props) ? section.props : {}
    // Products belong to one store, so a template has none. Unknown fields are dropped.
    const props = Object.entries(block.fields).filter(([, field]) => field.kind !== 'products').map(([key, field]) => [key, parseField(field, Object.hasOwn(given, key) ? given[key] : undefined, `${block.label}: ${field.label}`)])
    const style = section.style == null ? undefined : parseSectionStyle(section.style, theme, block)
    if (type !== 'free' && section.nodes != null) throw new AppError(400, `${block.label} is drawn already. Only a free section has nodes`)
    return { id, type, props: Object.fromEntries(props), ...(style ? { style } : {}), ...(type === 'free' ? { nodes: parseNodes(section.nodes, free) } : {}) }
  })
  const look = parseLook(value.look)
  const needsDesign = !theme && (Boolean(value.css) || sections.some(({ type, style }) => BLOCKS[type].designed || style))
  const design = value.design != null || needsDesign ? parseDesign(value.design ?? {}, theme) : undefined
  if (value.css && !storeId) throw new AppError(400, 'A template cannot have CSS of its own')
  const css = value.css ? parseCss(value.css, storeId, maxCssBytes) : undefined
  const page = { ...(theme ? { theme } : {}), ...(look ? { look } : {}), ...(design ? { design } : {}), ...(tokens ? { tokens } : {}), ...(components ? { components } : {}), ...(css ? { css } : {}), sections }
  checkFree(page)
  assertSize(page)
  return page
}

// AI page edits: extra keys are refused, not dropped, so a page cannot smuggle code.
export function assertStrictPage(value, limits) {
  const page = parsePage(value, limits)
  for (const section of value.sections) {
    const block = BLOCKS[String(section.type)]
    const given = isObject(section.props) ? section.props : {}
    for (const key of Object.keys(given)) {
      if (!Object.hasOwn(block.fields, key)) throw new AppError(400, `${block.label} has no field called ${key.slice(0, 40)}`)
    }
  }
  return page
}

// What a vendor wrote over the template: { [section id]: { [field]: value } }. Only text, images
// and products can be changed. A value equal to the template's is left out, so a newer template can
// still improve it. Content of sections the page no longer has is kept from `existing`.
export function parseContent(page, value, existing = {}) {
  if (!isObject(value)) throw new AppError(400, 'The content is invalid')
  assertShape(value)
  const sections = new Map(page.sections.map((section) => [section.id, section]))
  const content = Object.fromEntries(Object.entries(existing).filter(([id]) => !sections.has(id)))
  for (const [id, fields] of Object.entries(value)) {
    const section = sections.get(id)
    if (!section) continue
    if (!isObject(fields)) throw new AppError(400, 'The content is invalid')
    const block = BLOCKS[section.type]
    const changed = {}
    for (const [key, given] of Object.entries(fields)) {
      const field = Object.hasOwn(block.fields, key) ? block.fields[key] : null
      if (!field || field.layout) throw new AppError(400, `${block.label} has no text or image called ${key.slice(0, 40)}`)
      const parsed = parseField(field, given, `${block.label}: ${field.label}`)
      if (Array.isArray(parsed) ? parsed.length : parsed !== (section.props[key] ?? '')) changed[key] = parsed
    }
    if (Object.keys(changed).length) content[id] = changed
  }
  assertSize(page, content)
  return content
}

export const mergePage = (page, content) => ({
  ...page,
  sections: page.sections.map((section) => ({ ...section, props: { ...section.props, ...content[section.id] } })),
})

// The product ids of each field that has to be filled in before publishing.
export const productPicks = (page) => page.sections.flatMap(({ type, props }) =>
  Object.entries(BLOCKS[type]?.fields ?? {}).filter(([, field]) => field.kind === 'products' && !field.optional).map(([key]) => props[key] ?? []))

// Every uploaded image in a page or its content.
export function imagesIn(value) {
  if (typeof value === 'string') return value.startsWith('/uploads/') ? [value] : []
  return value && typeof value === 'object' ? Object.values(value).flatMap(imagesIn) : []
}
