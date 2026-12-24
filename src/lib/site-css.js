// The CSS a vendor (or their AI app) writes for a store page. It is never sent out as written.
// It is read into rules, every part is checked against a list of what is allowed, and new CSS is
// put together from the parts that passed, with every selector inside the store's own canvas:
// <div data-canvas="store id"> in frontend/components/site/Canvas.jsx.
//
// What is not on a list is refused, so something new in CSS is closed until it is added here:
// - Nothing loads: no url(), @import, @font-face, image-set() or attr(). Without a request CSS
//   has no way to send out what it can see.
// - Nothing leaves the canvas: no position: fixed, and the canvas clips what sticks out. The
//   platform's bars, the cart, the checkout and sign-in are outside of it.
// - Elements marked data-protected (prices, stock) are left out of every selector.
// - No backslash and no "<": they are how a filter is tricked and how a <style> is closed.
import { createHash } from 'node:crypto'
import { AppError } from './http.js'

export const CSS_BYTES = 20_000
const MAX_RULES = 400
const MAX_DECLARATIONS = 2000
const MAX_SELECTORS = 12
const MAX_COMPOUNDS = 6
const MAX_KEYFRAMES = 10
const MAX_STEPS = 12
const MAX_ISSUES = 20
// Words, numbers, signs and spaces in one value.
const MAX_TOKENS = 200
// Slower than three flashes a second, also when it repeats.
const MIN_ANIMATION = 0.5
const MAX_ANIMATION = 60

const words = (text) => new Set(text.trim().split(/\s+/))

const PROPERTIES = words(`
  color background background-color background-image background-size background-position background-repeat background-clip background-blend-mode
  opacity mix-blend-mode
  border border-top border-right border-bottom border-left border-color border-width border-style border-radius
  border-top-color border-right-color border-bottom-color border-left-color border-top-width border-right-width border-bottom-width border-left-width
  border-top-style border-right-style border-bottom-style border-left-style
  border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius
  border-collapse border-spacing outline outline-color outline-style outline-width outline-offset
  box-shadow text-shadow filter backdrop-filter clip-path
  font font-family font-size font-weight font-style font-stretch font-variant font-variant-numeric font-feature-settings
  line-height letter-spacing word-spacing text-align text-align-last text-decoration text-decoration-color text-decoration-line
  text-decoration-style text-decoration-thickness text-underline-offset text-transform text-indent text-overflow text-wrap
  white-space word-break overflow-wrap hyphens vertical-align
  display box-sizing width height min-width min-height max-width max-height aspect-ratio object-fit object-position
  margin margin-top margin-right margin-bottom margin-left margin-inline margin-block
  padding padding-top padding-right padding-bottom padding-left padding-inline padding-block
  position top right bottom left inset z-index float clear overflow overflow-x overflow-y visibility
  flex flex-direction flex-wrap flex-flow flex-grow flex-shrink flex-basis order gap row-gap column-gap
  justify-content justify-items justify-self align-content align-items align-self place-content place-items place-self
  grid-template grid-template-columns grid-template-rows grid-template-areas grid-auto-flow grid-auto-columns grid-auto-rows
  grid-column grid-row grid-column-start grid-column-end grid-row-start grid-row-end grid-area
  columns column-count column-width column-rule list-style list-style-type list-style-position
  transform transform-origin transform-style perspective translate rotate scale
  transition transition-property transition-duration transition-timing-function transition-delay
  animation animation-name animation-duration animation-timing-function animation-delay animation-iteration-count
  animation-direction animation-fill-mode animation-play-state
  content cursor scroll-behavior accent-color caret-color
`)
// Those that move or fade without laying the page out again.
const ANIMATED = words('opacity transform translate rotate scale color background-color border-color box-shadow filter background-position clip-path')

