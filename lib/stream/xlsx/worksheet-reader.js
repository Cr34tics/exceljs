const parseSax = require('../../utils/parse-sax')

const _ = require('../../utils/under-dash')
const utils = require('../../utils/utils')
const colCache = require('../../utils/col-cache')
const Dimensions = require('../../doc/range')

const Row = require('../../doc/row')
const Column = require('../../doc/column')
const SharedStringXform = require('../../xlsx/xform/strings/shared-string-xform')
const PartReader = require('./part-reader')

const ALREADY_READ = 'Worksheet was already read: read or iterate it only once'

// Excel supports columns 1..16384
const MAX_COLUMNS = 16384

class WorksheetReader extends PartReader {
  constructor({ workbook, id, iterator, options }) {
    super({ id, iterator })

    this.workbook = workbook
    this.options = options || {}

    // and a name
    this.name = `Sheet${this.id}`

    // the columns made so far (see getColumn), and the sheet's definitions of
    // columns yet to be made, ordered by their first column, up to `last`
    this._columns = null
    this._definitions = { cols: [], next: 0, last: 0 }
    this._keys = {}

    // keep a record of dimensions
    this._dimensions = new Dimensions()
  }

  // destroy - not a valid operation for a streaming writer
  // even though some streamers might be able to, it's a bad idea.
  destroy() {
    throw new Error('Invalid Operation: destroy')
  }

  // return the current dimensions of the writer
  get dimensions() {
    return this._dimensions
  }

  // =========================================================================
  // Columns

  // get the current columns array.
  get columns() {
    const { last } = this._definitions
    if (last) this.getColumn(last)
    return this._columns
  }

  // get a single column by col number. If it doesn't exist, it and any gaps before it
  // are created. Those the sheet defines are created only then too, not all
  // at once: every sheet of a small file can define all 16384.
  getColumn(c) {
    if (typeof c === 'string') {
      // if it matches a key'd column, return that
      const col = this._keys[c]
      if (col) {
        return col
      }

      // otherise, assume letter
      c = colCache.l2n(c)
    }
    if (!this._columns) {
      this._columns = []
    }
    if (c > this._columns.length) {
      let n = this._columns.length + 1
      while (n <= c) {
        this._columns.push(new Column(this, n, this._definitionOf(n++)))
      }
    }
    return this._columns[c - 1]
  }

  // The sheet's definition of column `n`, if it has one: the first to reach
  // it, as Column.fromModel() has it for load(). For ever higher `n` only, so
  // it goes through the definitions once.
  _definitionOf(n) {
    const definitions = this._definitions
    const { cols } = definitions
    while (definitions.next < cols.length) {
      const col = cols[definitions.next]
      if (col.max >= n) return col.min <= n ? col : undefined
      definitions.next++
    }
    return undefined
  }

  // Keeps the definitions that are the first to reach some column only: a
  // crafted file can repeat one, and these are kept as long as the worksheet
  _defineColumns(cols) {
    const definitions = { cols: [], next: 0, last: 0 }
    for (const col of cols.sort((a, b) => a.min - b.min)) {
      if (col.max > definitions.last) {
        definitions.cols.push(col)
        definitions.last = col.max
      }
    }
    this._columns = null
    this._definitions = definitions
  }

  getColumnKey(key) {
    return this._keys[key]
  }

  setColumnKey(key, value) {
    this._keys[key] = value
  }

  deleteColumnKey(key) {
    delete this._keys[key]
  }

  eachColumnKey(f) {
    _.each(this._keys, f)
  }

  // read() (see PartReader) emits the rows; iterating the worksheet, or its
  // parse(), yields them instead. The worksheet's stream can be read only
  // once, either way.
  async _readPart() {
    for await (const events of this._parseOnce()) {
      for (const { eventType, value } of events) {
        this.emit(eventType, value)
      }
    }
  }

  // Iterating it, or calling parse(), throws at once (not at the first
  // next()) if the workbook reader's read() reads it itself
  [Symbol.asyncIterator]() {
    this._checkIterable()
    return this._rows()
  }

  async *_rows() {
    for await (const events of this._parseOnce()) {
      for (const { eventType, value } of events) {
        if (eventType === 'row') {
          yield value
        }
      }
    }
  }

  parse() {
    this._checkIterable()
    return this._parseOnce()
  }

