// Whole pages made of free sections, to start from in the editor and as examples for AI apps.
// Nothing here is special: they are made of the elements in site-nodes.js, and a vendor can take
// every one of them apart. They show what the store has, so there is no made up product or price.
import { parsePage } from './site-blocks.js'
import { HOVER_STYLES, ICONS, LOOKS, MAX_COMPONENTS, MAX_NODES, NODES, NODE_STYLE, PAGE_COLORS, VALUE_FIELDS } from './site-nodes.js'

// n('text', { text }, { style, … }, [children])
const n = (type, props = {}, looks = {}, children) => ({ type, props, ...looks, ...(children && { children }) })
const pad = (y, x = y) => ({ padTop: y, padBottom: y, padLeft: x, padRight: x })
const box = (style, children, more = {}) => n('box', more.props, { style, ...more.looks }, children)
const wrap = (style, children, more) => box({ width: '100%', maxWidth: '1200px', center: 'yes', ...pad(0, 24), ...style }, children, more)
const row = (style, children, more) => box({ layout: 'row', align: 'center', gap: 16, ...style }, children, more)
const heading = (text, style, more = {}) => n('heading', { text, ...more.props }, { style, ...more.looks })
const text = (words, style, more = {}) => n('text', { text: words, ...more.props }, { style, ...more.looks })
const store = (field, style, props) => n('store', { field, ...props }, { style })
const button = (words, action, style, more = {}) => n('button', { text: words, action, ...more.props }, { style, ...more.looks })
const icon = (name, style) => n('icon', { icon: name }, { style })

const page = (label, { design, tokens, sections }) => {
  let count = 0
  const named = (node) => {
    const id = `${label}-${(count += 1)}`
    return { id, ...node, ...(node.children && { children: node.children.map(named) }) }
  }
  return parsePage({
    design, tokens,
    sections: sections.map(([id, title, nodes, place = 'content', style]) => ({ id: `${label}-${id}`, type: 'free', props: { title, place }, ...(style && { style }), nodes: nodes.map(named) })),
  }, { storeId: 'example' })
}

const imageZoom = { style: { ratio: '1/1', fit: 'contain', speed: 400 }, itemHover: { scale: 105 } }
const newsletter = (words, style) => n('newsletter', { placeholder: 'Email address', button: words }, { style: { width: '100%', maxWidth: '420px', ...style } })

const minimal = page('minimal', {
  design: { background: '#ffffff', text: '#1d1d1f', muted: '#5f5f64', primary: '#0066cc', surface: '#f5f5f7', font: 'inter', buttonShape: 'pill' },
  sections: [
    ['header', 'Header', [
      wrap({ layout: 'row', align: 'center', justify: 'between', gap: 24, wrap: 'yes', maxWidth: '1040px', padTop: 14, padBottom: 14, size: 14 }, [
        store('name', { size: 17, weight: 600 }),
        row({ gap: 28 }, [button('Shop', 'products', {}, { props: { look: 'link' } }), button('Offers', 'offers', {}, { props: { look: 'link', show: 'has-offers' } }), n('cart', { look: 'icon' })]),
      ], { props: { tag: 'header' } }),
    ], 'header'],
    ['hero', 'Hero', [
      box({ ...pad(96, 24), background: '$surface', textAlign: 'center', layout: 'stack', align: 'center', gap: 18 }, [
        store('name', { size: 72, weight: 700, letters: -2, lineHeight: 1.05 }, { level: 'h1' }),
        store('description', { size: 21, maxWidth: '620px', color: '$muted', lines: 3 }),
        row({ justify: 'center', marTop: 12 }, [button('Shop now', 'products'), button('See the offers', 'offers', {}, { props: { look: 'link', icon: 'chevron-right', show: 'has-offers' } })]),
        n('products', { source: 'featured', count: 1 }, { style: { width: '100%', maxWidth: '520px', marTop: 32 } }, [
          n('product-image', {}, { style: { ratio: '4/3', fit: 'contain', motion: 'up', motionTime: 1 } }),
          row({ justify: 'center', gap: 10, size: 14, color: '$muted' }, [n('product-name'), n('product-price')]),
        ]),
      ]),
    ]],
    ['tiles', 'Large tiles', [
      n('products', { source: 'new', count: 4 }, { style: { layout: 'grid', columns: 2, gap: 12, ...pad(12, 12) }, mobile: { columns: 1 } }, [
        box({ background: '$surface', ...pad(48, 32), layout: 'stack', align: 'center', gap: 8, textAlign: 'center', clip: 'cut' }, [
          n('product-name', {}, { style: { size: 32, weight: 600, letters: -0.5 } }),
          n('product-price', {}, { style: { size: 17, color: '$muted' } }),
          n('cart-button', { text: 'Buy', look: 'link' }),
          n('product-image', {}, { ...imageZoom, style: { ...imageZoom.style, width: '70%', marTop: 24 } }),
        ]),
      ]),
    ]],
    ['shop', 'All products', [
      wrap({ maxWidth: '1040px', ...pad(80, 24), layout: 'stack', gap: 32 }, [
        heading('Everything in the store.', { size: 40, weight: 600, letters: -1 }),
        row({ justify: 'between', wrap: 'yes' }, [n('filter', { all: 'All' }), n('sort')]),
        n('products', { source: 'all', count: 12 }, { style: { layout: 'grid', columns: 4, gap: 32 } }, [
          n('product-image', {}, imageZoom),
          n('product-name', {}, { style: { size: 15, weight: 500, marTop: 12 } }),
          n('product-price', {}, { style: { size: 14, color: '$muted' } }),
        ]),
        n('pages'),
      ]),
    ]],
    ['footer', 'Footer', [
      box({ background: '$surface', ...pad(32, 24) }, [
        wrap({ maxWidth: '1040px', ...pad(0), layout: 'row', wrap: 'yes', justify: 'between', gap: 16, size: 13, color: '$muted' }, [store('name'), store('email'), store('phone'), store('address')]),
      ], { props: { tag: 'footer' } }),
    ], 'footer'],
  ],
})

