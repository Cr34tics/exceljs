const fs = require('fs/promises')
const os = require('os')
const { join } = require('path')
const { Readable } = require('stream')
const vm = require('vm')

const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const ExcelJS = verquire('exceljs')
const Range = verquire('doc/range')
const Enums = verquire('doc/enums')
const TableColumnXform = verquire('xlsx/xform/table/table-column-xform')
const NumFmtXform = verquire('xlsx/xform/style/numfmt-xform')

// What a save or load lost or changed
describe('Saving and loading', () => {
  async function load(buffer) {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    return wb
  }

  const partsOf = async (wb) => {
    const files = unzipSync(await wb.xlsx.writeBuffer())
    return (path) => files[path] && strFromU8(files[path])
  }

  // fill(ws, wb) gets the worksheet of a streaming writer
  async function stream(fill) {
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter()
    const ws = wb.addWorksheet('sheet')
    fill(ws, wb)
    ws.commit()
    await wb.commit()
    return wb.stream.read()
  }

  const saveAndLoad = async (wb) => load(await wb.xlsx.writeBuffer())

  // edit(xml, path) returns the new text of each part, rename(path) its new name
  async function saveEdited(wb, edit, rename = (path) => path) {
    const parts = Object.entries(unzipSync(await wb.xlsx.writeBuffer()))
    const files = parts.map(([path, data]) => [
      rename(path),
      strToU8(edit(strFromU8(data), path)),
    ])
    return Buffer.from(zipSync(Object.fromEntries(files)))
  }

  const loadEdited = async (...args) => load(await saveEdited(...args))

  describe('images', () => {
    const PLANS = [
      [1, 0, 0],
      [0, 2, 1, 1],
      [2, 2, 0, 1, 0, 1],
    ]

    ;[undefined, { hyperlink: 'https://example.com' }].forEach((hyperlinks) => {
      const links = hyperlinks ? 'links' : 'no links'
      it(`shows each image where it was added, with ${links}`, async () => {
        const wb = new ExcelJS.Workbook()
        const ids = ['a', 'b', 'c'].map((text) =>
          wb.addImage({ buffer: Buffer.from(text), extension: 'png' }),
        )
        PLANS.forEach((plan, i) => {
          const ws = wb.addWorksheet(`sheet${i}`)
          plan.forEach((image, row) => {
            const ext = { width: 10, height: 10 }
            ws.addImage(ids[image], { tl: { col: 0, row }, ext, hyperlinks })
          })
        })
        const wb2 = await saveAndLoad(wb)

        const shown = wb2.worksheets.map((ws) =>
          ws
            .getImages()
            .map(({ imageId }) => wb2.getImage(imageId).buffer.toString()),
        )
        expect(shown).to.deep.equal(
          PLANS.map((plan) => plan.map((image) => 'abc'[image])),
        )
        // with one relationship for each image
        const files = unzipSync(await wb.xlsx.writeBuffer())
        PLANS.forEach((plan, i) => {
          const path = `xl/drawings/_rels/drawing${i + 1}.xml.rels`
          const count = strFromU8(files[path]).split('/media/').length - 1
          expect(count).to.equal(new Set(plan).size)
        })
      })
    })

    const workbookWithImages = (...extensions) => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const ids = extensions.map((extension) =>
        wb.addImage({ buffer: Buffer.from(extension), extension }),
      )
      return { wb, ws, ids }
    }

    ;['image_1', 'image-1', 'my image'].forEach((name) => {
      it(`loads the image ${name}.png`, async () => {
        const { wb, ws, ids } = workbookWithImages('png')
        ws.addImage(ids[0], 'A1:B2')
        const files = unzipSync(await wb.xlsx.writeBuffer())
        files[`xl/media/${name}.png`] = files['xl/media/image1.png']
        delete files['xl/media/image1.png']
        const rels = 'xl/drawings/_rels/drawing1.xml.rels'
        files[rels] = strToU8(strFromU8(files[rels]).replace('image1', name))
        const wb2 = await load(Buffer.from(zipSync(files)))

        const [{ imageId }] = wb2.getWorksheet('sheet').getImages()
        expect(wb2.getImage(imageId).buffer.toString()).to.equal('png')
      })
    })

    ;['drawing_1', 'my drawing', '__proto__'].forEach((name) => {
      it(`loads the images of the drawing ${name}`, async () => {
        const { wb, ws, ids } = workbookWithImages('png')
        ws.addImage(ids[0], 'A1:B2')
        const files = unzipSync(await wb.xlsx.writeBuffer())
        const renamed = {}
        Object.keys(files).forEach((path) => {
          const isRels = path === 'xl/worksheets/_rels/sheet1.xml.rels'
          renamed[path.replace('/drawing1.', `/${name}.`)] = isRels
            ? strToU8(strFromU8(files[path]).replace('/drawing1.', `/${name}.`))
            : files[path]
        })
        const wb2 = await load(Buffer.from(zipSync(renamed)))

        expect(wb2.getWorksheet('sheet').getImages()).to.have.length(1)
      })
    })

    ;[
      ['', 'twoCell'],
      [' editAs="oneCell"', 'oneCell'],
      [' editAs="absolute"', 'absolute'],
    ].forEach(([attribute, editAs]) => {
      it(`takes a picture with "${attribute}" for ${editAs}`, async () => {
        const { wb, ws, ids } = workbookWithImages('png')
        ws.addImage(ids[0], 'A1:B2')
        const wb2 = await loadEdited(wb, (xml) =>
          xml.replace(/(<xdr:twoCellAnchor)[^>]*/, `$1${attribute}`),
        )

        const [{ range }] = wb2.worksheets[0].getImages()
        expect(range.editAs).to.equal(editAs)
      })
    })

    it('has no image called length', () => {
      const { wb } = workbookWithImages('png')
      expect(wb.getImage('length')).to.be.undefined()
      expect(wb.getImage(0).extension).to.equal('png')
    })

    it('replaces the background', async () => {
      const { wb, ws, ids } = workbookWithImages('png', 'gif')
      ws.addImage(ids[0], 'A1:B2')
      ids.forEach((id) => ws.addBackgroundImage(id))
      const ws2 = (await saveAndLoad(wb)).getWorksheet('sheet')

      ;[ws, ws2].forEach((sheet) => {
        expect(sheet.getBackgroundImageId()).to.equal(ids[1])
        expect(sheet.getImages()).to.have.length(1)
      })
    })
  })

  describe('tables', () => {
    const addTable = (ws, ref) =>
      ws.addTable({
        name: 'old',
        ref,
        totalsRow: true,
        columns: [{ name: 'a' }, { name: 'b', totalsRowFunction: 'sum' }],
        rows: [[1, 2]],
      })
    let wb
    let ws

    beforeEach(() => {
      wb = new ExcelJS.Workbook()
      ws = wb.addWorksheet('sheet')
    })

    it('only clears the cells that the last change leaves', () => {
      const table = addTable(ws, 'A1')
      table.ref = 'D1'
      table.commit()
      ws.getCell('A1').value = 'x'
      table.addRow([3, 4])
      table.commit()
      expect(ws.getCell('A1').value).to.equal('x')

      table.ref = 'G1'
      table.commit()
      expect(ws.getCell('A1').value).to.equal('x')
      expect(ws.getCell('D1').value).to.be.null()
      expect(ws.getCell('D4').value).to.be.null()
      expect(ws.getCell('G1').value).to.equal('a')
    })

    it('applies a new style of a column', () => {
      const table = addTable(ws, 'A1')
      table.getColumn(0).style = { font: { bold: true } }
      table.commit()

      expect(ws.getCell('A2').font).to.deep.equal({ bold: true })
    })

    it('takes the old style of a column away', () => {
      const style = { font: { bold: true }, numFmt: '0.0' }
      const fill = { type: 'pattern', pattern: 'solid' }
      const table = ws.addTable({
        name: 'old',
        ref: 'A1',
        columns: [{ name: 'a', style }],
        rows: [[1], [2]],
      })
      ws.getCell('A2').numFmt = '0.00'
      table.getColumn(0).style = { fill }
      table.removeRows(1)
      table.commit()

      expect(ws.getCell('A1').style).to.deep.equal({ fill })
      // (this one is not from the table)
      expect(ws.getCell('A2').style).to.deep.equal({ fill, numFmt: '0.00' })
      expect(ws.getCell('A3').style).to.deep.equal({})
    })

    it('leaves the style of other cells in a loaded sheet', async () => {
      const italic = { font: { italic: true } }
      ;['A1', 'D9'].forEach((address) => {
        ws.getCell(address).style = italic
        ws.getCell(address).value = 1
      })
      const [ws2] = (await saveAndLoad(wb)).worksheets
      ws2.addTable({
        name: 'new',
        ref: 'A1',
        columns: [{ name: 'a', style: { numFmt: '0.0' } }],
        rows: [],
      })

      expect(ws2.getCell('A1').numFmt).to.equal('0.0')
      expect(ws2.getCell('A1').font.italic).to.be.true()
      expect(ws2.getCell('D9').numFmt).to.be.undefined()
    })

    ;['dataDxfId', 'dxfId'].forEach((attribute) => {
      it(`reads the style of a column from ${attribute}`, async () => {
        addTable(ws, 'A1').getColumn(0).style = { font: { bold: true } }
        const path = 'xl/tables/table1.xml'
        expect((await partsOf(wb))(path)).to.contain(' dataDxfId="0"')
        const wb2 = await loadEdited(wb, (xml) =>
          xml.replace('dataDxfId', attribute),
        )

        const { style } = wb2.worksheets[0].getTable('old').getColumn(0)
        expect(style.font).to.deep.equal({ bold: true })
        expect((await partsOf(wb2))(path)).to.contain(' dataDxfId="0"')
      })
    })

    it('renames the totals before commit() too', () => {
      const table = addTable(ws, 'A1')
      table.getColumn(1).style = { font: { bold: true } }
      table.addRow([3, 4])
      table.name = 'new'

      expect(ws.getCell('B3').formula).to.equal('SUBTOTAL(109,new[b])')
    })

    it('adds no cell for a total that is gone', () => {
      const table = addTable(ws, 'A1')
      ws.spliceRows(3, 1)
      table.name = 'new'

      expect(ws.rowCount).to.equal(2)
    })

    it('takes a new style of a column in a table from a file', async () => {
      addTable(ws, 'A1')
      const style = { font: { bold: true } }
      const table = (await saveAndLoad(wb))
        .getWorksheet('sheet')
        .getTable('old')
      table.getColumn(0).style = style

      expect(table.getColumn(0).style).to.equal(style)
    })

    it('reads a formula that comes in parts', () => {
      const xform = new TableColumnXform()
      xform.parseOpen({ name: 'tableColumn', attributes: { name: 'a' } })
      xform.parseOpen({ name: 'calculatedColumnFormula', attributes: {} })
      ;['1', '+', '2'].forEach((text) => xform.parseText(text))
      xform.parseClose('calculatedColumnFormula')
      xform.parseText(' ')

      expect(xform.model.calculatedColumnFormula).to.equal('1+2')
    })

    it('loads a table with a calculated column', async () => {
      addTable(ws, 'A1')
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(
          /(<tableColumn id="1"[^>]*)\/>/,
          '$1><calculatedColumnFormula>1+1</calculatedColumnFormula></tableColumn>',
        ),
      )

      const { columns } = wb2.getWorksheet('sheet').getTable('old').table
      expect(columns.map(({ name }) => name)).to.deep.equal(['a', 'b'])
      expect(columns[1].totalsRowFunction).to.equal('sum')
    })

    it('keeps the formulas of a column', async () => {
      const { column } = addTable(ws, 'A1').getColumn(1)
      column.totalsRowFunction = 'custom'
      column.totalsRowFormula = 'SUM(B2:B2)&"<"'
      column.calculatedColumnFormula = 'old[a]*2'
      const wb2 = await saveAndLoad(wb)
      const { columns } = wb2.getWorksheet('sheet').getTable('old').table

      expect(columns[0]).not.to.have.any.keys(
        'calculatedColumnFormula',
        'totalsRowFormula',
      )
      expect(columns[1]).to.include({
        calculatedColumnFormula: 'old[a]*2',
        totalsRowFormula: 'SUM(B2:B2)&"<"',
      })
      const xml = (await partsOf(wb2))('xl/tables/table1.xml')
      expect(xml).to.match(
        /<calculatedColumnFormula>[^<]*<\/calculatedColumnFormula><totalsRowFormula>/,
      )
    })

    it('writes the formula of a total only if it is a custom one', async () => {
      addTable(ws, 'A1')
      expect(ws.getCell('B3').formula).to.equal('SUBTOTAL(109,old[b])')

      const xml = (await partsOf(wb))('xl/tables/table1.xml')
      expect(xml).to.match(/totalsRowFunction="sum"[^>]*\/>/)
    })
  })

  describe('columns', () => {
    let ws

    beforeEach(() => {
      ws = new ExcelJS.Workbook().addWorksheet('sheet')
    })

    it('keeps changed cells when columns are removed or inserted', () => {
      ws.columns = ['a', 'b', 'c', 'd'].map((header) => ({ header }))
      ws.insertRow(1, ['title'])
      ws.spliceColumns(2, 1)
      expect(ws.getRow(1).values).to.deep.equal([, 'title'])
      expect(ws.getRow(2).values).to.deep.equal([, 'a', 'c', 'd'])

      ws.spliceColumns(1, 0, ['x'])
      expect(ws.getRow(1).values).to.deep.equal([, 'x', 'title'])
      expect(ws.getRow(2).values).to.deep.equal([, , 'a', 'c', 'd'])
      expect(ws.columns.map(({ header }) => header).slice(0, 4)).to.deep.equal([
        undefined,
        'a',
        'c',
        'd',
      ])
    })

    it('takes nothing over from a column to one in its place', () => {
      const columns = [{ key: 'a' }, { key: 'b', hidden: true }, { key: 'c' }]
      ws.columns = columns
      ws.spliceColumns(2, 1, ['x'])
      expect(ws.getColumn(2).hidden).to.equal(false)
      expect(ws.getColumnKey('b')).to.be.undefined()
      expect(ws.addRow({ a: 1, b: 2, c: 3 }).values).to.deep.equal([, 1, , 3])
    })

    it('forgets the keys of columns that are replaced', () => {
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
      ;[ws, writer.addWorksheet('sheet')].forEach((sheet) => {
        sheet.columns = [{ key: 'a' }, { key: 'b' }]
        sheet.columns = [{ key: 'c' }, { key: 'b' }]
        expect(sheet.addRow({ a: 1, b: 2 }).values).to.deep.equal([, , 2])
      })
    })

    it('has no more columns than those that were added', () => {
      ws.columns = [{ key: 'a', width: 5 }, { key: 'b' }]
      ws.addRow([1, 2])
      ws.spliceColumns(1, 0, [7], [8], [9])

      expect(ws.columns).to.have.length(5)
      expect(ws.getColumn('a').number).to.equal(4)
      expect(ws.getColumn(4).width).to.equal(5)
    })

    it('counts neither removed columns nor their cells', () => {
      ws.columns = [{ key: 'a' }, { key: 'b' }, { key: 'c' }]
      ws.addRow([1, 2, 3])
      ws.spliceColumns(1, 2)
      expect(ws.columns.map(({ key }) => key)).to.deep.equal(['c'])
      expect(ws.columnCount).to.equal(1)
      expect(ws.lastColumn.key).to.equal('c')

      ws.spliceColumns(1, 5, ['x'], ['y'])
      expect(ws.columnCount).to.equal(2)
      expect(ws.columns).to.have.length(2)
      ws.spliceColumns(5, 2)
      expect(ws.columnCount).to.equal(2)
      expect(ws.columns).to.have.length(2)
    })

    it('unmerges the cells below one that is gone', async () => {
      ws.mergeCells('C1:C2')
      ws.getCell('D2').value = 'D2'
      ws.spliceColumns(3, 1)
      const ws2 = (await saveAndLoad(ws.workbook)).getWorksheet('sheet')
      expect(ws2.getCell('C2').value).to.equal('D2')
      expect(ws2.model.merges).to.deep.equal([])

      ws2.mergeCells('C3:D5')
      ws2.spliceColumns(3, 2)
      expect(ws2.columnCount).to.equal(0)
    })

    it('splices a sheet without columns', () => {
      ws.spliceColumns(1, 1)
      expect(ws.columnCount).to.equal(0)
      ws.spliceColumns(2, 3, [])
      expect(ws.columns).to.have.length(2)
      ws.spliceColumns(undefined, 2, [])
      expect(ws.columns).to.have.length(2)
    })

    it('inserts a column that is longer than the sheet', () => {
      ws.addRow([1])
      ws.spliceColumns(1, 0, ['a'], ['b', 'c', 'd'])

      expect(ws.getColumn(1).values).to.deep.equal([, 'a'])
      expect(ws.getColumn(2).values).to.deep.equal([, 'b', 'c', 'd'])
      expect(ws.getColumn(3).values).to.deep.equal([, 1])
    })
  })

  describe('rows', () => {
    let ws
    const values = () => ws.getColumn(1).values.slice(1)

    beforeEach(() => {
      ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRows([[1], [2], [3], [4], [5], [6]])
    })

    it('keeps the rows, columns and cells after a splice without a start', () => {
      ws.spliceRows(undefined, 1)
      expect(values()).to.deep.equal([1, 2, 3, 4, 5, 6])

      const row = ws.addRow([1, 2, 3])
      row.splice(undefined, 1)
      expect(row.values).to.deep.equal([, 1, 2, 3])
      ws.columns = [{ width: 1 }, { width: 2 }, { width: 3 }]
      ws.spliceColumns(undefined, 1)
      expect(ws.columns.map(({ width }) => width)).to.deep.equal([1, 2, 3])
    })

    ;[
      [1, 6, [], []],
      [2, 1, [], [1, 3, 4, 5, 6]],
      [4, 2, [], [1, 2, 3, 6]],
      [5, 2, [], [1, 2, 3, 4]],
      [5, 9, [], [1, 2, 3, 4]],
      [6, 1, [], [1, 2, 3, 4, 5]],
      [4, 3, ['a'], [1, 2, 3, 'a']],
      [3, 3, ['a', 'b'], [1, 2, 'a', 'b', 6]],
      [2, 1, ['a', 'b'], [1, 'a', 'b', 3, 4, 5, 6]],
    ].forEach(([start, count, inserts, expected]) => {
      it(`replaces ${count} rows from ${start} with ${inserts.length}`, () => {
        ws.spliceRows(start, count, ...inserts.map((value) => [value]))

        expect(values()).to.deep.equal(expected)
        ws.addRow(['next'])
        expect(values()).to.deep.equal([...expected, 'next'])
      })
    })

    it('takes the start and count of cells as text', () => {
      const row = ws.addRow([1, 2, 3])
      row.splice('2', '1')
      expect(row.values).to.deep.equal([, 1, 3])
      row.splice('2', 1, 'a', 'b')
      expect(row.values).to.deep.equal([, 1, 'a', 'b'])
    })

    it('removes no row after the last one', () => {
      ws.spliceRows(9, 2)

      const numbers = []
      ws.eachRow({ includeEmpty: true }, (row) => numbers.push(row.number))
      expect(numbers).to.deep.equal([1, 2, 3, 4, 5, 6])
    })

    it('knows the last row after a gap', () => {
      ws.getCell('A9').value = 9
      ws.spliceRows(9, 1)

      expect(ws.lastRow.number).to.equal(6)
      expect(new ExcelJS.Workbook().addWorksheet('x').lastRow).to.be.undefined()
    })

    it('leaves no gap where the last row or cell was removed', () => {
      ws.getCell('A9').value = 9
      ws.spliceRows(9, 1)
      ws.eachRow({ includeEmpty: true }, () => {})
      expect(ws.addRow([7]).number).to.equal(7)

      const row = ws.addRow([1, undefined, undefined, 4])
      row.splice(4, 1)
      expect(row.cellCount).to.equal(1)
      row.splice(1, 1)
      expect(row.cellCount).to.equal(0)
    })

    // minifying gives the classes other names
    it('keeps cells merged whatever their class is called', () => {
      ws.mergeCells('A2:B2')
      const { constructor } = ws.getCell('B2')._value
      const name = Object.getOwnPropertyDescriptor(constructor, 'name')
      Object.defineProperty(constructor, 'name', { ...name, value: 'a' })
      try {
        ws.insertRow(1, ['new'])
      } finally {
        Object.defineProperty(constructor, 'name', name)
      }

      expect(ws.getCell('B3').master).to.equal(ws.getCell('A3'))
    })

    it('duplicates a row once by default', () => {
      ws.getCell('A1').font = { bold: true }
      ws.duplicateRow(1)

      expect(values()).to.deep.equal([1, 1, 3, 4, 5, 6])
      expect(ws.getCell('A2').font).to.deep.equal({ bold: true })
    })

    ;[
      ['inserted', [1, 0, ['new']], 4],
      ['removed', [1, 1], 2],
    ].forEach(([change, args, number]) => {
      it(`moves notes and settings when a row is ${change}`, () => {
        const row = ws.getRow(3)
        Object.assign(row, { height: 50, hidden: true, outlineLevel: 2 })
        row.getCell(1).note = 'a'
        row.getCell(2).note = 'b'
        ws.spliceRows(...args)

        ws.eachRow((r) => {
          const isRow = r.number === number
          expect(r.height).to.equal(isRow ? 50 : undefined)
          expect(r.hidden).to.equal(isRow)
          expect(r.outlineLevel).to.equal(isRow ? 2 : 0)
          expect(r.getCell(1).note).to.equal(isRow ? 'a' : undefined)
          expect(r.getCell(2).note).to.equal(isRow ? 'b' : undefined)
        })
      })
    })

    it('takes nothing over from a row to one in its place', () => {
      const row = ws.getRow(2)
      Object.assign(row, { height: 50, hidden: true, outlineLevel: 2 })
      ws.insertRow(2, ['new'])

      const { height, hidden, outlineLevel } = ws.getRow(2)
      expect([height, hidden, outlineLevel]).to.deep.equal([
        undefined,
        false,
        0,
      ])
    })

    it('moves merged cells with their row', () => {
      ws.mergeCells('A4:B4')
      ws.spliceRows(2, 1, ['a'], ['b'])

      expect(ws.getCell('A5').value).to.equal(4)
      expect(ws.getCell('B5').master).to.equal(ws.getCell('A5'))
      expect(ws.getCell('B6').isMerged).to.equal(false)
    })
  })

  describe('streaming writer', () => {
    const sheetOf = (buffer) => {
      const files = unzipSync(buffer)
      return strFromU8(files['xl/worksheets/sheet1.xml'])
    }

    it('writes the columns of a sheet without rows', async () => {
      const buffer = await stream((ws) => {
        ws.columns = [{ width: 30 }]
      })

      expect(sheetOf(buffer).match(/<cols>/g)).to.have.length(1)
      expect((await load(buffer)).worksheets[0].getColumn(1).width).to.equal(30)
    })

    it('writes the columns once', async () => {
      const buffer = await stream((ws) => {
        ws.columns = [{ width: 30 }]
        ws.addRow([1])
      })

      expect(sheetOf(buffer).match(/<cols>/g)).to.have.length(1)
    })

    it('writes a style as it is when its row is written', async () => {
      const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ useStyles: true })
      const ws = wb.addWorksheet('sheet')
      const style = { font: { bold: true }, numFmt: '0.0' }
      ;[1, 2, 3, 4].forEach((n) => {
        if (n === 3) style.font.bold = false
        const row = ws.addRow([n, n])
        row.getCell(1).style = style
        row.getCell(2).style = style
        row.commit()
      })
      ws.commit()
      await wb.commit()

      const sheet = (await load(wb.stream.read())).worksheets[0]
      const bold = (address) => !!sheet.getCell(address).font?.bold
      expect(['A1', 'B2', 'A3', 'B4'].map(bold)).to.deep.equal([
        true,
        true,
        false,
        false,
      ])
    })

    it('writes icons and data bars of newer versions', async () => {
      const cfvo = [0, 33, 67].map((value) => ({ type: 'percent', value }))
      const buffer = await stream((ws) => {
        ws.addConditionalFormatting({
          ref: 'A1:A3',
          rules: [
            { type: 'iconSet', iconSet: '3Triangles', cfvo },
            {
              type: 'dataBar',
              gradient: false,
              cfvo: [{ type: 'min' }, { type: 'max' }],
              color: { argb: 'FF00FF00' },
            },
          ],
        })
      })

      const [{ rules }] = (await load(buffer)).worksheets[0]
        .conditionalFormattings
      expect(rules).to.have.length(2)
      const find = (type) => rules.find((rule) => rule.type === type)
      expect(find('iconSet').iconSet).to.equal('3Triangles')
      expect(find('dataBar').gradient).to.equal(false)
      expect(find('dataBar').color).to.deep.equal({ argb: 'FF00FF00' })
    })

    it('writes only heights and widths that the format has', async () => {
      const fill = (ws) => {
        ws.columns = [{ width: 0 }, { width: -Infinity }, { width: 12 }]
        ;[0, Infinity, 20].forEach((height) => {
          const row = ws.addRow([1])
          row.height = height
          row.commit()
        })
      }
      const wb = new ExcelJS.Workbook()
      fill(wb.addWorksheet('sheet'))
      const buffers = [await stream(fill), await wb.xlsx.writeBuffer()]
      const books = await Promise.all(buffers.map(load))

      books.forEach(({ worksheets: [ws] }, i) => {
        expect(sheetOf(buffers[i])).to.not.contain('Infinity')
        const numbers = [1, 2, 3]
        expect(numbers.map((n) => ws.getColumn(n).width)).to.deep.equal([
          0, 9, 12,
        ])
        expect(numbers.map((n) => ws.getRow(n).height)).to.deep.equal([
          0,
          undefined,
          20,
        ])
      })
    })

    it('keeps an empty row with the height 0', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getRow(3).height = 0

      expect((await saveAndLoad(wb)).worksheets[0].getRow(3).height).to.equal(0)
    })

    it('writes the calculation properties', async () => {
      const buffer = await stream((ws, wb) => {
        wb.calcProperties.fullCalcOnLoad = true
      })

      expect(strFromU8(unzipSync(buffer)['xl/workbook.xml'])).to.contain(
        'fullCalcOnLoad="1"',
      )
    })

    it('removes the conditional formats that a function picks', () => {
      const wb = new ExcelJS.stream.xlsx.WorkbookWriter()
      const sheets = [
        wb.addWorksheet('sheet'),
        new ExcelJS.Workbook().addWorksheet('sheet'),
      ]
      const pick = vm.runInNewContext('(({ ref }) => ref === "A1")')
      sheets.forEach((ws) => {
        ;['A1', 'A2'].forEach((ref) =>
          ws.addConditionalFormatting({ ref, rules: [] }),
        )
        ws.removeConditionalFormatting(pick)
        const formats = ws.conditionalFormattings || ws.conditionalFormatting
        expect(formats.map(({ ref }) => ref)).to.deep.equal(['A1'])
      })
    })
  })

  describe('values', () => {
    it('does not save a data validation that was removed', async () => {
      const wb = new ExcelJS.Workbook()
      const { dataValidations } = wb.addWorksheet('sheet')
      dataValidations.add('A1', { type: 'list', formulae: ['"a,b"'] })
      dataValidations.remove('A1')

      const ws2 = (await saveAndLoad(wb)).getWorksheet('sheet')
      expect(ws2.dataValidations.model).to.deep.equal({})
    })

    it('inserts 0, false and empty text with a column', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRows([['a'], ['b'], ['c'], ['d']])
      ws.spliceColumns(1, 0, [0, false, ''])

      expect(ws.getColumn(1).values).to.deep.equal([, 0, false, ''])
      expect(ws.getColumn(2).values.slice(1)).to.deep.equal([
        'a',
        'b',
        'c',
        'd',
      ])
    })

    it('takes arrays from another context', () => {
      const array = (text) => vm.runInNewContext(text)
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.getColumn(1).header = array('["a", "b"]')
      ws.addRow(array('[1, 2]'))

      expect(ws.getColumn(1).values.slice(1)).to.deep.equal(['a', 'b', 1])
      expect(ws.getCell('B3').value).to.equal(2)
      expect(new Range(array('[1, 2, 3, 4]')).range).to.equal('B1:D3')
    })

    it('takes dates from another context', async () => {
      const date = vm.runInNewContext('new Date(Date.UTC(2026, 11, 22))')
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.addRow([
        date,
        { formula: 'A1', result: date },
        { text: date, hyperlink: 'http://a.com' },
      ])

      expect(ws.getCell('A1').type).to.equal(ExcelJS.ValueType.Date)
      expect(ws.getCell('B1').effectiveType).to.equal(ExcelJS.ValueType.Date)
      const csv = await wb.csv.writeBuffer({
        dateFormat: 'YYYY',
        dateUTC: true,
      })
      expect(csv.toString()).to.match(/^2026,/)
      const ws2 = (await saveAndLoad(wb)).getWorksheet('sheet')
      expect(ws2.getCell('A1').value).to.deep.equal(new Date(date.getTime()))
      expect(ws2.getCell('B1').result).to.deep.equal(new Date(date.getTime()))
      expect(ws2.getCell('C1').value.text).to.deep.equal(
        new Date(date.getTime()),
      )
    })

    ;[undefined, null].forEach((nothing) => {
      it(`removes a note with ${nothing}`, async () => {
        const wb = new ExcelJS.Workbook()
        const cell = wb.addWorksheet('sheet').getCell('A1')
        cell.note = 'x'
        cell.note = nothing

        expect(cell.note).to.be.undefined()
        expect((await partsOf(wb))('xl/comments1.xml')).to.be.undefined()
      })
    })

    it('takes the note away with a model that has none', () => {
      const cell = new ExcelJS.Workbook().addWorksheet('sheet').getCell('A1')
      const { model } = cell
      cell.note = 'x'
      cell.model = { address: 'A1', type: model.type }

      expect(cell.note).to.be.undefined()
    })

    it('keeps merged cells in a copy of the model', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.mergeCells('A1:B2')
      const wb2 = new ExcelJS.Workbook()
      wb2.model = wb.model

      const ws2 = wb2.getWorksheet('sheet')
      expect(ws2.getCell('B2').master).to.equal(ws2.getCell('A1'))
    })

    it('saves the active cell of a view without a state', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet', { views: [{ activeCell: 'C3' }] })

      const ws2 = (await saveAndLoad(wb)).getWorksheet('sheet')
      expect(ws2.views[0].activeCell).to.equal('C3')
    })

    it('leaves out characters that XML does not allow', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow(['a\uFFFEb\uFFFFc\uFFFD', '\uFFFF'])

      const { values } = (await saveAndLoad(wb)).worksheets[0].getRow(1)
      expect(values).to.deep.equal([, 'abc\uFFFD', ''])
    })

    const DATE = new Date(Date.UTC(2026, 11, 22))
    ;[
      ['whole', 5, 5],
      ['whole', NaN, '#NUM!'],
      ['decimal', -Infinity, '#NUM!'],
      ['date', new Date(NaN), '#NUM!'],
      ['whole', '$B$1', '$B$1'],
      ['textLength', '5*B1', '5*B1'],
      ['decimal', 1.5, 1.5],
      ['decimal', 'B1/2', 'B1/2'],
      ['date', DATE, DATE],
      ['date', '2026-12-22', DATE],
      ['date', '22 Dec 2026 00:00Z', DATE],
      ['date', 'Dec 22, 2026 00:00Z', DATE],
      ['date', '$B$1', '$B$1'],
      ['date', 'TODAY()-7', 'TODAY()-7'],
      ['date', '45000-7', '45000-7'],
      ['date', '7', new Date(Date.UTC(1900, 0, 6))],
      ['date', '5-B1', '5-B1'],
      ['date', '100-50', '100-50'],
      ['date', 'Start Finish', 'Start Finish'],
    ].forEach(([type, formula, expected]) => {
      it(`keeps the limit ${formula} of the type ${type}`, async () => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('sheet').getCell('A1').dataValidation = {
          type,
          operator: 'greaterThan',
          formulae: [formula],
        }
        const wb2 = await saveAndLoad(await saveAndLoad(wb))

        const { dataValidation } = wb2.getWorksheet('sheet').getCell('A1')
        expect(dataValidation.formulae).to.deep.equal([expected])
      })
    })

    it('knows the date and time format of Excel', () => {
      expect(NumFmtXform.getDefaultFmtCode(22)).to.equal('m/d/yy h:mm')
    })
  })

  describe('files of other programs', () => {
    const saveSheet = async (wb) =>
      strFromU8(
        unzipSync(await wb.xlsx.writeBuffer())['xl/worksheets/sheet1.xml'],
      )

    it('keeps the values of a what-if table', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.addRow([1, 5])
      ws.addRow([2, 6])
      const edit = (xml, path) =>
        path === 'xl/worksheets/sheet1.xml'
          ? xml.replace(
              '<v>5</v>',
              '<f t="dataTable" ref="B1:B2" dt2D="0" dtr="0" r1="D1"/><v>5</v>',
            )
          : xml
      const loaded = await loadEdited(wb, edit)
      expect(loaded.worksheets[0].getColumn(2).values).to.deep.equal([
        undefined,
        5,
        6,
      ])

      const files = unzipSync(await wb.xlsx.writeBuffer())
      const path = 'xl/worksheets/sheet1.xml'
      files[path] = strToU8(edit(strFromU8(files[path]), path))
      const values = []
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([Buffer.from(zipSync(files))]),
      )
      for await (const sheet of reader) {
        for await (const row of sheet) values.push(row.getCell(2).value)
      }
      expect(values).to.deep.equal([5, 6])
    })

    it('loads a sorted and filtered table', async () => {
      const wb = new ExcelJS.Workbook()
      const columns = [{ name: 'a', filterButton: true }, { name: 'b' }]
      const rows = [[1, 2]]
      wb.addWorksheet('sheet').addTable({ name: 't', ref: 'A1', columns, rows })
      const wb2 = await loadEdited(wb, (xml, path) =>
        path === 'xl/tables/table1.xml'
          ? xml.replace(
              '</autoFilter>',
              '<sortState ref="A2:B2"><sortCondition ref="A2:A2"/><extLst><ext uri="{1}"/></extLst></sortState><extLst><ext uri="{2}"/></extLst></autoFilter>',
            )
          : xml,
      )
      const { table } = wb2.worksheets[0].getTable('t')
      expect(table.columns.map(({ name }) => name)).to.deep.equal(['a', 'b'])
      expect(table.columns.map((c) => c.filterButton)).to.deep.equal([
        true,
        false,
      ])
      expect((await partsOf(wb2))('xl/tables/table1.xml')).to.not.contain(
        'sort',
      )
    })

    it('keeps the fills after one without a pattern', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const fill = {
        type: 'gradient',
        gradient: 'angle',
        degree: 22.5,
        stops: [
          { position: 0, color: { argb: 'FF000001' } },
          { position: 1, color: { argb: 'FF000002' } },
        ],
      }
      ws.getCell('A1').fill = {}
      ws.getCell('A2').fill = fill
      const sheet = (await saveAndLoad(wb)).worksheets[0]
      expect(sheet.getCell('A1').fill).to.be.undefined()
      expect(sheet.getCell('A2').fill).to.deep.equal(fill)
    })

    it('keeps the settings of a printer', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').pageSetup.usePrinterDefaults = false
      const { pageSetup } = (await saveAndLoad(wb)).worksheets[0]
      expect(pageSetup.usePrinterDefaults).to.be.false()
    })

    it('leaves the reading order to the text', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ;['rtl', 'ltr', 'ltr'].forEach((readingOrder, i) => {
        ws.getCell(1, i + 1).alignment = { readingOrder, indent: i + 1 }
      })
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(/(indent="3" readingOrder=")1/, '$10'),
      )

      const { _cells: cells } = wb2.getWorksheet('sheet').getRow(1)
      expect(cells.map(({ alignment }) => alignment)).to.deep.equal([
        { indent: 1, readingOrder: 'rtl' },
        { indent: 2, readingOrder: 'ltr' },
        { indent: 3 },
      ])
    })

    it('makes no cells of the empty ones in a file', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow([1])
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace('</row>', '<c r="C1"/><c r="AMJ1" s="0"/></row>'),
      )

      const [ws] = wb2.worksheets
      expect(ws.columnCount).to.equal(1)
      expect(ws.getRow(1).cellCount).to.equal(1)
    })

    it('saves a valid sheetFormatPr if the file has none', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet')
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(/<sheetFormatPr [^>]*>/, ''),
      )

      expect(await saveSheet(wb2)).to.contain(
        '<sheetFormatPr defaultRowHeight="15"/>',
      )
    })

    it('reads a missing default row height as the default', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet')
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(/<sheetFormatPr [^>]*>/, '<sheetFormatPr/>'),
      )

      expect(wb2.worksheets[0].properties.defaultRowHeight).to.equal(15)
      expect(await saveSheet(wb2)).to.not.contain('customHeight')
    })

    // change(files) edits the parts of a workbook with all kinds of links
    const loadLinked = async (change) => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const style = { font: { bold: true } }
      ws.getColumn(1).style = style
      ws.getRow(9).style = style
      ws.addTable({
        name: 'table',
        ref: 'D1',
        columns: [{ name: 'a', style }],
        rows: [[1]],
      })
      const rules = [{ type: 'expression', formulae: ['TRUE'], style }]
      ws.addConditionalFormatting({ ref: 'A1', rules })
      ws.getCell('A1').value = { text: 'x', hyperlink: 'http://a.com' }
      ws.getCell('B1').note = 'note'
      const files = unzipSync(await wb.xlsx.writeBuffer())
      change(files)
      const wb2 = await load(Buffer.from(zipSync(files)))
      // (and what is left can be saved)
      await saveAndLoad(wb2)
      return wb2.worksheets[0]
    }

    ;[
      'xl/worksheets/_rels/sheet1.xml.rels',
      'xl/comments1.xml',
      'xl/drawings/vmlDrawing1.vml',
      'xl/tables/table1.xml',
      'xl/sharedStrings.xml',
      'xl/styles.xml',
      'docProps/app.xml',
    ].forEach((path) => {
      const checkRest = async (change) => {
        const ws = await loadLinked((files) => {
          expect(files).to.have.property(path)
          change(files)
        })

        const hasRels = !path.endsWith('.rels')
        const { hyperlink, type } = ws.getCell('A1')
        expect(hyperlink).to.equal(hasRels ? 'http://a.com' : undefined)
        const text = path !== 'xl/sharedStrings.xml' ? 'x' : undefined
        if (hasRels) expect(ws.getCell('A1').value.text).to.equal(text)
        else expect(type).to.equal(ExcelJS.ValueType.String)
        const hasNote = hasRels && !path.includes('comments')
        expect(ws.getCell('B1').note).to.equal(hasNote ? 'note' : undefined)
        const hasTable = hasRels && !path.includes('tables')
        expect(ws.getTables()).to.have.length(hasTable ? 1 : 0)
        const isBold = path !== 'xl/styles.xml' || undefined
        expect(ws.getColumn(1).font?.bold).to.equal(isBold)
        expect(ws.getRow(9).font?.bold).to.equal(isBold)
      }

      it(`loads the rest of a file without ${path}`, () =>
        checkRest((files) => delete files[path]))

      it(`loads the rest of a file with an empty ${path}`, () =>
        checkRest((files) => {
          files[path] = new Uint8Array()
        }))
    })

    it('loads a sheet with relationships without a target', async () => {
      const ws = await loadLinked((files) => {
        const path = 'xl/worksheets/_rels/sheet1.xml.rels'
        const xml = strFromU8(files[path])
        files[path] = strToU8(xml.replace(/ Target="[^"]*"/g, ''))
      })

      expect(ws.getCell('A1').value).to.equal('x')
      expect(ws.getCell('B1').note).to.be.undefined()
      expect(ws.getTables()).to.deep.equal([])
    })

    it('takes a shared string that is missing for an empty cell', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow(['a', 'b'])
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace('<v>0</v>', '<v>99</v>'),
      )

      const { values } = wb2.worksheets[0].getRow(1)
      expect(values).to.deep.equal([, , 'b'])
    })

    ;['', '<c r="B2"/>'].forEach((cell) => {
      it(`keeps the link of an empty cell, in the file as "${cell}"`, async () => {
        const hyperlink = 'http://a.com'
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        ws.getCell('B2').value = { text: 'x', hyperlink }
        const wb2 = await loadEdited(wb, (xml) =>
          xml.replace(/<c r="B2".*?<\/c>/, cell),
        )
        const wb3 = await saveAndLoad(wb2)

        ;[wb2, wb3].forEach(({ worksheets }) => {
          expect(worksheets[0].getCell('B2').hyperlink).to.equal(hyperlink)
        })
      })
    })

    it('streams a sheet that has its links first', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').value = {
        text: 'x',
        hyperlink: 'http://a.com',
      }
      const files = unzipSync(await wb.xlsx.writeBuffer())
      const path = 'xl/worksheets/sheet1.xml'
      files[path] = strToU8(
        strFromU8(files[path]).replace(
          /(<sheetData>.*)(<hyperlinks>.*<\/hyperlinks>)/,
          '$2$1',
        ),
      )
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([Buffer.from(zipSync(files))]),
        { hyperlinks: 'cache' },
      )
      const texts = []
      for await (const ws of reader) {
        for await (const row of ws) texts.push(row.getCell(1).value)
        expect(Object.keys(ws.hyperlinks)).to.deep.equal(['A1'])
      }

      expect(texts).to.deep.equal(['x'])
    })

    // edit(xml) returns the new text of the sheet
    const read = async (wb, edit) => {
      const files = unzipSync(await wb.xlsx.writeBuffer())
      const path = 'xl/worksheets/sheet1.xml'
      files[path] = strToU8(edit(strFromU8(files[path])))
      const buffer = Buffer.from(zipSync(files))

      const loaded = []
      ;(await load(buffer)).worksheets[0].eachRow((row) => loaded.push(row))
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { sharedStrings: 'cache' },
      )
      const streamed = []
      for await (const ws of reader) {
        for await (const row of ws) streamed.push(row)
      }
      return [loaded, streamed]
    }

    it('counts rows and cells without a reference', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet')
      const results = await read(wb, (xml) =>
        xml.replace(
          '<sheetData/>',
          `<sheetData>
            <row><c><v>1</v></c><c><v>2</v></c><c r="D1"><v>4</v></c><c><v>5</v></c></row>
            <row r="3"><c r="B3"><v>6</v></c></row>
            <row><c><v>7</v></c></row>
          </sheetData>`,
        ),
      )

      results.forEach((rows) => {
        expect(
          rows.map(({ number, values }) => [number, values]),
        ).to.deep.equal([
          [1, [, 1, 2, , 4, 5]],
          [3, [, , 6]],
          [4, [, 7]],
        ])
      })
    })

    it('reads hidden and grouped rows', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet', {
        properties: { outlineLevelRow: 2 },
      })
      ws.addRows([[1], [2], [3]])
      ws.getRow(1).outlineLevel = 1
      Object.assign(ws.getRow(2), { hidden: true, outlineLevel: 2 })
      const results = await read(wb, (xml) => xml)

      results.forEach((rows) => {
        expect(
          rows.map((row) => [row.hidden, row.outlineLevel, row.collapsed]),
        ).to.deep.equal([
          [false, 1, false],
          [true, 2, true],
          [false, 0, false],
        ])
        expect(rows[1].model.collapsed).to.equal(true)
      })

      // a file can leave out how many levels it has
      const others = await read(wb, (xml) =>
        xml.replace(/<sheetFormatPr[^>]*>/, ''),
      )
      others.forEach((rows) => {
        expect(rows[1].model.outlineLevel).to.equal(2)
      })
    })

    ;['fonts', 'fills', 'borders', 'cellXfs', 'dxfs'].forEach((list) => {
      it(`loads a file without ${list}`, async () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        ws.getCell('A1').value = 1
        ws.getCell('A1').numFmt = '0.000'
        ws.addConditionalFormatting({
          ref: 'A1',
          rules: [
            {
              type: 'expression',
              formulae: ['TRUE'],
              style: { font: { bold: true } },
            },
          ],
        })
        const wb2 = await loadEdited(wb, (xml, path) => {
          if (path !== 'xl/styles.xml') return xml
          const text = xml.replace(new RegExp(`<${list} .*</${list}>`), '')
          expect(text).not.to.equal(xml)
          return text
        })

        const cell = wb2.getWorksheet('sheet').getCell('A1')
        expect(cell.value).to.equal(1)
        expect(cell.numFmt).to.equal(list === 'cellXfs' ? undefined : '0.000')
      })
    })
  })

  describe('changes after a load or a save', () => {
    it('removes a note', async () => {
      const wb = new ExcelJS.Workbook()
      const a1 = wb.addWorksheet('sheet').getCell('A1')
      Object.assign(a1, { value: 1, note: 'old' })
      const wb2 = await saveAndLoad(wb)

      await Promise.all(
        [wb, wb2].map(async (book) => {
          const cell = book.getWorksheet('sheet').getCell('A1')
          cell.note = undefined
          const { worksheets } = await saveAndLoad(book)
          expect(worksheets[0].getCell('A1').note).to.be.undefined()
        }),
      )
    })

    it('has the objects of a new sheet', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet')
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(
          /<(pageMargins|sheetViews|bookViews|calcPr).*?(\/>|<\/\1>)/g,
          '',
        ),
      )
      const [ws] = wb2.worksheets
      expect(wb2.views).to.deep.equal([])
      expect(wb2.calcProperties).to.deep.equal({})
      expect(ws.views).to.deep.equal([])
      expect(ws.pageSetup.margins).to.deep.equal(
        wb.getWorksheet('sheet').pageSetup.margins,
      )

      ws.headerFooter.oddFooter = 'Page &P'
      ws.pageSetup.margins.left = 2
      ws.views.push({ showGridLines: false })
      const [ws2] = (await saveAndLoad(wb2)).worksheets
      expect(ws2.headerFooter.oddFooter).to.equal('Page &P')
      expect(ws2.pageSetup.margins.left).to.equal(2)
      expect(ws2.views[0].showGridLines).to.be.false()
    })
  })

  describe('the model of a sheet', () => {
    it('can go back to the sheet', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.columns = [{ key: 'k', width: 20 }]
      ws.mergeCells('A1:B2')
      const { model } = ws
      ws.model = model
      ws.getColumn('k').width = 33

      expect(ws.getColumn(1).width).to.equal(33)
      expect(ws.model.merges).to.deep.equal(['A1:B2'])
    })

    it('makes a copy that leaves the sheet alone', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').value = 1
      ws.views = [{ state: 'frozen', ySplit: 1 }]
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })

      const cell = copy.getCell('A1')
      cell.style = { font: { bold: true } }
      cell.note = 'note'
      cell.dataValidation = { type: 'list', formulae: ['"a"'] }
      copy.pageSetup.orientation = 'landscape'
      copy.pageSetup.margins.left = 2
      copy.properties.defaultRowHeight = 30
      copy.headerFooter.oddFooter = 'footer'
      copy.views[0].ySplit = 5
      copy.getRow(1).addPageBreak()
      copy.colBreaks.push({ id: 1 })
      copy.pivotTables.push({})
      copy.addConditionalFormatting({ ref: 'A1', rules: [] })

      expect(ws.autoFilter).to.be.null()
      expect(ws.dataValidations.model).to.deep.equal({})
      expect(ws.pageSetup.orientation).to.equal('portrait')
      expect(ws.pageSetup.margins.left).to.equal(0.7)
      expect(ws.properties.defaultRowHeight).to.equal(15)
      expect(ws.headerFooter.oddFooter).to.not.equal('footer')
      expect(ws.views[0].ySplit).to.equal(1)
      ;['rowBreaks', 'colBreaks', 'pivotTables'].forEach((list) => {
        expect(ws[list], list).to.deep.equal([])
      })
      expect(ws.conditionalFormattings).to.deep.equal([])

      copy.pivotTables.pop()
      copy.conditionalFormattings.pop()
      const a1 = (await saveAndLoad(wb)).getWorksheet('sheet').getCell('A1')
      expect(a1.font?.bold).to.be.undefined()
      expect(a1.note).to.be.undefined()
    })

    it('makes a copy with settings of its own', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet', {
        properties: { tabColor: { argb: 'FF112233' } },
      })
      ws.getRow(1).addPageBreak()
      ws.autoFilter = { from: { row: 1, column: 1 }, to: 'C1' }
      await ws.protect('secret', { sort: true })
      const date = new Date(0)
      const rule = { type: 'expression', formulae: ['TRUE'], date }
      ws.addConditionalFormatting({ ref: 'A1', rules: [rule] })
      const columns = [{ name: 'a' }]
      ws.addTable({ name: 'table', ref: 'E1', columns, rows: [[1]] })
      // what the tests below can change
      const settings = (sheet) =>
        JSON.stringify([
          sheet.properties,
          sheet.rowBreaks,
          sheet.autoFilter,
          sheet.sheetProtection,
          sheet.conditionalFormattings,
          sheet.getTable('table').table,
        ])
      const before = settings(ws)
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })
      expect(settings(copy)).to.equal(before)

      copy.properties.tabColor.argb = 'FF000000'
      copy.rowBreaks[0].max = 5
      copy.autoFilter.from.row = 2
      copy.sheetProtection.sort = false
      const [format] = copy.conditionalFormattings
      expect(format.rules[0].date).to.equal(date)
      format.ref = 'B9'
      format.rules[0].formulae[0] = 'FALSE'
      const { table } = copy.getTable('table')
      table.name = 'other'
      table.style.theme = 'TableStyleDark1'
      table.columns[0].name = 'b'
      table.rows[0][0] = 2
      table.rows.push([3])

      expect(settings(ws)).to.equal(before)
      // and it takes nothing over from the sheet that it was
      const { model } = wb.addWorksheet('empty')
      ws.model = Object.assign(model, { name: 'sheet' })
      expect(ws.autoFilter).to.be.null()
      expect(ws.sheetProtection).to.be.null()
    })

    it('gives a copy the style of merged cells and the text of rich text', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.mergeCells('A1:B2')
      ws.getCell('B2').border = { right: { style: 'thick' } }
      ws.getCell('C1').value = { richText: [{ text: 'a' }, { text: 'b' }] }

      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })

      expect(copy.getCell('B2').border).to.deep.equal({
        right: { style: 'thick' },
      })
      expect(copy.getCell('B2').master.address).to.equal('A1')
      expect(copy.getCell('C1').text).to.equal('ab')
      expect(copy.getCell('C1').type).to.equal(ExcelJS.ValueType.RichText)
    })

    it('makes a copy with validations and image sizes of its own', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.dataValidations.add('A1:A2', { type: 'list', formulae: ['"a"'] })
      ws.dataValidations.add('B1:B200000', { type: 'whole', formulae: [1, 2] })
      const imageId = wb.addImage({ base64: 'AAAA', extension: 'png' })
      ws.addImage(imageId, {
        tl: { col: 0, row: 0 },
        ext: { width: 10, height: 10 },
        hyperlinks: { hyperlink: 'http://a.example' },
      })
      const settings = (sheet) =>
        JSON.stringify([
          sheet.dataValidations.model,
          sheet.getImages().map(({ range }) => [range.ext, range.hyperlinks]),
        ])
      const before = settings(ws)
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })
      expect(settings(copy)).to.equal(before)

      copy.getCell('A1').dataValidation.formulae[0] = '"b"'
      copy.getCell('B9').dataValidation.type = 'decimal'
      const [{ range }] = copy.getImages()
      range.ext.width = 99
      range.hyperlinks.hyperlink = 'http://b.example'
      expect(settings(ws)).to.equal(before)
      // the cells of a range still have the same one
      expect(copy.getCell('A2').dataValidation.formulae).to.deep.equal(['"b"'])
    })

    it('makes a copy of a table with columns of another one', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const columns = [{ name: 'a', totalsRowFunction: 'sum' }]
      const table = ws.addTable({ name: 't', ref: 'A1', columns, rows: [[1]] })
      ws.addTable({
        name: 'u',
        ref: 'C1',
        columns: [table.getColumn(0)],
        rows: [[2]],
      })
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })
      const [column] = copy.getTable('u').table.columns
      expect(column).to.deep.equal(columns[0])
      expect(column).to.not.equal(columns[0])

      const partOf = await partsOf(wb)
      ;[1, 2, 3, 4].forEach((n) => {
        expect(partOf(`xl/tables/table${n}.xml`)).to.contain(
          'name="a" totalsRowFunction="sum"',
        )
      })
    })

    it('makes a copy with a validation called __proto__', () => {
      const wb = new ExcelJS.Workbook()
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(wb.addWorksheet('sheet').model, {
        name: 'copy',
        dataValidations: JSON.parse('{"__proto__":{"type":"any"}}'),
      })
      const { model } = copy.dataValidations
      expect(Object.keys(model)).to.deep.equal(['__proto__'])
      expect(model.type).to.be.undefined()
    })

    it('gives the table of a copy a name that is free', async () => {
      const wb = new ExcelJS.Workbook()
      const add = (name, table) =>
        wb.addWorksheet(name).addTable({
          name: table,
          ref: 'A1',
          columns: [{ name: 'a' }],
          rows: [[1]],
        })
      add('sheet', 't')
      const { model } = wb.worksheets[0]
      wb.addWorksheet('copy').model = Object.assign(model, { name: 'copy' })
      add('last', 'T_2')
      wb.definedNames.add('last!$C$1', 't_3')

      const partOf = await partsOf(wb)
      const names = [1, 2, 3].map(
        (n) =>
          / displayName="([^"]*)"/.exec(partOf(`xl/tables/table${n}.xml`))[1],
      )
      expect(names).to.deep.equal(['t', 't_4', 'T_2'])
    })

    it('keeps the pivot table of a sheet when its copy is gone', async () => {
      const wb = new ExcelJS.Workbook()
      const source = wb.addWorksheet('source')
      source.addRows([
        ['a', 'b', 'c'],
        ['x', 'y', 1],
      ])
      const ws = wb.addWorksheet('sheet')
      ws.addPivotTable({
        sourceSheet: source,
        rows: ['a'],
        columns: ['b'],
        values: ['c'],
        metric: 'sum',
      })
      wb.addWorksheet('copy').model = Object.assign(ws.model, { name: 'copy' })
      wb.removeWorksheet('copy')
      const other = new ExcelJS.Workbook()
      other.addWorksheet('copy').model = Object.assign(ws.model, {
        name: 'copy',
      })

      const PIVOT = 'xl/pivotTables/pivotTable1.xml'
      const linksOf = (files, n) =>
        files[`xl/worksheets/_rels/sheet${n}.xml.rels`]
          ? strFromU8(files[`xl/worksheets/_rels/sheet${n}.xml.rels`])
          : ''
      const files = unzipSync(await wb.xlsx.writeBuffer())
      expect(files).to.have.property(PIVOT)
      expect(linksOf(files, 2)).to.contain('pivotTable1.xml')
      // another workbook doesn't have it
      const otherFiles = unzipSync(await other.xlsx.writeBuffer())
      expect(otherFiles).to.not.have.property(PIVOT)
      expect(linksOf(otherFiles, 1)).to.not.contain('pivotTable')

      wb.removeWorksheet('sheet')
      expect(wb.pivotTables).to.deep.equal([])
    })

    it('saves the tables of a copy with names of their own', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const columns = [
        { name: "a'[b" },
        { name: 'c', totalsRowFunction: 'sum' },
        {
          name: 'd',
          totalsRowFunction: 'custom',
          totalsRowFormula: 'SUM(Sales[d])',
        },
      ]
      const rows = [[1, 2, 3]]
      ws.addTable({ name: 'Sales', ref: 'A1', totalsRow: true, columns, rows })
      ws.addTable({
        name: 'Sales_2',
        ref: 'E1',
        columns: [{ name: 'e' }],
        rows: [[5]],
      })
      const formula = (name) =>
        `SUM(${name}[[#Data],[a''[b]])&"Sales[c]"&'Sales[1]'!A1&ROWS(${name})&Sales!A1&copy!Sales&Sales(1)&MySales[c]&${name}[a''[b]+${name}[c]`
      ws.getCell('A9').value = { formula: formula('SALES') }
      ;['copy', 'copy 2'].forEach((name) => {
        wb.addWorksheet(name).model = Object.assign(ws.model, { name })
      })
      // (a save must not change the workbook)
      const formulas = () =>
        JSON.stringify(
          wb.worksheets.map((sheet) => [
            sheet.model.tables,
            ['A9', 'B3', 'C3'].map((address) => sheet.getCell(address).formula),
          ]),
        )
      const before = formulas()

      const partOf = await partsOf(wb)
      expect(formulas()).to.equal(before)
      const names = [1, 2, 3, 4, 5, 6].map((n) =>
        partOf(`xl/tables/table${n}.xml`)
          .match(/ (?:name|displayName)="[^"]*"(?= )/g)
          .slice(0, 2)
          .map((text) => text.split('"')[1]),
      )
      expect(names).to.deep.equal(
        [
          'Sales',
          'Sales_2',
          'Sales_3',
          'Sales_2_2',
          'Sales_4',
          'Sales_2_3',
        ].map((name) => [name, name]),
      )

      const wb2 = await saveAndLoad(wb)
      ;['SALES', 'Sales_3', 'Sales_4'].forEach((name, i) => {
        const sheet = wb2.worksheets[i]
        expect(sheet.getCell('A9').formula).to.equal(formula(name))
        const table = i ? name : 'Sales'
        expect(sheet.getCell('B3').formula).to.equal(
          `SUBTOTAL(109,${table}[c])`,
        )
        expect(sheet.getCell('C3').formula).to.equal(`SUM(${table}[d])`)
        expect(partOf(`xl/tables/table${i * 2 + 1}.xml`)).to.contain(
          `<totalsRowFormula>SUM(${table}[d])</totalsRowFormula>`,
        )
      })
    })

    it('makes a copy that saves the same merges and validations', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.mergeCells('B2:C5')
      ws.spliceRows(4, 0, ['A4', 'B4'], ['A5'])
      ws.dataValidations.add('F1:F200000', {
        type: 'custom',
        formulae: ['A1>0'],
      })
      ws.dataValidations.add('F9:G150000', { type: 'whole', formulae: [1, 2] })
      ws.dataValidations.remove('F5')
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })
      const wb2 = new ExcelJS.Workbook()
      wb2.model = wb.model

      const part = await partsOf(wb)
      const part2 = await partsOf(wb2)
      const pick = (xml) =>
        xml.match(/<mergeCells.*<\/mergeCells>|<dataVal.*<\/dataValidations>/g)
      const saved = pick(part('xl/worksheets/sheet1.xml'))
      expect(saved).to.have.lengthOf(2)
      expect(saved[0]).to.contain('ref="B2:C3"')
      expect(saved[1]).to.contain('<formula1>A6&gt;0</formula1>')
      ;[part, part2].forEach((get) => {
        expect(pick(get('xl/worksheets/sheet2.xml'))).to.deep.equal(saved)
      })
      expect(copy.getCell('B4').value).to.equal('B4')

      // the later one wins in both
      ;[ws, copy].forEach(({ dataValidations }) => {
        expect(dataValidations.find('F9').type).to.equal('whole')
      })
      copy.dataValidations.remove('F20')
      expect(ws.dataValidations.find('F20').type).to.equal('whole')
    })

    it('makes a copy with a value that a row has inside a merge', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.mergeCellsWithoutStyle('A1:A200000')
      ws.spliceRows(4, 0, ['A4'])
      const copy = wb.addWorksheet('copy')
      copy.model = Object.assign(ws.model, { name: 'copy' })

      expect(copy.getCell('A4').value).to.equal('A4')
      expect(copy.model.merges).to.deep.equal(['A1:A200001'])
    })

    it('replaces the merges of a sheet', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.mergeCellsWithoutStyle('A1:A200000')
      ws.mergeCells('C1:D2')
      const { model } = ws
      ws.unMergeCells('A1:D2')
      ws.mergeCells('A2:D3')
      ws.model = model

      expect(ws.model.merges).to.have.members(['A1:A200000', 'C1:D2'])
      expect(ws.getCell('A2').master.address).to.equal('A1')
      expect(ws.getCell('B3').isMerged).to.be.false()
    })

    it('makes a copy of a workbook that leaves the workbook alone', () => {
      const wb = new ExcelJS.Workbook()
      wb.views = [{ activeTab: 0 }]
      const copy = new ExcelJS.Workbook()
      copy.model = wb.model

      copy.addImage({ buffer: Buffer.from('a'), extension: 'png' })
      copy.pivotTables.push({})
      copy.properties.date1904 = true
      copy.calcProperties.fullCalcOnLoad = true
      copy.views[0].activeTab = 1
      copy.views.push({})

      expect(wb.media).to.deep.equal([])
      expect(wb.pivotTables).to.deep.equal([])
      expect(wb.properties).to.deep.equal({})
      expect(wb.calcProperties).to.deep.equal({})
      expect(wb.views).to.deep.equal([{ activeTab: 0 }])
    })

    it('has notes, hidden rows and groups in duplicated rows', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.getCell('A1').note = 'note'
      Object.assign(ws.getRow(1), { hidden: true, outlineLevel: 1 })
      ws.duplicateRow(1, 1, true)

      expect(ws.getCell('A2').note).to.equal('note')
      expect(ws.getRow(2).hidden).to.be.true()
      expect(ws.getRow(2).outlineLevel).to.equal(1)
    })
  })

  describe('themes', () => {
    const THEME = 'xl/theme/theme1.xml'
    const RELS = 'xl/theme/_rels/theme1.xml.rels'

    // change(files) edits the parts of a workbook with an image
    async function reload(change) {
      const wb = new ExcelJS.Workbook()
      const buffer = Buffer.from('second')
      wb.addImage({ buffer: Buffer.from('first'), extension: 'png' })
      wb.addWorksheet('sheet').addImage(
        wb.addImage({ buffer, extension: 'png' }),
        'A1:B2',
      )
      const files = unzipSync(await wb.xlsx.writeBuffer())
      change(files)
      const wb2 = await load(Buffer.from(zipSync(files)))
      const saved = unzipSync(await wb2.xlsx.writeBuffer())
      return (path) => saved[path] && strFromU8(saved[path])
    }

    it('writes one if the file has none', async () => {
      const part = await reload((files) => {
        delete files[THEME]
      })

      expect(part(THEME)).to.contain('<a:theme')
      expect(part(RELS)).to.be.undefined()
    })

    it('writes one with another name as theme1.xml', async () => {
      const part = await reload((files) => {
        files['xl/theme/theme2.xml'] = strToU8('<a:theme name="second"/>')
        delete files[THEME]
      })

      expect(part(THEME)).to.equal('<a:theme name="second"/>')
      expect(part('xl/theme/theme2.xml')).to.be.undefined()
    })

    it('prefers theme1.xml', async () => {
      const part = await reload((files) => {
        const theme = files[THEME]
        delete files[THEME]
        files['xl/theme/theme2.xml'] = strToU8('<a:theme name="second"/>')
        files[THEME] = theme
      })

      expect(part(THEME)).to.not.contain('second')
    })

    it('keeps the links to pictures and web pages', async () => {
      const link = (id, type, target, mode = '') =>
        `<Relationship Id="${id}" Type="${type}" Target="${target}"${mode}/>`
      const external = ' TargetMode="External"'
      const url = 'http://a.com/media/image1.png'
      const part = await reload((files) => {
        files['xl/media/background.png'] = strToU8('background')
        files[RELS] = strToU8(
          `<Relationships>${link('rId1', 'image', '../media/background.png')}${link('rId2', 'image', url, external)}${link('rId3', 'other', '../other.xml')}${link('rId4', 'image', '../media/none.png')}</Relationships>`,
        )
      })
      const [, id, picture, other] = part(RELS).match(
        /Id="(\w+)" Type="image" Target="..\/(.*?)".*Target="(.*?)"/,
      )

      expect(id).to.equal('rId1')
      expect(part(`xl/${picture}`)).to.equal('background')
      expect(other).to.equal(url)
      expect(part(RELS)).to.contain(external)
      expect(part(RELS)).to.not.contain('imageId')
      // the other parts are not in the file
      expect(part(RELS)).to.not.match(/other.xml|none.png/)
    })

    it('takes no theme of a chart for its own', async () => {
      const theme = '<a:theme name="mine"/>'
      const part = await reload((files) => {
        delete files[THEME]
        delete files[RELS]
        files['xl/theme/themeOverride1.xml'] = strToU8('<a:themeOverride/>')
        files['xl/theme/theme2.xml'] = strToU8(theme)
      })
      expect(part(THEME)).to.equal(theme)
    })

    ;['my-theme', 'my_theme', '__proto__'].forEach((name) => {
      const theme = `<a:theme name="mine">${' '.repeat(40000)}</a:theme>`
      it(`keeps the theme ${name}`, async () => {
        const part = await reload((files) => {
          delete files[THEME]
          files[RELS.replace('theme1', name)] = strToU8(
            '<Relationships><Relationship Id="rId7" Type="image" Target="../media/image1.png"/></Relationships>',
          )
          files[`xl/theme/${name}.xml`] = strToU8(theme)
        })

        expect(part(THEME)).to.equal(theme)
        expect(part(RELS)).to.contain('Id="rId7"')
      })
    })
  })

  const ENDS = [{ type: 'min' }, { type: 'max' }]

  describe('data bars', () => {
    const settingsOf = async (rule) => {
      const wb = new ExcelJS.Workbook()
      const color = { argb: 'FF00FF00' }
      wb.addWorksheet('sheet').addConditionalFormatting({
        ref: 'A1:A3',
        rules: [{ type: 'dataBar', cfvo: ENDS, color, ...rule }],
      })
      const wb2 = await saveAndLoad(wb)
      const [{ rules }] = wb2.worksheets[0].conditionalFormattings
      // (the second one has what a file from Excel has)
      const xml = (await partsOf(wb2))('xl/worksheets/sheet1.xml')
      return { rule: rules[0], xml }
    }

    ;[
      { minLength: 10 },
      { maxLength: 90 },
      { border: true, borderColor: { argb: 'FF112233' } },
      { negativeBarColorSameAsPositive: false },
      { negativeBarBorderColorSameAsPositive: false },
      { axisPosition: 'middle' },
      { direction: 'rightToLeft' },
      { negativeFillColor: { argb: 'FF112233' } },
      { negativeBorderColor: { argb: 'FF112233' } },
      { axisColor: { argb: 'FF112233' } },
      { showValue: false },
      { cfvo: [{ type: 'autoMin' }, { type: 'autoMax' }] },
    ].forEach((settings) => {
      it(`have ${JSON.stringify(settings)} with a gradient too`, async () => {
        const { rule, xml } = await settingsOf({ gradient: true, ...settings })

        Object.keys(settings).forEach((key) => {
          expect(rule[key], key).to.deep.equal(settings[key])
        })
        // autoMin is only for the second part
        expect(xml).to.contain('<cfvo type="min"/><cfvo type="max"/>')
      })
    })

    it('are blue without a color', async () => {
      const { rule } = await settingsOf({ color: undefined })
      expect(rule.color).to.deep.equal({ argb: 'FF638EC6' })
    })

    it('have showValue in both parts', async () => {
      const { xml } = await settingsOf({ gradient: false, showValue: false })
      expect(xml).to.contain('<dataBar showValue="0">')
      expect(xml).to.match(/<x14:dataBar [^>]*showValue="0"/)
    })

    it('have no showValue unless it is false', async () => {
      const { rule, xml } = await settingsOf({ gradient: true })
      expect(rule).to.not.have.property('showValue')
      expect(xml).to.not.contain('showValue')
    })

    it('have the settings of the format where a file has none', async () => {
      const { rule } = await settingsOf({ gradient: false })
      expect(rule).to.include({ minLength: 0, maxLength: 100, border: false })
      expect(rule.negativeBarColorSameAsPositive).to.be.false()
      expect(rule.direction).to.equal('context')
    })

    ;[
      { negativeBarColorSameAsPositive: true },
      { direction: 'leftToRight' },
    ].forEach((settings) => {
      it(`write ${JSON.stringify(settings)}`, async () => {
        const [[key, value]] = Object.entries(settings)
        const { rule, xml } = await settingsOf({ gradient: false, ...settings })
        expect(rule[key]).to.equal(value)
        expect(xml).to.contain(` ${key}="${value === true ? 1 : value}"`)
      })
    })

    it('have their colors in the order of the format', async () => {
      const color = { argb: 'FF112233' }
      const colors = [
        'borderColor',
        'negativeFillColor',
        'negativeBorderColor',
        'axisColor',
      ]
      const { xml } = await settingsOf(
        Object.fromEntries(colors.map((name) => [name, color]).reverse()),
      )
      expect(xml.match(/(?<=<x14:)\w+Color/g)).to.deep.equal(colors)
    })

    // [attributes of the first part, those of the second one, lengths]
    ;[
      ['', undefined, undefined, undefined],
      [' minLength="20" maxLength="80"', undefined, 20, 80],
      [' minLength="20"', undefined, 20, 90],
      [' maxLength="0"', undefined, 10, 0],
      ['', '', 10, 90],
      ['', ' maxLength="50"', 10, 50],
      ['', ' minLength="0" maxLength="100"', 0, 100],
      [
        ' minLength="10" maxLength="90"',
        ' minLength="0" maxLength="100"',
        0,
        100,
      ],
    ].forEach(([first, second, minLength, maxLength]) => {
      it(`keep the lengths of${first}, with${second} in a second part`, async () => {
        const wb = new ExcelJS.Workbook()
        const isAlone = second === undefined
        wb.addWorksheet('sheet').addConditionalFormatting({
          ref: 'A1:A3',
          rules: [{ type: 'dataBar', cfvo: ENDS, gradient: isAlone }],
        })
        const wb2 = await loadEdited(wb, (xml) =>
          xml
            .replace(/<dataBar[^>]*>/, `<dataBar${first}>`)
            .replace(/<x14:dataBar[^>]*>/, `<x14:dataBar${second}>`),
        )

        const [{ rules }] = wb2.worksheets[0].conditionalFormattings
        expect(rules[0].minLength).to.equal(minLength)
        expect(rules[0].maxLength).to.equal(maxLength)
        const xml = (await partsOf(wb2))('xl/worksheets/sheet1.xml')
        const lengths = `minLength="${minLength}" maxLength="${maxLength}"`
        expect(xml.includes('<x14:dataBar')).to.equal(!isAlone)
        if (!isAlone) expect(xml).to.contain(`<x14:dataBar ${lengths}`)
        // the format wants none if the second part has 0 and 100
        const hasLengths = minLength !== undefined && maxLength !== 100
        expect(xml).to.contain(
          hasLengths ? `<dataBar ${lengths}>` : '<dataBar>',
        )
      })
    })
  })

  describe('conditional formats', () => {
    const X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main'
    const XM = 'http://schemas.microsoft.com/office/excel/2006/main'
    // a sheet with an extended part, as Excel writes it
    const loadWithExt = (ext, wb = new ExcelJS.Workbook()) => {
      wb.addWorksheet('sheet').getCell('A1').value = 1
      wb.addWorksheet('Lists').getCell('A1').value = 1
      return loadEdited(wb, (xml, path) =>
        path === 'xl/worksheets/sheet1.xml'
          ? xml.replace(
              '</worksheet>',
              `<extLst><ext uri="{00000000-0000-0000-0000-000000000000}" xmlns:x14="${X14}" xmlns:xm="${XM}">${ext}</ext></extLst></worksheet>`,
            )
          : xml,
      )
    }
    const withRule = (rule) =>
      `<x14:conditionalFormattings><x14:conditionalFormatting>${rule}<xm:sqref>A1:A3</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings>`
    const rulesOf = (wb) => wb.worksheets[0].conditionalFormattings[0].rules
    const sheetOf = async (wb) =>
      (await partsOf(wb))('xl/worksheets/sheet1.xml')

    const PERCENTS = [0, 33, 67].map((value) => ({ type: 'percent', value }))
    const saveRule = async (rule) => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addConditionalFormatting({
        ref: 'A1:A3',
        rules: [rule],
      })
      return { xml: await sheetOf(wb), wb: await saveAndLoad(wb) }
    }

    it('keep rules that refer to another sheet', async () => {
      const wb = await loadWithExt(
        withRule(
          '<x14:cfRule type="expression" priority="1" stopIfTrue="1" id="{1}"><xm:f>Lists!$A$1=1</xm:f><x14:dxf><font><b/></font></x14:dxf></x14:cfRule>' +
            '<x14:cfRule type="cellIs" priority="2" operator="between" id="{2}"><xm:f>Lists!$A$1</xm:f><xm:f>Lists!$A$2</xm:f></x14:cfRule>',
        ),
      )

      const check = ([first, second]) => {
        expect(first).to.deep.include({
          type: 'expression',
          priority: 1,
          stopIfTrue: true,
          formulae: ['Lists!$A$1=1'],
        })
        expect(first.style.font).to.deep.equal({ bold: true })
        expect(second).to.deep.include({
          type: 'cellIs',
          operator: 'between',
          formulae: ['Lists!$A$1', 'Lists!$A$2'],
        })
        expect(second.style).to.be.undefined()
      }
      check(rulesOf(wb))
      check(rulesOf(await saveAndLoad(wb)))
    })

    it('keep color scales and data bars that refer to another sheet', async () => {
      const ends =
        '<x14:cfvo type="formula"><xm:f>Lists!$A$1</xm:f></x14:cfvo><x14:cfvo type="max"/>'
      const wb = await loadWithExt(
        withRule(
          `<x14:cfRule type="colorScale" priority="1"><x14:colorScale>${ends}<x14:color rgb="FF000001"/><x14:color rgb="FF000002"/></x14:colorScale></x14:cfRule>` +
            `<x14:cfRule type="dataBar" priority="2" id="{2}"><x14:dataBar>${ends}<x14:fillColor rgb="FF000003"/></x14:dataBar></x14:cfRule>`,
        ),
      )

      const cfvo = [{ type: 'formula', value: 'Lists!$A$1' }, { type: 'max' }]
      const check = ([scale, bar]) => {
        expect(scale.cfvo[0]).to.deep.equal(cfvo[0])
        expect(scale.color).to.deep.equal([
          { argb: 'FF000001' },
          { argb: 'FF000002' },
        ])
        expect(bar.cfvo).to.deep.equal(cfvo)
        expect(bar.color).to.deep.equal({ argb: 'FF000003' })
      }
      check(rulesOf(wb))
      check(rulesOf(await saveAndLoad(wb)))
    })

    it('keep validations that refer to another sheet', async () => {
      const wb = await loadWithExt(
        `<x14:dataValidations count="2"><x14:dataValidation type="list" allowBlank="1" showErrorMessage="1"><x14:formula1><xm:f>Lists!$A$1:$A$3</xm:f></x14:formula1><xm:sqref>B1:B2 D4</xm:sqref></x14:dataValidation>` +
          `<x14:dataValidation type="whole"><x14:formula1><xm:f>1</xm:f></x14:formula1><x14:formula2><xm:f>Lists!$A$1</xm:f></x14:formula2><xm:sqref>C1:C200000</xm:sqref></x14:dataValidation></x14:dataValidations>`,
      )
      wb.worksheets[0].getCell('E1').dataValidation = { type: 'any' }

      const check = (ws) => {
        const list = {
          type: 'list',
          allowBlank: true,
          showErrorMessage: true,
          formulae: ['Lists!$A$1:$A$3'],
        }
        ;['B1', 'B2', 'D4'].forEach((address) => {
          expect(ws.getCell(address).dataValidation).to.deep.equal(list)
        })
        expect(ws.getCell('B3').dataValidation).to.be.undefined()
        expect(ws.getCell('C200000').dataValidation).to.deep.equal({
          type: 'whole',
          operator: 'between',
          formulae: [1, 'Lists!$A$1'],
        })
        // (a range with this many cells stays one)
        expect(Object.keys(ws.dataValidations.model)).to.have.length(5)
        expect(ws.getCell('E1').dataValidation.type).to.equal('any')
      }
      check(wb.worksheets[0])
      check((await saveAndLoad(wb)).worksheets[0])
    })

    it('keep the formula of a validation in an indented file', async () => {
      const wb = await loadWithExt(
        '<x14:dataValidations><x14:dataValidation type="list"><x14:formula1>\n  <xm:f>Lists!$A$1</xm:f>\n</x14:formula1>\n<xm:sqref>\n  B1\n</xm:sqref></x14:dataValidation></x14:dataValidations>',
      )
      const { model } = wb.worksheets[0].dataValidations
      expect(model).to.deep.equal({
        B1: { type: 'list', formulae: ['Lists!$A$1'] },
      })
    })

    it('keep the date of a validation that refers to another sheet', async () => {
      const wb = new ExcelJS.Workbook()
      wb.properties.date1904 = true
      const validation =
        '<x14:dataValidation type="date"><x14:formula1><xm:f>1</xm:f></x14:formula1><x14:formula2><xm:f>Lists!$A$1</xm:f></x14:formula2><xm:sqref>B1</xm:sqref></x14:dataValidation>'
      const wb2 = await loadWithExt(
        `<x14:dataValidations count="1">${validation}</x14:dataValidations>`,
        wb,
      )
      expect(wb2.worksheets[0].getCell('B1').dataValidation.formulae).to.eql([
        new Date(Date.UTC(1904, 0, 2)),
        'Lists!$A$1',
      ])
    })

    it('keep ranges of an extended part when a workbook has too many cells', async () => {
      const WorkSheetXform = verquire('xlsx/xform/sheet/worksheet-xform')
      const validation =
        '<x14:dataValidation type="list"><xm:sqref>B1:B2</xm:sqref></x14:dataValidation>'
      const xml = `<worksheet><extLst><ext><x14:dataValidations>${validation}</x14:dataValidations></ext></extLst></worksheet>`
      const xform = new WorkSheetXform({ made: { cells: 1e6 } })
      const { dataValidations } = await xform.parseStream(Readable.from([xml]))
      expect(dataValidations).to.deep.equal({ 'B1:B2': { type: 'list' } })
    })

    it('keep both the validations of a sheet and those of its extended part', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').dataValidation = { type: 'list', formulae: ['"a"'] }
      const wb2 = await loadEdited(wb, (xml, path) =>
        path === 'xl/worksheets/sheet1.xml'
          ? xml.replace(
              '</worksheet>',
              `<extLst><ext xmlns:x14="${X14}" xmlns:xm="${XM}"><x14:dataValidations><x14:dataValidation type="list"><x14:formula1><xm:f>"b"</xm:f></x14:formula1><xm:sqref>B1</xm:sqref></x14:dataValidation><x14:dataValidation type="list"/></x14:dataValidations></ext></extLst></worksheet>`,
            )
          : xml,
      )
      const { model } = wb2.worksheets[0].dataValidations
      expect(Object.keys(model)).to.deep.equal(['A1', 'B1'])
      expect(model.A1.formulae).to.deep.equal(['"a"'])
      expect(model.B1.formulae).to.deep.equal(['"b"'])
    })

    ;[
      ['colorScale', { color: [{ argb: 'FF000001' }, { argb: 'FF000002' }] }],
      ['dataBar', { gradient: false }],
      ['iconSet', { iconSet: '3Stars' }],
    ].forEach(([type, settings]) => {
      it(`keep a formula as the limit of a ${type}`, async () => {
        const cfvo = [
          { type: 'num', value: 1.5 },
          { type: 'formula', value: '$B$1' },
        ]
        const { wb } = await saveRule({ type, cfvo, ...settings })
        expect(rulesOf(wb)[0].cfvo).to.deep.equal(cfvo)
        expect(await sheetOf(wb)).to.not.contain('NaN')
      })
    })

    ;['3Arrows', '3Stars'].forEach((iconSet) => {
      it(`keep "greater than" in ${iconSet}`, async () => {
        const cfvo = [PERCENTS[0], { ...PERCENTS[1], gte: false }, PERCENTS[2]]
        const { xml, wb } = await saveRule({ type: 'iconSet', iconSet, cfvo })
        expect(xml.match(/gte=/g)).to.have.length(1)
        expect(rulesOf(wb)[0].cfvo).to.deep.equal(cfvo)
      })
    })

    it('keep the icons of a custom set', async () => {
      const icons = [
        { iconSet: '3Flags', iconId: 2 },
        { iconSet: '3Flags', iconId: 0 },
        { iconSet: 'NoIcons' },
      ]
      const { xml, wb } = await saveRule({
        type: 'iconSet',
        custom: true,
        iconSet: '3TrafficLights',
        cfvo: PERCENTS,
        icons,
      })

      expect(icons[2]).to.deep.equal({ iconSet: 'NoIcons' })
      const ids = [2, 0, 0]
      const check = ([rule]) => {
        expect(rule.custom).to.be.true()
        expect(rule.icons.map(({ iconId }) => iconId)).to.deep.equal(ids)
      }
      check(rulesOf(wb))
      check(rulesOf(await saveAndLoad(wb)))
      // (the format has no 3TrafficLights, only 3TrafficLights1)
      expect(xml).to.contain('<x14:iconSet custom="1">')
    })

    it('have the name of the format for the default icons', async () => {
      const { xml } = await saveRule({
        type: 'iconSet',
        custom: true,
        cfvo: PERCENTS,
        icons: PERCENTS.map(() => ({ iconSet: '3TrafficLights' })),
      })
      expect(xml.match(/(?<=<x14:cfIcon iconSet=")\w+/g)).to.deep.equal([
        '3TrafficLights1',
        '3TrafficLights1',
        '3TrafficLights1',
      ])
    })

    it('leave out a color scale without colors', async () => {
      const { xml } = await saveRule({ type: 'colorScale', cfvo: ENDS })
      expect(xml).to.not.contain('conditionalFormatting')
    })
  })

  describe('data validations', () => {
    const validationsOf = async (wb) =>
      (await partsOf(wb))('xl/worksheets/sheet1.xml').match(
        /<dataValidations.*<\/dataValidations>/,
      )[0]

    ;[
      ['$A$1', 'A1'],
      ['$A$1:$A$3', 'A1:A3'],
      ['A3:A1', 'A1:A3'],
      ['a1:a3', 'A1:A3'],
      ['A:A', 'A1:A1048576'],
      ['1:3', 'A1:XFD3'],
    ].forEach(([address, sqref]) => {
      it(`saves one that is added at ${address}`, async () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        ws.dataValidations.add(address, { type: 'whole', formulae: [1, 2] })

        expect(await validationsOf(wb)).to.contain(`sqref="${sqref}"`)
      })
    })

    it('keeps cells with other dates from another context apart', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const addresses = ['A1', 'A2']
      const dates = addresses.map((address, i) => {
        const date = new Date(Date.UTC(2026, 11, 22 + i))
        const formulae = [vm.runInNewContext(`new Date(${date.getTime()})`)]
        ws.dataValidations.add(address, { type: 'date', formulae })
        return date
      })
      const [ws2] = (await saveAndLoad(wb)).worksheets

      expect(
        addresses.map((a) => ws2.dataValidations.find(a).formulae[0]),
      ).to.deep.equal(dates)
    })

    ;[true, false].forEach((date1904) => {
      it(`keeps dates with date1904 = ${date1904}`, async () => {
        const date = new Date(Date.UTC(2026, 11, 22))
        const wb = new ExcelJS.Workbook()
        wb.properties.date1904 = date1904
        const ws = wb.addWorksheet('sheet')
        const validation = {
          type: 'date',
          operator: 'between',
          formulae: [date, '$B$1'],
        }
        ws.dataValidations.add('A1:A2', validation)
        const wb2 = await saveAndLoad(wb)
        const [ws2] = wb2.worksheets

        expect(await validationsOf(wb)).to.contain(
          `<formula1>${date1904 ? 44916 : 46378}</formula1>`,
        )
        expect(await validationsOf(wb2)).to.equal(await validationsOf(wb))
        ;['A1', 'A2'].forEach((address) => {
          expect(ws2.getCell(address).dataValidation.formulae).to.deep.equal([
            date,
            '$B$1',
          ])
        })
      })
    })

    ;[
      ['whole', '1E+20', 1e20],
      ['whole', '1.5', 1.5],
      ['textLength', '1E+3', 1000],
      ['decimal', '0.25', 0.25],
    ].forEach(([type, formula, limit]) => {
      it(`reads the limit ${formula} of the type ${type}`, async () => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('sheet').dataValidations.add('A1', {
          type,
          operator: 'lessThan',
          formulae: [7],
        })
        const wb2 = await loadEdited(wb, (xml) =>
          xml.replace('<formula1>7<', `<formula1>${formula}<`),
        )
        const { formulae } = wb2.worksheets[0].getCell('A1').dataValidation

        expect(formulae).to.deep.equal([limit])
      })
    })
  })

  describe('results and numbers', () => {
    it('fills one cell or a range object with a formula', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.fillFormula('A1', '1+1', [2])
      expect(ws.getCell('A1').value).to.deep.equal({
        shareType: 'shared',
        formula: '1+1',
        ref: 'A1',
        result: 2,
      })

      ws.fillFormula({ top: 1, left: 2, bottom: 2, right: 2 }, 'A1', ['x', 'y'])
      expect(ws.getCell('B1').value.ref).to.equal('B1:B2')
      expect(ws.getCell('B2').formula).to.equal('A2')
      expect(ws.getCell('B2').result).to.equal('y')
    })

    it('has a type for each result', () => {
      const cell = new ExcelJS.Workbook().addWorksheet('sheet').getCell('A1')
      const typeOf = (result) => {
        cell.value = { formula: 'B1', result }
        return cell.effectiveType
      }

      expect(typeOf(true)).to.equal(Enums.ValueType.Boolean)
      expect(typeOf(false)).to.equal(Enums.ValueType.Boolean)
      expect(typeOf({ error: '#N/A' })).to.equal(Enums.ValueType.Error)
    })

    ;[NaN, Infinity, -Infinity, new Date(NaN)].forEach((value) => {
      it(`writes ${value} as an error`, async () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        ws.addRow([value, { formula: 'A1', result: value }, 1])
        // (in a file it can't share an array formula, and gets its own)
        ws.fillFormula('D1', 'A1', [1], 'array')
        ws.getCell('E1').value = { sharedFormula: 'D1', result: value }
        const row = (await saveAndLoad(wb)).worksheets[0].getRow(1)
        const [first] = (await load(await stream((s) => s.addRow([value]))))
          .worksheets

        expect(row.getCell(1).value).to.deep.equal({ error: '#NUM!' })
        expect(row.getCell(2).result).to.deep.equal({ error: '#NUM!' })
        expect(row.getCell(3).value).to.equal(1)
        expect(row.getCell(5).value).to.deep.equal({
          formula: 'B1',
          result: { error: '#NUM!' },
        })
        expect(first.getCell('A1').value).to.deep.equal({ error: '#NUM!' })
        // the workbook itself stays as it is
        expect(ws.getCell('A1').value).to.deep.equal(value)
      })
    })
  })

  it('reads true and false in cells', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.addRow([true, false, { formula: '1=2', result: true }])
    const files = unzipSync(await wb.xlsx.writeBuffer())
    const path = 'xl/worksheets/sheet1.xml'
    files[path] = strToU8(
      strFromU8(files[path])
        .replace('<v>1</v>', '<v>true</v>')
        .replace('<v>0</v>', '<v>false</v>')
        .replace('<v>1</v>', '<v>FALSE</v>'),
    )
    const buffer = Buffer.from(zipSync(files))
    const [ws2] = (await load(buffer)).worksheets

    const rows = [ws2.getRow(1)]
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer))
    for await (const sheet of reader) {
      for await (const row of sheet) rows.push(row)
    }
    expect(rows).to.have.length(2)
    rows.forEach((row) => {
      expect(row.getCell(1).value).to.be.true()
      expect(row.getCell(2).value).to.be.false()
      expect(row.getCell(3).result).to.be.false()
    })
  })

  it('keeps the array formulas of a table', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addTable({
      name: 'table',
      ref: 'A1',
      columns: [{ name: 'a' }],
      rows: [[1]],
    })
    const formulas =
      '<calculatedColumnFormula array="1">B2:B3</calculatedColumnFormula>' +
      '<totalsRowFormula array="1">SUM(B2:B3)</totalsRowFormula>'
    const path = 'xl/tables/table1.xml'
    const wb2 = await loadEdited(wb, (xml, name) =>
      name === path
        ? xml.replace(
            /<tableColumn (.*?)\/>/,
            `<tableColumn $1 totalsRowFunction="custom">${formulas}</tableColumn>`,
          )
        : xml,
    )

    expect((await partsOf(wb2))(path)).to.contain(formulas)
  })

  it('loads a sheet whose drawing is missing', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addImage(
      wb.addImage({ buffer: Buffer.from('a'), extension: 'png' }),
      'A1:B2',
    )
    const wb2 = await loadEdited(wb, (xml, path) =>
      path.startsWith('xl/worksheets/_rels/')
        ? xml.replace('drawing1.xml', 'my%20drawing.xml')
        : xml,
    )

    expect(wb2.worksheets[0].getImages()).to.deep.equal([])
  })

  it('removes the name of a range', () => {
    const { definedNames } = new ExcelJS.Workbook()
    definedNames.add('a!$A$1:$B$3', 'n')
    definedNames.remove('a!$A$1:$A$3', 'n')
    expect(definedNames.getRanges('n').ranges).to.deep.equal(['a!$B$1:$B$3'])
    definedNames.remove('b!$B$1:$B$3', 'n')
    expect(definedNames.getRanges('n').ranges).to.have.length(1)
    definedNames.remove('a!$B$1:$B$3', 'n')
    expect(definedNames.model).to.deep.equal([])
  })

  it('removes all names of a range', () => {
    const { definedNames } = new ExcelJS.Workbook()
    definedNames.add('a!$A$1:$B$3', 'm')
    definedNames.add('a!$A$1', 'n')
    const range = { top: 1, left: 1, bottom: 3, right: 1 }
    definedNames.removeAllNames({ sheetName: 'a', ...range })
    expect(definedNames.model).to.deep.equal([
      { name: 'm', ranges: ['a!$B$1:$B$3'] },
    ])
  })

  it('removes the name of a range without a sheet from no sheet', () => {
    const { definedNames } = new ExcelJS.Workbook()
    definedNames.add('a!$A$1:$B$2', 'n')
    definedNames.remove('$A$1:$B$2', 'n')
    expect(definedNames.getRanges('n').ranges).to.deep.equal(['a!$A$1:$B$2'])
  })

  it('reads booleans with white space around them', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addRow([true, false, { formula: '1', result: 1 }])
    const wb2 = await loadEdited(wb, (xml) =>
      xml
        .replace('<c r="C1">', '<c r="C1" t="b">')
        .replace(/<v>(\d)<\/v>/g, '<v>\n  $1\n</v>'),
    )

    const [ws] = wb2.worksheets
    expect(ws.getCell('A1').value).to.be.true()
    expect(ws.getCell('B1').value).to.be.false()
    expect(ws.getCell('C1').result).to.be.true()
  })

  it('writes each range of a data validation', async () => {
    const wb = new ExcelJS.Workbook()
    const validation = { type: 'whole', operator: 'equal', formulae: [1] }
    const ws = wb.addWorksheet('sheet')
    ws.dataValidations.add('A1:A2 $C$1  E5', validation)

    const { model } = (await saveAndLoad(wb)).worksheets[0].dataValidations
    expect(Object.keys(model)).to.have.members(['A1', 'A2', 'C1', 'E5'])
  })

  it('gives a duplicated row notes of its own', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.getCell('A1').note = { texts: [{ text: 'a' }] }
    ws.getCell('B1').note = 'b'
    ws.getCell('C1').value = 1
    ws.duplicateRow(1, 1, true)
    ws.getCell('A2').note.texts[0].text = 'c'

    expect(ws.getCell('A1').note.texts).to.deep.equal([{ text: 'a' }])
    expect(ws.getCell('A2').note.texts).to.deep.equal([{ text: 'c' }])
    expect(ws.getCell('B2').note).to.equal('b')
    expect(ws.getCell('C2').note).to.be.undefined()
  })

  it('keeps the file if a save fails', async () => {
    const folder = await fs.mkdtemp(join(os.tmpdir(), 'exceljs-'))
    try {
      const file = join(folder, 'wb.xlsx')
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet')
      await wb.xlsx.writeFile(file)
      const saved = await fs.readFile(file)

      wb.addImage({ filename: join(folder, 'missing.png'), extension: 'png' })
      let error
      await wb.xlsx.writeFile(file).catch((e) => {
        error = e
      })
      expect(error).to.be.an('error')
      // (a file that is open for writing is emptied a moment later)
      await new Promise((resolve) => {
        setTimeout(resolve, 50)
      })
      expect((await fs.readFile(file)).equals(saved)).to.be.true()

      const csv = join(folder, 'wb.csv')
      wb.worksheets[0].addRow(['\u00e9'])
      await wb.csv.writeFile(csv)
      expect(await fs.readFile(csv, 'utf8')).to.equal('\u00e9')
      const map = () => {
        throw new Error('no text')
      }
      error = await wb.csv.writeFile(csv, { map }).catch((e) => e)
      expect(error.message).to.equal('no text')
      await new Promise((resolve) => {
        setTimeout(resolve, 50)
      })
      expect(await fs.readFile(csv, 'utf8')).to.equal('\u00e9')
      await wb.csv.writeFile(csv, { encoding: 'latin1' })
      expect([...(await fs.readFile(csv))]).to.deep.equal([0xe9])
    } finally {
      await fs.rm(folder, { recursive: true })
    }
  })

  it('writes the default of each margin that is not given', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet', { pageSetup: { margins: { left: 0, top: 2 } } })

    expect((await partsOf(wb))('xl/worksheets/sheet1.xml')).to.contain(
      '<pageMargins left="0" right="0.7" top="2" bottom="0.75" header="0.3" footer="0.3"/>',
    )
    wb.worksheets[0].pageSetup.margins = { bottom: 1 }
    expect((await partsOf(wb))('xl/worksheets/sheet1.xml')).to.contain(
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="1" header="0.3" footer="0.3"/>',
    )
  })

  it('reads the built-in formats that a file does not define', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').getCell('A1').value = 45000.75
    wb.worksheets[0].getCell('A1').numFmt = '0.0000'
    const loadWith = (id) =>
      loadEdited(wb, (xml, path) =>
        path === 'xl/styles.xml' ? xml.replaceAll('"164"', `"${id}"`) : xml,
      )
    const read = async (id) => {
      // (the definition of the format has the same id)
      const wb2 = await loadEdited(wb, (xml, path) =>
        path === 'xl/styles.xml'
          ? xml
              .replace(/<numFmts.*?<\/numFmts>/, '')
              .replaceAll('"164"', `"${id}"`)
          : xml,
      )
      const { numFmt, value } = wb2.worksheets[0].getCell('A1')
      return [numFmt, value instanceof Date ? 'date' : value]
    }

    expect(await read(6)).to.deep.equal([
      '"$"#,##0_);[Red]("$"#,##0)',
      45000.75,
    ])
    expect(await read(44)).to.deep.equal([
      '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)',
      45000.75,
    ])
    // the East Asian and Thai ones, as LibreOffice shows them
    const dates = await Promise.all([27, 31, 36, 50, 58, 71].map(read))
    dates.forEach((date) => expect(date).to.deep.equal(['mm-dd-yy', 'date']))
    expect(await read(32)).to.deep.equal(['h:mm:ss', 'date'])
    expect(await read(35)).to.deep.equal(['h:mm:ss', 'date'])
    expect(await read(62)).to.deep.equal(['#,##0.00', 45000.75])
    expect(await read(49)).to.deep.equal(['@', 45000.75])
    expect(await read(26)).to.deep.equal([undefined, 45000.75])

    // the definition of a file comes first
    const { numFmt } = (await loadWith(44)).worksheets[0].getCell('A1')
    expect(numFmt).to.equal('0.0000')
    // and a format that is set keeps its text, not the currency of the reader
    wb.worksheets[0].getCell('A1').numFmt = '"$"#,##0_);("$"#,##0)'
    expect((await partsOf(wb))('xl/styles.xml')).to.contain(
      'formatCode="&quot;$&quot;#,##0_);(&quot;$&quot;#,##0)"',
    )
  })

  describe('settings of notes', () => {
    const SHAPE = /<v:shape id.*?<\/v:shape>/gs

    // edit(shapes) gets the shapes of the notes on A1, A2 and A3
    const loadNotes = async (settings, edit) => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      settings.forEach((setting, i) => {
        ws.getCell(`A${i + 1}`).note = {
          texts: [{ text: 'a' }, { text: 'b' }],
          ...setting,
        }
      })
      const wb2 = await loadEdited(wb, (xml, path) => {
        if (!path.endsWith('.vml')) return xml
        const shapes = xml.match(SHAPE)
        return xml.replace(shapes.join(''), edit(shapes).join(''))
      })
      return settings.map((_, i) => wb2.worksheets[0].getCell(`A${i + 1}`).note)
    }
    const EDIT_AS = ['twoCells', 'oneCells', 'absolute']

    it('go to their own note, whatever the order of the shapes', async () => {
      const settings = EDIT_AS.map((editAs) => ({ editAs }))
      const notes = await loadNotes(settings, ([a, b, c]) => [c, a, b])
      expect(notes.map((note) => note.editAs)).to.deep.equal(EDIT_AS)
      expect(notes[0]).to.not.have.property('cell')
      expect(notes[0].anchor.split(',')).to.have.length(8)

      // LibreOffice writes no shape for a note without text
      const [first, second, third] = await loadNotes(settings, ([, b, c]) => [
        b,
        c,
      ])
      expect(first.editAs).to.be.undefined()
      expect(second.editAs).to.equal(EDIT_AS[1])
      expect(third.editAs).to.equal(EDIT_AS[2])
    })

    it('does not fail for a shape on a cell that does not exist', async () => {
      const [note] = await loadNotes([{ editAs: 'oneCells' }], ([shape]) =>
        ['-1', '99999', 'x', ''].map((column) =>
          shape.replace('<x:Column>0<', `<x:Column>${column}<`),
        ),
      )
      expect(note.texts).to.have.length(2)
    })

    it('are the defaults if a shape has none', async () => {
      const unlocked = { locked: 'False', lockText: 'False' }
      const margins = { insetmode: 'custom', inset: [1, 1, 1, 1] }
      const settings = Array(3).fill({ protection: unlocked, margins })
      const notes = await loadNotes(settings, ([a, b, c]) => [
        a,
        b
          .replace(/<x:Lock(ed|Text)>False<\/x:Lock(ed|Text)>/g, '')
          .replace(/ inset="[^"]*"/, ''),
        c.replace(/ inset="[^"]*"/, ' inset="5mm,,5mm"'),
      ])

      expect(notes[0].protection).to.deep.equal(unlocked)
      expect(notes[1].protection.locked).to.be.undefined()
      expect(notes[1].protection.lockText).to.be.undefined()
      expect(notes.map((note) => note.margins.inset)).to.deep.equal([
        [1, 1, 1, 1],
        // those of the format: 0.1, 0.05, 0.1 and 0.05 inch
        [0.25, 0.13, 0.25, 0.13],
        [0.5, 0.13, 0.5, 0.13],
      ])
    })
  })

  it('reads tables and notes from parts with other names', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const columns = [{ name: 'a' }]
    ws.addTable({ name: 'T', ref: 'A1', headerRow: true, columns, rows: [[1]] })
    ws.getCell('C1').note = 'note'
    const rename = (text) =>
      text
        .replaceAll('tables/table1.xml', 'tables/table.xml')
        .replaceAll('comments1.xml', 'comments.xml')
    const wb2 = await loadEdited(wb, rename, rename)

    expect(Object.keys(wb2.worksheets[0].tables)).to.deep.equal(['T'])
    expect(wb2.worksheets[0].getCell('C1').note).to.equal('note')

    // the part for the single cells of an XML map is in the same folder
    const other = await loadEdited(
      wb,
      (xml, path) =>
        path === 'xl/tables/table1.xml' ? '<singleXmlCells/>' : xml,
      (path) => path.replace('table1', 'tableSingleCells1'),
    )
    expect(Object.keys(other.worksheets[0].tables)).to.deep.equal([])
  })

  it('writes only error styles that the format has', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ;['stop', 'warning', 'information', 'error'].forEach((errorStyle, i) => {
      const validation = { type: 'whole', formulae: [i], errorStyle }
      ws.getCell(`A${i + 1}`).dataValidation = validation
    })
    const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')

    expect(xml.match(/errorStyle="[^"]*"/g)).to.deep.equal([
      'errorStyle="stop"',
      'errorStyle="warning"',
      'errorStyle="information"',
    ])
  })

  it('reads a gradient without a degree as an angle of 0', async () => {
    const wb = new ExcelJS.Workbook()
    const fill = {
      type: 'gradient',
      gradient: 'angle',
      degree: 0,
      stops: [
        { position: 0, color: { argb: 'FFFFFFFF' } },
        { position: 1, color: { argb: 'FF000000' } },
      ],
    }
    wb.addWorksheet('sheet').getCell('A1').fill = fill
    const wb2 = await loadEdited(wb, (xml) => xml.replace(' degree="0"', ''))

    expect(wb2.worksheets[0].getCell('A1').fill).to.deep.equal(fill)
  })

  describe('files of other programs', () => {
    const PNG = { buffer: Buffer.from('image'), extension: 'png' }
    let wb

    beforeEach(() => {
      wb = new ExcelJS.Workbook()
      wb.company = 'company'
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').value = 'text'
      ws.getCell('A1').font = { bold: true, name: 'Arial', size: 9 }
      ws.getCell('A2').value = { text: 'l', hyperlink: 'https://example.com/' }
      ws.getCell('A3').value = 3
      ws.getCell('A3').note = {
        texts: [{ text: 'note' }],
        protection: { locked: 'False', lockText: 'False' },
      }
      ws.addImage(wb.addImage(PNG), 'C1:D2')
      const columns = [{ name: 'a' }]
      ws.addTable({ name: 'T', ref: 'F1', columns, rows: [[1]] })
      ws.addConditionalFormatting({
        ref: 'A3',
        rules: [
          {
            type: 'dataBar',
            gradient: false,
            cfvo: [{ type: 'min' }, { type: 'max' }],
            color: { argb: 'FF112233' },
          },
        ],
      })
    })

    // everything but the ids that a save makes up
    const contentOf = ({ model }) => {
      const { worksheets, company, creator, created, media } = model
      const content = { worksheets, company, creator, created, media }
      return JSON.parse(
        JSON.stringify(content, (key, value) =>
          key === 'x14Id' ? undefined : value,
        ),
      )
    }

    async function streamed(buffer) {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { worksheets: 'emit', sharedStrings: 'cache', hyperlinks: 'emit' },
      )
      const values = []
      const links = []
      for await (const { eventType, value } of reader.parse()) {
        if (eventType === 'worksheet') {
          for await (const row of value) values.push(row.getCell(1).value)
        } else if (eventType === 'hyperlinks') {
          value.on('hyperlink', ({ target }) => links.push(target))
          await value.read()
        }
      }
      return { values, links }
    }

    // <a> as <p:a>, for the default namespace of a part
    const addPrefix = (xml) =>
      xml
        .replace(/<(\/?)([a-zA-Z]\w*)(?=[\s>/])/g, '<$1p:$2')
        .replace(/ xmlns="/, ' xmlns:p="')
    // <xdr:a> as <a>, for example
    const dropPrefix = (xml, prefix) =>
      xml
        .replaceAll(`<${prefix}:`, '<')
        .replaceAll(`</${prefix}:`, '</')
        .replace(`xmlns:${prefix}=`, 'xmlns=')
    const swapPrefix = (xml, prefix, other) =>
      xml
        .replaceAll(`xmlns:${prefix}=`, `xmlns:${other}=`)
        .replace(new RegExp(`([<\\s/])${prefix}:`, 'g'), `$1${other}:`)

    const EDITS = {
      'a prefix in every part': (xml) =>
        / xmlns="/.test(xml) ? addPrefix(xml) : xml,
      'no prefix in drawings': (xml) =>
        xml.includes('<xdr:wsDr') ? dropPrefix(xml, 'xdr') : xml,
      'other prefixes': (xml, path) =>
        /theme|Content_Types/.test(path)
          ? xml
          : ['r', 'a', 'cp', 'v', 'x', 'x14', 'xm'].reduce(
              (result, prefix, i) => swapPrefix(result, prefix, `ns${i}`),
              xml,
            ),
    }

    Object.entries(EDITS).forEach(([name, edit]) => {
      it(`reads files with ${name}`, async () => {
        const original = await saveAndLoad(wb)
        const buffer = await saveEdited(wb, edit)

        expect(contentOf(await load(buffer))).to.deep.equal(contentOf(original))
        expect(await streamed(buffer)).to.deep.equal(
          await streamed(await wb.xlsx.writeBuffer()),
        )
      })
    })

    it('knows a prefix only inside its element', async () => {
      const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(
          '<sheetData>',
          `<p:sheetData xmlns:p="${main}"/><p:sheetData><row r="9"/></p:sheetData><sheetData>`,
        ),
      )
      expect(wb2.worksheets[0].findRow(9)).to.be.undefined()
      expect(wb2.worksheets[0].getCell('A3').value).to.equal(3)
    })

    it('reads "Strict Open XML" files', async () => {
      const toStrict = (xml) =>
        xml.replace(
          /http:\/\/schemas\.openxmlformats\.org\/(spreadsheetml|officeDocument|drawingml)\/2006\//g,
          'http://purl.oclc.org/ooxml/$1/',
        )
      const original = await saveAndLoad(wb)
      const buffer = await saveEdited(wb, toStrict)
      const wb2 = await load(buffer)

      expect(contentOf(wb2)).to.deep.equal(contentOf(original))
      expect((await streamed(buffer)).links).to.deep.equal([
        'https://example.com/',
      ])
      // a save writes a file that is not strict
      const parts = unzipSync(await wb2.xlsx.writeBuffer())
      Object.values(parts).forEach((data) => {
        expect(strFromU8(data)).not.to.contain('purl.oclc.org')
      })
    })

    it('reads a file with a picture inside a chart', async () => {
      const buffer = await wb.xlsx.writeBuffer()
      const files = unzipSync(buffer)
      const path = 'xl/drawings/drawing2.xml'
      files[path] = strToU8('<c:userShapes xmlns:c="c"/>')
      files['xl/drawings/_rels/drawing2.xml.rels'] =
        files['xl/drawings/_rels/drawing1.xml.rels']
      const wb2 = await load(Buffer.from(zipSync(files)))

      expect(wb2.worksheets[0].getImages()).to.have.length(1)
    })

    it('does not take the settings of a custom view for those of the sheet', async () => {
      const view = `<customSheetViews><customSheetView guid="{1}">
        <rowBreaks count="1"><brk id="9" max="16383" man="1"/></rowBreaks>
        <pageMargins left="9" right="9" top="9" bottom="9" header="9" footer="9"/>
        <headerFooter><oddHeader>view</oddHeader></headerFooter>
        <autoFilter ref="A1:A3"/></customSheetView></customSheetViews>`
      const original = await saveAndLoad(wb)
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace('</sheetData>', `</sheetData>${view}`),
      )
      expect(contentOf(wb2)).to.deep.equal(contentOf(original))
    })

    it('reads borders with edges that only some files have', async () => {
      const ws = wb.worksheets[0]
      const border = { left: { style: 'thin' }, right: { style: 'double' } }
      ws.getCell('A1').border = border
      ws.addConditionalFormatting({
        ref: 'A1',
        rules: [{ type: 'expression', formulae: ['TRUE'], style: { border } }],
      })
      const bordersOf = ({ worksheets: [sheet] }) => [
        sheet.getCell('A1').border,
        sheet.conditionalFormattings.at(-1).rules[0].style.border,
      ]
      const edges = '<vertical/><horizontal style="thin"><color auto="1"/>'
      const inner = await loadEdited(wb, (xml) =>
        xml.replaceAll('</border>', `${edges}</horizontal></border>`),
      )
      const strict = await loadEdited(wb, (xml, path) =>
        path === 'xl/styles.xml'
          ? xml
              .replace(/<(\/?)left/g, '<$1start')
              .replace(/<(\/?)right/g, '<$1end')
          : xml,
      )

      expect(bordersOf(inner)).to.deep.equal([border, border])
      expect(bordersOf(strict)).to.deep.equal([border, border])
    })

    it('keeps the default style', async () => {
      wb.addWorksheet('styles').addRow(['default', 'default, bottom'])
      const edit = (xml, path) => {
        if (path === 'xl/styles.xml') {
          return xml
            .replace(/<font>.*?<\/font>/, '<font><name val="Arial"/></font>')
            .replace(
              /(<cellXfs[^>]*>)(<xf[^>]*)\/>/,
              '$1$2><alignment vertical="center"/></xf>$2/>',
            )
            .replaceAll('</cellXfs>', '<xf fontId="0" xfId="0"/></cellXfs>')
        }
        const isLast = xml.includes('<c r="B1"') && !xml.includes('<c r="A2"')
        if (!path.includes('worksheets/') || !isLast) return xml
        const styles = strFromU8(unzipSync(plain)['xl/styles.xml'])
        const [, count] = /<cellXfs count="(\d+)"/.exec(styles)
        return xml.replace('<c r="B1"', `<c r="B1" s="${Number(count) + 1}"`)
      }
      const plain = new Uint8Array(await wb.xlsx.writeBuffer())
      const wb2 = await loadEdited(wb, edit)
      const [cell, bottom] = ['A1', 'B1'].map((ref) =>
        wb2.getWorksheet('styles').getCell(ref),
      )
      expect(cell.style).to.deep.equal({})
      expect(bottom.font.name).to.equal('Arial')

      // the cell shares its font with others, but not with the default style
      bottom.font.bold = true
      const buffer = await wb2.xlsx.writeBuffer()
      const copy = new ExcelJS.Workbook()
      copy.model = wb2.model
      const buffers = [buffer, await copy.xlsx.writeBuffer()]
      buffers.forEach((data) => {
        const files = unzipSync(new Uint8Array(data))
        const styles = strFromU8(files['xl/styles.xml'])
        expect(styles).to.match(
          /<fonts[^>]*><font><name val="Arial"\/><\/font>/,
        )
        expect(styles).to.match(
          /<cellXfs[^>]*><xf[^>]*fontId="0"[^>]*><alignment vertical="center"\/>/,
        )
      })
      const saved = (await load(buffer)).getWorksheet('styles')
      expect(saved.getCell('A1').style).to.deep.equal({})
      expect(saved.getCell('B1').alignment).to.equal(undefined)
      expect(saved.getCell('B1').font.bold).to.equal(true)
    })

    it('moves a link on an empty cell with its row', async () => {
      const ws = wb.addWorksheet('link')
      ws.getCell('B2').value = { text: 'x', hyperlink: 'http://a.example/' }
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(
          /<c r="B2" t="s"><v>\d+<\/v><\/c>(?=<\/row><\/sheetData>)/,
          '',
        ),
      )
      const moved = wb2.getWorksheet('link')
      const { value } = moved.getCell('B2')
      expect(value).to.deep.equal({
        text: undefined,
        hyperlink: 'http://a.example/',
      })
      moved.insertRow(1, ['new'])
      const { worksheets } = await saveAndLoad(wb2)
      expect(moved.getCell('B3').value).to.deep.equal(value)
      expect(worksheets.at(-1).getCell('B3').value).to.deep.equal({
        ...value,
        text: '',
      })
    })
  })

  it('keeps links with an empty text or 0', async () => {
    const wb = new ExcelJS.Workbook()
    const link = { text: '', hyperlink: 'http://a.example/' }
    wb.addWorksheet('sheet').addRow([link, { ...link, text: 0 }])
    const { worksheets } = await saveAndLoad(wb)
    const [, first, second] = worksheets[0].getRow(1).values
    expect(first).to.deep.equal(link)
    expect(second.hyperlink).to.equal(link.hyperlink)
  })

  it('uses the default column width of the sheet', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.columns = [{ key: 'a' }, { key: 'b', width: 9 }, { key: 'c' }]
    ws.getColumn(3).width = 9
    ws.getColumn(4).font = { bold: true }
    ws.getColumn(5).hidden = true
    expect(ws.getColumn(1).width).to.equal(9)
    expect({ ...ws.getColumn(2) }.width).to.equal(9)
    expect(ws.model.cols.map(({ min }) => min)).to.deep.equal([4, 5])

    // (it can also come after the columns)
    ws.properties.defaultColWidth = 30
    ws.spliceColumns(1, 0, [])
    const widthsOf = ({ worksheets: [sheet] }) =>
      [1, 2, 3, 4, 5, 6].map((number) => sheet.getColumn(number).width)
    expect(widthsOf(wb).slice(1, 4)).to.deep.equal([30, 9, 9])
    const wb2 = await saveAndLoad(wb)
    const widths = [undefined, undefined, 9, 9, 30, 30]
    expect(widthsOf(wb2)).to.deep.equal(widths)
    expect(widthsOf(await saveAndLoad(wb2))).to.deep.equal(widths)
  })

  it('keeps the default width of columns that are set again', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.columns = [{ header: 'a' }, { header: 'b' }, { header: 'c' }]
    const [a, b, c] = ws.columns
    const copies = [{ ...b }, { ...c, width: 12 }, b.defn]
    ws.properties.defaultColWidth = 20
    ws.columns = [a, ...copies]
    expect(ws.columns.map(({ width }) => width)).to.deep.equal([20, 20, 12, 20])
    expect(ws.model.cols.map(({ min }) => min)).to.deep.equal([3])
  })

  it('copies the notes of merged cells', () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.getCell('B1').note = 'note'
    ws.mergeCells('A1:B1')
    const copy = wb.addWorksheet('copy')
    copy.model = { ...ws.model, id: copy.id, name: 'copy' }
    expect(copy.getCell('B1').note).to.equal('note')
    expect(copy.getCell('B1').master.address).to.equal('A1')
  })

  it('keeps the place of merged cells in a copy without the merges', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.mergeCells('C1:C2')
    ws.getCell('C2').border = { top: { style: 'thin' } }
    const copy = wb.addWorksheet('copy')
    copy.model = { ...ws.model, mergeCells: [], id: copy.id, name: 'copy' }
    const wb2 = new ExcelJS.Workbook()
    await wb2.xlsx.load(await wb.xlsx.writeBuffer())
    const ws2 = wb2.getWorksheet('copy')
    expect(ws2.getCell('C2').border).to.deep.equal({ top: { style: 'thin' } })
    expect(ws2.getCell('A2').border).to.equal(undefined)
  })

  ;[true, false].forEach((insert) => {
    it(`duplicateRow() copies merged cells as empty ones, insert: ${insert}`, () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRows([['x', null, 'y'], [1, 2, 3], [4], [5]])
      ws.mergeCells('A1:B1')
      ws.mergeCells('A3:A4')
      ws.duplicateRow(1, 1, insert)
      const values = ['A2', 'B2', 'C2'].map((ref) => ws.getCell(ref).value)
      expect(values).to.deep.equal(['x', null, 'y'])
      expect(ws.getCell('B1').value).to.equal('x')

      // the copy of a merged cell can be one that is merged itself
      if (!insert) {
        ws.duplicateRow(3, 1)
        expect(ws.getCell('A3').value).to.equal(4)
      }
    })
  })
})