  // read() reads the worksheets it hands out itself, so a listener that
  // could start iterating one, then drop the iterator, can't stall it. The
  // error is kept, for read() to fail with too: a listener that is an async
  // function would otherwise only reject its own promise.
  _checkIterable() {
    if (this._readByEvents) {
      this._misuse = new Error(
        "Worksheet is read by the workbook reader's read(): listen for its 'row' events, or iterate the workbook reader with for await instead",
      )
      throw this._misuse
    }
  }

  // A worksheet already iterated can't be read: that read() never starts,
  // so it isn't one the workbook reader waits for (and fails with)
  read() {
    if (this._parsed && !this._reading) {
      return this._refuse(new Error(ALREADY_READ))
    }
    return super.read()
  }

  async *_parseOnce() {
    // a second pass would find the stream consumed and silently yield nothing
    if (this._parsed) {
      throw new Error(ALREADY_READ)
    }
    this._parsed = true
    // If the workbook reader moves on (or stops) while this is still being
    // read, the part's stream fails with "Stream was already consumed", so
    // this fails too, rather than end as if the worksheet were empty
    yield* this._parse()
  }

  async *_parse() {
    const { iterator, options } = this
    let emitSheet = false
    let emitHyperlinks = false
    let hyperlinks = null
    switch (options.worksheets) {
      case 'emit':
        emitSheet = true
        break
      case 'prep':
        break
      default:
        break
    }
    switch (options.hyperlinks) {
      case 'emit':
        emitHyperlinks = true
        break
      case 'cache':
        this.hyperlinks = hyperlinks = {}
        break
      default:
        break
    }
    if (!emitSheet && !emitHyperlinks && !hyperlinks) {
      return
    }

    // references
    const { sharedStrings, styles, properties } = this.workbook

    // xml position
    let inCols = false
    let inRows = false
    let inHyperlinks = false

    // parse state
    let cols = null
    let row = null
    let c = null
    let current = null
    // An inline string (<is>) has the content of a shared one (<si>)
    const inlineString = new SharedStringXform()
    let inInlineString = false
    for await (const events of parseSax(iterator)) {
      const worksheetEvents = []
      for (const { eventType, value } of events) {
        if (inInlineString) {
          if (eventType === 'opentag') {
            inlineString.parseOpen(value)
          } else if (eventType === 'text') {
            inlineString.parseText(value)
          } else if (value.name === 'is' && !inlineString.parser) {
            c.v.text = inlineString.model
            inInlineString = false
          } else {
            inlineString.parseClose(value.name)
          }
        } else if (eventType === 'opentag') {
          const node = value
          if (emitSheet) {
            switch (node.name) {
              case 'cols':
                // only the first: Excel writes one
                if (!cols) {
                  inCols = true
                  cols = []
                }
                break
              case 'sheetData':
                inRows = true
                break

              case 'col':
                if (inCols) {
                  const min = parseInt(node.attributes.min, 10)
                  const max = parseInt(node.attributes.max, 10)
                  // a crafted file can set these in the billions, and hold
                  // millions of these: a sheet has no more columns to define
                  if (min <= MAX_COLUMNS && cols.length < MAX_COLUMNS) {
                    cols.push({
                      min,
                      max: Math.min(max, MAX_COLUMNS),
                      // left undefined for the default width, as in load()
                      width:
                        node.attributes.width === undefined
                          ? undefined
                          : parseFloat(node.attributes.width || '0'),
                      styleId: parseInt(node.attributes.style || '0', 10),
                    })
                  }
                }
                break

              case 'row':
                if (inRows) {
                  const r = parseInt(node.attributes.r, 10)
                  row = new Row(this, r)
                  if (node.attributes.ht) {
                    row.height = parseFloat(node.attributes.ht)
                  }
                  if (node.attributes.s) {
                    const styleId = parseInt(node.attributes.s, 10)
                    const style = styles.getStyleModel(styleId)
                    if (style) {
                      row.style = style
                    }
                  }
                }
                break
              case 'c':
                if (row) {
                  c = {
                    ref: node.attributes.r,
                    s: parseInt(node.attributes.s, 10),
                    t: node.attributes.t,
                  }
                }
                break
              case 'f':
                if (c) {
                  current = c.f = { text: '' }
                }
                break
              case 'v':
                if (c) {
                  current = c.v = { text: '' }
                }
                break
              case 'is':
                // text outside its <t> isn't the string's
                if (c) {
                  c.v = { text: '' }
                  if (c.t === 'inlineStr') {
                    inlineString.parseOpen({ name: inlineString.tag })
                    inInlineString = true
                  }
                }
                break
              case 't':
                if (c) {
                  current = c.v = { text: '' }
                }
                break
              case 'mergeCell':
                break
              default:
                break
            }
          }

          // =================================================================
          //
          if (emitHyperlinks || hyperlinks) {
            switch (node.name) {
              case 'hyperlinks':
                inHyperlinks = true
                break
              case 'hyperlink':
                if (inHyperlinks) {
                  const hyperlink = {
                    ref: node.attributes.ref,
                    rId: node.attributes['r:id'],
                  }
                  if (emitHyperlinks) {
                    worksheetEvents.push({
                      eventType: 'hyperlink',
                      value: hyperlink,
                    })
                  } else {
                    hyperlinks[hyperlink.ref] = hyperlink
                  }
                }
                break
              default:
                break
            }
          }
        } else if (eventType === 'text') {
          // only text data is for sheet values
          if (emitSheet) {
            if (current) {
              current.text += value
            }
          }
        } else if (eventType === 'closetag') {
          const node = value
          if (emitSheet) {
            switch (node.name) {
              case 'cols':
                if (inCols) {
                  inCols = false
                  this._defineColumns(cols)
                }
                break
              case 'sheetData':
                inRows = false
                break

              case 'row':
                this._dimensions.expandRow(row)
                worksheetEvents.push({ eventType: 'row', value: row })
                row = null
                break

              case 'f':
              case 'v':
              case 't':
                // text after it isn't its own: the XML may be indented
                current = null
                break

              case 'c':
                if (row && c) {
                  const address = colCache.decodeAddress(c.ref)
                  const cell = row.getCell(address.col)
                  if (c.s) {
                    const style = styles.getStyleModel(c.s)
                    if (style) {
                      cell.style = style
                    }
                  }

                  if (c.f) {
                    const cellValue = {
                      formula: c.f.text,
                    }
                    if (c.v) {
                      if (c.t === 'str') {
                        cellValue.result = utils.decodeEscapes(c.v.text)
                      } else {
                        cellValue.result = parseResult(
                          c,
                          utils.isDateFmt(cell.numFmt),
                          properties.model && properties.model.date1904,
                        )
                      }
                    }
                    cell.value = cellValue
                  } else if (c.v) {
                    switch (c.t) {
                      case 's': {
                        const index = parseInt(c.v.text, 10)
                        if (sharedStrings) {
                          cell.value = sharedStrings[index]
                        } else {
                          cell.value = {
                            sharedString: index,
                          }
                        }
                        break
                      }

                      case 'inlineStr':
                        // a string, or rich text
                        cell.value = c.v.text
                        break

                      case 'str':
                        cell.value = utils.decodeEscapes(c.v.text)
                        break

                      case 'e':
                        cell.value = { error: c.v.text }
                        break

                      case 'b':
                        cell.value = parseInt(c.v.text, 10) !== 0
                        break

                      case 'd':
                        cell.value = utils.isoToDate(c.v.text)
                        break

                      default:
                        if (utils.isDateFmt(cell.numFmt)) {
                          cell.value = utils.excelToDate(
                            parseFloat(c.v.text),
                            properties.model && properties.model.date1904,
                          )
                        } else {
                          cell.value = parseFloat(c.v.text)
                        }
                        break
                    }
                  }
                  if (hyperlinks) {
                    const hyperlink = hyperlinks[c.ref]
                    if (hyperlink) {
                      cell.text = cell.value
                      cell.value = undefined
                      cell.hyperlink = hyperlink
                    }
                  }
                  c = null
                }
                break
              default:
                break
            }
          }
          if (emitHyperlinks || hyperlinks) {
            switch (node.name) {
              case 'hyperlinks':
                inHyperlinks = false
                break
              default:
                break
            }
          }
        }
      }
      if (worksheetEvents.length > 0) {
        yield worksheetEvents
      }
    }
  }
}

function parseResult({ t, v }, isDate, date1904) {
  switch (t) {
    case 'b':
      return parseInt(v.text, 10) !== 0
    case 'e':
      return { error: v.text }
    case 'd':
      return utils.isoToDate(v.text)
    default: {
      const number = parseFloat(v.text)
      return isDate ? utils.excelToDate(number, date1904) : number
    }
  }
}

module.exports = WorksheetReader
