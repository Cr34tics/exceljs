/* eslint-disable max-classes-per-file */
const Enums = require('../../../doc/enums')
const { isDateFmt } = require('../../../utils/utils')
const XmlStream = require('../../../utils/xml-stream')

const BaseXform = require('../base-xform')
const StaticXform = require('../static-xform')
const ListXform = require('../list-xform')
const FontXform = require('./font-xform')
const FillXform = require('./fill-xform')
const BorderXform = require('./border-xform')
const NumFmtXform = require('./numfmt-xform')
const StyleXform = require('./style-xform')
const DxfXform = require('./dxf-xform')

// custom numfmt ids start here
const NUMFMT_BASE = 164

// (by name, because a style can have them from its prototype)
const PARTS = ['numFmt', 'font', 'border', 'fill', 'alignment', 'protection']
const jsonOf = (style) => JSON.stringify(PARTS.map((part) => style[part]))

// =============================================================================
// StylesXform is used to generate and parse the styles.xml file
// it manages the collections of fonts, number formats, alignments, etc
class StylesXform extends BaseXform {
  constructor(initialise, defaultStyle, normalStyle) {
    super()

    this.map = {
      numFmts: new ListXform({
        tag: 'numFmts',
        count: true,
        childXform: new NumFmtXform(),
      }),
      fonts: new ListXform({
        tag: 'fonts',
        count: true,
        childXform: new FontXform(),
        $: { 'x14ac:knownFonts': 1 },
      }),
      fills: new ListXform({
        tag: 'fills',
        count: true,
        childXform: new FillXform(),
      }),
      borders: new ListXform({
        tag: 'borders',
        count: true,
        childXform: new BorderXform(),
      }),
      cellStyleXfs: new ListXform({
        tag: 'cellStyleXfs',
        count: true,
        childXform: new StyleXform(),
      }),
      cellXfs: new ListXform({
        tag: 'cellXfs',
        count: true,
        childXform: new StyleXform({ xfId: true }),
      }),
      dxfs: new ListXform({
        tag: 'dxfs',
        always: true,
        count: true,
        childXform: new DxfXform(),
      }),

      // for style manager
      numFmt: new NumFmtXform(),
      font: new FontXform(),
      fill: new FillXform(),
      border: new BorderXform(),
      style: new StyleXform({ xfId: true }),
      dxf: new DxfXform(),

      cellStyles: StylesXform.STATIC_XFORMS.cellStyles,
      tableStyles: StylesXform.STATIC_XFORMS.tableStyles,
      extLst: StylesXform.STATIC_XFORMS.extLst,
    }

    if (initialise) {
      // StylesXform also acts as style manager and is used to build up styles-model during worksheet processing
      this.init(defaultStyle, normalStyle)
    }
  }

  initIndex() {
    this.index = {
      style: {},
      numFmt: Object.create(null),
      numFmtNextId: 164, // start custom format ids here
      font: {},
      border: {},
      fill: {},
    }
  }

  // Cells without a style have the default one, a loaded workbook has that of its file.
  // (Some files have another one as their style "Normal".)
  init(defaultStyle, normalStyle) {
    // Prepare for Style Manager role
    this.model = {
      styles: [],
      numFmts: [],
      fonts: [],
      borders: [],
      fills: [],
      dxfs: [],
    }

    this.initIndex()

    // default (zero) border
    this._addBorder({})

    // add default fills
    this._addFill({ type: 'pattern', pattern: 'none' })
    this._addFill({ type: 'pattern', pattern: 'gray125' })

    // default (zero) font
    this._addFont(
      defaultStyle?.font || {
        size: 11,
        color: { theme: 1 },
        name: 'Calibri',
        family: 2,
        scheme: 'minor',
      },
    )

    // default (zero) style
    // (a cell that has the same style on purpose gets one of its own, because the
    // readers take a cell with the default one for a cell without a style)
    const addFirst = (style) => {
      this.addStyleModel(style)
      this.index.style = {}
      if (!this.model.styles.length) this._addStyle({})
    }
    addFirst(normalStyle || defaultStyle)
    this.model.normal = this.model.styles.pop().replace(' xfId="0"', '')
    addFirst(defaultStyle)
    // (a date without a style only needs a format that shows it as a date)
    const numFmt = defaultStyle?.numFmt
    this.dateStyle = {
      ...defaultStyle,
      numFmt: isDateFmt(numFmt) ? numFmt : undefined,
    }

    this.weakMap = new WeakMap()
    this.dateWeakMap = new WeakMap()
    this._row = 0
  }