const market = page('market', {
  design: { background: '#eaeded', text: '#0f1111', muted: '#565959', primary: '#ffd814', surface: '#ffffff', font: 'inter', textSize: 'small', buttonShape: 'pill', buttonSize: 'small' },
  tokens: { navy: '#131921', slate: '#232f3e', link: '#007185' },
  sections: [
    ['header', 'Header with search', [
      box({ background: '$navy', color: '#ffffff', ...pad(10, 20), layout: 'row', align: 'center', gap: 20, wrap: 'yes' }, [
        row({ gap: 10 }, [n('logo', {}, { style: { height: '36px' } }), store('name', { size: 20, weight: 700 })]),
        n('search', { placeholder: 'Search the store', button: 'Search' }, { style: { grow: 'yes', background: '#ffffff', color: '#0f1111', radius: 6 } }),
        n('cart', { text: 'Cart', look: 'both' }, { style: { weight: 700 } }),
      ], { props: { tag: 'header' } }),
      box({ background: '$slate', color: '#ffffff', ...pad(8, 20), layout: 'row', align: 'center', gap: 24, wrap: 'yes' }, [
        button('All products', 'products', { weight: 600 }, { props: { look: 'link', icon: 'menu', iconSide: 'before' } }),
        button('Today\'s offers', 'offers', {}, { props: { look: 'link', show: 'has-offers' } }),
        store('delivery'),
      ], { props: { tag: 'nav' } }),
    ], 'header'],
    ['deals', 'Categories and picks', [
      wrap({ maxWidth: '1480px', ...pad(20, 20), layout: 'grid', columns: 4, gap: 20 }, [
        box({ background: '$surface', ...pad(20), span: 1, layout: 'stack', gap: 12 }, [
          heading('Shop by category', { size: 20, weight: 700 }),
          n('categories', { count: 4 }, { style: { layout: 'grid', columns: 2, gap: 12 }, mobile: { columns: 2 } }, [n('category-image', {}, { style: { ratio: '1/1', background: '$background' } }), n('category-name', {}, { style: { size: 12 } })]),
        ]),
        box({ background: '$surface', ...pad(20), span: 3, layout: 'stack', gap: 12 }, [
          heading('Picked for you', { size: 20, weight: 700 }),
          n('products', { source: 'featured', count: 10, flow: 'carousel' }, { style: { gap: 16 } }, [
            box({ width: '180px', layout: 'stack', gap: 6 }, [
              n('product-image', {}, { style: { ratio: '1/1', fit: 'contain', background: '#f7f8f8' } }),
              n('product-badge', {}, { style: { background: '#cc0c39', color: '#ffffff', self: 'start' } }),
              n('product-name', {}, { style: { size: 14, lines: 2 } }), n('product-price', {}, { style: { size: 18, weight: 700 } }),
            ]),
          ]),
        ]),
      ]),
    ]],
    ['shop', 'Results with filters', [
      wrap({ maxWidth: '1480px', ...pad(4, 20), padBottom: 32, layout: 'grid', columns: 6, gap: 20 }, [
        box({ background: '$surface', ...pad(20), span: 1, layout: 'stack', gap: 16, self: 'start' }, [
          heading('Category', { size: 16, weight: 700 }, { props: { level: 'h3' } }), n('filter', { look: 'list', all: 'All of them' }), n('sale', { text: 'Only on offer' }),
        ], { props: { tag: 'aside' }, looks: { mobile: { self: 'stretch' } } }),
        box({ background: '$surface', ...pad(20), span: 5, layout: 'stack', gap: 16 }, [
          row({ justify: 'between', wrap: 'yes' }, [n('count', {}, { style: { weight: 600 } }), n('sort')]),
          n('products', { source: 'all', count: 20, empty: 'Nothing matches your search' }, { style: { layout: 'grid', columns: 5, gap: 16 } }, [
            box({ layout: 'stack', gap: 6, borderWidth: 1, borderColor: '#e7e7e7', ...pad(12), height: '100%' }, [
              n('product-image', {}, { style: { ratio: '1/1', fit: 'contain', background: '#f7f8f8' } }),
              n('product-name', {}, { style: { lines: 3 }, itemHover: { color: '$link' } }),
              n('product-rating', { look: 'both' }), n('product-price', {}, { style: { size: 21, weight: 500 } }),
              n('product-badge', {}, { style: { background: '#cc0c39', color: '#ffffff', self: 'start' } }),
              n('cart-button', { text: 'Add to cart' }, { style: { marTop: 6 } }),
            ]),
          ]),
          n('pages'),
        ]),
      ]),
    ]],
    ['footer', 'Footer', [
      box({ background: '$slate', color: '#ffffff', ...pad(36, 24) }, [
        wrap({ layout: 'grid', columns: 3, gap: 32 }, [
          box({ layout: 'stack', gap: 8 }, [store('name', { weight: 700 }), store('description', { lines: 4 })]),
          box({ layout: 'stack', gap: 8 }, [text('Good to know', { weight: 700 }), store('delivery'), store('returns')]),
          box({ layout: 'stack', gap: 8 }, [text('Talk to us', { weight: 700 }), store('email'), store('phone'), store('address')]),
        ]),
      ], { props: { tag: 'footer' } }),
    ], 'footer'],
  ],
})