const FUNCTIONS = words(`
  rgb rgba hsl hsla hwb lab lch oklab oklch color-mix calc min max clamp var
  linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient
  translate translatex translatey translatez translate3d rotate rotatex rotatey rotatez scale scalex scaley skew skewx skewy perspective
  blur brightness contrast grayscale hue-rotate invert opacity saturate sepia drop-shadow
  cubic-bezier steps minmax repeat fit-content inset circle ellipse polygon
`)
// Asked for by name in the refusal, because these are attempts to load or read something.
const LOADERS = words('url src image image-set -webkit-image-set cross-fade element attr expression paint env')
const UNITS = words('px rem em % vw vh dvh svh lvh vmin vmax ch ex lh fr deg turn rad s ms')

const PSEUDO_CLASSES = words('hover focus focus-visible focus-within active first-child last-child only-child first-of-type last-of-type empty disabled checked')
const NTH = words('nth-child nth-last-child nth-of-type nth-last-of-type')
const PSEUDO_ELEMENTS = words('before after placeholder marker selection first-letter first-line')
const OUTSIDE = words('html body head script style iframe object embed link meta')

// `danger` is an attempt at something forbidden, not a typo. Admins see those.
class CssIssue extends Error {
  constructor(message, at, danger = false) {
    super(message)
    this.at = at
    this.danger = danger
  }
}
const refuse = (message, at, danger) => { throw new CssIssue(message, at, danger) }
const short = (value) => value.trim().replace(/\s+/g, ' ').slice(0, 40)

// ---- Reading

// The end of the string that starts at `from`.
function endOfString(source, from) {
  for (let at = from + 1; at < source.length; at += 1) {
    if (source[at] === source[from]) return at
    if (source[at] === '\n') break
  }
  return refuse('A quote is not closed', from)
}

// Comments become spaces, so the positions stay right.
function withoutComments(source) {
  let result = ''
  for (let at = 0; at < source.length; at += 1) {
    if (source[at] === '"' || source[at] === "'") {
      const end = endOfString(source, at)
      result += source.slice(at, end + 1)
      at = end
    } else if (source.startsWith('/*', at)) {
      const end = source.indexOf('*/', at + 2)
      if (end < 0) refuse('A comment is not closed', at)
      result += source.slice(at, end + 2).replace(/[^\n]/g, ' ')
      at = end + 1
    } else result += source[at]
  }
  return result
}

// [{ prelude, at, body, bodyAt }] between `from` and `to`. `body` is null for "@import x;".
function readBlocks(source, from, to) {
  const blocks = []
  let start = from
  for (let at = from; at < to; at += 1) {
    const char = source[at]
    if (char === '"' || char === "'") at = endOfString(source, at)
    else if (char === '}') refuse('There is a } too many', at)
    else if (char === ';') {
      blocks.push({ prelude: source.slice(start, at), at: start, body: null })
      start = at + 1
    } else if (char === '{') {
      let depth = 1
      let end = at + 1
      for (; end < to; end += 1) {
        if (source[end] === '"' || source[end] === "'") end = endOfString(source, end)
        else if (source[end] === '{') depth += 1
        else if (source[end] === '}' && (depth -= 1) === 0) break
      }
      if (depth) refuse('A { is not closed', at)
      const lead = source.slice(start, at).search(/\S/)
      blocks.push({ prelude: source.slice(start, at).trim(), at: start + Math.max(lead, 0), bodyAt: at + 1, bodyEnd: end, body: source.slice(at + 1, end) })
      start = end + 1
      at = end
    }
  }
  if (source.slice(start, to).trim()) blocks.push({ prelude: source.slice(start, to).trim(), at: start, body: null })
  return blocks
}

// ---- Values

const TOKEN = /\s+|"[^"\n]*"|'[^'\n]*'|#[0-9a-z]+|[+-]?(?:\d+\.?\d*|\.\d+)(?:%|[a-z]+)?|--[a-z0-9-]+|-?[a-z][a-z0-9-]*\(|-?[a-z][a-z0-9-]*|[(),/*+-]/iy