  render(xmlStream, model) {
    model = model || this.model
    //
    //   <fonts count="2" x14ac:knownFonts="1">
    xmlStream.openXml(XmlStream.StdDocAttributes)

    xmlStream.openNode('styleSheet', StylesXform.STYLESHEET_ATTRIBUTES)

    if (this.index) {
      // model has been built by style manager role (contains xml)
      if (model.numFmts && model.numFmts.length) {
        xmlStream.openNode('numFmts', { count: model.numFmts.length })
        model.numFmts.forEach((numFmtXml) => {
          xmlStream.writeXml(numFmtXml)
        })
        xmlStream.closeNode()
      }

      xmlStream.openNode('fonts', {
        count: model.fonts.length,
        'x14ac:knownFonts': 1,
      })
      model.fonts.forEach((fontXml) => {
        xmlStream.writeXml(fontXml)
      })
      xmlStream.closeNode()

      xmlStream.openNode('fills', { count: model.fills.length })
      model.fills.forEach((fillXml) => {
        xmlStream.writeXml(fillXml)
      })
      xmlStream.closeNode()

      xmlStream.openNode('borders', { count: model.borders.length })
      model.borders.forEach((borderXml) => {
        xmlStream.writeXml(borderXml)
      })
      xmlStream.closeNode()

      // (LibreOffice takes the look of cells without a style from this one, Excel from
      // the first one of cellXfs)
      xmlStream.openNode('cellStyleXfs', { count: 1 })
      xmlStream.writeXml(model.normal)
      xmlStream.closeNode()

      xmlStream.openNode('cellXfs', { count: model.styles.length })
      model.styles.forEach((styleXml) => {
        xmlStream.writeXml(styleXml)
      })
      xmlStream.closeNode()
    } else {
      // model is plain JSON and needs to be xformed
      this.map.numFmts.render(xmlStream, model.numFmts)
      this.map.fonts.render(xmlStream, model.fonts)
      this.map.fills.render(xmlStream, model.fills)
      this.map.borders.render(xmlStream, model.borders)
      this.map.cellStyleXfs.render(xmlStream, [
        { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0, xfId: 0 },
      ])
      this.map.cellXfs.render(xmlStream, model.styles)
    }

    StylesXform.STATIC_XFORMS.cellStyles.render(xmlStream)

    if (this.index) {
      xmlStream.openNode('dxfs', { count: model.dxfs.length })
      model.dxfs.forEach((dxfXml) => {
        xmlStream.writeXml(dxfXml)
      })
      xmlStream.closeNode()
    } else {
      this.map.dxfs.render(xmlStream, model.dxfs)
    }

    StylesXform.STATIC_XFORMS.tableStyles.render(xmlStream)
    StylesXform.STATIC_XFORMS.extLst.render(xmlStream)

    xmlStream.closeNode()
  }

  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }
    switch (node.name) {
      case 'styleSheet':
        this.initIndex()
        return true
      default:
        this.parser = this.map[node.name]
        if (this.parser) {
          this.parser.parseOpen(node)
        }
        return true
    }
  }

  parseText(text) {
    if (this.parser) {
      this.parser.parseText(text)
    }
  }

  parseClose(name) {
    if (this.parser) {
      if (!this.parser.parseClose(name)) {
        this.parser = undefined
      }
      return true
    }
    switch (name) {
      case 'styleSheet': {
        this.model = {}
        const add = (propName, xform) => {
          if (xform.model && xform.model.length) {
            this.model[propName] = xform.model
          }
        }
        add('numFmts', this.map.numFmts)
        add('fonts', this.map.fonts)
        add('fills', this.map.fills)
        add('borders', this.map.borders)
        add('styles', this.map.cellXfs)
        add('dxfs', this.map.dxfs)

        // index numFmts
        this.index = {
          model: [],
          numFmt: [],
        }
        if (this.model.numFmts) {
          const numFmtIndex = this.index.numFmt
          this.model.numFmts.forEach((numFmt) => {
            numFmtIndex[numFmt.id] = numFmt.formatCode
          })
        }

        return false
      }
      default:
        // not quite sure how we get here!
        return true
    }
  }

  // add a cell's style model to the collection
  // each style property is processed and cross-referenced, etc.
  // the styleId is returned. Note: cellType is used when numFmt not defined
  addStyleModel(model, cellType) {
    if (!model) {
      return 0
    }
    if (!PARTS.some((part) => model[part])) {
      if (cellType !== Enums.ValueType.Date) return 0
      model = this.dateStyle
    }

    // if we have seen this style object before, assume it has the same styleId,
    // unless it gets the date format below
    const weakMap =
      cellType === Enums.ValueType.Date ? this.dateWeakMap : this.weakMap
    const known = weakMap && weakMap.get(model)
    // (only of an object that is used in more rows, as most cells can have their own)
    const json = known && known.row !== this._row ? jsonOf(model) : undefined
    if (known) {
      if (json && known.json === json) known.row = this._row
      if (known.row === this._row) return known.styleId
    }

    const style = {}
    cellType = cellType || Enums.ValueType.Number

    if (model.numFmt) {
      style.numFmtId = this._addNumFmtStr(model.numFmt)
    } else {
      switch (cellType) {
        case Enums.ValueType.Number:
          style.numFmtId = this._addNumFmtStr('General')
          break
        case Enums.ValueType.Date:
          style.numFmtId = this._addNumFmtStr('mm-dd-yy')
          break
        default:
          break
      }
    }

    if (model.font) {
      style.fontId = this._addFont(model.font)
    }

    if (model.border) {
      style.borderId = this._addBorder(model.border)
    }

    if (model.fill) {
      style.fillId = this._addFill(model.fill)
    }

    if (model.alignment) {
      style.alignment = model.alignment
    }

    if (model.protection) {
      style.protection = model.protection
    }

    const styleId = this._addStyle(style)
    if (weakMap) {
      weakMap.set(model, { styleId, row: this._row, json })
    }
    return styleId
  }

  // The streaming writer writes each row on its own, and a style can change in between
  startRow() {
    this._row++
  }

  // the style "Normal" of a file
  get normalStyle() {
    return this.getStyleModel(0, this.map.cellStyleXfs.model, [])
  }

  // given a styleId (i.e. s="n"), get the cell's style model
  // objects are shared where possible.
  getStyleModel(id, styles = this.model.styles, models = this.index.model) {
    // if the style doesn't exist return null
    const style = styles?.[id]
    if (!style) return null

    // have we built this model before?
    let model = models[id]
    if (model) return model

    // build a new model
    model = models[id] = {}

    // -------------------------------------------------------
    // number format
    if (style.numFmtId) {
      const numFmt =
        this.index.numFmt[style.numFmtId] ||
        NumFmtXform.getDefaultFmtCode(style.numFmtId)
      if (numFmt) {
        model.numFmt = numFmt
      }
    }

    function addStyle(name, group, styleId) {
      if (styleId || styleId === 0) {
        const part = group?.[styleId]
        if (part) {
          model[name] = part
        }
      }
    }

    addStyle('font', this.model.fonts, style.fontId)
    addStyle('border', this.model.borders, style.borderId)
    addStyle('fill', this.model.fills, style.fillId)

    // -------------------------------------------------------
    // alignment
    if (style.alignment) {
      model.alignment = style.alignment
    }

    // -------------------------------------------------------
    // protection
    if (style.protection) {
      model.protection = style.protection
    }

    return model
  }

  addDxfStyle({ font, numFmt, fill, alignment, border, protection }) {
    const xml = this.map.dxf.toXml({
      font,
      numFmt: numFmt && {
        id: this._addNumFmtStr(numFmt),
        formatCode: numFmt.formatCode ?? numFmt,
      },
      fill,
      alignment,
      border,
      protection,
    })

    this.model.dxfs.push(xml)
    return this.model.dxfs.length - 1
  }

  getDxfStyle(id) {
    return this.model.dxfs?.[id]
  }

  // =========================================================================
  // Private Interface
  _addStyle(style) {
    const xml = this.map.style.toXml(style)
    let index = this.index.style[xml]
    if (index === undefined) {
      index = this.index.style[xml] = this.model.styles.length
      this.model.styles.push(xml)
    }
    return index
  }

  // =========================================================================
  // Number Formats
  _addNumFmtStr(numFmt) {
    // load() gives conditional formats and table columns { id, formatCode }
    const formatCode = numFmt.formatCode ?? numFmt

    // check if default format
    let index = NumFmtXform.getDefaultFmtId(formatCode)
    if (index !== undefined) return index

    // check if already in
    index = this.index.numFmt[formatCode]
    if (index !== undefined) return index

    index = this.index.numFmt[formatCode] =
      NUMFMT_BASE + this.model.numFmts.length
    const xml = this.map.numFmt.toXml({ id: index, formatCode })
    this.model.numFmts.push(xml)
    return index
  }

  // =========================================================================
  // Fonts
  _addFont(font) {
    const xml = this.map.font.toXml(font)
    let index = this.index.font[xml]
    if (index === undefined) {
      index = this.index.font[xml] = this.model.fonts.length
      this.model.fonts.push(xml)
    }
    return index
  }

  // =========================================================================
  // Borders
  _addBorder(border) {
    const xml = this.map.border.toXml(border)
    let index = this.index.border[xml]
    if (index === undefined) {
      index = this.index.border[xml] = this.model.borders.length
      this.model.borders.push(xml)
    }
    return index
  }

  // =========================================================================
  // Fills
  _addFill(fill) {
    const xml = this.map.fill.toXml(fill)
    // (the first one is none)
    if (!xml) return 0
    let index = this.index.fill[xml]
    if (index === undefined) {
      index = this.index.fill[xml] = this.model.fills.length
      this.model.fills.push(xml)
    }
    return index
  }

  // =========================================================================
}