const luxury = page('luxury', {
  design: { background: '#f7f3ee', text: '#1a1613', muted: '#6e6259', primary: '#1a1613', surface: '#ece4da', font: 'montserrat', headingFont: 'playfair', headingWeight: '400', buttonShape: 'square', buttonStyle: 'outline' },
  tokens: { gold: '#8c6a2f', night: '#14100d' },
  sections: [
    ['header', 'Centered header', [
      box({ ...pad(28, 24), layout: 'stack', align: 'center', gap: 16, borderWidth: 1, borderSide: 'bottom', borderColor: '$line' }, [
        store('name', { font: 'playfair', size: 34, letters: 8, case: 'uppercase', textAlign: 'center' }),
        row({ gap: 36, justify: 'center', wrap: 'yes', size: 12, letters: 2, case: 'uppercase' }, [button('The collection', 'products', {}, { props: { look: 'link' } }), button('New in', 'section', {}, { props: { look: 'link', section: 'luxury-new' } }), button('Contact', 'email', {}, { props: { look: 'link' } }), n('cart', { text: 'Bag', look: 'text' })], { props: { tag: 'nav' } }),
      ], { props: { tag: 'header' } }),
    ], 'header'],
    ['hero', 'Split screen', [
      box({ layout: 'grid', columns: 2, gap: 0, minHeight: '78vh', background: '$night', color: '#f7f3ee' }, [
        box({ layout: 'stack', justify: 'center', gap: 24, ...pad(72, 64) }, [
          text('The new season', { size: 12, letters: 4, case: 'uppercase', color: '#d9b979' }),
          heading('Made slowly, *worn for years*', { size: 64, lineHeight: 1.1, accent: '#d9b979' }, { props: { level: 'h1' } }),
          store('description', { size: 15, maxWidth: '440px', lines: 4 }),
          button('Discover', 'products', { color: '#f7f3ee', borderColor: '#d9b979', self: 'start', letters: 2, case: 'uppercase', size: 12 }, { props: { look: 'outline' }, looks: { hover: { background: '#d9b979', color: '$night' } } }),
        ]),
        n('products', { source: 'featured', count: 1 }, { style: { background: '$surface', color: '$text' } }, [
          box({ height: '100%', layout: 'stack', justify: 'center', align: 'center', gap: 16, ...pad(48, 48) }, [
            n('product-image', {}, { style: { ratio: '4/5', fit: 'contain', shape: 'arch', background: '#ffffff', width: '100%', maxWidth: '420px', motion: 'fade', motionTime: 2 } }),
            row({ gap: 12, size: 13 }, [n('product-name'), n('product-price', {}, { style: { color: '$gold' } })]),
          ]),
        ]),
      ]),
    ]],
    ['new', 'Staggered new arrivals', [
      wrap({ ...pad(110, 24), layout: 'stack', gap: 56 }, [
        box({ layout: 'stack', align: 'center', gap: 12, textAlign: 'center' }, [n('divider', {}, { style: { width: '60px', borderColor: '$gold' } }), heading('New in', { size: 46 })]),
        n('products', { source: 'new', count: 3 }, { style: { layout: 'grid', columns: 3, gap: 40 }, mobile: { columns: 1 } }, [
          n('product-image', { second: 'yes' }, { style: { ratio: '3/4', fit: 'cover', speed: 900 }, itemHover: { scale: 103 } }),
          box({ layout: 'stack', align: 'center', gap: 4, padTop: 18, textAlign: 'center' }, [n('product-name', {}, { style: { font: 'playfair', size: 20 } }), n('product-price', {}, { style: { size: 13, letters: 1, color: '$muted' } })]),
        ]),
      ]),
    ]],
    ['words', 'Large words', [
      box({ background: '$surface', ...pad(120, 24), layout: 'stack', align: 'center', gap: 28, textAlign: 'center' }, [
        n('reviews', { count: 1 }, { style: { maxWidth: '760px' } }, [n('review', { field: 'text' }, { style: { font: 'playfair', size: 30, italic: 'yes', lineHeight: 1.5 } }), n('review', { field: 'author' }, { style: { size: 12, letters: 2, case: 'uppercase', marTop: 20, color: '$muted' } })]),
        store('returns', { size: 13, color: '$muted' }),
      ]),
    ]],
    ['shop', 'The collection', [
      wrap({ maxWidth: '1360px', ...pad(100, 24), layout: 'stack', gap: 40 }, [
        row({ justify: 'between', wrap: 'yes', align: 'end' }, [heading('The collection', { size: 46 }), n('filter', { look: 'select', all: 'Everything' })]),
        n('products', { source: 'all', count: 9 }, { style: { layout: 'grid', columns: 3, gap: 32, rowGap: 64 } }, [
          n('product-image', {}, { style: { ratio: '3/4', fit: 'cover' } }),
          row({ justify: 'between', padTop: 14, align: 'start' }, [n('product-name', {}, { style: { font: 'playfair', size: 18 } }), n('product-price', {}, { style: { size: 13 } })]),
        ]),
        n('pages'),
      ]),
    ]],
    ['footer', 'Dark footer', [
      box({ background: '$night', color: '#f7f3ee', ...pad(80, 24), layout: 'stack', align: 'center', gap: 20, textAlign: 'center' }, [
        heading('Letters from the house', { size: 32 }), newsletter('Join'),
        row({ gap: 28, justify: 'center', wrap: 'yes', size: 12, marTop: 24 }, [store('email'), store('phone'), store('address')]),
      ], { props: { tag: 'footer' } }),
    ], 'footer'],
  ],
})

