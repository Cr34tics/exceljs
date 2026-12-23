const { SaxesParser } = require('saxes')
const { PassThrough } = require('stream')
const { bufferToString } = require('./browser-buffer-decode')
const { fromStrict } = require('./utils')

// The prefixes that the readers look for, by namespace. A file can have others, such
// as <x:workbook>, which the Open XML SDK writes.
const OPEN_XML = 'http://schemas.openxmlformats.org'
const MICROSOFT = 'http://schemas.microsoft.com/office'
const PREFIXES = new Map([
  [`${OPEN_XML}/spreadsheetml/2006/main`, ''],
  [`${OPEN_XML}/package/2006/relationships`, ''],
  [`${OPEN_XML}/officeDocument/2006/extended-properties`, ''],
  // (in strict files)
  [`${OPEN_XML}/officeDocument/2006/extendedProperties`, ''],
  [`${OPEN_XML}/officeDocument/2006/docPropsVTypes`, 'vt'],
  [`${OPEN_XML}/officeDocument/2006/relationships`, 'r'],
  [`${OPEN_XML}/package/2006/metadata/core-properties`, 'cp'],
  ['http://purl.org/dc/elements/1.1/', 'dc'],
  ['http://purl.org/dc/terms/', 'dcterms'],
  [`${OPEN_XML}/drawingml/2006/main`, 'a'],
  [`${OPEN_XML}/drawingml/2006/spreadsheetDrawing`, 'xdr'],
  [`${MICROSOFT}/spreadsheetml/2009/9/main`, 'x14'],
  [`${MICROSOFT}/spreadsheetml/2009/9/ac`, 'x14ac'],
  [`${MICROSOFT}/excel/2006/main`, 'xm'],
  ['urn:schemas-microsoft-com:vml', 'v'],
  ['urn:schemas-microsoft-com:office:office', 'o'],
  ['urn:schemas-microsoft-com:office:excel', 'x'],
])

// Gives the elements and attributes of a file these prefixes
class Renamer {
  constructor() {
    // the expected ones by those of the file, undefined where they are the same
    this.prefixes = new Map()
    this.isNeeded = false
    // for each element with namespaces: the element, and what was there before
    this.changes = []
  }

  _rename(name) {
    const index = name.indexOf(':')
    const expected = this.prefixes.get(name.slice(0, Math.max(index, 0)))
    if (expected === undefined) return name
    return `${expected && `${expected}:`}${name.slice(index + 1)}`
  }

  open(node) {
    const { attributes } = node
    const keys = Object.keys(attributes)
    const declared = keys.filter((key) => /^xmlns(:|$)/.test(key))
    if (declared.length) {
      const before = declared.map((key) => {
        const prefix = key.slice(6)
        const known = this.prefixes.get(prefix)
        const expected = PREFIXES.get(fromStrict(attributes[key]))
        const isOther = expected !== undefined && expected !== prefix
        this.prefixes.set(prefix, isOther ? expected : undefined)
        this.isNeeded ||= isOther
        return [prefix, known]
      })
      this.changes.push([node, before])
    }
    if (!this.isNeeded) return node
    // (an attribute without a prefix has no namespace)
    const renamed = keys.map((key) => [
      key.includes(':') ? this._rename(key) : key,
      attributes[key],
    ])
    return {
      ...node,
      name: this._rename(node.name),
      attributes: { __proto__: null, ...Object.fromEntries(renamed) },
    }
  }

  close(node) {
    const name = this._rename(node.name)
    if (this.changes.at(-1)?.[0] === node) {
      const [, before] = this.changes.pop()
      // (a map gets slow if it loses and gets the same keys again and again)
      before.forEach(([prefix, known]) => this.prefixes.set(prefix, known))
    }
    return name === node.name ? node : { ...node, name }
  }
}

module.exports = async function* (iterable) {
  // TODO: Remove once node v8 is deprecated
  // Detect and upgrade old streams
  if (iterable.pipe && !iterable[Symbol.asyncIterator]) {
    iterable = iterable.pipe(new PassThrough())
  }
  const saxesParser = new SaxesParser()
  let error
  saxesParser.on('error', (err) => {
    error = err
  })
  let events = []
  const renamer = new Renamer()
  saxesParser.on('opentag', (value) =>
    events.push({ eventType: 'opentag', value: renamer.open(value) }),
  )
  saxesParser.on('text', (value) => events.push({ eventType: 'text', value }))
  saxesParser.on('closetag', (value) =>
    events.push({ eventType: 'closetag', value: renamer.close(value) }),
  )
  for await (const chunk of iterable) {
    saxesParser.write(bufferToString(chunk))
    // saxesParser.write and saxesParser.on() are synchronous,
    // so we can only reach the below line once all events have been emitted
    if (error) throw error
    // As a performance optimization, we gather all events instead of passing
    // them one by one, which would cause each event to go through the event queue
    yield events
    events = []
  }
}
