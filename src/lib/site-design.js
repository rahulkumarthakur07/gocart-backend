// What a store can change about how its page looks, without CSS: the `design` of a page and the
// `style` of one section. Both are plain values from these lists. frontend/lib/site-design.js
// turns them into CSS variables, so a new field needs both.
//
// `themes` fields also work on pages with a theme. The others are for the standard page, whose
// header, cards and buttons are drawn from them.
import { AppError } from './http.js'

const choice = (label, options, more) => ({ kind: 'choice', label, options, ...more })
const color = (label, more) => ({ kind: 'color', label, ...more })

// Loaded with the site (frontend/components/site/fonts.js), never from another server.
export const FONTS = {
  '': 'The one of the template', outfit: 'Outfit', inter: 'Inter', poppins: 'Poppins', montserrat: 'Montserrat', 'dm-sans': 'DM Sans',
  'space-grotesk': 'Space Grotesk', oswald: 'Oswald', lora: 'Lora', playfair: 'Playfair Display',
}

export const DESIGN = {
  colors: {
    label: 'Colors',
    fields: {
      background: color('Page background', { themes: true }),
      primary: color('Buttons and accents', { themes: true }),
      text: color('Text'),
      muted: color('Quiet text'),
      surface: color('Cards and panels'),
      header: color('Header background'),
      footer: color('Footer background'),
    },
  },
  type: {
    label: 'Text',
    fields: {
      font: choice('Font', FONTS, { themes: true }),
      headingFont: choice('Heading font', FONTS, { themes: true }),
      textSize: choice('Text size', { standard: 'Standard', small: 'Small', large: 'Large' }),
      headingSize: choice('Heading size', { standard: 'Standard', small: 'Small', large: 'Large', huge: 'Very large' }),
      headingWeight: choice('Heading weight', { 600: 'Semi-bold', 400: 'Light', 500: 'Medium', 700: 'Bold' }, { value: '600' }),
      headingCase: choice('Heading letters', { none: 'As written', uppercase: 'Capitals' }),
    },
  },
  buttons: {
    label: 'Buttons',
    fields: {
      buttonStyle: choice('Style', { solid: 'Filled', outline: 'Outline', soft: 'Soft' }),
      buttonShape: choice('Shape', { rounded: 'Rounded', square: 'Square', pill: 'Pill' }),
      buttonSize: choice('Size', { standard: 'Standard', small: 'Small', large: 'Large' }),
    },
  },
  layout: {
    label: 'Page',
    fields: {
      width: choice('Page width', { standard: 'Standard', narrow: 'Narrow', wide: 'Wide', full: 'Full window' }),
      spacing: choice('Space between sections', { standard: 'Standard', compact: 'Compact', airy: 'Airy' }),
      radius: choice('Corners', { standard: 'Standard', none: 'Square', small: 'Small', large: 'Large' }),
      shadow: choice('Shadows', { none: 'None', soft: 'Soft', strong: 'Strong' }),
      motion: choice('Sections appear', { none: 'At once', fade: 'Fading in', slide: 'Sliding up' }),
      speed: choice('Speed of effects', { standard: 'Standard', slow: 'Slow', fast: 'Fast' }),
    },
  },
  header: {
    label: 'Header and footer',
    fields: {
      headerLayout: choice('Header', { left: 'Logo left, menu right', center: 'Centered', split: 'Menu left, logo in the middle' }),
      headerSticky: choice('Header stays on top', { no: 'No', yes: 'Yes' }),
      menuStyle: choice('Menu links', { plain: 'Plain', underline: 'Underlined', pill: 'Pills' }),
      search: choice('Search bar', { hide: 'Hide', show: 'Show', wide: 'Show, full width' }),
      footerLayout: choice('Footer', { simple: 'Simple', columns: 'Columns', center: 'Centered' }),
    },
  },
  cards: {
    label: 'Products',
    fields: {
      cardStyle: choice('Card', { plain: 'Plain', bordered: 'With a line', raised: 'With a shadow', filled: 'Filled' }),
      imageRatio: choice('Picture shape', { square: 'Square', portrait: 'Portrait', landscape: 'Landscape' }),
      imageFit: choice('Picture', { contain: 'Whole picture', cover: 'Fill the shape' }),
      cardAlign: choice('Text of a card', { left: 'Left', center: 'Centered' }),
      cardHover: choice('When pointed at', { zoom: 'Picture grows', none: 'Nothing', lift: 'Card lifts', fade: 'Picture fades' }),
      listLayout: choice('Show products as', { grid: 'Grid', list: 'List' }),
      columns: { kind: 'range', label: 'In a row on a computer', min: 2, max: 6, value: 4 },
      columnsTablet: { kind: 'range', label: 'In a row on a tablet', min: 1, max: 4, value: 3 },
      columnsMobile: { kind: 'range', label: 'In a row on a phone', min: 1, max: 3, value: 2 },
      gap: choice('Space between products', { standard: 'Standard', small: 'Small', large: 'Large' }),
      categoryStyle: choice('Categories', { chips: 'Buttons', cards: 'Pictures', circles: 'Circles' }),
    },
  },
  product: {
    label: 'Product page',
    fields: {
      productLayout: choice('Pictures', { left: 'Left of the text', right: 'Right of the text', stacked: 'Above the text' }),
      gallery: choice('Small pictures', { side: 'Beside the large one', below: 'Below the large one', hidden: 'Hide them' }),
    },
  },
}
const FIELDS = Object.assign({}, ...Object.values(DESIGN).map(({ fields }) => fields))