const electro = page('electro', {
  design: { background: '#0b0d1a', text: '#f4f6ff', muted: '#a9b0d0', primary: '#7cf5c4', surface: '#161a30', font: 'space-grotesk', headingWeight: '700', buttonShape: 'pill' },
  tokens: { violet: '#7a5cff', pink: '#ff5fa2', sun: '#ffd34d' },
  sections: [
    ['header', 'Floating header', [
      box({ ...pad(16, 20) }, [
        wrap({ background: '#161a30cc', glass: 12, radius: 999, borderWidth: 1, borderColor: '#ffffff22', layout: 'row', align: 'center', justify: 'between', gap: 20, padTop: 10, padBottom: 10, wrap: 'yes' }, [
          row({ gap: 10 }, [n('logo', {}, { style: { height: '32px', radius: 999 } }), store('name', { size: 18, weight: 700 })]),
          row({ gap: 24, size: 14 }, [button('Shop', 'products', {}, { props: { look: 'link' } }), button('Hot offers', 'offers', { color: '$sun' }, { props: { look: 'link', icon: 'flame', iconSide: 'before', show: 'has-offers' } }), n('cart', { look: 'both', text: 'Cart' })]),
        ], { props: { tag: 'header' } }),
      ]),
    ], 'header'],
    ['hero', 'Overlapping hero', [
      box({ ...pad(60, 24), clip: 'cut' }, [
        box({ position: 'free', top: '-120px', right: '-80px', width: '520px', height: '520px', shape: 'circle', background: '$violet', gradient: '$pink', gradientAngle: 140, blur: 30, opacity: 55, motion: 'float', motionTime: 9 }, []),
        wrap({ layout: 'grid', columns: 12, gap: 24, align: 'center' }, [
          box({ span: 6, layout: 'stack', gap: 22, layer: 2 }, [
            text('Now in store', { self: 'start', background: '$sun', color: '#0b0d1a', radius: 999, ...pad(4, 14), size: 13, weight: 700, rotate: -3 }),
            heading('Gear that *plays loud*', { accent: '$primary', size: 84, lineHeight: 0.95, letters: -3 }, { props: { level: 'h1' } }),
            store('description', { size: 18, color: '$muted', lines: 3 }),
            row({ wrap: 'yes' }, [button('Start shopping', 'products', { size: 16 }, { looks: { hover: { scale: 105 } } }), store('delivery', { size: 14, color: '$muted' })]),
          ]),
          n('products', { source: 'featured', count: 1 }, { style: { span: 6 } }, [
            box({ background: '$violet', gradient: '$pink', gradientAngle: 135, radius: 40, ...pad(40), layout: 'stack', align: 'center', rotate: 3 }, [
              n('product-image', {}, { style: { ratio: '1/1', fit: 'contain', width: '88%', motion: 'float', motionTime: 6 } }),
              row({ background: '#0b0d1a', color: '#f4f6ff', radius: 20, ...pad(14, 20), gap: 16, justify: 'between', width: '100%', rotate: -3, marTop: -20, layer: 2 }, [n('product-name', {}, { style: { weight: 600, lines: 1 } }), n('product-price', {}, { style: { color: '$primary', weight: 700 } })]),
            ]),
          ]),
        ]),
      ]),
    ]],
    ['categories', 'Category bento', [
      wrap({ ...pad(40, 24) }, [
        n('categories', { count: 6 }, { style: { layout: 'grid', columns: 3, gap: 16 }, mobile: { columns: 2 } }, [
          box({ background: '$surface', radius: 28, ...pad(20), layout: 'row', align: 'center', justify: 'between', gap: 12, height: '100%' }, [
            box({ layout: 'stack' }, [n('category-name', {}, { style: { size: 20, weight: 700 } }), n('category-count', {}, { style: { size: 13, color: '$muted' } })]),
            n('category-image', {}, { style: { width: '88px', ratio: '1/1', fit: 'contain' }, itemHover: { rotate: 8, scale: 110 } }),
          ], { looks: { mobile: { layout: 'stack' } } }),
        ]),
      ]),
    ]],
    ['shop', 'All products', [
      wrap({ ...pad(60, 24), layout: 'stack', gap: 28 }, [
        row({ justify: 'between', wrap: 'yes' }, [heading('The whole shelf', { size: 44 }), n('search', { placeholder: 'What are you after?' }, { style: { width: '320px', background: '$surface', radius: 999 } })]),
        row({ justify: 'between', wrap: 'yes' }, [n('filter', { all: 'All' }), n('sort')]),
        n('products', { source: 'all', count: 12 }, { style: { layout: 'grid', columns: 4, gap: 20 } }, [
          box({ background: '$surface', radius: 28, ...pad(18), layout: 'stack', gap: 8, height: '100%', borderWidth: 2, borderColor: '$surface', speed: 250 }, [
            n('product-badge', {}, { style: { background: '$pink', color: '#0b0d1a', position: 'free', top: '14px', left: '14px', layer: 3, weight: 700 } }),
            n('product-image', {}, { style: { ratio: '1/1', fit: 'contain' }, itemHover: { scale: 108, rotate: -3 } }),
            n('product-category', {}, { style: { size: 12, color: '$muted' } }), n('product-name', {}, { style: { weight: 600, lines: 2 } }),
            row({ justify: 'between', marTop: 6, wrap: 'yes' }, [n('product-price', {}, { style: { size: 20, weight: 700, color: '$primary' } }), n('cart-button', { text: 'Add', icon: 'plus' }, { style: { size: 13 } })]),
          ], { looks: { itemHover: { borderColor: '$violet' } } }),
        ]),
        n('pages'),
      ]),
    ]],
    ['footer', 'Footer', [
      box({ background: '$primary', color: '#0b0d1a', ...pad(56, 24) }, [
        wrap({ layout: 'grid', columns: 2, gap: 40, align: 'center' }, [heading('First to know. First to play.', { size: 40, color: '#0b0d1a', lineHeight: 1.05 }), box({ layout: 'stack', gap: 14 }, [newsletter('Sign up', { background: '#ffffff', color: '#0b0d1a' }), row({ wrap: 'yes', size: 14 }, [store('email'), store('phone')])])]),
      ], { props: { tag: 'footer' } }),
    ], 'footer'],
  ],
})

