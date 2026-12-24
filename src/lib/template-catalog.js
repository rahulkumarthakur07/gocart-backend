// The templates every installation starts with. The playful_template and loom_template
// migrations insert the same rows, like storefront_design for Studio, and the seed writes them again. After that the Template table is what counts: admins
// edit it at /admin/templates.
import { parsePage } from './site-blocks.js'

const page = (sections, theme, design) => parsePage({ theme, design, sections: sections.map(([type, props]) => ({ id: type, type, props })) })

export const TEMPLATES = [
  {
    id: 'playful',
    name: 'Playful',
    description: 'A colorful storefront with stickers, category circles, reviews and a newsletter. It fills itself from your store and asks for the rest.',
    plans: ['growth', 'business'],
    page: page([
      ['play-nav', {}],
      ['play-hero', { button: 'Shop now', button2: 'Browse categories' }],
      ['play-categories', {}],
      ['play-products', { label: 'Top picks', heading: 'Our *favorites*' }],
      ['play-promo', { label: 'Special offer', button: 'I want it' }],
      ['play-collections', {}],
      // Checkout is cash on delivery only, so this one is true for every store.
      ['play-perks', { badge1: 'COD', title1: 'Cash on delivery', text1: 'Pay when your order arrives.' }],
      ['play-reviews', { label: 'Reviews', heading: 'What customers *say*' }],
      ['play-footer', { heading: 'Stay in *touch*', text: 'New products and offers, straight to your inbox.', button: 'Sign up' }],
    ], 'playful'),
  },
  {
    id: 'loom',
    name: 'Loom',
    description: 'Strong color, large pictures, and a pattern woven from your store name.',
    plans: ['growth', 'business'],
    page: page([
      ['loom-nav', {}],
      ['loom-hero', { button: 'See everything' }],
      ['loom-categories', {}],
      ['loom-products', { heading: 'Picked by *hand*' }],
      ['loom-offer', { button: 'See the offer' }],
      ['loom-story', {}],
      ['loom-promises', { title1: 'Cash on delivery', text1: 'Pay when your order arrives.' }],
      ['loom-reviews', { heading: 'From people who *bought it*' }],
      ['loom-footer', { heading: 'Hear about *new things* first', text: 'New products and offers, straight to your inbox.', button: 'Sign up' }],
    ], 'loom'),
  },
  {
    id: 'studio',
    name: 'Studio',
    description: 'A plain page to make your own: every section, color, font and card can be changed.',
    plans: ['starter', 'growth', 'business'],
    page: page([
      ['header', {}],
      ['hero', { button: 'Shop now' }],
      ['categories', { heading: 'Shop by category' }],
      ['featured', { heading: 'Picked for you' }],
      ['banner', { button: 'See the offers', target: 'offers', style: 'card' }],
      ['products', { heading: 'All products' }],
      ['testimonials', { heading: 'What customers say' }],
      ['contact', { heading: 'Contact' }],
      ['footer', {}],
    ], undefined, {}),
  },
]
