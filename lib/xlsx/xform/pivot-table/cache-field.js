const utils = require('../../../utils/utils')

class CacheField {
  constructor({ name, sharedItems }) {
    // string type
    //
    // {
    //   'name': 'A',
    //   'sharedItems': ['a1', 'a2', 'a3']
    // }
    //
    // or
    //
    // integer type
    //
    // {
    //   'name': 'D',
    //   'sharedItems': null
    // }
    this.name = name
    this.sharedItems = sharedItems
  }

  render() {
    // PivotCache Field: http://www.datypic.com/sc/ooxml/e-ssml_cacheField-1.html
    // Shared Items: http://www.datypic.com/sc/ooxml/e-ssml_sharedItems-1.html

    const name = CacheField.encode(this.name)

    // integer types
    if (this.sharedItems === null) {
      // TK(2023-07-18): left out attributes... minValue="5" maxValue="45"
      return `<cacheField name="${name}" numFmtId="0">
      <sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" containsInteger="1" />
    </cacheField>`
    }

    // string types
    return `<cacheField name="${name}" numFmtId="0">
      <sharedItems${this.sharedItems.includes(undefined) ? ' containsBlank="1"' : ''} count="${this.sharedItems.length}">
        ${this.sharedItems.map((item) => CacheField.renderValue(item)).join('')}
      </sharedItems>
    </cacheField>`
  }

  static renderValue(value) {
    // Missing Value: http://www.datypic.com/sc/ooxml/e-ssml_m-1.html
    if (value === undefined) return '<m />'
    // Character Value: http://www.datypic.com/sc/ooxml/e-ssml_s-2.html
    return `<s v="${CacheField.encode(value)}" />`
  }

  // a name or value from the source sheet, for an attribute
  static encode(value) {
    return utils.xmlEncodeAttribute(utils.encodeEscapes(`${value}`))
  }
}

module.exports = CacheField