const editorial = page('editorial', {
  design: { background: '#fffdf8', text: '#16130f', muted: '#625a50', primary: '#c8321f', surface: '#f3ede1', font: 'lora', headingFont: 'oswald', headingWeight: '700', buttonShape: 'square' },
  sections: [
    ['header', 'Masthead', [
      wrap({ ...pad(20, 24), layout: 'stack', gap: 12 }, [
        row({ justify: 'between', size: 13, wrap: 'yes' }, [store('address', { lines: 1 }), n('cart', { look: 'text', text: 'Basket' })]),
        box({ borderWidth: 4, borderStyle: 'double', borderSide: 'top', borderColor: '$text' }, []),
        store('name', { font: 'oswald', size: 120, weight: 700, case: 'uppercase', textAlign: 'center', lineHeight: 1, letters: -2 }, { level: 'h1' }),
        box({ borderWidth: 1, borderSide: 'top', borderColor: '$text' }, []),
        row({ justify: 'center', gap: 32, wrap: 'yes', font: 'oswald', case: 'uppercase', size: 14 }, [button('Cover story', 'section', {}, { props: { look: 'link', section: 'editorial-cover' } }), button('The shelf', 'products', {}, { props: { look: 'link' } }), button('Letters', 'section', {}, { props: { look: 'link', section: 'editorial-letters' } })], { props: { tag: 'nav' } }),
      ], { props: { tag: 'header' } }),
    ], 'header'],
    ['cover', 'Cover story', [
      wrap({ ...pad(36, 24), layout: 'grid', columns: 12, gap: 32 }, [
        n('products', { source: 'featured', count: 1 }, { style: { span: 7 } }, [
          box({ background: '$surface' }, [n('product-image', {}, { style: { ratio: '4/5', fit: 'contain' } })]),
          row({ justify: 'between', padTop: 10, size: 14 }, [n('product-name', {}, { style: { italic: 'yes' } }), n('product-price')]),
        ]),
        box({ span: 5, layout: 'stack', gap: 20, justify: 'end', marLeft: -120, layer: 2, padBottom: 60 }, [
          heading('Things worth *keeping*', { accent: '$primary', size: 92, case: 'uppercase', lineHeight: 0.95 }),
          store('description', { size: 19, lineHeight: 1.7, padLeft: 120, lines: 10 }),
          box({ padLeft: 120 }, [button('Read the shelf', 'products', {}, { props: { icon: 'arrow-down' } })], { looks: { tablet: { padLeft: 0 }, mobile: { padLeft: 0 } } }),
        ], { looks: { tablet: { marLeft: 0 }, mobile: { marLeft: 0, padBottom: 0 } } }),
      ]),
    ]],
    ['shelf', 'Numbered list', [
      wrap({ ...pad(48, 24), layout: 'stack', gap: 20 }, [
        heading('The shelf', { size: 48, case: 'uppercase' }),
        row({ justify: 'between', wrap: 'yes' }, [n('filter', { look: 'chips', all: 'Everything' }), n('count', {}, { style: { italic: 'yes' } })]),
        n('products', { source: 'all', count: 10 }, { style: { layout: 'stack', gap: 0 } }, [
          box({ layout: 'grid', columns: 12, gap: 24, align: 'center', ...pad(20, 0), borderWidth: 1, borderSide: 'top', borderColor: '$text' }, [
            n('product-image', {}, { style: { span: 2, ratio: '1/1', fit: 'contain', background: '$surface' }, mobile: { width: '120px' } }),
            box({ span: 7, layout: 'stack', gap: 6 }, [n('product-name', {}, { style: { font: 'oswald', size: 28, weight: 600 }, itemHover: { color: '$primary' } }), n('product-description', {}, { style: { color: '$muted', lines: 2 } })]),
            box({ span: 3, layout: 'stack', align: 'end', gap: 8 }, [n('product-price', {}, { style: { size: 22 } }), n('cart-button', { text: 'Put in the basket', look: 'link' })], { looks: { mobile: { align: 'start' } } }),
          ]),
        ]),
        n('pages'),
      ]),
    ]],
    ['letters', 'Letters from readers', [
      box({ background: '$primary', color: '#ffffff', ...pad(72, 24) }, [
        wrap({ layout: 'stack', gap: 32 }, [
          heading('Letters', { size: 48, case: 'uppercase', color: '#ffffff' }),
          n('reviews', { count: 3 }, { style: { layout: 'grid', columns: 3, gap: 32 } }, [n('review', { field: 'text' }, { style: { size: 18, lines: 8 } }), n('review', { field: 'author' }, { style: { marTop: 14, weight: 700 } }), n('review', { field: 'product' }, { style: { size: 14, italic: 'yes' } })]),
          newsletter('Write to me', { background: '#ffffff', color: '#16130f' }),
        ]),
      ]),
    ]],
    ['footer', 'Colophon', [wrap({ ...pad(32, 24), layout: 'row', wrap: 'yes', justify: 'between', size: 14 }, [store('name', { weight: 700 }), store('email'), store('phone'), store('returns')], { props: { tag: 'footer' } })], 'footer'],
  ],
})

