// The templates every installation starts with. The playful_template, loom_template and
// shop_templates migrations insert the same rows, like storefront_design for Studio, and the seed
// writes them again. After that the Template table is what counts: admins edit it at /admin/templates.
import { parsePage } from './site-blocks.js'

const page = (sections, theme, design) => parsePage({ theme, design, sections: sections.map(([type, props]) => ({ id: type, type, props })) })

// Checkout is cash on delivery only, so this promise is true for every store.
const COD = { title1: 'Cash on delivery', text1: 'Pay when your order arrives.' }
const SIGN_UP = { heading: 'Hear about new things first', text: 'New products and offers, straight to your inbox.', button: 'Sign up' }

// The themes of shop-blocks.js: { section: props } without the name of the theme.
const shop = (id, name, description, sections) => ({
  id,
  name,
  description,
  plans: ['growth', 'business'],
  page: page(Object.entries(sections).map(([type, props]) => [`${id}-${type}`, props]), id),
})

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
  shop('stride', 'Stride', 'One huge headline, tall pictures and a moving strip. For shoes, sport and clothing.', {
    nav: {}, hero: {}, tape: {},
    products: { heading: 'Best sellers' },
    feature: { button: 'Shop now' },
    categories: { heading: 'Shop by category' },
    promises: COD,
    reviews: { heading: 'What buyers say' },
    footer: SIGN_UP,
  }),
  shop('blocks', 'Blocks', 'Bright blocks of color and large pictures in a collage. For young brands and gifts.', {
    nav: {}, hero: { button: 'Start shopping' },
    feature: { button: 'See it' },
    products: { heading: 'Everyone is buying' },
    categories: {},
    promises: COD,
    reviews: { heading: 'What buyers say' },
    footer: SIGN_UP,
  }),
  shop('notch', 'Notch', 'Calm and minimal, with rounded cards and cut-out corners. For fashion, tech and new brands.', {
    nav: {}, hero: { button: 'Shop now' },
    products: { heading: 'Popular right now' },
    wall: { button: 'See more' },
    promises: COD,
    reviews: { heading: 'What buyers say' },
    footer: SIGN_UP,
  }),
  shop('bloom', 'Bloom', 'Soft and light, and like an app on a phone, with a bar at the bottom. For beauty, home and gifts.', {
    nav: {}, hero: { button: 'Shop now' },
    categories: {}, promo: {},
    products: { heading: 'Popular products' },
    promises: COD,
    reviews: { heading: 'Kind words' },
    footer: SIGN_UP,
  }),
  shop('market', 'Market', 'Search on top, filters and a tight product grid. For shops with many products.', {
    nav: {}, hero: { button: 'Browse products' },
    categories: { heading: 'Categories' },
    products: { heading: 'Best sellers' },
    reviews: { heading: 'Latest reviews' },
    promises: COD,
    footer: SIGN_UP,
  }),
  shop('drop', 'Drop', 'A dark, wide opening and heavy type, then clean white shelves. For streetwear and limited releases.', {
    nav: {}, hero: { button: 'Shop now', button2: 'See offers' },
    promises: COD,
    categories: { heading: 'Categories' },
    products: { heading: 'Best selling' },
    looks: {},
    reviews: { heading: 'Worn and reviewed' },
    footer: SIGN_UP,
  }),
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
