const { strToU8 } = require('fflate')

const { zipOf } = require('../../utils/zip-fixtures')

const XLSX = verquire('xlsx/xlsx')

describe('XLSX', () => {
  it('decodes only the parts it parses', async () => {
    const workbook = strToU8('<workbook><sheets/></workbook>')
    const binary = new Uint8Array(1000)
    const decoded = []
    const { toString } = Buffer.prototype
    Buffer.prototype.toString = function (...args) {
      decoded.push(this.length)
      return toString.apply(this, args)
    }
    try {
      await new XLSX({}).load(
        zipOf({ 'xl/workbook.xml': workbook, 'customXml/item1.bin': binary }),
      )
    } finally {
      Buffer.prototype.toString = toString
    }
    expect(decoded).to.include(workbook.length)
    expect(decoded).to.not.include(binary.length)
  })
})
