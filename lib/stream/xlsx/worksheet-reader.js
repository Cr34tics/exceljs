const { EventEmitter } = require('events')
const parseSax = require('../../utils/parse-sax')

const _ = require('../../utils/under-dash')
const utils = require('../../utils/utils')
const colCache = require('../../utils/col-cache')
const Dimensions = require('../../doc/range')
const SheetFormatPropertiesXform = require('../../xlsx/xform/sheet/sheet-format-properties-xform')

const Row = require('../../doc/row')
const Column = require('../../doc/column')

class WorksheetReader extends EventEmitter {
  constructor({ workbook, id, iterator, options }) {
    super()

    this.workbook = workbook
    this.id = id
    this.iterator = iterator
    this.options = options || {}

    // and a name
    this.name = `Sheet${this.id}`

    // column definitions
    this._columns = null
    this._keys = {}

    // keep a record of dimensions
    this._dimensions = new Dimensions()

    // (row.collapsed depends on the outline levels)
    this.properties = {}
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
    return this._columns
  }

  // get a single column by col number. If it doesn't exist, it and any gaps before it
  // are created.
  getColumn(c) {
    if (typeof c === 'string') {
      // if it matches a key'd column, return that
      const col = _.own(this._keys, c)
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
        this._columns.push(new Column(this, n++))
      }
    }
    return this._columns[c - 1]
  }

  getColumnKey(key) {
    return _.own(this._keys, key)
  }

  setColumnKey(key, value) {
    // (it would become the prototype of the other keys)
    if (key !== '__proto__') this._keys[key] = value
  }

  deleteColumnKey(key) {
    delete this._keys[key]
  }

  eachColumnKey(f) {
    _.each(this._keys, f)
  }

  async read() {
    try {
      for await (const events of this.parse()) {
        for (const { eventType, value } of events) {
          this.emit(eventType, value)
        }
      }
      this.emit('finished')
    } catch (error) {
      this.emit('error', error)
    }
  }

  async *[Symbol.asyncIterator]() {
    for await (const events of this.parse()) {
      for (const { eventType, value } of events) {
        if (eventType === 'row') {
          yield value
        }
      }
    }
  }

  async *parse() {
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
        this.hyperlinks = hyperlinks = Object.create(null)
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
    let rowNumber = 0
    let isCounted = false
    let isPhonetic = false
    let c = null
    let current = null
    for await (const events of parseSax(iterator)) {
      const worksheetEvents = []
      for (const { eventType, value } of events) {
        if (eventType === 'opentag') {
          const node = value
          if (emitSheet) {
            switch (node.name) {
              case 'cols':
                // only the first ones, as a small file can have thousands of them
                inCols = !cols
                cols = cols || []
                break
              case 'sheetData':
                inRows = true
                break

              case 'sheetFormatPr': {
                const xform = new SheetFormatPropertiesXform()
                xform.parseOpen(node)
                this.properties = xform.model
                break
              }

              case 'col':
                if (inCols) {
                  const styleId = parseInt(node.attributes.style, 10)
                  cols.push({
                    min: parseInt(node.attributes.min, 10),
                    max: parseInt(node.attributes.max, 10),
                    width:
                      node.attributes.width === undefined
                        ? undefined
                        : parseFloat(node.attributes.width),
                    style: styleId ? styles.getStyleModel(styleId) : undefined,
                    hidden: utils.parseBoolean(node.attributes.hidden),
                    outlineLevel:
                      parseInt(node.attributes.outlineLevel, 10) || 0,
                  })
                }
                break

              case 'row':
                if (inRows) {
                  // the number is optional, a row without one is the next row
                  isCounted = !parseInt(node.attributes.r, 10)
                  rowNumber = isCounted
                    ? rowNumber + 1
                    : parseInt(node.attributes.r, 10)
                  row = new Row(this, rowNumber)
                  row.hidden = utils.parseBoolean(node.attributes.hidden)
                  row.outlineLevel =
                    parseInt(node.attributes.outlineLevel, 10) || 0
                  if (node.attributes.ht) {
                    const height = parseFloat(node.attributes.ht)
                    const { customHeight } = node.attributes
                    row._takeHeight(
                      height,
                      utils.parseBoolean(customHeight) ? undefined : height,
                    )
                  }
                  const { customFormat, s } = node.attributes
                  // (the format ignores a style without customFormat)
                  if (utils.parseBoolean(customFormat) && parseInt(s, 10)) {
                    const style = styles.getStyleModel(parseInt(s, 10))
                    if (style) {
                      row.style = style
                    }
                  }
                }
                break
              case 'c':
                if (row) {
                  if (isCounted && !row.cellCount && node.attributes.r) {
                    // the count doesn't know of rows that are not in the file
                    const address = colCache.decodeAddress(node.attributes.r)
                    rowNumber = address.row || rowNumber
                    row._number = rowNumber
                  }
                  c = {
                    ref:
                      node.attributes.r ||
                      colCache.encodeAddress(rowNumber, row.cellCount + 1),
                    s: parseInt(node.attributes.s, 10),
                    t: node.attributes.t,
                  }
                }
                break
              case 'f':
                // (the cells of a what-if table have only values)
                if (c && node.attributes.t !== 'dataTable') {
                  current = c.f = { text: '' }
                }
                break
              case 'v':
                if (c) {
                  current = c.v = { text: '' }
                }
                break
              case 'is':
                if (c) {
                  c.v = { text: '' }
                }
                break
              case 'rPh':
                isPhonetic = true
                break
              case 't':
                // there is one for each part of a rich text
                if (c && c.v && !isPhonetic) {
                  current = c.v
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
                if (inCols) this._columns = Column.fromModel(this, cols)
                inCols = false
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
                current = null
                break

              case 'rPh':
                isPhonetic = false
                break

              case 'c':
                if (row && c) {
                  const address = colCache.decodeAddress(c.ref)
                  const cell = row.getCell(address.col)
                  // it doesn't have the style of its column
                  cell.style = (c.s && styles.getStyleModel(c.s)) || {}

                  let cellValue
                  // <v></v> is no value, except for a text
                  if (c.v && (c.v.text || ['str', 'inlineStr'].includes(c.t))) {
                    switch (c.t) {
                      case 's': {
                        const index = parseInt(c.v.text, 10)
                        cellValue = sharedStrings
                          ? sharedStrings[index]
                          : { sharedString: index }
                        break
                      }

                      case 'inlineStr':
                      case 'str':
                        cellValue = utils.xmlDecode(c.v.text)
                        break

                      case 'e':
                        cellValue = { error: c.v.text }
                        break

                      case 'b':
                        cellValue = utils.parseBoolean(
                          c.v.text.trim().toLowerCase(),
                        )
                        break

                      default:
                        cellValue =
                          c.t === 'd'
                            ? utils.isoToDate(c.v.text)
                            : parseFloat(c.v.text)
                        if (
                          typeof cellValue === 'number' &&
                          utils.isDateFmt(cell.numFmt)
                        ) {
                          cellValue = utils.excelToDate(
                            cellValue,
                            properties.model && properties.model.date1904,
                          )
                        }
                        break
                    }
                  }
                  if (c.f) {
                    cell.value = { formula: c.f.text, result: cellValue }
                  } else if (c.v) {
                    cell.value = cellValue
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

module.exports = WorksheetReader