function readValue(property, text, at, keyframes) {
  const isGrid = property.startsWith('grid')
  const stack = []
  const tokens = []
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.length) {
    const position = TOKEN.lastIndex
    if (tokens.length >= MAX_TOKENS) refuse(`The value of ${property} is too long`, at)
    const match = TOKEN.exec(text)
    if (!match) refuse(text[position] === '!' ? '!important is not needed: your CSS already comes last' : `"${short(text.slice(position))}" is not allowed in a value`, at)
    const [token] = match
    const lower = token.toLowerCase()
    if (/^\s/.test(token)) tokens.push(' ')
    else if (/^["']/.test(token)) {
      if (token.length > 122) refuse('A text in CSS can be up to 120 characters', at)
      tokens.push(token)
    } else if (token[0] === '#') {
      if (!/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(lower)) refuse(`${short(token)} is not a color`, at)
      tokens.push(lower)
    } else if (/^[+-]?[\d.]/.test(token)) {
      const [, number, unit] = /^([+-]?[\d.]+)(.*)$/.exec(lower)
      if (unit && !UNITS.has(unit)) refuse(`${short(token)} has an unknown unit`, at)
      const size = Math.abs(Number(number))
      if (!(size <= (isGrid && !unit ? 100 : 10_000))) refuse(`${short(token)} is too large`, at)
      if (stack.at(-1) === 'repeat' && !unit && size > 24) refuse('repeat() can go up to 24', at)
      if (stack.includes('blur') && size > 40) refuse('blur() can go up to 40px', at)
      tokens.push(lower)
    } else if (token.endsWith('(')) {
      const name = lower.slice(0, -1)
      if (LOADERS.has(name)) refuse(`${name}() is not allowed. Upload images in a section instead`, at, true)
      if (!FUNCTIONS.has(name)) refuse(`${name}() is not allowed`, at)
      if (stack.length >= 5) refuse('Functions are nested too deeply', at)
      stack.push(name)
      tokens.push(lower)
    } else if (token === '(') {
      if (stack.length >= 5) refuse('Brackets are nested too deeply', at)
      if (!stack.some((name) => /^(calc|min|max|clamp)$/.test(name))) refuse('A bracket is out of place', at)
      stack.push('calc')
      tokens.push(token)
    } else if (token === ')') {
      if (!stack.length) refuse('There is a ) too many', at)
      stack.pop()
      tokens.push(token)
    } else if (token.startsWith('--')) {
      if (stack.at(-1) !== 'var') refuse(`${short(token)} is out of place`, at)
      if (!/^--(my|st)-[a-z0-9-]+$/.test(lower)) refuse('Use var() with your own --my-… or a --st-… of the page', at)
      tokens.push(lower)
    } else if (/^-?[a-z]/i.test(token)) tokens.push(keyframes?.get(token) ?? token)
    else tokens.push(token)
  }
  if (stack.length) refuse('A bracket is not closed', at)
  const value = tokens.join('').replace(/ +/g, ' ').trim()
  if (!value) refuse(`${property} has no value`, at)
  return value
}

const seconds = (token) => token.endsWith('ms') ? Number(token.slice(0, -2)) / 1000 : Number(token.slice(0, -1))

function checkMeaning(property, value, at) {
  if (property === 'position' && !/^(static|relative|absolute)$/i.test(value)) refuse(`position: ${short(value)} is not allowed. It could cover the rest of the page`, at, /fixed|sticky/i.test(value))
  if (property === 'z-index' && !/^(auto|-1|1?\d|20)$/.test(value)) refuse('z-index can be from -1 to 20', at)
  if (property === 'content' && !/^("[^"]*"|'[^']*'|none|normal)$/i.test(value)) refuse('content can be one text in quotes', at)
  if (property.endsWith('shadow') && value.split(',').length > 16) refuse('That is too many shadows', at)
  if (property === 'animation' || property === 'animation-duration') {
    // Outside brackets, one animation per comma. Its first time is how long it takes.
    for (const part of value.replace(/\([^)]*\)/g, '').split(',')) {
      const [first] = part.match(/(?:\d+\.?\d*|\.\d+)m?s\b/gi) ?? []
      if (!first && /^(none|initial)$/i.test(part.trim())) continue
      if (!first || seconds(first) < MIN_ANIMATION || seconds(first) > MAX_ANIMATION) refuse(`An animation takes ${MIN_ANIMATION} to ${MAX_ANIMATION} seconds, written like 2s`, at)
    }
  }
}

