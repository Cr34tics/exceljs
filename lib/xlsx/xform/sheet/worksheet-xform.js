const _ = require('../../../utils/under-dash')

const colCache = require('../../../utils/col-cache')
const XmlStream = require('../../../utils/xml-stream')

const Enums = require('../../../doc/enums')
const RelType = require('../../rel-type')

const Merges = require('./merges')

const BaseXform = require('../base-xform')
const ListXform = require('../list-xform')
const RowXform = require('./row-xform')
const ColXform = require('./col-xform')
const DimensionXform = require('./dimension-xform')
const HyperlinkXform = require('./hyperlink-xform')
const MergeCellXform = require('./merge-cell-xform')
const DataValidationsXform = require('./data-validations-xform')
const SheetPropertiesXform = require('./sheet-properties-xform')
const SheetFormatPropertiesXform = require('./sheet-format-properties-xform')
const SheetViewXform = require('./sheet-view-xform')
const SheetProtectionXform = require('./sheet-protection-xform')
const PageMarginsXform = require('./page-margins-xform')
const PageSetupXform = require('./page-setup-xform')
const PrintOptionsXform = require('./print-options-xform')
const AutoFilterXform = require('./auto-filter-xform')
const PictureXform = require('./picture-xform')
const DrawingXform = require('./drawing-xform')
const TablePartXform = require('./table-part-xform')
const RowBreaksXform = require('./row-breaks-xform')
const ColBreaksXform = require('./col-breaks-xform')
const HeaderFooterXform = require('./header-footer-xform')
const ConditionalFormattingsXform = require('./cf/conditional-formattings-xform')
const ExtListXform = require('./ext-lst-xform')

const mergeRule = (rule, extRule) => {
  // (the first part has what older versions can show)
  Object.keys(extRule).forEach((key) => {
    if (extRule[key] !== undefined) rule[key] = extRule[key]
  })
}

const mergeConditionalFormattings = (model, extModel) => {
  // conditional formattings are rendered in worksheet.conditionalFormatting and also in
  // worksheet.extLst.ext.x14:conditionalFormattings
  // some (e.g. dataBar) are even spread across both!
  if (!extModel || !extModel.length) {
    return model
  }
  if (!model || !model.length) {
    return extModel
  }

  // index by ref and by x14Id, both of which a file can set to __proto__
  const cfMap = Object.create(null)
  const ruleMap = Object.create(null)
  model.forEach((cf) => {
    cfMap[cf.ref] = cf
    cf.rules.forEach((rule) => {
      const { x14Id } = rule
      if (x14Id) {
        ruleMap[x14Id] = rule
      }
    })
  })

  extModel.forEach((extCf) => {
    extCf.rules.forEach((extRule) => {
      const rule = ruleMap[extRule.x14Id]
      if (rule) {
        // merge with matching rule
        mergeRule(rule, extRule)
      } else if (cfMap[extCf.ref]) {
        // reuse existing cf ref
        cfMap[extCf.ref].rules.push(extRule)
      } else {
        // create new cf
        model.push({
          ref: extCf.ref,
          rules: [extRule],
        })
      }
    })
  })

  // need to cope with rules in extModel that don't exist in model
  return model
}

// The shapes of a VML drawing by the address of their cell, as their order can differ from
// that of the notes. (Only once, because many sheets can have the same drawing.)
const shapesOf = (drawing) => {
  if (!drawing) return new Map()
  drawing.shapes ??= drawing.comments.reduce((shapes, { cell, ...shape }) => {
    // (the shape of a button has no cell)
    if (![cell?.row, cell?.col].every(Number.isInteger)) return shapes
    if (cell.col < 0 || cell.col >= colCache.MAX_COLUMN) return shapes
    const ref = colCache.encodeAddress(cell.row + 1, cell.col + 1)
    return shapes.set(ref, { ...shapes.get(ref), ...shape })
  }, new Map())
  return drawing.shapes
}