export const SECTION_STYLE = {
  hide: choice('Show on', { '': 'Every screen', mobile: 'Computers and tablets', desktop: 'Phones only' }, { themes: true }),
  background: color('Background'),
  text: color('Text'),
  align: choice('Align', { '': 'As designed', left: 'Left', center: 'Center', right: 'Right' }),
  width: choice('Width', { '': 'As the page', narrow: 'Narrow', wide: 'Wide', full: 'Full window' }),
  height: { kind: 'range', label: 'Smallest height', min: 0, max: 900, step: 20, value: 0, unit: 'px' },
  space: { kind: 'range', label: 'Space above and below', min: 0, max: 200, step: 4, unit: 'px' },
  spaceMobile: { kind: 'range', label: 'Space on a phone', min: 0, max: 120, step: 4, unit: 'px' },
  columns: { kind: 'range', label: 'Products in a row', min: 2, max: 6, only: 'products' },
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const HEX = /^#[0-9a-f]{6}$/i

function parseValue(field, value, label) {
  if (field.kind === 'color') {
    if (typeof value !== 'string' || !HEX.test(value)) throw new AppError(400, `${label} must be a color like #1e293b`)
    return value.toLowerCase()
  }
  if (field.kind === 'range') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < field.min || value > field.max) throw new AppError(400, `${label} must be a whole number from ${field.min} to ${field.max}`)
    return value
  }
  if (!['string', 'number'].includes(typeof value) || !Object.hasOwn(field.options, String(value))) throw new AppError(400, `${label} is not one of the choices`)
  return String(value)
}

// Only what differs from the standard is kept, in the order of the list, so that two designs
// that look the same are the same. Unknown names are refused: nobody sends one by accident.
function parseValues(fields, value, theme, what) {
  if (!isObject(value)) throw new AppError(400, `The ${what} is invalid`)
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) throw new AppError(400, `The ${what} has no field called ${key.slice(0, 40)}`)
    if (theme && !fields[key].themes) throw new AppError(400, `${fields[key].label} cannot be changed in this template`)
  }
  return Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => {
    if (value[key] === undefined || value[key] === null || (field.kind === 'color' && value[key] === '')) return []
    const parsed = parseValue(field, value[key], field.label)
    const standard = field.kind === 'choice' ? standardOf(field) : field.value
    return parsed === standard ? [] : [[key, parsed]]
  }))
}

// The first choice, unless `value` says another: JavaScript lists keys that are numbers by size.
const standardOf = (field) => field.value ?? Object.keys(field.options)[0]

export const parseDesign = (value, theme) => parseValues(FIELDS, value, theme, 'design')

export function parseSectionStyle(value, theme, block) {
  const style = parseValues(SECTION_STYLE, value, theme, 'style of a section')
  if (style.columns && !block.lists) throw new AppError(400, `${block.label} does not list products`)
  // The menu of a theme holds the cart.
  if (style.hide && block.always) throw new AppError(400, `${block.label} cannot be hidden: it holds the cart`)
  return Object.keys(style).length ? style : undefined
}

// ---- Can it be read?