// ---- Rules

function readDeclarations(source, block, state, allowed = PROPERTIES) {
  const result = []
  let start = block.bodyAt
  let depth = 0
  const take = (end) => {
    const text = source.slice(start, end)
    const at = start + Math.max(text.search(/\S/), 0)
    start = end + 1
    if (!text.trim()) return
    state.collect(() => {
      if (/[{}]/.test(text.replace(/"[^"]*"|'[^']*'/g, ''))) refuse('Rules inside rules are not supported', at)
      const match = /^\s*(-{0,2}[a-z][a-z0-9-]*)\s*:([\s\S]+)$/i.exec(text)
      if (!match) refuse(`"${short(text)}" is not a declaration`, at)
      const property = match[1].toLowerCase()
      state.declarations += 1
      if (state.declarations > MAX_DECLARATIONS) refuse(`CSS can have up to ${MAX_DECLARATIONS} declarations`, at)
      const own = property.startsWith('--')
      if (own ? !/^--my-[a-z0-9-]{1,40}$/.test(property) || allowed !== PROPERTIES : !allowed.has(property)) {
        refuse(own ? 'Name your variables --my-…' : `${short(property)} is not allowed${allowed === ANIMATED ? ' in an animation' : ''}`, at, /binding|behavior/.test(property))
      }
      const value = readValue(property, match[2], at, property.startsWith('animation') ? state.keyframes : null)
      // Variables made of variables can grow without end.
      if (own && value.includes('var(')) refuse('A --my-… variable cannot use var()', at)
      checkMeaning(property, value, at)
      result.push(`${property}:${value}`)
    })
  }
  for (let at = block.bodyAt; at < block.bodyEnd; at += 1) {
    const char = source[at]
    if (char === '"' || char === "'") at = endOfString(source, at)
    else if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ';' && depth <= 0) take(at)
  }
  take(block.bodyEnd)
  return result
}

const SIMPLE = /\*|[a-z][a-z0-9]*|\.[a-z_][\w-]*|#[a-z][\w-]*|::?[a-z-]+(?:\([^()]*\))?/iy
const NOT = /^\s*(\.[a-z_][\w-]*|[a-z][a-z0-9]*|:(first|last)-child)\s*$/i

// One compound, like a.button:hover. Returns { base, element }: `element` is a ::before.
function readCompound(text, at) {
  let base = ''
  let element = ''
  SIMPLE.lastIndex = 0
  while (SIMPLE.lastIndex < text.length) {
    const position = SIMPLE.lastIndex
    const match = SIMPLE.exec(text)
    if (!match || element) refuse(`"${short(text)}" is not a selector you can use`, at)
    const [part] = match
    if (part[0] === ':') {
      const [, name, argument] = /^::?([a-z-]+)(?:\(([^()]*)\))?$/i.exec(part)
      const lower = name.toLowerCase()
      if (part.startsWith('::')) {
        if (!PSEUDO_ELEMENTS.has(lower) || argument !== undefined) refuse(`::${short(name)} is not allowed`, at)
        element = `::${lower}`
        continue
      }
      const valid = argument === undefined ? PSEUDO_CLASSES.has(lower)
        : NTH.has(lower) ? /^\s*(odd|even|[+-]?\d{0,3}n?(\s*[+-]\s*\d{1,3})?)\s*$/i.test(argument) && argument.trim()
          : lower === 'not' && NOT.test(argument)
      if (!valid) refuse(`${short(part)} is not allowed`, at, /^(root|host|has|is|where)/.test(lower))
      base += argument === undefined ? `:${lower}` : `:${lower}(${argument.trim()})`
    } else {
      if (/^[a-z*]/i.test(part) && position > 0) refuse(`"${short(text)}" is not a selector you can use`, at)
      if (OUTSIDE.has(part.toLowerCase())) refuse(`${short(part)} is outside your store page. Use .st-page for the whole page`, at, true)
      base += part
    }
  }
  return { base, element }
}

function readSelector(text, scope, at) {
  // The + of :nth-child(2n+1) is not a combinator.
  const parts = text.replace(/\([^()]*\)|[>+~]/g, (part) => (part[0] === '(' ? part.replace(/\s/g, '') : ` ${part} `)).trim().split(/\s+/)
  const compounds = []
  let result = ''
  for (const [index, part] of parts.entries()) {
    if (/^[>+~]$/.test(part)) {
      if (!index || index === parts.length - 1 || /^[>+~]$/.test(parts[index - 1])) refuse(`"${short(text)}" is not a selector you can use`, at)
      result += part
      continue
    }
    const last = index === parts.length - 1
    const { base, element } = readCompound(part, at)
    if (element && !last) refuse(`${element} has to come last`, at)
    compounds.push(part)
    if (index && !/[>+~]$/.test(result)) result += ' '
    // :where() adds nothing to how strong the selector is.
    result += last ? `${base}:not(:where([data-protected],[data-protected] *))${element}` : base || '*'
  }
  if (compounds.length > MAX_COMPOUNDS) refuse(`A selector can have up to ${MAX_COMPOUNDS} parts`, at)
  return `${scope} ${result}`
}

const FEATURE = /^\((?:(?:min|max)-(?:width|height):\s*\d{1,5}(?:\.\d+)?(?:px|em|rem)|orientation:\s*(?:portrait|landscape)|hover:\s*(?:hover|none)|prefers-reduced-motion:\s*(?:reduce|no-preference)|prefers-color-scheme:\s*(?:light|dark))\)$/i

function readMedia(text, at) {
  const query = text.trim().replace(/\s+/g, ' ')
  const valid = query && query.length <= 200 && query.split(',').every((part) => {
    const features = part.trim().split(/ and /i)
    if (/^(only )?screen$/i.test(features[0])) features.shift()
    return features.every((feature) => FEATURE.test(feature.trim())) && (features.length || /screen$/i.test(part.trim()))
  })
  if (!valid) refuse(`@media ${short(query)} is not supported. Use something like (max-width: 640px)`, at)
  return query
}

function readStyleRule(source, block, scope, state) {
  state.rules += 1
  if (state.rules > MAX_RULES) refuse(`CSS can have up to ${MAX_RULES} rules`, block.at)
  const names = block.prelude.replace(/\([^)]*\)/g, (inside) => inside.replaceAll(',', '\u0000')).split(',').map((name) => name.replaceAll('\u0000', ','))
  if (names.length > MAX_SELECTORS) refuse(`A rule can have up to ${MAX_SELECTORS} selectors`, block.at)
  if (names.some((name) => !name.trim())) refuse('A selector is missing', block.at)
  const selectors = names.map((name) => readSelector(name, scope, block.at))
  const declarations = readDeclarations(source, block, state)
  return declarations.length ? `${selectors.join(',')}{${declarations.join(';')}}` : ''
}