const blank = page('blank', {
  design: {},
  sections: [
    ['header', 'Header', [wrap({ ...pad(20, 24), layout: 'row', align: 'center', justify: 'between' }, [store('name', { size: 20, weight: 600 }), n('cart', { look: 'icon' })], { props: { tag: 'header' } })], 'header'],
    ['shop', 'All products', [wrap({ ...pad(40, 24) }, [n('products', { source: 'all', count: 12 }, { style: { layout: 'grid', columns: 4, gap: 24 } }, [n('product-image', {}, { style: { ratio: '1/1', fit: 'contain' } }), n('product-name'), n('product-price')])])]],
    ['footer', 'Footer', [wrap({ ...pad(32, 24) }, [store('email')], { props: { tag: 'footer' } })], 'footer'],
  ],
})

export const STARTERS = {
  minimal: { label: 'Quiet and large', text: 'Lots of air, one product at a time.', page: minimal },
  market: { label: 'Marketplace', text: 'Search on top, filters at the side, many products.', page: market },
  luxury: { label: 'Fashion house', text: 'Split screen, serif letters, tall pictures.', page: luxury },
  electro: { label: 'Loud electronics', text: 'Dark, bright colors, things that overlap and float.', page: electro },
  editorial: { label: 'Magazine', text: 'A masthead, a cover story and a list instead of a grid.', page: editorial },
  blank: { label: 'Almost empty', text: 'A header, your products and a footer. The rest is yours.', page: blank },
}

// What the editor needs to put free sections together.
export const BUILDER = {
  nodes: NODES, style: NODE_STYLE, looks: LOOKS, hover: HOVER_STYLES, icons: ICONS, colors: PAGE_COLORS, values: VALUE_FIELDS,
  limits: { nodes: MAX_NODES, components: MAX_COMPONENTS }, starters: STARTERS,
}
