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

  // edit(xml, path) returns the new text of each part
  async function loadEdited(wb, edit) {
    const files = unzipSync(await wb.xlsx.writeBuffer())
    Object.keys(files).forEach((path) => {
      files[path] = strToU8(edit(strFromU8(files[path]), path))
    })
    return load(Buffer.from(zipSync(files)))
  }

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

    const DATE = new Date(Date.UTC(2026, 11, 22))
    ;[
      ['whole', 5, 5],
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

    it('keeps the link to a picture and other links', async () => {
      const link = (id, type, target) =>
        `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`
      const part = await reload((files) => {
        files['xl/media/background.png'] = strToU8('background')
        files[RELS] = strToU8(
          `<Relationships>${link('rId1', 'image', '../media/background.png')}${link('rId2', 'other', '../other.xml')}</Relationships>`,
        )
      })
      const [, id, picture, other] = part(RELS).match(
        /Id="(\w+)" Type="image" Target="..\/(.*?)".*Target="(.*?)"/,
      )

      expect(id).to.equal('rId1')
      expect(part(`xl/${picture}`)).to.equal('background')
      expect(other).to.equal('../other.xml')
      expect(part(RELS)).to.not.contain('imageId')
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
})