function readKeyframes(source, block, name, state) {
  const steps = readBlocks(source, block.bodyAt, block.bodyEnd)
  if (!steps.length || steps.length > MAX_STEPS) refuse(`An animation has 1 to ${MAX_STEPS} steps`, block.at)
  const inner = steps.map((step) => {
    const stops = step.prelude.split(',').map((stop) => stop.trim().toLowerCase())
    if (step.body === null || !stops.every((stop) => /^(from|to|(100|\d{1,2}(\.\d{1,2})?)%)$/.test(stop))) refuse(`"${short(step.prelude)}" is not a step of an animation`, step.at)
    return `${stops.join(',')}{${readDeclarations(source, step, state, ANIMATED).join(';')}}`
  })
  return `@keyframes ${state.keyframes.get(name)}{${inner.join('')}}`
}

const nameOf = (block) => /^@keyframes\s+([a-z][\w-]{0,40})$/i.exec(block.prelude)?.[1]

const kept = new Map()

// { css, issues: [{ line, message, danger }] }. With any issue css is ''. The same CSS for the
// same store always gives the same answer, so answers are kept and never have to be cleared.
export function compileCss(source, storeId, maxBytes = CSS_BYTES) {
  if (source == null || source === '') return { css: '', issues: [] }
  if (typeof source !== 'string') return { css: '', issues: [{ line: 1, message: 'CSS has to be text', danger: false }] }
  // Before anything reads it.
  if (Buffer.byteLength(source) > maxBytes) return { css: '', issues: [{ line: 1, message: `CSS can be up to ${maxBytes.toLocaleString('en-US')} bytes`, danger: false }] }

  const key = createHash('sha256').update(`${storeId}\n${source}`).digest('hex')
  if (kept.has(key)) return kept.get(key)
  const issues = []
  const report = (error) => {
    if (!(error instanceof CssIssue)) throw error
    if (issues.length < MAX_ISSUES || error.danger) issues.push({ line: source.slice(0, error.at).split('\n').length, message: error.message, danger: error.danger })
  }
  const state = {
    rules: 0,
    declarations: 0,
    keyframes: new Map(),
    collect(run) {
      if (issues.length > MAX_ISSUES) return
      try { run() } catch (error) { report(error) }
    },
  }
  const output = []
  state.collect(() => {
    const strange = source.search(/[\\<\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/)
    if (strange >= 0) refuse(`${source[strange] === '\\' ? 'A backslash' : source[strange] === '<' ? 'A <' : 'A hidden character'} is not allowed in CSS`, strange, true)
    const text = withoutComments(source)
    // The id is made by the platform. Anything else in it would be a mistake of ours.
    const scope = `[data-canvas="${String(storeId).replace(/[^\w-]/g, '')}"]`
    const blocks = readBlocks(text, 0, text.length)
    const mark = createHash('sha256').update(String(storeId)).digest('hex').slice(0, 8)
    for (const block of blocks) if (nameOf(block)) state.keyframes.set(nameOf(block), `v${mark}-${nameOf(block)}`)
    if (state.keyframes.size > MAX_KEYFRAMES) refuse(`CSS can have up to ${MAX_KEYFRAMES} animations`, 0)

    for (const block of blocks) {
      if (!block.prelude.trim() && block.body === null) continue
      state.collect(() => {
        const [, rule] = /^@([a-z-]+)/i.exec(block.prelude.trim()) ?? []
        if (rule) {
          const media = /^@media\b([\s\S]*)$/i.exec(block.prelude)
          if (nameOf(block) && block.body !== null) output.push(readKeyframes(text, block, nameOf(block), state))
          else if (media && block.body !== null) {
            const query = readMedia(media[1], block.at)
            const inner = []
            for (const child of readBlocks(text, block.bodyAt, block.bodyEnd)) {
              if (!child.prelude.trim() && child.body === null) continue
              state.collect(() => {
                if (child.body === null || child.prelude.startsWith('@')) refuse(`"${short(child.prelude)}" cannot be inside @media`, child.at)
                inner.push(readStyleRule(text, child, scope, state))
              })
            }
            output.push(`@media ${query}{${inner.join('')}}`)
          } else refuse(`@${short(rule)} is not allowed. You can use @media and @keyframes`, block.at, /^(import|font-face|namespace|charset|document)$/i.test(rule))
          return
        }
        if (block.body === null) refuse(`"${short(block.prelude)}" is not a rule`, block.at)
        output.push(readStyleRule(text, block, scope, state))
      })
    }
  })
  const result = issues.length ? { css: '', issues } : { css: output.join('\n'), issues }
  if (kept.size >= 200) kept.delete(kept.keys().next().value)
  kept.set(key, result)
  return result
}

// The CSS as it is kept: exactly what the vendor wrote, once it is known to be fine.
export function parseCss(source, storeId, maxBytes) {
  const { issues } = compileCss(source, storeId, maxBytes)
  if (!issues.length) return source?.trim() ? source : undefined
  const [first] = [...issues].sort((a, b) => Number(b.danger) - Number(a.danger))
  const error = new AppError(400, `CSS line ${first.line}: ${first.message}`)
  error.violation = first.danger
  throw error
}
