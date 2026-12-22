const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const verquire = require('./verquire')

const { Workbook } = verquire('exceljs')

module.exports = {
  async load(buffer) {
    const workbook = new Workbook()
    await workbook.xlsx.load(buffer)
    return workbook
  },

  // The text of one part of an xlsx file
  read(buffer, part) {
    return strFromU8(unzipSync(buffer)[part])
  },

  // Replaces text in one part of an xlsx file
  patch(buffer, part, from, to) {
    const parts = unzipSync(buffer)
    const xml = strFromU8(parts[part])
    expect(xml).to.match(from)
    parts[part] = strToU8(xml.replace(from, () => to))
    return zipSync(parts)
  },
}
