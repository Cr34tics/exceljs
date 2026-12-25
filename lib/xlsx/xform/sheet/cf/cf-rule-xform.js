const BaseXform = require('../../base-xform')
const CompositeXform = require('../../composite-xform')

const Range = require('../../../../doc/range')

const DatabarXform = require('./databar-xform')
const ExtLstRefXform = require('./ext-lst-ref-xform')
const FormulaXform = require('./formula-xform')
const ColorScaleXform = require('./color-scale-xform')
const IconSetXform = require('./icon-set-xform')

const extIcons = {
  __proto__: null,
  '3Triangles': true,
  '3Stars': true,
  '5Boxes': true,
}

// The first cell of a reference. A Range has no rows for whole columns.
const getTopLeft = (ref) => {
  const [, column] = /^\$?([A-Z]+):/i.exec(ref) || []
  return column ? `${column}1` : new Range(ref).tl
}

const getCommonAttributes = ({ dxfId, priority, stopIfTrue }) => ({
  dxfId,
  priority,
  stopIfTrue: BaseXform.toBoolAttribute(stopIfTrue, false),
})

const getTextFormula = (model) => {
  if (model.formulae && model.formulae[0]) {
    return model.formulae[0]
  }

  const tl = getTopLeft(model.ref)
  switch (model.operator) {
    case 'containsText': {
      const text = `${model.text ?? ''}`.replace(/"/g, '""')
      return `NOT(ISERROR(SEARCH("${text}",${tl})))`
    }
    case 'containsBlanks':
      return `LEN(TRIM(${tl}))=0`
    case 'notContainsBlanks':
      return `LEN(TRIM(${tl}))>0`
    case 'containsErrors':
      return `ISERROR(${tl})`
    case 'notContainsErrors':
      return `NOT(ISERROR(${tl}))`
    default:
      return undefined
  }
}

const getTimePeriodFormula = (model) => {
  if (model.formulae && model.formulae[0]) {
    return model.formulae[0]
  }

  const tl = getTopLeft(model.ref)
  switch (model.timePeriod) {
    case 'thisWeek':
      return `AND(TODAY()-ROUNDDOWN(${tl},0)<=WEEKDAY(TODAY())-1,ROUNDDOWN(${tl},0)-TODAY()<=7-WEEKDAY(TODAY()))`
    case 'lastWeek':
      return `AND(TODAY()-ROUNDDOWN(${tl},0)>=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(${tl},0)<(WEEKDAY(TODAY())+7))`
    case 'nextWeek':
      return `AND(ROUNDDOWN(${tl},0)-TODAY()>(7-WEEKDAY(TODAY())),ROUNDDOWN(${tl},0)-TODAY()<(15-WEEKDAY(TODAY())))`
    case 'yesterday':
      return `FLOOR(${tl},1)=TODAY()-1`
    case 'today':
      return `FLOOR(${tl},1)=TODAY()`
    case 'tomorrow':
      return `FLOOR(${tl},1)=TODAY()+1`
    case 'last7Days':
      return `AND(TODAY()-FLOOR(${tl},1)<=6,FLOOR(${tl},1)<=TODAY())`
    case 'lastMonth':
      return `AND(MONTH(${tl})=MONTH(EDATE(TODAY(),0-1)),YEAR(${tl})=YEAR(EDATE(TODAY(),0-1)))`
    case 'thisMonth':
      return `AND(MONTH(${tl})=MONTH(TODAY()),YEAR(${tl})=YEAR(TODAY()))`
    case 'nextMonth':
      return `AND(MONTH(${tl})=MONTH(EDATE(TODAY(),0+1)),YEAR(${tl})=YEAR(EDATE(TODAY(),0+1)))`
    default:
      return undefined
  }
}

const opType = (attributes) => {
  const { type, operator } = attributes
  switch (type) {
    case 'containsText':
    case 'containsBlanks':
    case 'notContainsBlanks':
    case 'containsErrors':
    case 'notContainsErrors':
      return {
        type: 'containsText',
        operator: type,
      }

    default:
      return { type, operator }
  }
}

class CfRuleXform extends CompositeXform {
  constructor() {
    super()

    this.map = {
      dataBar: (this.databarXform = new DatabarXform()),
      extLst: (this.extLstRefXform = new ExtLstRefXform()),
      formula: (this.formulaXform = new FormulaXform()),
      colorScale: (this.colorScaleXform = new ColorScaleXform()),
      iconSet: (this.iconSetXform = new IconSetXform()),
    }
  }

  get tag() {
    return 'cfRule'
  }

  static isPrimitive(rule) {
    // is this rule primitive?
    if (rule.type === 'iconSet') {
      if (rule.custom || extIcons[rule.iconSet]) {
        return false
      }
    }
    // without values or colors, there is nothing to show
    if (rule.type === 'colorScale' && !rule.color?.length) return false
    return (
      !/^(colorScale|dataBar|iconSet)$/.test(rule.type) || rule.cfvo?.length > 0
    )
  }

  render(xmlStream, model) {
    switch (model.type) {
      case 'expression':
        this.renderExpression(xmlStream, model)
        break
      case 'cellIs':
        this.renderCellIs(xmlStream, model)
        break
      case 'top10':
        this.renderTop10(xmlStream, model)
        break
      case 'aboveAverage':
        this.renderAboveAverage(xmlStream, model)
        break
      case 'dataBar':
        this.renderDataBar(xmlStream, model)
        break
      case 'colorScale':
        this.renderColorScale(xmlStream, model)
        break
      case 'iconSet':
        this.renderIconSet(xmlStream, model)
        break
      case 'containsText':
        this.renderText(xmlStream, {
          ...model,
          operator: model.operator || 'containsText',
        })
        break
      case 'timePeriod':
        this.renderTimePeriod(xmlStream, model)
        break
      case 'beginsWith':
      case 'endsWith':
      case 'notContainsText':
      case 'duplicateValues':
      case 'uniqueValues':
        this.renderOther(xmlStream, model)
        break
    }
  }

  renderExpression(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'expression',
      ...getCommonAttributes(model),
    })

    if (model.formulae?.length) {
      this.formulaXform.render(xmlStream, model.formulae[0])
    }

    xmlStream.closeNode()
  }

  renderCellIs(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'cellIs',
      ...getCommonAttributes(model),
      operator: model.operator,
    })

    model.formulae?.forEach((formula) => {
      this.formulaXform.render(xmlStream, formula)
    })

    xmlStream.closeNode()
  }

  renderTop10(xmlStream, model) {
    xmlStream.leafNode(this.tag, {
      type: 'top10',
      ...getCommonAttributes(model),
      percent: BaseXform.toBoolAttribute(model.percent, false),
      bottom: BaseXform.toBoolAttribute(model.bottom, false),
      rank: BaseXform.toIntAttribute(model.rank, 10, true),
    })
  }

  renderAboveAverage(xmlStream, model) {
    xmlStream.leafNode(this.tag, {
      type: 'aboveAverage',
      ...getCommonAttributes(model),
      aboveAverage: BaseXform.toBoolAttribute(model.aboveAverage, true),
      equalAverage: BaseXform.toBoolAttribute(model.equalAverage, false),
      stdDev: model.stdDev || undefined,
    })
  }

  renderDataBar(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'dataBar',
      priority: model.priority,
    })

    this.databarXform.render(xmlStream, model)
    // refers to the extended part of the rule, if there is one
    if (model.x14Id) {
      this.extLstRefXform.render(xmlStream, model)
    }

    xmlStream.closeNode()
  }

  renderColorScale(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'colorScale',
      priority: model.priority,
    })

    this.colorScaleXform.render(xmlStream, model)

    xmlStream.closeNode()
  }

  renderIconSet(xmlStream, model) {
    // iconset is all primitive or all extLst
    if (!CfRuleXform.isPrimitive(model)) {
      return
    }

    xmlStream.openNode(this.tag, {
      type: 'iconSet',
      priority: model.priority,
    })

    this.iconSetXform.render(xmlStream, model)

    xmlStream.closeNode()
  }

  renderText(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: model.operator,
      ...getCommonAttributes(model),
      text: model.text,
    })

    const formula = getTextFormula(model)
    if (formula) {
      this.formulaXform.render(xmlStream, formula)
    }

    xmlStream.closeNode()
  }

  renderTimePeriod(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: 'timePeriod',
      ...getCommonAttributes(model),
      timePeriod: model.timePeriod,
    })

    const formula = getTimePeriodFormula(model)
    if (formula) {
      this.formulaXform.render(xmlStream, formula)
    }

    xmlStream.closeNode()
  }

  // as in the file it comes from
  renderOther(xmlStream, model) {
    xmlStream.openNode(this.tag, {
      type: model.type,
      ...getCommonAttributes(model),
      operator: model.operator,
      text: model.text,
    })

    model.formulae?.forEach((formula) => {
      this.formulaXform.render(xmlStream, formula)
    })

    xmlStream.closeNode()
  }

  createNewModel({ attributes }) {
    return {
      ...opType(attributes),
      dxfId: BaseXform.toIntValue(attributes.dxfId),
      priority: BaseXform.toIntValue(attributes.priority),
      text: attributes.text,
      timePeriod: attributes.timePeriod,
      percent: BaseXform.toBoolValue(attributes.percent),
      bottom: BaseXform.toBoolValue(attributes.bottom),
      rank: BaseXform.toIntValue(attributes.rank),
      aboveAverage: BaseXform.toBoolValue(attributes.aboveAverage),
      equalAverage: BaseXform.toBoolValue(attributes.equalAverage),
      stdDev: BaseXform.toIntValue(attributes.stdDev),
      stopIfTrue: BaseXform.toBoolValue(attributes.stopIfTrue),
    }
  }

  onParserClose(name, parser) {
    switch (name) {
      case 'dataBar':
      case 'extLst':
      case 'colorScale':
      case 'iconSet':
        // merge parser model with ours
        Object.assign(this.model, parser.model)
        break

      case 'formula':
        // except - formula is a string and appends to formulae
        this.model.formulae = this.model.formulae || []
        this.model.formulae.push(parser.model)
        break
    }
  }
}

module.exports = CfRuleXform