StylesXform.STYLESHEET_ATTRIBUTES = {
  xmlns: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'xmlns:mc': 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'mc:Ignorable': 'x14ac x16r2',
  'xmlns:x14ac': 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac',
  'xmlns:x16r2':
    'http://schemas.microsoft.com/office/spreadsheetml/2015/02/main',
}
StylesXform.STATIC_XFORMS = {
  cellStyles: new StaticXform({
    tag: 'cellStyles',
    $: { count: 1 },
    c: [{ tag: 'cellStyle', $: { name: 'Normal', xfId: 0, builtinId: 0 } }],
  }),
  dxfs: new StaticXform({ tag: 'dxfs', $: { count: 0 } }),
  tableStyles: new StaticXform({
    tag: 'tableStyles',
    $: {
      count: 0,
      defaultTableStyle: 'TableStyleMedium2',
      defaultPivotStyle: 'PivotStyleLight16',
    },
  }),
  extLst: new StaticXform({
    tag: 'extLst',
    c: [
      {
        tag: 'ext',
        $: {
          uri: '{EB79DEF2-80B8-43e5-95BD-54CBDDF9020C}',
          'xmlns:x14':
            'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main',
        },
        c: [
          {
            tag: 'x14:slicerStyles',
            $: { defaultSlicerStyle: 'SlicerStyleLight1' },
          },
        ],
      },
      {
        tag: 'ext',
        $: {
          uri: '{9260A510-F301-46a8-8635-F512D64BE5F5}',
          'xmlns:x15':
            'http://schemas.microsoft.com/office/spreadsheetml/2010/11/main',
        },
        c: [
          {
            tag: 'x15:timelineStyles',
            $: { defaultTimelineStyle: 'TimeSlicerStyleLight1' },
          },
        ],
      },
    ],
  }),
}

// the stylemanager mock acts like StyleManager except that it always returns 0 or {}
// for cells, unless they need the format of a date. Conditional formats and table
// columns keep their styles: most rules show nothing without one
class StylesXformMock extends StylesXform {
  constructor() {
    super(true)
  }

  // =========================================================================
  // Style Manager Interface

  // override normal behaviour - consume and dispose
  parseStream(stream) {
    stream.autodrain()
    return Promise.resolve()
  }

  // add a cell's style model to the collection
  // each style property is processed and cross-referenced, etc.
  // the styleId is returned. Note: cellType is used when numFmt not defined
  addStyleModel(model, cellType) {
    switch (cellType) {
      case Enums.ValueType.Date:
        return this.dateStyleId
      default:
        return 0
    }
  }

  get dateStyleId() {
    if (!this._dateStyleId) {
      this._dateStyleId = this._addStyle({
        numFmtId: NumFmtXform.getDefaultFmtId('mm-dd-yy'),
      })
    }
    return this._dateStyleId
  }

  // given a styleId (i.e. s="n"), get the cell's style model
  // objects are shared where possible.
  getStyleModel(/* id */) {
    return {}
  }
}

StylesXform.Mock = StylesXformMock

module.exports = StylesXform