// the path of a part can start at the root of the package
const partOf = (rel) => rel.Target?.replace(/^\/xl\//, '../')

class WorkSheetXform extends BaseXform {
  constructor(options) {
    super()

    const { maxRows, maxCols, ignoreNodes } = options || {}

    this.ignoreNodes = ignoreNodes || []

    this.map = {
      sheetPr: new SheetPropertiesXform(),
      dimension: new DimensionXform(),
      sheetViews: new ListXform({
        tag: 'sheetViews',
        count: false,
        childXform: new SheetViewXform(),
      }),
      sheetFormatPr: new SheetFormatPropertiesXform(),
      cols: new ListXform({
        tag: 'cols',
        count: false,
        childXform: new ColXform(),
      }),
      sheetData: new ListXform({
        tag: 'sheetData',
        count: false,
        empty: true,
        childXform: new RowXform({ maxItems: maxCols }),
        maxItems: maxRows,
      }),
      autoFilter: new AutoFilterXform(),
      mergeCells: new ListXform({
        tag: 'mergeCells',
        count: true,
        childXform: new MergeCellXform(),
      }),
      rowBreaks: new RowBreaksXform(),
      colBreaks: new ColBreaksXform(),
      hyperlinks: new ListXform({
        tag: 'hyperlinks',
        count: false,
        childXform: new HyperlinkXform(),
      }),
      pageMargins: new PageMarginsXform(),
      dataValidations: new DataValidationsXform(options),
      pageSetup: new PageSetupXform(),
      headerFooter: new HeaderFooterXform(),
      printOptions: new PrintOptionsXform(),
      picture: new PictureXform(),
      drawing: new DrawingXform(),
      sheetProtection: new SheetProtectionXform(),
      tableParts: new ListXform({
        tag: 'tableParts',
        count: true,
        childXform: new TablePartXform(),
      }),
      conditionalFormatting: new ConditionalFormattingsXform(),
      extLst: new ExtListXform(options),
    }
  }

  prepare(model, options) {
    options.merges = new Merges(model.rows)
    model.hyperlinks = options.hyperlinks = []
    model.comments = options.comments = []

    // by address, which the caller's sharedFormula can set to __proto__
    options.formulae = Object.create(null)
    options.siFormulae = 0
    options.masters = new Map()
    this.map.cols.prepare(model.cols, options)
    this.map.sheetData.prepare(model.rows, options)
    this.map.conditionalFormatting.prepare(
      model.conditionalFormattings,
      options,
    )

    options.merges.addBig(model.bigMerges)
    model.mergeCells = options.merges.mergeCells

    // prepare relationships
    const rels = (model.rels = [])

    function nextRid(r) {
      return `rId${r.length + 1}`
    }

    model.hyperlinks.forEach((hyperlink) => {
      const rId = nextRid(rels)
      hyperlink.rId = rId
      rels.push({
        Id: rId,
        Type: RelType.Hyperlink,
        Target: hyperlink.target,
        TargetMode: 'External',
      })
    })

    // prepare comment relationships
    if (model.comments.length > 0) {
      const comment = {
        Id: nextRid(rels),
        Type: RelType.Comments,
        Target: `../comments${model.id}.xml`,
      }
      rels.push(comment)
      const vmlDrawing = {
        Id: nextRid(rels),
        Type: RelType.VmlDrawing,
        Target: `../drawings/vmlDrawing${model.id}.vml`,
      }
      rels.push(vmlDrawing)

      model.comments.forEach((item) => {
        item.refAddress = colCache.decodeAddress(item.ref)
      })

      options.commentRefs.push({
        commentName: `comments${model.id}`,
        vmlDrawing: `vmlDrawing${model.id}`,
      })
    }

    // by the id of the image
    const drawingRelsHash = Object.create(null)
    model.media.forEach((medium) => {
      const bookImage = _.own(options.media, medium.imageId)
      if (medium.type === 'background') {
        const rId = nextRid(rels)
        rels.push({
          Id: rId,
          Type: RelType.Image,
          Target: `../media/${bookImage.name}.${bookImage.extension}`,
        })
        model.background = {
          rId,
        }
        model.image = bookImage
      } else if (medium.type === 'image') {
        let { drawing } = model
        if (!drawing) {
          drawing = model.drawing = {
            rId: nextRid(rels),
            name: `drawing${++options.drawingsCount}`,
            anchors: [],
            rels: [],
          }
          options.drawings.push(drawing)
          rels.push({
            Id: drawing.rId,
            Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing',
            Target: `../drawings/${drawing.name}.xml`,
          })
        }
        let rIdImage = drawingRelsHash[medium.imageId]
        if (!rIdImage) {
          rIdImage = nextRid(drawing.rels)
          drawingRelsHash[medium.imageId] = rIdImage
          drawing.rels.push({
            Id: rIdImage,
            Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
            Target: `../media/${bookImage.name}.${bookImage.extension}`,
          })
        }

        const anchor = {
          picture: {
            rId: rIdImage,
          },
          range: medium.range,
        }
        if (medium.hyperlinks && medium.hyperlinks.hyperlink) {
          const rIdHyperLink = nextRid(drawing.rels)
          anchor.picture.hyperlinks = {
            tooltip: medium.hyperlinks.tooltip,
            rId: rIdHyperLink,
          }
          drawing.rels.push({
            Id: rIdHyperLink,
            Type: RelType.Hyperlink,
            Target: medium.hyperlinks.hyperlink,
            TargetMode: 'External',
          })
        }
        drawing.anchors.push(anchor)
      }
    })

    // prepare tables
    model.tables.forEach((table) => {
      // relationships
      const rId = nextRid(rels)
      table.rId = rId
      rels.push({
        Id: rId,
        Type: RelType.Table,
        Target: `../tables/${table.target}`,
      })

      // dynamic styles
      table.columns.forEach((column) => {
        const { style } = column
        // the id of an earlier save must not outlive the style
        column.dxfId = style ? options.styles.addDxfStyle(style) : undefined
      })
    })

    // prepare pivot tables (a sheet from another workbook has those of that one, and
    // a copy of a sheet has the same one, which belongs to one sheet only)
    const isWritten = (pivotTable) =>
      options.pivotTables?.some((other) => _.isSame(other, pivotTable))
    if (!options.hasPivotTable && model.pivotTables?.some(isWritten)) {
      options.hasPivotTable = true
      rels.push({
        Id: nextRid(rels),
        Type: RelType.PivotTable,
        Target: '../pivotTables/pivotTable1.xml',
      })
    }

    // prepare ext items
    this.map.extLst.prepare(model, options)
  }

  render(xmlStream, model) {
    xmlStream.openXml(XmlStream.StdDocAttributes)
    xmlStream.openNode('worksheet', WorkSheetXform.WORKSHEET_ATTRIBUTES)

    const sheetFormatPropertiesModel = model.properties
      ? {
          baseColWidth: model.properties.baseColWidth,
          defaultRowHeight: model.properties.defaultRowHeight,
          dyDescent: model.properties.dyDescent,
          outlineLevelCol: model.properties.outlineLevelCol,
          outlineLevelRow: model.properties.outlineLevelRow,
        }
      : undefined
    if (model.properties && model.properties.defaultColWidth) {
      sheetFormatPropertiesModel.defaultColWidth =
        model.properties.defaultColWidth
    }
    const sheetPropertiesModel = {
      outlineProperties: model.properties && model.properties.outlineProperties,
      tabColor: model.properties && model.properties.tabColor,
      pageSetup:
        model.pageSetup && model.pageSetup.fitToPage
          ? {
              fitToPage: model.pageSetup.fitToPage,
            }
          : undefined,
    }
    const pageMarginsModel = model.pageSetup && model.pageSetup.margins
    const printOptionsModel = {
      showRowColHeaders: model.pageSetup && model.pageSetup.showRowColHeaders,
      showGridLines: model.pageSetup && model.pageSetup.showGridLines,
      horizontalCentered: model.pageSetup && model.pageSetup.horizontalCentered,
      verticalCentered: model.pageSetup && model.pageSetup.verticalCentered,
    }
    const sheetProtectionModel = model.sheetProtection

    this.map.sheetPr.render(xmlStream, sheetPropertiesModel)
    this.map.dimension.render(xmlStream, model.dimensions)
    this.map.sheetViews.render(xmlStream, model.views)
    this.map.sheetFormatPr.render(xmlStream, sheetFormatPropertiesModel)
    this.map.cols.render(xmlStream, model.cols)
    this.map.sheetData.render(xmlStream, model.rows)
    this.map.sheetProtection.render(xmlStream, sheetProtectionModel) // Note: must be after sheetData and before autoFilter
    this.map.autoFilter.render(xmlStream, model.autoFilter)
    this.map.mergeCells.render(xmlStream, model.mergeCells)
    this.map.conditionalFormatting.render(
      xmlStream,
      model.conditionalFormattings,
    ) // Note: must be before dataValidations
    this.map.dataValidations.render(xmlStream, model.dataValidations)

    // For some reason hyperlinks have to be after the data validations
    this.map.hyperlinks.render(xmlStream, model.hyperlinks)

    this.map.printOptions.render(xmlStream, printOptionsModel) // Note: must be before pageMargins
    this.map.pageMargins.render(xmlStream, pageMarginsModel)
    this.map.pageSetup.render(xmlStream, model.pageSetup)
    this.map.headerFooter.render(xmlStream, model.headerFooter)
    this.map.rowBreaks.render(xmlStream, model.rowBreaks)
    this.map.colBreaks.render(xmlStream, model.colBreaks) // Note: must be after rowBreaks
    this.map.drawing.render(xmlStream, model.drawing) // Note: must be after rowBreaks/colBreaks
    if (model.rels) {
      // add a <legacyDrawing /> node for each comment
      model.rels.forEach((rel) => {
        if (rel.Type === RelType.VmlDrawing) {
          xmlStream.leafNode('legacyDrawing', { 'r:id': rel.Id }) // Note: must be after drawing
        }
      })
    }
    this.map.picture.render(xmlStream, model.background) // Note: must be after legacyDrawing
    this.map.tableParts.render(xmlStream, model.tables)

    this.map.extLst.render(xmlStream, model)

    xmlStream.closeNode()
  }

  parseOpen(node) {
    if (this.parser) {
      this.parser.parseOpen(node)
      return true
    }

    if (node.name === 'worksheet') {
      _.each(this.map, (xform) => {
        xform.reset()
      })
      return true
    }

    // (a view has settings of its own, such as a filter)
    if (node.name === 'customSheetViews') this._isInViews = true
    if (this._isInViews) return true

    if (this.map[node.name] && !this.ignoreNodes.includes(node.name)) {
      this.parser = this.map[node.name]
      this.parser.parseOpen(node)
    }
    return true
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
      case 'worksheet': {
        const properties = this.map.sheetFormatPr.model || {}
        if (this.map.sheetPr.model && this.map.sheetPr.model.tabColor) {
          properties.tabColor = this.map.sheetPr.model.tabColor
        }
        if (
          this.map.sheetPr.model &&
          this.map.sheetPr.model.outlineProperties
        ) {
          properties.outlineProperties =
            this.map.sheetPr.model.outlineProperties
        }
        const sheetProperties = {
          fitToPage:
            (this.map.sheetPr.model &&
              this.map.sheetPr.model.pageSetup &&
              this.map.sheetPr.model.pageSetup.fitToPage) ||
            false,
          margins: this.map.pageMargins.model,
        }
        const pageSetup = Object.assign(
          sheetProperties,
          this.map.pageSetup.model,
          this.map.printOptions.model,
        )
        const ext = this.map.extLst.model || {}
        const conditionalFormattings = mergeConditionalFormattings(
          this.map.conditionalFormatting.model,
          ext['x14:conditionalFormattings'],
        )
        const extValidations = ext['x14:dataValidations']
        this.model = {
          dimensions: this.map.dimension.model,
          cols: this.map.cols.model,
          rows: this.map.sheetData.model,
          mergeCells: this.map.mergeCells.model,
          hyperlinks: this.map.hyperlinks.model,
          dataValidations: extValidations
            ? Object.assign(
                this.map.dataValidations.model || {},
                extValidations,
              )
            : this.map.dataValidations.model,
          properties,
          views: this.map.sheetViews.model,
          pageSetup,
          headerFooter: this.map.headerFooter.model,
          background: this.map.picture.model,
          drawing: this.map.drawing.model,
          tables: this.map.tableParts.model,
          conditionalFormattings,
        }

        if (this.map.autoFilter.model) {
          this.model.autoFilter = this.map.autoFilter.model
        }
        if (this.map.sheetProtection.model) {
          this.model.sheetProtection = this.map.sheetProtection.model
        }
        if (this.map.rowBreaks.model) {
          this.model.rowBreaks = this.map.rowBreaks.model
        }
        if (this.map.colBreaks.model) {
          this.model.colBreaks = this.map.colBreaks.model
        }

        return false
      }

      case 'customSheetViews':
        this._isInViews = false
        return true

      default:
        // not quite sure how we get here!
        return true
    }
  }

  // an empty cell with a note or link need not be in the rows of a file
  _addEmptyCells({ rows, cols }, refs) {
    if (!refs.length) return
    // the first one has the column if they overlap, as in Column.fromModel()
    const styleOf = []
    const sorted = [...(cols || [])].sort((a, b) => a.min - b.min)
    sorted.forEach(({ min, max, styleId }) => {
      const last = Math.min(max, colCache.MAX_COLUMN)
      for (let n = Math.max(min, styleOf.length); n <= last; n++) {
        styleOf[n] = styleId
      }
    })
    const missing = new Map()
    refs.forEach((ref) => {
      const [, col, row] = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref) || []
      const number = Number(row)
      const isValid = col?.padStart(3) <= 'XFD' && number <= colCache.MAX_ROW
      if (isValid) missing.set(ref, { col, number })
    })
    const numbers = new Set(Array.from(missing.values(), (ref) => ref.number))
    const rowOf = new Map()
    rows.forEach((row) => {
      rowOf.set(row.number, row)
      if (!numbers.has(row.number)) return
      row.cells.forEach((cell) => {
        const isFound = missing.delete(cell.address)
        // <c r="A1"/> is taken for a part of a merge, which Row#model leaves out
        if (isFound && cell.type === Enums.ValueType.Merge)
          cell.type = Enums.ValueType.Null
      })
    })
    missing.forEach(({ col, number }, address) => {
      if (!rowOf.has(number)) {
        const model = { number, cells: [] }
        rowOf.set(number, model)
        rows.push(model)
      }
      const { cells, styleId = styleOf[colCache.l2n(col)] } = rowOf.get(number)
      cells.push({ address, type: Enums.ValueType.Null, styleId })
    })
  }

  reconcile(model, options) {
    // options.merges = new Merges();
    // options.merges.reconcile(model.mergeCells, model.rows);
    const rels = Object.create(null)
    // (only once, as many relationships can share a target)
    const vmlTargets = new Set()
    ;(model.relationships || []).forEach((rel) => {
      rels[rel.Id] = rel
      // (the file can lack these parts and the ones below)
      if (rel.Type === RelType.Comments) {
        model.comments = options.comments[partOf(rel)]?.comments
      } else if (rel.Type === RelType.VmlDrawing) {
        vmlTargets.add(partOf(rel))
      }
    })
    options.commentsMap = (model.comments || []).reduce((h, comment) => {
      if (comment.ref) {
        h[comment.ref] = comment
      }
      return h
    }, {})
    const refs = Object.keys(options.commentsMap)
    vmlTargets.forEach((target) => {
      const shapes = shapesOf(options.vmlDrawings[target])
      // (many sheets can have one drawing, and one sheet many drawings)
      const fewer = shapes.size < refs.length ? [...shapes.keys()] : refs
      fewer.forEach((ref) => {
        const comment = options.commentsMap[ref]
        const shape = shapes.get(ref)
        if (comment && shape) comment.note = { ...comment.note, ...shape }
      })
    })
    // a table can lack its relationship, as a drawing can
    model.tables = model.tables?.filter(({ rId }) => rels[rId]?.Target)
    options.hyperlinkMap = (model.hyperlinks || []).reduce((h, hyperlink) => {
      const target = rels[hyperlink.rId]?.Target
      if (target) h[hyperlink.address] = target
      return h
    }, {})
    options.formulae = Object.create(null)

    // compact the rows and cells
    model.rows = (model.rows && model.rows.filter(Boolean)) || []
    model.rows.forEach((row) => {
      row.cells = (row.cells && row.cells.filter(Boolean)) || []
    })
    this._addEmptyCells(model, [
      ...Object.keys(options.commentsMap),
      ...Object.keys(options.hyperlinkMap),
    ])

    this.map.cols.reconcile(model.cols, options)
    options.hasColumnStyles = model.cols?.some(
      ({ style }) => Object.keys(style || {}).length,
    )
    this.map.sheetData.reconcile(model.rows, options)
    this.map.dataValidations.reconcile(model.dataValidations, options)
    this.map.conditionalFormatting.reconcile(
      model.conditionalFormattings,
      options,
    )

    model.media = []
    const drawingRel = model.drawing && rels[model.drawing.rId]
    if (drawingRel?.Target) {
      const match = drawingRel.Target.match(
        /\/drawings\/([^/]+)[.][a-zA-Z]{3,4}$/,
      )
      if (match) {
        // (the file can lack it)
        const drawing = options.drawings[match[1]]
        drawing?.anchors.forEach((anchor) => {
          if (anchor.medium) {
            const image = {
              type: 'image',
              imageId: anchor.medium.index,
              range: anchor.range,
              hyperlinks: anchor.picture.hyperlinks,
            }
            model.media.push(image)
          }
        })
      }
    }

    const backgroundRel = model.background && rels[model.background.rId]
    if (backgroundRel?.Target) {
      const target = backgroundRel.Target.split('/media/')[1]
      const imageId = options.mediaIndex && options.mediaIndex[target]
      if (imageId !== undefined) {
        model.media.push({
          type: 'background',
          imageId,
        })
      }
    }

    model.tables = (model.tables || [])
      .map(({ rId }) => options.tables[partOf(rels[rId])])
      .filter(Boolean)

    delete model.relationships
    delete model.hyperlinks
    delete model.comments
  }
}

WorkSheetXform.WORKSHEET_ATTRIBUTES = {
  xmlns: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'xmlns:r':
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'xmlns:mc': 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'mc:Ignorable': 'x14ac',
  'xmlns:x14ac': 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac',
}

module.exports = WorkSheetXform