const channel = (value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
const luminance = (hex) => [1, 3, 5].reduce((sum, at, index) => sum + channel(parseInt(hex.slice(at, at + 2), 16) / 255) * [0.2126, 0.7152, 0.0722][index], 0)
// 1 is the same color, 21 is black on white.
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

const INK = { playful: '#1d1b2b', loom: '#12382f', stride: '#1d1d1f', blocks: '#17171a', notch: '#161618', bloom: '#1a1c1a', market: '#14171c', drop: '#101114', shelf: '#1c1f3a', frame: '#141414', story: '#0f1733', arena: '#111214', orbit: '#0a0a0a', volt: '#0b0b0c', diya: '#211a16', haven: '#33302a', bazaar: '#15201f' }
// What a page without a text color gets: `readable` in frontend/lib/site-design.js.
const readable = (hex) => (luminance(hex) > 0.22 ? '#1e293b' : '#f8fafc')

// The colors a page is drawn in, for the parts that are designed freely.
export function colorsOf(page) {
  const background = page.design?.background || page.look?.background || '#ffffff'
  const text = page.design?.text || page.look?.text || readable(background)
  return { background, text, primary: page.design?.primary || text }
}

// Text nobody can read is a way to hide something. [{ level, message }]
export function contrastProblems(page) {
  const design = page.design ?? {}
  const background = design.background || page.look?.background || (page.theme ? '' : '#ffffff')
  const text = design.text || page.look?.text || INK[page.theme] || readable(background)
  const pairs = background ? [[text, background, 'The text on the page background']] : []
  if (!page.theme) {
    pairs.push([text, design.surface || background, 'The text on cards and panels'])
    if (design.muted) pairs.push([design.muted, background, 'The quiet text'])
    for (const { style } of page.sections) if (style?.text) pairs.push([style.text, style.background || background, 'The text of a section'])
  }
  return pairs.flatMap(([front, back, name]) => {
    const ratio = contrast(front, back)
    if (ratio < 2.5) return [{ level: 'error', message: `${name} cannot be read: ${front} on ${back} is almost the same color` }]
    return ratio < 4.5 ? [{ level: 'warning', message: `${name} is hard to read. Choose colors that differ more` }] : []
  })
}

// Starting points in the editor, and examples for AI apps.
export const PRESETS = {
  minimal: { label: 'Minimal', design: { background: '#ffffff', text: '#111111', primary: '#111111', surface: '#f6f6f6', font: 'inter', headingWeight: '500', buttonShape: 'square', radius: 'none', spacing: 'airy', cardHover: 'fade', imageRatio: 'portrait', columns: 3 } },
  premium: { label: 'Premium dark', design: { background: '#0b0f17', text: '#f1f5f9', muted: '#94a3b8', primary: '#38bdf8', surface: '#151b27', header: '#0b0f17', footer: '#070a10', font: 'space-grotesk', headingSize: 'large', width: 'wide', shadow: 'strong', headerSticky: 'yes', cardStyle: 'filled', cardHover: 'lift', search: 'show' } },
  classic: { label: 'Classic', design: { background: '#fbf8f3', text: '#2b2118', muted: '#75665a', primary: '#8a4b2a', surface: '#f2ebe0', font: 'lora', headingFont: 'playfair', headingSize: 'large', buttonStyle: 'outline', radius: 'small', headerLayout: 'center', footerLayout: 'center', cardAlign: 'center', categoryStyle: 'cards' } },
  bold: { label: 'Bold', design: { background: '#fff7e6', text: '#1c1917', primary: '#dc2626', surface: '#ffffff', header: '#facc15', font: 'dm-sans', headingFont: 'oswald', headingSize: 'huge', headingWeight: '700', headingCase: 'uppercase', buttonSize: 'large', buttonShape: 'square', radius: 'none', cardStyle: 'bordered', menuStyle: 'underline' } },
  soft: { label: 'Soft', design: { background: '#fdf6f8', text: '#3b2a33', muted: '#7d6671', primary: '#b03a6a', surface: '#ffffff', font: 'poppins', buttonShape: 'pill', buttonStyle: 'soft', radius: 'large', shadow: 'soft', cardStyle: 'raised', categoryStyle: 'circles', menuStyle: 'pill', motion: 'fade' } },
  market: { label: 'Busy shop', design: { font: 'inter', textSize: 'small', spacing: 'compact', primary: '#15803d', width: 'wide', search: 'wide', columns: 6, columnsTablet: 4, columnsMobile: 2, gap: 'small', cardStyle: 'bordered', footerLayout: 'columns' } },
}
