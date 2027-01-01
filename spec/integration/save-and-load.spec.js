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
const VmlNotesXform = verquire('xlsx/xform/comment/vml-notes-xform')
const { slideFormula } = verquire('utils/shared-formula')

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
  async function stream(fill, options) {
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter(options)
    const ws = wb.addWorksheet('sheet')
    fill(ws, wb)
    ws.commit()
    await wb.commit()
    return wb.stream.read()
  }

  const sheetOf = (buffer) => {
    const files = unzipSync(buffer)
    return strFromU8(files['xl/worksheets/sheet1.xml'])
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

  // What other programs read in the XML of a sheet: a cell that shares a formula has the
  // index of it, and is in its range, which starts at the first one. (load() doesn't need
  // the range.)
  const formulasIn = (xml) => {
    const formulas = {}
    const groups = {}
    const cells = /<c r="(\w+)"[^>]*><f([^>]*?)(?:\/>|>(.*?)<\/f>)/g
    for (const [, address, attributes, text] of xml.matchAll(cells)) {
      const [, ref] = / ref="(.*?)"/.exec(attributes) || []
      const [, si] = / si="(.*?)"/.exec(attributes) || []
      const own = { text, address, range: ref && new Range(ref) }
      const first = si && !ref ? groups[si] : own
      if (si) groups[si] = first
      if (ref) expect(own.range.tl).to.equal(address)
      expect(first.range?.contains(address)).to.equal(si || ref ? true : ref)
      formulas[address] = slideFormula(first.text, first.address, address)
    }
    return formulas
  }

  // as the libraries for it do, with the own enumerable properties only
  const cloneDeep = (item, clones = new Map()) => {
    if (!item || typeof item !== 'object') return item
    if (item instanceof Date) return new Date(item)
    if (clones.has(item)) return clones.get(item)
    const clone = Array.isArray(item)
      ? []
      : Object.create(Object.getPrototypeOf(item))
    clones.set(item, clone)
    if (item instanceof WeakMap) return {}
    if (item instanceof Set || item instanceof Map) {
      const copy = new item.constructor()
      clones.set(item, copy)
      item.forEach((value, key) => {
        if (item instanceof Set) copy.add(cloneDeep(value, clones))
        else copy.set(key, cloneDeep(value, clones))
      })
      return copy
    }
    Object.keys(item).forEach((key) => {
      clone[key] = cloneDeep(item[key], clones)
    })
    return clone
  }

  // as Vue has it: also for each object that a method or a property returns
  const inProxy = (root, { isNew } = {}) => {
    const proxies = new WeakMap()
    const items = new WeakMap()
    const itemOf = (proxy) => items.get(proxy) || proxy
    // (the methods of sets and maps get the item, but those of a class the proxy)
    const get = (target, key, receiver) => {
      const type = [Set, Map].find((list) => target instanceof list)
      if (!type || !Object.hasOwn(type.prototype, key)) {
        return proxyOf(Reflect.get(target, key, receiver))
      }
      if (key === 'size') return target.size
      if (key === 'forEach') {
        return (callback) =>
          target.forEach((...args) => callback(...args.map(proxyOf)))
      }
      return (...args) => {
        const result = target[key](...args.map(itemOf))
        const isIterator = typeof result?.next === 'function'
        return isIterator ? [...result].map(proxyOf).values() : proxyOf(result)
      }
    }
    const proxyOf = (item) => {
      const type = Object.prototype.toString.call(item)
      if (!/^\[object (Object|Array|Set|Map)\]$/.test(type)) return item
      if (isNew || !proxies.has(item)) {
        const proxy = new Proxy(item, { get })
        items.set(proxy, item)
        proxies.set(item, proxy)
      }
      return proxies.get(item)
    }
    return proxyOf(root)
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

    it('keeps the values of cells when only styles change', () => {
      const table = addTable(ws, 'A1')
      const values = ['x', 99, { formula: 'A2*2' }]
      const cells = ['A1', 'A2', 'B2'].map((address) => ws.getCell(address))
      cells.forEach((cell, i) => {
        cell.value = values[i]
      })
      const style = { numFmt: '0.00' }
      table.getColumn(0).style = style
      table.getColumn(1).style = style
      table.commit()

      expect(cells.map((cell) => cell.value)).to.deep.equal(values)
      expect(cells.map((cell) => cell.numFmt)).to.deep.equal(
        Array(3).fill('0.00'),
      )

      // (any other change writes the table again)
      table.getColumn(0).style = {}
      table.addRow([3, 4])
      table.commit()
      expect(cells.map((cell) => cell.value)).to.deep.equal(['a', 1, 2])
      expect(cells[0].style).to.deep.equal({})
    })

    it('leaves the style of a row or column to a cell below the table', () => {
      const font = { bold: true }
      ws.getColumn(1).numFmt = '0.00'
      ws.getRow(3).font = font
      const table = ws.addTable({
        name: 'old',
        ref: 'A1',
        columns: [{ name: 'a', style: { numFmt: '0.00', font } }],
        rows: [[1], [2]],
      })
      table.removeRows(1)
      table.commit()

      expect(ws.getCell('A3').style).to.deep.equal({ numFmt: '0.00', font })
    })

    it('changes the tables of a copied sheet', () => {
      addTable(ws, 'A1')
      const copy = wb.addWorksheet('copy')
      copy.model = { ...ws.model, name: 'copy' }
      const table = copy.getTable('old')
      table.getColumn(0).style = { numFmt: '0.00' }
      table.commit()
      expect(copy.getCell('A2').numFmt).to.equal('0.00')

      table.addRow([3, 4])
      table.commit()
      table.name = 'new'
      expect(copy.getTable('new')).to.equal(table)
      expect(copy.getTable('old')).to.be.undefined()
      expect(copy.getCell('B3').value).to.equal(4)
      expect(copy.getCell('B4').formula).to.equal('SUBTOTAL(109,new[b])')
      expect(ws.getCell('B3').formula).to.equal('SUBTOTAL(109,old[b])')
      expect(ws.getCell('A2').numFmt).to.be.undefined()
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

    it('gives the tables of a file as JSON', async () => {
      addTable(ws, 'A1')
      const [ws2] = (await saveAndLoad(wb)).worksheets
      const [json] = JSON.parse(JSON.stringify(ws2.getTables()))

      expect(json.table.name).to.equal('old')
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

    it('has an array formula in the totals row', async () => {
      const { column } = addTable(ws, 'A1').getColumn(1)
      Object.assign(column, {
        totalsRowFunction: 'custom',
        totalsRowFormula: 'SUM(B2:B2*2)',
        totalsRowFormulaIsArray: true,
        totalsRowResult: 4,
      })
      ws.getTable('old').ref = 'D5'
      ws.getTable('old').commit()
      const [ws2] = (await saveAndLoad(wb)).worksheets
      const total = { formula: 'SUM(B2:B2*2)', result: 4 }
      ;[ws, ws2].forEach((sheet) => {
        expect(sheet.getCell('E7').value).to.deep.equal({
          ...total,
          shareType: 'array',
          ref: 'E7',
        })
      })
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

    it('keeps the keys of columns that are set again without one', () => {
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
      const CHANGES = [
        (columns) => columns.map((column) => ({ ...column, width: 20 })),
        () => [{ width: 20 }, { width: 20 }],
        () => [{ width: 20 }],
      ]
      const sheets = [new ExcelJS.Workbook(), writer]
      sheets.forEach((wb) => {
        CHANGES.forEach((change, i) => {
          const sheet = wb.addWorksheet(`sheet${i}`)
          sheet.columns = [{ key: 'a' }, { key: 'b' }]
          sheet.columns = change(sheet.columns)
          expect(sheet.addRow({ a: 1, b: 2 }).values).to.deep.equal([, 1, 2])
        })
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
      ws.getRow(1).font = { bold: true }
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

    ;[
      ['value', 'text'],
      ['note', 'text'],
      ['numFmt', '0.00'],
    ].forEach(([key, value]) => {
      it(`keeps the ${key} of a cell after it was the last one`, async () => {
        ws.addRow([1, 2, 3])
        const cell = ws.getCell('C1')
        ws.spliceColumns(1, 1)
        cell[key] = value
        expect(ws.getCell('C1')).to.equal(cell)
        const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
        expect(ws2.getCell('C1')[key]).to.equal(value)
      })
    })

    it('keeps the settings of a column after it was the last one', async () => {
      ws.addRow([1, 2, 3])
      const column = ws.getColumn(3)
      ws.spliceColumns(3, 1)
      expect(ws.columnCount).to.equal(2)
      column.values = ['new']
      Object.assign(column, { key: 'c', width: 40, hidden: true })
      expect(ws.getColumn('c')).to.equal(column)
      expect(ws.columns).to.have.lengthOf(3)
      const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
      const { width, hidden } = ws2.getColumn(3)
      expect([width, hidden]).to.deep.equal([40, true])
    })

    it('are not slow to count after some are removed', () => {
      const row = ws.addRow(Array(5000).fill(1))
      ws.spliceColumns(1, 1)
      let sum = 0
      for (let i = 0; i < 200000; i++) sum += row.cellCount
      expect(sum).to.equal(4999 * 200000)
    })

    it('are the same list until it changes', () => {
      ws.columns = [{ key: 'a' }, { key: 'b' }, { key: 'c' }]
      ws.spliceColumns(1, 1)
      expect(ws.columns).to.have.length(2)
      expect(ws.columns).to.equal(ws.columns)
      ws.spliceColumns(1, 1)
      expect(ws.columns.map(({ key }) => key)).to.deep.equal(['c'])
      ws.getColumn(2).width = 5
      expect(ws.columns.map(({ width }) => width)).to.deep.equal([9, 5])
    })

    it('moves no empty cell over the edge of the sheet', () => {
      ws.getCell('XFD2').font = { bold: true }
      ws.spliceColumns(1, 0, ['x'])
      expect(ws.getCell('XFD2').value).to.equal(null)
      ws.getRow(2).splice(1, 0, 'y')
      expect(ws.getColumn(1).values).to.deep.equal([, 'x', 'y'])

      ws.getCell('XFD2').value = 'last'
      expect(() => ws.spliceColumns(1, 0, [])).to.throw('16385')
      expect(() => ws.getRow(2).splice(1, 0, 'z')).to.throw('16385')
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

    it('gives a removed cell the style of its row and column', () => {
      ws.getColumn(3).numFmt = '0.00'
      const row = ws.addRow([1, 2, 3])
      row.splice(2, 2)
      row.font = { bold: true }
      expect(row.cellCount).to.equal(1)
      row.getCell(3)
      expect(row.cellCount).to.equal(3)
      row.getCell(3).value = 9
      expect(row.getCell(3).style).to.deep.equal({
        font: { bold: true },
        numFmt: '0.00',
      })
    })

    it('has no removed cells in its rows, copies and file', async () => {
      const row = ws.addRow([1, 2, 3])
      row.splice(2, 2)
      const columns = []
      row.eachCell({ includeEmpty: true }, (cell, col) => columns.push(col))
      expect(columns).to.deep.equal([1])
      expect(row.model.cells).to.have.length(1)
      ws.duplicateRow(7, 1, true)
      ws.insertRow(9, ['x'], 'i+')
      ws.insertRow(1, ['x'])
      expect(ws.getRow(8).cellCount).to.equal(1)
      const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
      ;[ws, ws2].forEach((sheet) => {
        expect([sheet.rowCount, sheet.columnCount]).to.deep.equal([10, 1])
      })
    })

    it('does not move removed cells of a long row', () => {
      const row = ws.getRow(1)
      row.getCell(1200).value = 'last'
      row.getCell(1500).value = 'x'
      row.splice(1400, 200)
      row.splice(1, 0, 'new')
      expect(row.cellCount).to.equal(1201)
      expect(row.getCell(1201).value).to.equal('last')
    })

    it('moves no row if there is no place for the new ones', () => {
      const splice = () => ws.spliceRows(1048576, 0, ['a'], ['b'])
      expect(splice).to.throw('Row 1048577 is out of bounds')
      expect(ws.rowCount).to.equal(6)
    })

    it('keeps the first cell of a merge beside merged columns', async () => {
      ws.mergeCells('C1:D3')
      ws.mergeCells('H:H')
      ws.getRow(1).splice(1, 0, 'new')
      ws.getCell('D2').value = 'later'
      const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
      ;[ws, ws2].forEach((sheet) => {
        expect(sheet.getCell('C1').value).to.equal('later')
        expect(sheet.getCell('D3').master.address).to.equal('C1')
      })
    })

    const STAYING = {
      'one that is removed': ['C2:C4', (sheet) => sheet.spliceColumns(1, 1)],
      'two for one': ['E2:F3', (sheet) => sheet.spliceColumns(2, 2, ['x'])],
      'one that its row loses': [
        'C2:F2',
        (sheet) => sheet.getRow(2).splice(1, 1),
      ],
      'its first one, in one row': [
        'C2:C4',
        (sheet) => sheet.getRow(2).splice(3, 1),
      ],
      'all of them, in one row': [
        'C2:E4',
        (sheet) => sheet.getRow(2).splice(3, 3),
      ],
    }
    Object.entries(STAYING).forEach(([title, [merge, splice]]) => {
      it(`keeps the last cells merged without ${title}`, async () => {
        ws.mergeCells(merge)
        splice(ws)
        const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
        ;[ws, ws2].forEach((sheet) => {
          expect(sheet.model.merges).to.deep.equal([merge])
        })
      })
    })

    it('leaves cells at the end in a merge over several rows', async () => {
      ws.getCell('B2').value = 'x'
      ws.mergeCells('B2:D4')
      ws.getRow(2).splice(3, 1)
      expect(ws.getCell('B2').value).to.equal('x')
      ws.getCell('D2').value = 'y'
      const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
      ;[ws, ws2].forEach((sheet) => {
        expect(sheet.getCell('B2').value).to.equal('y')
        expect(sheet.getCell('D2').master.address).to.equal('B2')
        expect(sheet.model.merges).to.deep.equal(['B2:D4'])
      })
    })

    // (rows of different lengths lose their last cells at different places)
    ;[
      ['F1', 'A1:D2'],
      ['F2', 'A1:D2'],
      ['A4', 'A1:C2'],
    ].forEach(([address, merge]) => {
      it(`spliceColumns() leaves ${merge} merged with a value in ${address}`, async () => {
        ws.mergeCells('A1:D2')
        ws.getCell(address).value = 'x'
        ws.spliceColumns(2, 1)
        ws.getCell('D1').value = 'D1'
        ws.getCell('D2').value = 'D2'
        const [ws2] = (await saveAndLoad(ws.workbook)).worksheets
        expect(ws2.model.merges).to.deep.equal([merge])
        ;['A1', 'D1', 'D2'].forEach((ref) => {
          expect(ws2.getCell(ref).value).to.equal(ws.getCell(ref).value)
        })
      })
    })

    const date = new Date(Date.UTC(2026, 0, 1))
    const link = { text: 'l', hyperlink: 'https://example.com/' }
    const setRow = (cells) => (sheet) => {
      sheet.getRow(2).values = cells
    }
    const CROSSED = {
      'the values of a row': [setRow(['a', 'b', 'c']), 'A1:C1'],
      'a value in the last column': [setRow([null, null, 'c', 'd']), 'A1:B4'],
      'a value in the first column': [setRow([0]), 'A1:C1'],
      'a row that is inserted': [(sheet) => sheet.insertRow(3, ['x']), 'A1:C2'],
      'a row that is replaced': [
        (sheet) => sheet.spliceRows(2, 1, ['x']),
        'A1:C1',
      ],
      'a value in a copied row': [
        (sheet) => {
          sheet.duplicateRow(1, 1)
          sheet.getCell('B2').value = 'x'
        },
        'A1:A4',
      ],
      'the same value again': [setRow(['title', null, '']), 'A1:C4'],
      'the same date again': [setRow([date]), 'A1:C4', date],
      'the same link again': [setRow([link]), 'A1:C4', link],
      'another link': [setRow([{ ...link, text: 'm' }]), 'A1:C1', link],
      'its own values': [
        (sheet) => {
          const row = sheet.getRow(2)
          setRow(row.values)(sheet)
        },
        'A1:C4',
        { formula: 'E1', result: 5 },
      ],
      'a value in whole columns': [setRow(['a']), 'A1:C1', 'title', 'A:C'],
    }
    Object.entries(CROSSED).forEach(
      ([title, [change, merge, value = 'title', range = 'A1:C4']]) => {
        it(`writes the part of a merge without ${title}`, async () => {
          ws.mergeCells(range)
          ws.getCell('A1').value = value
          change(ws)
          const copy = ws.workbook.addWorksheet('copy')
          copy.model = { ...ws.model, id: copy.id, name: 'copy' }
          const { worksheets } = await saveAndLoad(ws.workbook)
          ;[copy, ...worksheets].forEach((sheet) => {
            expect(sheet.model.merges).to.deep.equal([merge])
            ws.eachRow((row) => {
              row.eachCell({ includeEmpty: true }, (cell) => {
                const { address, isMerged } = cell
                if (isMerged || !cell.value) return
                if (new Range(merge).contains(address)) return
                expect(sheet.getCell(address).value).to.deep.equal(cell.value)
              })
            })
          })
        })
      },
    )

    const CUTS = [
      [[2, 1], ['title', 'title', 'd', 'e'], ['A1:B1']],
      [[3, 1], ['title', 'title', 'd', 'e'], ['A1:B1']],
      [[2, 2], ['title', 'd', 'e'], []],
      [[2, 9], ['title'], []],
      [[2, 0, 'x'], ['title', 'x', , , 'd', 'e'], []],
      [[2, 2, 'x'], ['title', 'x', 'd', 'e'], []],
    ]
    CUTS.forEach(([args, expected, merges]) => {
      it(`keeps the value of a merge in splice(${args}) of its row`, async () => {
        const splice = (sheet) => {
          sheet.getRow(1).values = ['title', , , 'd', 'e']
          sheet.mergeCells('A1:C1')
          sheet.getRow(1).splice(...args)
        }
        splice(ws)
        const wb2 = await saveAndLoad(ws.workbook)
        const wb3 = await load(await stream(splice))
        ;[ws, wb2.worksheets[0], wb3.worksheets[0]].forEach((sheet) => {
          expect(sheet.getRow(1).values).to.deep.equal([, ...expected])
          expect(sheet.model.merges).to.deep.equal(merges)
        })
        ws.mergeCells('C1:D1')
      })
    })

    it('leaves the merges of other rows when it moves cells', () => {
      ws.mergeCells('D1:D3')
      ws.getRow(2).splice(1, 1)
      expect(ws.getCell('D2').master.address).to.equal('D1')
      ws.getRow(2).splice(1, 0, 'x')
      ws.getCell('D2').value = 'D'
      expect(ws.getCell('D1').value).to.equal('D')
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
    it('shares a formula only in its range', async () => {
      const buffer = await stream((ws) => {
        const formula = 'K1*2'
        ws.getCell('A1').value = { formula, shareType: 'shared', ref: 'A1:A2' }
        ws.getRow(1).commit()
        ;['A2', 'A3', 'B3'].forEach((address) => {
          ws.getCell(address).value = { sharedFormula: 'A1' }
        })
      })
      const path = 'xl/worksheets/sheet1.xml'
      expect(formulasIn(strFromU8(unzipSync(buffer)[path]))).to.deep.equal({
        ...{ A1: 'K1*2', A2: 'K2*2', A3: 'K3*2', B3: 'L3*2' },
      })
    })

    it('copies and moves cells that share the formula of a written row', async () => {
      const buffer = await stream((ws) => {
        const formula = 'K1*2'
        ws.getCell('A1').value = { formula, shareType: 'shared', ref: 'A1:C9' }
        ws.getRow(1).commit()
        ws.getCell('B2').value = { sharedFormula: 'A1' }
        ws.getRow(3).model = { ...ws.getRow(2).model, number: 3 }
        ws.getCell('C4').model = ws.getCell('B2').model
        ws.getRow(2).splice(1, 1)
      })
      const B2 = 'L2*2'
      expect(formulasIn(sheetOf(buffer))).to.deep.equal({
        ...{ A1: 'K1*2', A2: B2, B3: B2, C4: B2 },
      })
    })

    it('takes a model that a program has read before its row is written', async () => {
      const buffer = await stream((ws) => {
        const share = (formula) => {
          ws.getCell('A1').value = {
            formula,
            shareType: 'shared',
            ref: 'A1:A2',
          }
        }
        share('K1*2')
        ws.getCell('A2').value = { sharedFormula: 'A1' }
        const { model } = ws.getCell('A2')
        share('K1*3')
        ws.getRow(2).commit()
        ws.getCell('A3').model = model
      })
      expect(formulasIn(sheetOf(buffer))).to.deep.equal({
        ...{ A1: 'K1*3', A2: 'K2*3', A3: 'K2*2' },
      })
    })

    it('keeps merged columns when it splices a row', async () => {
      const buffer = await stream((ws) => {
        ws.mergeCells('A:C')
        ws.getRow(1).splice(2, 1)
      })
      expect(sheetOf(buffer)).to.contain('<mergeCell ref="A1:C1048576"/>')
    })

    it('takes other values for cells that shared a long formula', async () => {
      const formula = `K1${'+1'.repeat(60)}`
      const shared = (n) => formula.replace('K1', `${'KLMN'[n]}1`)
      const buffer = await stream((ws) => {
        ws.getCell('A1').value = { formula }
        ;['B1', 'C1', 'D1'].forEach((address) => {
          ws.getCell(address).value = { sharedFormula: 'A1' }
        })
        ws.getRow(2).model = { ...ws.getRow(1).model, number: 2 }
        ws.getRow(1).splice(1, 1)
        ws.getCell('A1').value = 5
        ws.getCell('A2').value = 5
      })
      expect(formulasIn(sheetOf(buffer))).to.deep.equal({
        ...{ B1: shared(2), C1: shared(3) },
        ...{ B2: shared(1), C2: shared(2), D2: shared(3) },
      })
    })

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

    ;[undefined, null].forEach((calcProperties) => {
      it(`takes ${calcProperties} for no calculation properties`, async () => {
        const buffer = await stream((ws, wb) => {
          Object.assign(wb, { calcProperties })
        })
        expect((await load(buffer)).worksheets).to.have.length(1)

        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('sheet')
        Object.assign(wb, { calcProperties })
        expect((await saveAndLoad(wb)).worksheets).to.have.length(1)
      })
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

    it('has a text for CSV files', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRow([true, false, 1.5, 'x'])
      const { _cells: cells } = ws.getRow(1)
      expect(cells.map((cell) => cell.toCsvString())).to.deep.equal([
        ...['1', '0', '1.5', '"x"'],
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
      ['date', 7, new Date(Date.UTC(1900, 0, 6))],
      ['date', 46378.5, new Date(Date.UTC(2026, 11, 22, 12))],
      ['date', 2958465, new Date(Date.UTC(9999, 11, 31))],
      ['date', DATE.getTime(), DATE],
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
        xml
          .replace(/(indent="3" readingOrder=")1/, '$10')
          // (white space around a number does not count)
          .replace(/(indent="2" readingOrder=")1/, '$1 1 '),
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

      it(`does not load a file with a cut-off ${path}`, async () => {
        const error = await loadLinked((files) => {
          files[path] = files[path].slice(0, files[path].length / 2)
        }).catch((e) => e)
        expect(error).to.be.an('error')
      })
    })

    it('does not stream a file with cut-off texts', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow(['a', 'b'])
      const buffer = await saveEdited(wb, (xml, path) =>
        path === 'xl/sharedStrings.xml' ? xml.replace(/b<.*/s, '') : xml,
      )
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )
      const texts = []
      const read = async () => {
        for await (const ws of reader) {
          for await (const row of ws) texts.push(row.values)
        }
      }
      expect(await read().catch((e) => e)).to.be.an('error')
      expect(texts).to.deep.equal([])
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

    it('streams a file with an empty styles.xml', async () => {
      const wb = new ExcelJS.Workbook()
      const cell = wb.addWorksheet('sheet').getCell('A1')
      cell.value = 1
      cell.font = { bold: true }
      const buffer = await saveEdited(wb, (xml, path) =>
        path === 'xl/styles.xml' ? '' : xml,
      )
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { styles: 'cache' },
      )
      const values = []
      for await (const ws of reader) {
        for await (const row of ws) values.push(row.getCell(1).value)
      }

      expect(values).to.deep.equal([1])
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
        { sharedStrings: 'cache', styles: 'cache' },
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

    it('takes the style of a row only with customFormat', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.addRows([[1], [2]])
      ws.getRow(1).font = { bold: true }
      ws.getRow(2).font = { bold: true }
      const results = await read(wb, (xml) =>
        xml.replace(' customFormat="1"', ''),
      )
      results.forEach((rows) => {
        const fonts = rows.map(({ font }) => font?.bold)
        expect(fonts).to.deep.equal([undefined, true])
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

    it('makes a copy whose merges can be made again', () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.mergeCells('A1:B1')
      const copy = wb.addWorksheet('copy')
      copy.model = { ...ws.model, name: 'copy' }
      copy.mergeCells('H:H')
      copy.mergeCells('A1:B1')
      expect(copy.model.merges).to.have.members(['A1:B1', 'H1:H1048576'])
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
      const { model } = ws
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
      const copies = ['b', 'c'].map((name) => {
        const other = wb.addWorksheet(name)
        other.model = { ...model, name }
        return other
      })
      Object.assign(copies[0].getImages()[0].range.ext, { width: 99 })
      copies[0].getImages()[0].range.hyperlinks.hyperlink = 'http://b.example'
      expect(settings(copies[1])).to.equal(before)
      // the cells of a range still have the same one
      expect(copy.getCell('A2').dataValidation.formulae).to.deep.equal(['"b"'])
    })

    it('makes a copy of a table with columns of another one', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const columns = [
        { name: 'a', totalsRowFunction: 'sum', calculatedColumnFormula: '1+1' },
      ]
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
      expect(column).to.deep.equal({
        ...columns[0],
        totalsRowFormula: 'SUBTOTAL(109,u[a])',
      })
      // each has the formula with its own name
      expect(table.getColumn(0).totalsRowFormula).to.equal('SUBTOTAL(109,t[a])')

      const partOf = await partsOf(wb)
      ;[1, 2, 3, 4].forEach((n) => {
        expect(partOf(`xl/tables/table${n}.xml`)).to.contain(
          'name="a" totalsRowFunction="sum"><calculatedColumnFormula>1+1<',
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
      // (the rest would hide it in a file)
      expect(copy.model.merges).to.deep.equal(['A1:A3'])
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
      // (one of these characters lies across the end of a chunk)
      const theme = `<a:theme name="mine">${'\u{1F600}'.repeat(20000)}</a:theme>`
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

    it('take null for a setting that is not given', async () => {
      const keys = [
        'minLength',
        'maxLength',
        'showValue',
        'border',
        'negativeBarColorSameAsPositive',
        'negativeBarBorderColorSameAsPositive',
        'axisPosition',
        'direction',
        'borderColor',
        'negativeBorderColor',
        'negativeFillColor',
        'axisColor',
      ]
      const settings = Object.fromEntries(keys.map((key) => [key, null]))
      const cfvo = ENDS.map((end) => ({ ...end, value: null, gte: null }))
      const plain = await settingsOf({ gradient: true, ...settings, cfvo })
      expect(plain.xml).to.contain(
        '<dataBar minLength="0" maxLength="100"><cfvo type="min"/><cfvo type="max"/>',
      )
      expect(plain.rule).to.include({ minLength: 0, maxLength: 100 })
      expect(plain.xml).to.not.contain('x14:dataBar')

      const { xml } = await settingsOf({
        ...settings,
        gradient: false,
        cfvo,
      })
      expect(xml).to.contain('<x14:cfvo type="min"/><x14:cfvo type="max"/>')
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
      ['', undefined, 10, 90],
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
        const hasLengths = isAlone || maxLength !== 100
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
    const xmlOf = async (wb) => (await partsOf(wb))('xl/worksheets/sheet1.xml')

    const PERCENTS = [0, 33, 67].map((value) => ({ type: 'percent', value }))
    const saveRule = async (rule) => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addConditionalFormatting({
        ref: 'A1:A3',
        rules: [rule],
      })
      return { xml: await xmlOf(wb), wb: await saveAndLoad(wb) }
    }

    it('merge an extended data bar without a type', async () => {
      const rule = {
        type: 'dataBar',
        gradient: false,
        cfvo: [{ type: 'min' }, { type: 'max' }],
        color: { argb: 'FF00FF00' },
      }
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addConditionalFormatting({
        ref: 'A1:A3',
        rules: [rule],
      })
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace('<x14:cfRule type="dataBar"', '<x14:cfRule'),
      )
      expect(rulesOf(wb2)[0].gradient).to.be.false()
    })

    it('keep the place of automatic colors', async () => {
      const cfvo = [{ type: 'min' }, { type: 'max' }]
      const color = [{ argb: 'FF000001' }, { argb: 'FF000002' }]
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addConditionalFormatting({
        ref: 'A1:A3',
        rules: [
          { type: 'colorScale', cfvo, color },
          { type: 'dataBar', cfvo, color: color[0] },
        ],
      })
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(/rgb="FF000001"/g, 'auto="1"'),
      )
      const xml = await xmlOf(wb2)
      expect(xml).to.contain('<color auto="1"/><color rgb="FF000002"/>')
      expect(xml).to.contain('<color auto="1"/></dataBar>')
    })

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
        expect(await xmlOf(wb)).to.not.contain('NaN')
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

    it('number icons without an iconId', async () => {
      const { wb } = await saveRule({
        type: 'iconSet',
        custom: true,
        cfvo: PERCENTS,
        icons: PERCENTS.map(() => ({ iconSet: '3Flags', iconId: null })),
      })
      const ids = rulesOf(wb)[0].icons.map(({ iconId }) => iconId)
      expect(ids).to.deep.equal([0, 1, 2])
    })

    it('take null for the default icons', async () => {
      const rule = { type: 'iconSet', iconSet: null, cfvo: PERCENTS }
      const { xml } = await saveRule(rule)
      expect(xml).to.contain('<iconSet><cfvo ')
    })

    ;[
      { type: 'colorScale', cfvo: ENDS },
      { type: 'colorScale', cfvo: ENDS, color: [] },
      { type: 'colorScale', cfvo: [], color: [{ argb: 'FF000001' }] },
      { type: 'dataBar', cfvo: [] },
      { type: 'iconSet', cfvo: [] },
      { type: 'iconSet', iconSet: '3Stars', cfvo: [] },
    ].forEach((rule) => {
      it(`leave out ${JSON.stringify(rule)}`, async () => {
        const { xml } = await saveRule(rule)
        expect(xml).to.not.match(/cfRule|x14:/)
      })
    })

    it('keep hidden values of a data bar that refers to another sheet', async () => {
      const wb = await loadWithExt(
        withRule(
          `<x14:cfRule type="dataBar" priority="1" id="{1}"><x14:dataBar showValue="0"><x14:cfvo type="min"/><x14:cfvo type="max"/></x14:dataBar></x14:cfRule>`,
        ),
      )
      expect(rulesOf(wb)[0].showValue).to.be.false()
      expect(await xmlOf(wb)).to.match(/<dataBar [^>]*showValue="0"/)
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

    it('has the same formulas in a clone', async () => {
      const wb = new ExcelJS.Workbook()
      const { dataValidations } = wb.addWorksheet('sheet')
      dataValidations.add('A1:A9', { type: 'custom', formulae: ['B1>1'] })
      dataValidations.remove('A1')
      const loaded = await loadEdited(wb, (xml) =>
        xml.replace('sqref="A2:A9"', 'sqref="A2:A9 D2:D5"'),
      )
      await Promise.all(
        [wb, loaded].map(async (book) => {
          const expected = await validationsOf(book)
          const clone = cloneDeep(cloneDeep(book))
          expect(await validationsOf(clone)).to.equal(expected)
          clone.worksheets[0].dataValidations.remove('A2')
          book.worksheets[0].dataValidations.remove('A2')
          expect(await validationsOf(clone)).to.equal(await validationsOf(book))
        }),
      )
      expect(await validationsOf(loaded)).to.contain('<formula1>E2&gt;1<')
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

    it('have own margins if a shape does not say what they are', async () => {
      const margins = { insetmode: 'custom', inset: [1, 1, 1, 1] }
      const [note] = await loadNotes([{ margins }], ([shape]) => [
        shape.replace(/ o:insetmode="[^"]*"/, ''),
      ])
      expect(note.margins).to.deep.equal(margins)
    })

    it('do not come from a button', async () => {
      const [note] = await loadNotes([{ editAs: 'oneCells' }], ([shape]) => [
        shape,
        shape
          .replace(/<x:(Row|Column)>\d+<\/x:(Row|Column)>/g, '')
          .replace('ObjectType="Note"', 'ObjectType="Button"')
          .replace(/<x:(Move|Size)WithCells\/>/g, ''),
      ])
      expect(note.editAs).to.equal('oneCells')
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

  describe('links to other workbooks', () => {
    const TYPE =
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const linkTo = (sheet) =>
      `<externalLink xmlns:r="${TYPE}"><externalBook r:id="rId1"><sheetNames><sheetName val="${sheet}"/></sheetNames></externalBook></externalLink>`
    const FILE = `<Relationships><Relationship Id="rId1" Type="${TYPE}/externalLinkPath" Target="A%20b.xlsx" TargetMode="External"/></Relationships>`

    // ids has the relationship of the link with the number 1 in formulas, and so on
    async function loadWith(ids) {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').value = { formula: "[1]Data!A1+'[2]My data'!A1" }
      const files = unzipSync(await wb.xlsx.writeBuffer())
      const insert = (path, tag, xml) => {
        files[path] = strToU8(
          strFromU8(files[path]).replace(tag, () => `${xml}${tag}`),
        )
      }
      const references = ids.map((id) => `<externalReference r:id="${id}"/>`)
      insert(
        'xl/workbook.xml',
        '<calcPr',
        `<externalReferences>${references.join('')}</externalReferences>` +
          '<definedNames><definedName name="one">[1]Data!$A$1</definedName>' +
          '<definedName name="two">\'[2]My data\'!$A$1:$B$2</definedName>' +
          '<definedName name="three">[3]Data!$A$1</definedName></definedNames>',
      )
      insert(
        'xl/_rels/workbook.xml.rels',
        '</Relationships>',
        `<Relationship Id="x1" Type="${TYPE}/externalLink" Target="externalLinks/externalLink1.xml"/>` +
          `<Relationship Id="x2" Type="${TYPE}/externalLink" Target="/xl/externalLinks/externalLink2.xml"/>`,
      )
      Object.entries({
        'externalLink1.xml': linkTo('My data'),
        'externalLink2.xml': linkTo('Data'),
        '_rels/externalLink1.xml.rels': FILE,
      }).forEach(([path, xml]) => {
        files[`xl/externalLinks/${path}`] = strToU8(xml)
      })
      return load(Buffer.from(zipSync(files)))
    }

    const linksOf = async (wb) => {
      const getPart = await partsOf(wb)
      const book = getPart('xl/workbook.xml')
      const names = [...book.matchAll(/<definedName name="(\w+)"/g)]
      const ids = [...book.matchAll(/<externalReference r:id="(\w+)"/g)]
      const links = ids.map(([, id]) => {
        const [, path] = new RegExp(
          `Id="${id}" Type="${TYPE}/externalLink" Target="externalLinks/(.*?)"`,
        ).exec(getPart('xl/_rels/workbook.xml.rels'))
        expect(getPart('[Content_Types].xml')).to.contain(
          `PartName="/xl/externalLinks/${path}"`,
        )
        return ['', '_rels/'].map((folder) =>
          getPart(`xl/externalLinks/${folder}${path}${folder && '.rels'}`),
        )
      })
      return { names: names.map(([, name]) => name), links }
    }

    it('keep their numbers, and the names of their cells', async () => {
      const wb = await loadWith(['x2', 'x1'])
      const copy = new ExcelJS.Workbook()
      copy.model = wb.model
      const expected = {
        names: ['one', 'two'],
        links: [
          [linkTo('Data'), undefined],
          [linkTo('My data'), FILE],
        ],
      }
      expect(await linksOf(wb)).to.deep.equal(expected)
      expect(await linksOf(copy)).to.deep.equal(expected)
      expect(await linksOf(await saveAndLoad(wb))).to.deep.equal(expected)

      await wb.xlsx.load(await new ExcelJS.Workbook().xlsx.writeBuffer())
      expect((await linksOf(wb)).links).to.deep.equal([])
    })

    it('are left out if one of them has no part of its own', async () => {
      const lists = [['x2', 'x9'], ['x2', 'x2'], ['rId1'], []]
      const all = await Promise.all(
        lists.map(async (ids) => linksOf(await loadWith(ids))),
      )
      all.forEach((item) => {
        expect(item).to.deep.equal({ names: [], links: [] })
      })
    })
  })

  it('reads parts whose names differ in case or have backslashes', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const image = { buffer: Buffer.from('a'), extension: 'png' }
    ws.getCell('A1').value = { text: 'x', hyperlink: 'http://a.b/C\\D' }
    const texts = [{ text: 'a' }, { text: 'note' }]
    ws.getCell('B1').note = { texts, editAs: 'absolute' }
    ws.addTable({ name: 'T', ref: 'C1', columns: [{ name: 'a' }], rows: [[1]] })
    ws.addImage(wb.addImage(image), { tl: { col: 5, row: 0 }, br: 'G2' })
    ws.addBackgroundImage(wb.addImage(image))
    const capitals = (path) =>
      path.replace(
        /(\w)(\w*[.])/g,
        (_, first, rest) => first.toUpperCase() + rest,
      )
    const same = (item) => item
    const inRels = (xml, path) =>
      /[.]rels$/.test(path)
        ? xml.replace(/ Target="(?!http)[^"]*"/g, capitals)
        : xml
    const cases = {
      'capitals in the zip': [same, capitals],
      'capitals in relationships': [inRels, same],
      'small letters': [same, (path) => path.toLowerCase()],
      backslashes: [same, (path) => path.replace(/\//g, '\\')],
      'a slash in front': [same, (path) => `/${path}`],
    }
    await Promise.all(
      Object.entries(cases).map(async ([title, [edit, rename]]) => {
        const buffer = await saveEdited(wb, edit, rename)
        const wb2 = await load(buffer)
        const [sheet] = wb2.worksheets
        expect(sheet?.name, title).to.equal('sheet')
        expect(sheet.getCell('A1').value, title).to.deep.equal(
          ws.getCell('A1').value,
        )
        expect(sheet.getCell('B1').note.editAs, title).to.equal('absolute')
        expect(sheet.getTables(), title).to.have.length(1)
        expect(sheet.getImages(), title).to.have.length(1)
        expect(sheet.getBackgroundImageId(), title).to.equal(1)

        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
        )
        const streamed = []
        for await (const worksheet of reader) {
          for await (const row of worksheet) {
            streamed.push([worksheet.name, row.getCell('A').value])
          }
        }
        expect(streamed, title).to.deep.equal([
          ['sheet', 'x'],
          ['sheet', null],
        ])
      }),
    )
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

  it('keeps the automatic color of a gradient', async () => {
    const wb = new ExcelJS.Workbook()
    const stops = ['FF000001', 'FF000002'].map((argb, position) => ({
      position,
      color: { argb },
    }))
    const fill = { type: 'gradient', gradient: 'angle', degree: 0, stops }
    wb.addWorksheet('sheet').getCell('A1').fill = fill
    const wb2 = await loadEdited(wb, (xml) =>
      xml.replace('rgb="FF000001"', 'auto="1"'),
    )
    expect((await partsOf(wb2))('xl/styles.xml')).to.contain(
      '<stop position="0"><color auto="1"/></stop><stop position="1"><color rgb="FF000002"/></stop>',
    )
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

    it('keeps dates if the default style has a date format', async () => {
      const styled = new ExcelJS.Workbook()
      styled.addWorksheet('sheet').getCell('A1').value = 1
      const wb2 = await loadEdited(styled, (xml, path) =>
        path === 'xl/styles.xml'
          ? xml.replace(/(<cellXfs[^>]*><xf) numFmtId="0"/, '$1 numFmtId="14"')
          : xml,
      )
      const date = new Date('2020-01-02')
      const ws = wb2.worksheets[0]
      ws.getCell('B1').value = date
      ws.getCell('C1').value = 2
      ws.getCell('C1').numFmt = 'mm-dd-yy'
      const [ws2] = (await saveAndLoad(wb2)).worksheets

      expect(ws2.getCell('A1').value).to.equal(1)
      expect(ws2.getCell('B1').value).to.deep.equal(date)
      expect(ws2.getCell('C1').numFmt).to.equal('mm-dd-yy')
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

  ;[undefined, null].forEach((text) => {
    it(`has an empty text for a link with the text ${text}`, async () => {
      const link = { text, hyperlink: 'http://a.example/' }
      const wb = new ExcelJS.Workbook()
      const cell = wb.addWorksheet('sheet').getCell('A1')
      cell.value = link
      expect(cell.text).to.equal('')

      const streamed = await stream((ws) => {
        ws.getCell('A1').value = link
      })
      const books = [await saveAndLoad(wb), await load(streamed)]
      books.forEach(({ worksheets }) => {
        const { value } = worksheets[0].getCell('A1')
        expect(value).to.deep.equal({ ...link, text: '' })
      })
    })
  })

  it('has the text of a link with rich text', () => {
    const cell = new ExcelJS.Workbook().addWorksheet('sheet').getCell('A1')
    const richText = [{ text: 'a' }, { text: 'b' }]
    cell.value = { text: { richText }, hyperlink: 'http://a.example/' }
    expect(cell.text).to.equal('ab')
  })

  it('takes null for a property that is not set', async () => {
    const keys = [
      'title',
      'subject',
      'keywords',
      'category',
      'description',
      'language',
      'company',
      'manager',
      'contentStatus',
    ]
    const nothing = Object.fromEntries(keys.map((key) => [key, null]))
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    Object.assign(wb, nothing)
    ws.properties.defaultRowHeight = null
    ws.pageSetup.usePrinterDefaults = null
    const wb2 = await saveAndLoad(wb)
    const streamed = await stream((_, writer) => {
      Object.assign(writer, nothing, { creator: null, lastModifiedBy: null })
    })

    expect(wb2.title).to.be.undefined()
    expect((await load(streamed)).title).to.be.undefined()
    expect(wb2.worksheets[0].properties.defaultRowHeight).to.equal(15)
    const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
    expect(xml).to.contain('<sheetFormatPr defaultRowHeight="15"')
    expect(xml).to.not.contain('usePrinterDefaults')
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

  it('keeps the width in characters of columns without another one', async () => {
    const wb = new ExcelJS.Workbook()
    const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
    ;[wb, writer].forEach((book) => {
      const ws = book.addWorksheet('sheet', {
        properties: { baseColWidth: 10 },
      })
      ws.getColumn(2).width = 9
      ws.getCell('A1').value = 1
      ws.commit?.()
    })
    await writer.commit()
    const wb2 = await saveAndLoad(await saveAndLoad(wb))
    const wb3 = await load(writer.stream.read())
    ;[wb, wb2, wb3].forEach(({ worksheets: [ws] }) => {
      expect(ws.properties.baseColWidth).to.equal(10)
      expect(ws.getColumn(2).width).to.equal(9)
      // (there is room for one digit more, as in one of 9 for 8 of them)
      ws.columns = [{}]
      expect(ws.getColumn(1).width).to.equal(11)
    })
  })

  it('adds no margins to a sheet without any', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet')
    const wb2 = await loadEdited(wb, (xml) =>
      xml.replace(/<pageMargins [^>]*>/, ''),
    )
    const [ws] = wb2.worksheets
    const copy = wb2.addWorksheet('copy')
    copy.model = { ...ws.model, id: copy.id, name: 'copy' }
    const marginsOf = async () => {
      const part = await partsOf(wb2)
      return [ws, copy].map(
        ({ id }) =>
          /<pageMargins [^>]*>/.exec(part(`xl/worksheets/sheet${id}.xml`))?.[0],
      )
    }
    expect(copy.pageSetup.margins).to.deep.equal(ws.pageSetup.margins)
    expect(await marginsOf()).to.deep.equal([undefined, undefined])

    copy.pageSetup.margins.top = 1
    expect(await marginsOf()).to.deep.equal([
      undefined,
      '<pageMargins left="0.7" right="0.7" top="1" bottom="0.75" header="0.3" footer="0.3"/>',
    ])
    // (those of the program are written, also if they are the same)
    ws.pageSetup.margins = { ...ws.pageSetup.margins }
    expect((await marginsOf())[0]).to.contain('top="0.75"')
  })

  it('leaves a height automatic that only the file has', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.addRows([[1], [2], [3], [4]])
    ws.eachRow((row) => {
      row.height = 10 * row.number
    })
    const buffer = await saveEdited(wb, (xml) =>
      xml.replace(/(<row r="[123]"[^>]*) customHeight="1"/g, '$1'),
    )
    const heightsIn = (xml) =>
      [...xml.matchAll(/<row r="\d+"([^>]*)/g)].map(([, attributes]) => {
        const [, height] = / ht="(.*?)"/.exec(attributes) || []
        return attributes.includes('customHeight="1"') ? `${height}!` : height
      })
    const heightsOf = async (book, id = 1) =>
      heightsIn((await partsOf(book))(`xl/worksheets/sheet${id}.xml`))
    const wb2 = await load(buffer)
    expect(await heightsOf(wb2)).to.deep.equal(['10', '20', '30', '40!'])

    // also in rows that move and copies, but not once a program has set it
    const [ws2] = wb2.worksheets
    ws2.duplicateRow(1, 1, true)
    ws2.insertRow(1, ['new'])
    ws2.getRow(4).height = 21
    const heights = [undefined, '10', '10', '21!', '30', '40!']
    const copy = wb2.addWorksheet('copy')
    copy.model = { ...ws2.model, id: copy.id, name: 'copy' }
    expect(await heightsOf(wb2)).to.deep.equal(heights)
    expect(await heightsOf(wb2, copy.id)).to.deep.equal(heights)

    const rows = []
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(
      Readable.from([buffer]),
    )
    for await (const sheet of reader) {
      for await (const row of sheet) rows.push(row)
    }
    const streamed = await stream((sheet) => {
      rows.forEach((row) => {
        sheet.getRow(row.number).model = row.model
      })
    })
    expect(heightsIn(sheetOf(streamed))).to.deep.equal([
      '10',
      '20',
      '30',
      '40!',
    ])
  })

  it('keeps a row with the default style in columns with others', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFF0000' },
    }
    ws.getColumn(3).fill = fill
    ws.addRows([['a'], ['b'], ['c']])
    const wb2 = await loadEdited(wb, (xml) =>
      xml
        .replace('<row r="1"', '<row r="1" customFormat="1"')
        .replace('<row r="2"', '<row r="2" s="0" customFormat="1"'),
    )
    const wb3 = await saveAndLoad(wb2)
    ;[wb2, wb3].forEach(({ worksheets: [sheet] }) => {
      const fills = [1, 2, 3].map((row) => sheet.getCell(row, 3).fill)
      expect(fills.map(({ pattern }) => pattern)).to.deep.equal([
        'none',
        'none',
        'solid',
      ])
      expect(sheet.getCell('C1').font.name).to.equal('Calibri')
    })
    // (for the cells that are not in the file)
    const xml = (await partsOf(wb2))('xl/worksheets/sheet1.xml')
    expect(
      xml.match(/<row [^>]* s="[1-9]\d*" customFormat="1"/g),
    ).to.have.length(2)
  })

  it('keeps the default style and the style "Normal" of a file', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').getCell('A1').value = 'x'
    // (LibreOffice shows cells without a style in the second one)
    const stylesOf = async (book) => {
      const xml = (await partsOf(book))('xl/styles.xml')
      return ['cellXfs', 'cellStyleXfs'].map((name) => {
        const [, xf] = new RegExp(`<${name} count="1">(.*)</${name}>`).exec(xml)
        return /vertical="(\w+)"/.exec(xf)?.[1]
      })
    }
    const align = (xml, name, vertical) =>
      xml.replace(
        new RegExp(`(<${name} count="1"><xf [^>]*)/>`),
        `$1 applyAlignment="1"><alignment vertical="${vertical}"/></xf>`,
      )
    const cases = [
      [undefined, undefined, (xml) => xml],
      ['center', undefined, (xml) => align(xml, 'cellXfs', 'center')],
      [undefined, 'top', (xml) => align(xml, 'cellStyleXfs', 'top')],
      // (a file without the second one)
      [
        'center',
        'center',
        (xml) =>
          align(xml, 'cellXfs', 'center').replace(
            /<cellStyleXfs.*<\/cellStyleXfs>/,
            '',
          ),
      ],
    ]
    await Promise.all(
      cases.map(async ([...expected]) => {
        const wb2 = await loadEdited(wb, expected.pop())
        const copy = new ExcelJS.Workbook()
        copy.model = wb2.model
        expect(await stylesOf(wb2)).to.deep.equal(expected)
        expect(await stylesOf(copy)).to.deep.equal(expected)
      }),
    )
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

  it('copies a note without texts', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.getCell('A1').note = { editAs: 'absolute' }
    ws.getCell('B1').model = { ...ws.getCell('A1').model, address: 'B1' }
    expect(ws.getCell('B1').note.editAs).to.equal('absolute')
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

  describe('styles with a prototype', () => {
    // (the usual way to give a cell a style of its own after load())
    const inherit = (cell) => {
      cell.style = Object.create(cell.style)
      return cell
    }

    it('keeps the style of a cell, row and column', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').font = { bold: true }
      inherit(ws.getCell('A1'))
      inherit(ws.getCell('B1')).font = { italic: true }
      ws.getRow(3).style = Object.create({ font: { bold: true } })
      ws.getCell('A3').value = 1
      ws.getColumn(4).style = Object.create({ font: { italic: true } })
      const [ws2] = (await saveAndLoad(wb)).worksheets
      expect(ws2.getCell('A1').font).to.deep.equal({ bold: true })
      expect(ws2.getCell('B1').font).to.deep.equal({ italic: true })
      expect(ws2.getRow(3).font).to.deep.equal({ bold: true })
      expect(ws2.getColumn(4).font).to.deep.equal({ italic: true })
    })

    it('keeps the style of each row when streaming', async () => {
      const parent = { font: { bold: true } }
      const style = Object.create(parent)
      const fill = (ws) => {
        ;[{ bold: true }, { italic: true }].forEach((font) => {
          parent.font = font
          const row = ws.addRow([1])
          row.getCell(1).style = style
          row.commit()
        })
      }
      const buffer = await stream(fill, { useStyles: true })
      const [ws] = (await load(buffer)).worksheets
      expect(ws.getCell('A1').font).to.deep.equal({ bold: true })
      expect(ws.getCell('A2').font).to.deep.equal({ italic: true })
    })
  })

  // as an instance of a class with getters has them
  describe('settings with a prototype', () => {
    const inherit = (item) => {
      if (Array.isArray(item)) return item.map(inherit)
      if (typeof item !== 'object') return item
      const entries = Object.entries(item).map(([k, v]) => [k, inherit(v)])
      return Object.create(Object.fromEntries(entries))
    }
    const bold = { font: { bold: true } }
    const inch = { left: 1, right: 1, top: 1, bottom: 1, header: 1, footer: 1 }
    const rule = {
      type: 'cellIs',
      operator: 'equal',
      formulae: [1],
      style: bold,
    }
    const SETTINGS = {
      pageSetup: { orientation: 'landscape', margins: inch },
      headerFooter: { oddFooter: 'x', differentFirst: true },
      views: [{ state: 'frozen', xSplit: 1, zoomScale: 50 }],
      properties: { tabColor: { argb: 'FF00FF00' }, defaultRowHeight: 30 },
      sheetProtection: { sheet: true, formatCells: false },
      autoFilter: { from: { row: 1, column: 1 }, to: { row: 3, column: 2 } },
      conditionalFormattings: [{ ref: 'A1:A3', rules: [rule] }],
    }

    Object.entries(SETTINGS).forEach(([key, setting]) => {
      it(`keeps ${key} in a copy of the sheet`, async () => {
        const sheetsWith = async (value) => {
          const wb = new ExcelJS.Workbook()
          const ws = wb.addWorksheet('sheet')
          ws[key] = value
          wb.addWorksheet('copy').model = { ...ws.model, name: 'copy' }
          const wb2 = new ExcelJS.Workbook()
          wb2.model = wb.model
          const partOf = await partsOf(wb2)
          return [partOf('xl/styles.xml')].concat(
            [1, 2].map((n) => partOf(`xl/worksheets/sheet${n}.xml`)),
          )
        }
        expect(await sheetsWith(inherit(setting))).to.deep.equal(
          await sheetsWith(setting),
        )
      })
    })

    it('keeps the settings of a workbook in a copy', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet')
      wb.properties = inherit({ date1904: true })
      wb.calcProperties = inherit({ fullCalcOnLoad: true })
      wb.views = inherit([{ firstSheet: 0, activeTab: 0, width: 5000 }])
      const copy = new ExcelJS.Workbook()
      copy.model = wb.model
      const wb2 = await saveAndLoad(copy)
      expect(wb2.properties.date1904).to.be.true()
      expect(wb2.calcProperties.fullCalcOnLoad).to.be.true()
      expect(copy.views[0].width).to.equal(5000)
    })

    it('keeps the parts of a table in a copy of the sheet', async () => {
      const tablesWith = async (make) => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        ws.addTable({
          name: 'table',
          ref: 'A1',
          style: make({ theme: 'TableStyleDark3', showRowStripes: true }),
          columns: [
            { name: 'a', totalsRowLabel: 'All', filterButton: true },
            { name: 'b', totalsRowFunction: 'sum', style: bold },
          ].map(make),
          rows: [['x', 1]],
          totalsRow: true,
        })
        wb.addWorksheet('copy').model = { ...ws.model, name: 'copy' }
        const partOf = await partsOf(wb)
        return [1, 2].map((n) => partOf(`xl/tables/table${n}.xml`))
      }
      const make = (item) => Object.create(item)
      expect(await tablesWith(make)).to.deep.equal(await tablesWith((x) => x))
    })

    it('has the size and link of a picture', async () => {
      class Canvas {
        #size = [100, 50]
        get width() {
          return this.#size[0]
        }

        get height() {
          return this.#size[1]
        }
      }
      const wb = new ExcelJS.Workbook()
      const id = wb.addImage({ base64: 'AAAA', extension: 'png' })
      const hyperlinks = { hyperlink: 'http://a.example/', tooltip: 'tip' }
      wb.addWorksheet('sheet').addImage(id, {
        tl: { col: 1, row: 1 },
        ext: new Canvas(),
        hyperlinks: Object.create(hyperlinks),
      })
      const check = async () => {
        const ext = { width: 100, height: 50 }
        const { media } = wb.worksheets[0].model
        expect({ ...media[0].hyperlinks }).to.deep.equal(hyperlinks)
        expect(media[0].range.ext).to.deep.equal(ext)
        const [{ range }] = (await saveAndLoad(wb)).worksheets[0].getImages()
        expect(range.ext).to.deep.equal(ext)
        expect(range.hyperlinks).to.deep.equal(hyperlinks)
      }
      await check()
      const [{ range }] = wb.worksheets[0].getImages()
      range.ext = new Canvas()
      range.hyperlinks = Object.create(hyperlinks)
      await check()
    })

    it('keeps the style of a cell below a table', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ;['A2', 'A3'].forEach((ref) => {
        ws.getCell(ref).style = Object.create(bold)
      })
      const style = { numFmt: '0%' }
      const table = ws.addTable({
        name: 'table',
        ref: 'A1',
        columns: [{ name: 'a', style }],
        rows: [[1], [2]],
      })
      expect(ws.getCell('A2').font).to.deep.equal(bold.font)
      expect(ws.getCell('A2').numFmt).to.equal('0%')
      ws.getCell('A3').style = Object.create({ ...bold, ...style })
      table.removeRows(1)
      table.commit()
      expect(ws.getCell('A3').font).to.deep.equal(bold.font)
      expect(ws.getCell('A3').numFmt).to.be.undefined()
    })

    // (null: from GraphQL, for example)
    ;[null, Object.prototype, 'inherited'].forEach((prototype) => {
      it(`writes rich text with the prototype ${prototype}`, async () => {
        const runs = [{ text: 'a', font: { bold: true } }, { text: 'b' }]
        const from = (item) =>
          prototype === 'inherited'
            ? Object.create(item)
            : Object.assign(Object.create(prototype), item)
        const wb = new ExcelJS.Workbook()
        const richText = from({ richText: runs.map(from) })
        wb.addWorksheet('sheet').addRow([
          richText,
          { text: richText, hyperlink: 'http://a.example/' },
        ])
        const row = (await saveAndLoad(wb)).worksheets[0].getRow(1)
        expect(row.getCell(1).text).to.equal('ab')
        expect(row.getCell(2).text).to.equal('ab')
        expect(row.getCell(1).value.richText[0].text).to.equal('a')
      })
    })

    it('has the range of a streamed rule', async () => {
      const format = { ref: 'A1:A3', rules: [Object.create(rule)] }
      const buffer = await stream((ws) =>
        ws.addConditionalFormatting(Object.create(format)),
      )
      const [{ ref, rules }] = (await load(buffer)).worksheets[0]
        .conditionalFormattings
      expect(ref).to.equal('A1:A3')
      expect(rules[0].formulae).to.deep.equal(['1'])
    })
  })

  describe('streamed sheets', () => {
    it('gives a rule that two ranges share an id for each', async () => {
      const rule = {
        type: 'dataBar',
        gradient: false,
        cfvo: [{ type: 'min' }, { type: 'max' }],
        color: { argb: 'FF00FF00' },
      }
      const buffer = await stream((ws) => {
        ws.addConditionalFormatting({ ref: 'A1:A5', rules: [rule] })
        ws.addConditionalFormatting({ ref: 'C1:C5', rules: [rule] })
      })
      const [ws] = (await load(buffer)).worksheets
      const gradients = ws.conditionalFormattings.map(
        ({ rules }) => rules[0].gradient,
      )
      expect(gradients).to.deep.equal([false, false])
      expect(rule).to.not.have.property('x14Id')
    })

    it('has the present style of a column', async () => {
      const style = { numFmt: '0.00' }
      const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ useStyles: true })
      ;['0.00', '0%'].forEach((numFmt, i) => {
        style.numFmt = numFmt
        const ws = wb.addWorksheet(`sheet${i}`)
        ws.columns = [{ key: 'a', style }]
        ws.commit()
      })
      await wb.commit()
      const wb2 = await load(wb.stream.read())
      const formats = wb2.worksheets.map((ws) => ws.getColumn(1).numFmt)
      expect(formats).to.deep.equal(['0.00', '0%'])
    })

    it('can change the rows that it reads', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRows([
        [1, 2, 3],
        [4, 5, 6],
      ])
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([await wb.xlsx.writeBuffer()]),
      )
      const found = []
      for await (const ws of reader) {
        for await (const row of ws) {
          row.getCell(2).merge(row.getCell(1))
          row.model = { ...row.model }
          row.getCell(4).value = { sharedFormula: 'A1' }
          row.splice(3, 1)
          found.push(row.values)
        }
      }
      const last = { sharedFormula: 'A1' }
      expect(found).to.deep.equal([
        [, 1, , last],
        [, 4, , last],
      ])
    })

    it('has no names and validations in the rows that it reads', async () => {
      const wb = new ExcelJS.Workbook()
      const cell = wb.addWorksheet('sheet').getCell('A1')
      cell.value = 1
      cell.name = 'name'
      cell.dataValidation = { type: 'whole', formulae: [1, 2] }
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([await wb.xlsx.writeBuffer()]),
      )
      const found = []
      for await (const ws of reader) {
        for await (const row of ws) {
          const { name, names, dataValidation } = row.getCell(1)
          found.push([name, names, dataValidation])
        }
      }
      expect(found).to.deep.equal([[undefined, [], undefined]])
    })

    ;['emit', 'cache'].forEach((styles) => {
      it(`reads a row with the default style, styles: ${styles}`, async () => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('sheet').addRow([1])
        const buffer = await saveEdited(wb, (xml) =>
          xml.replace('<row r="1"', '<row r="1" s="0" customFormat="1"'),
        )
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
          { styles },
        )
        const found = []
        for await (const ws of reader) {
          for await (const row of ws) found.push([row.values, row.style])
        }
        expect(found).to.deep.equal([[[, 1], {}]])
      })
    })
  })

  describe('names of tables', () => {
    const addTable = (ws, name, ref = 'A1') =>
      ws.addTable({ name, ref, columns: [{ name: 'x' }], rows: [[1]] })
    const namesOf = async (wb) => {
      const getPart = await partsOf(wb)
      const names = []
      for (let i = 1, xml; (xml = getPart(`xl/tables/table${i}.xml`)); i++) {
        names.push(xml.match(/ name="(.*?)" displayName="(.*?)"/).slice(1))
      }
      return names
    }

    it('have no more than 255 characters', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const long = 'x'.repeat(255)
      addTable(ws, long)
      wb.addWorksheet('copy').model = { ...ws.model, name: 'copy' }
      const expected = [long, `${'x'.repeat(253)}_2`]
      expect(await namesOf(wb)).to.deep.equal(
        expected.map((name) => [name, name]),
      )
    })

    it('takes the displayName of a table without a name', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet1')
      addTable(ws, 'Sales')
      addTable(ws, 'Costs', 'C1')
      addTable(wb.addWorksheet('sheet2'), 'Taxes')
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(/ name="\w+"( displayName=)/, '$1'),
      )
      const names = ['Sales', 'Costs', 'Taxes']
      expect(
        wb2.worksheets.flatMap((sheet) => sheet.getTables().map((t) => t.name)),
      ).to.deep.equal(names)
      expect(await namesOf(wb2)).to.deep.equal(
        names.map((name) => [name, name]),
      )
    })

    it('keeps the new displayName of a copied table', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      addTable(ws, 'Sales')
      ;['copy1', 'copy2', 'copy3'].forEach((name) => {
        const copy = wb.addWorksheet(name)
        copy.model = { ...ws.model, id: copy.id, name }
      })
      wb.getWorksheet('copy1').getTable('Sales').displayName = 'Copy'
      expect(await namesOf(wb)).to.deep.equal([
        ['Sales', 'Sales'],
        ['Copy', 'Copy'],
        ['Sales_2', 'Sales_2'],
        ['Sales_3', 'Sales_3'],
      ])
    })

    it('takes the name of a table with an empty displayName', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ;[null, '', '', null].forEach((displayName, i) => {
        const ref = `${'ACEG'[i]}1`
        addTable(ws, `table${i}`, ref).table.displayName = displayName
      })
      expect(await namesOf(wb)).to.deep.equal(
        [0, 1, 2, 3].map((i) => [`table${i}`, `table${i}`]),
      )
    })

    it('renames a copied table in formulas, but nothing else', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      // (two of them end in combining marks, and a sheet has columns A and Tax)
      const names = ['A', 'Tax', 'a\u0301', 'e\u0301', '\u0924\u093e']
      names.forEach((name, i) => addTable(ws, name, `${'BDFHJ'[i]}1`))
      const same = [
        'SUM(A:A)',
        'SUM(Other!Tax:Tax)',
        'SUM(A:TAX)',
        '$Tax$1+Tax$1+tax1',
        'IF(A(1),#N/A,"A")',
        "A!B1+'A'!B1+B1:A:C",
      ]
      const changed = names.map((name) => [
        `SUM(${name}[x],${name})`,
        `SUM(${name}_2[x],${name}_2)`,
      ])
      changed.push(['A[x]:A[y]', 'A_2[x]:A_2[y]'])
      const formulas = [...same.map((text) => [text, text]), ...changed]
      ws.getColumn(20).values = formulas.map(([formula]) => ({ formula }))
      const copy = wb.addWorksheet('copy')
      copy.model = { ...ws.model, id: copy.id, name: 'copy' }

      const wb2 = await saveAndLoad(wb)
      ;[0, 1].forEach((i) => {
        const cells = wb2.worksheets[i].getColumn(20).values.slice(1)
        expect(cells.map(({ formula }) => formula)).to.deep.equal(
          formulas.map((texts) => texts[i]),
        )
      })
    })

    it('renames a table in all sheets from the same workbook', async () => {
      const report = (label) => {
        const wb = new ExcelJS.Workbook()
        const summary = wb.addWorksheet(`${label}1`)
        summary.getCell('A1').value = { formula: 'SUM(Sales[x])' }
        addTable(wb.addWorksheet(`${label}2`), 'Sales')
        return wb
      }
      const copyTo = (wb, sheets) => {
        sheets.forEach(({ model }) => {
          wb.addWorksheet(model.name).model = model
        })
        return wb
      }
      const [a, b, c] = ['a', 'b', 'c'].map(report)
      const formulasOf = async (wb) =>
        (await saveAndLoad(wb)).worksheets
          .filter(({ name }) => name.endsWith('1'))
          .map((ws) => [ws.name, ws.getCell('A1').value.formula])

      const all = copyTo(
        copyTo(a, b.worksheets),
        (await saveAndLoad(c)).worksheets,
      )
      const expected = [
        ['a1', 'SUM(Sales[x])'],
        ['b1', 'SUM(Sales_2[x])'],
        ['c1', 'SUM(Sales_3[x])'],
      ]
      expect(await formulasOf(all)).to.deep.equal(expected)
      // also in a copy of the copies, and behind the tables of another workbook
      const wb = new ExcelJS.Workbook()
      expect(await formulasOf(copyTo(wb, all.worksheets))).to.deep.equal(
        expected,
      )
      const last = copyTo(report('d'), all.worksheets)
      expect(await formulasOf(last)).to.deep.equal([
        ['d1', 'SUM(Sales[x])'],
        ['a1', 'SUM(Sales_2[x])'],
        ['b1', 'SUM(Sales_3[x])'],
        ['c1', 'SUM(Sales_4[x])'],
      ])
    })

    it('keeps a displayName that is the name of another table', async () => {
      const wb = new ExcelJS.Workbook()
      addTable(wb.addWorksheet('sheet1'), 'A')
      addTable(wb.addWorksheet('sheet2'), 'B')
      const wb2 = await loadEdited(wb, (xml) =>
        xml
          .replace('name="A" displayName="A"', 'name="B" displayName="A"')
          .replace('name="B" displayName="B"', 'name="C" displayName="B"'),
      )
      expect(await namesOf(wb2)).to.deep.equal([
        ['B', 'A'],
        ['C', 'B'],
      ])
    })
  })

  describe('changes of tables', () => {
    const bold = { font: { bold: true } }
    const addTable = (rows, columns) => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      return [ws, ws.addTable({ name: 'table', ref: 'A1', columns, rows })]
    }

    it('keeps the formats of cells in columns without a new style', () => {
      const columns = [{ name: 'a', style: { numFmt: '0.00' } }, { name: 'b' }]
      const [ws, table] = addTable([[1, 2]], columns)
      ws.getCell('A2').numFmt = '0%'
      const { style } = ws.getCell('A2')
      table.getColumn(1).style = bold
      table.commit()
      expect(ws.getCell('A2').style).to.equal(style)
      expect(ws.getCell('A2').numFmt).to.equal('0%')
      expect(ws.getCell('B2').font).to.deep.equal(bold.font)
    })

    it('applies a style object that has changed', () => {
      const style = { numFmt: '0.00' }
      const [ws, table] = addTable([[1]], [{ name: 'a', style }])
      style.numFmt = '0%'
      table.getColumn(0).style = style
      table.commit()
      expect(ws.getCell('A2').numFmt).to.equal('0%')
    })

    it('leaves the styles of cells that keep theirs', () => {
      const columns = [{ name: 'a', style: bold }, { name: 'b' }]
      const [ws, table] = addTable([[1, 2], [3]], columns)
      const styles = ['A1', 'A2', 'B2'].map((ref) => ws.getCell(ref).style)
      table.addRow([5, 6])
      table.removeRows(1)
      table.commit()
      ;['A1', 'A2', 'B2'].forEach((ref, i) => {
        expect(ws.getCell(ref).style).to.equal(styles[i])
      })
      expect(ws.getCell('A3').font).to.deep.equal(bold.font)
      table.removeRows(1)
      table.commit()
      expect(ws.getCell('A3').font).to.be.undefined()
    })

    ;[
      ['the default', {}, {}, ['Total', null]],
      ['an own one', {}, { totalsRowLabel: 'all' }, ['Total', 'all']],
      ['a new one', { totalsRowLabel: 'new' }, {}, ['new', 'Total']],
      ['a function', { totalsRowFunction: 'sum' }, {}, [, 'Total']],
    ].forEach(([title, added, first, expected]) => {
      it(`has a column in front, with ${title} for the total`, async () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        const columns = [{ name: 'a', ...first }]
        const rows = [[1]]
        ws.addTable({
          name: 'table',
          ref: 'A1',
          totalsRow: true,
          columns,
          rows,
        })
        const table = ws.getTable('table')
        table.addColumn({ name: 'b', ...added }, [2], 0)
        table.commit()
        const [ws2] = (await saveAndLoad(wb)).worksheets
        ;[ws, ws2].forEach((sheet) => {
          const labels = ['A3', 'B3'].map((ref) => sheet.getCell(ref).value)
          if (added.totalsRowFunction) labels[0] = undefined
          expect(labels).to.deep.equal([...expected])
        })
        const xml = (await partsOf(wb))('xl/tables/table1.xml')
        const [, label] = /name="a"(?:.*?totalsRowLabel="(.*?)")?/.exec(xml)
        expect(label || null).to.equal(expected[1])
      })
    })

    it('adds a column next to short rows', () => {
      const columns = [{ name: 'a' }, { name: 'b' }, { name: 'c' }]
      const [ws, table] = addTable([[1], [2, 3, 4]], columns)
      ws.getCell('B2').value = 'typed'
      table.addColumn({ name: 'new' }, [5, 6])
      table.addColumn({ name: 'new2' }, [7, 8], 3)
      table.commit()
      expect(ws.getRow(2).values.slice(1)).to.deep.equal([1, 'typed', , 7, 5])
      expect(ws.getRow(3).values.slice(1)).to.deep.equal([2, 3, 4, 8, 6])
    })

    it('can get another worksheet', () => {
      const [, table] = addTable([[1]], [{ name: 'a' }])
      const [ws] = addTable([[1]], [{ name: 'a' }])
      table.worksheet = ws
      expect(table.worksheet).to.equal(ws)
      expect(JSON.parse(JSON.stringify(table)).table.name).to.equal('table')
    })

    it('can be made in a clone of the workbook', () => {
      const [ws] = addTable([[1]], [{ name: 'a' }])
      const [ws2] = cloneDeep(ws.workbook).worksheets
      const table = ws2.getTable('table')
      table.addRow([2])
      table.name = 'clone'
      table.commit()
      expect(ws2.getCell('A3').value).to.equal(2)
      expect(ws2.getTable('clone')).to.equal(table)
      expect(ws.getCell('A3').value).to.equal(null)
    })

    it('changes neither the rows of others nor another table', async () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      const columns = [{ name: 'a' }, { name: 'b', totalsRowFunction: 'sum' }]
      const rows = Array(3).fill([1, 2])
      const [jan, feb] = ['A1', 'E1'].map((ref) =>
        ws.addTable({ name: `t${ref}`, ref, totalsRow: true, columns, rows }),
      )
      jan.name = 'jan'
      expect(ws.getCell('B5').formula).to.equal('SUBTOTAL(109,jan[b])')
      jan.removeColumns(0)
      jan.commit()
      expect(ws.getColumn(1).values.slice(0, 5)).to.deep.equal([, 'b', 2, 2, 2])
      jan.addColumn({ name: 'c' }, [7, 8, 9])
      jan.commit()
      expect(ws.getColumn(2).values.slice(0, 5)).to.deep.equal([, 'c', 7, 8, 9])
      feb.commit()
      expect(ws.getRow(2).values).to.deep.equal([, 2, 7, , , 1, 2])
      const partOf = await partsOf(ws.workbook)
      const xml = [1, 2]
        .map((n) => partOf(`xl/tables/table${n}.xml`))
        .find((part) => part.includes('name="tE1"'))
      expect(xml).to.contain('ref="E1:F5"').and.contain('count="2"')
    })

    // (sheets of a file can share one with a long formula)
    it('are not slow to save with a long formula', async () => {
      const wb = new ExcelJS.Workbook()
      const calculatedColumnFormula = `${'B1+'.repeat(100000)}1`
      const columns = [{ name: 'a', calculatedColumnFormula }]
      const tables = [{ name: 'table', tableRef: 'A1:A2', columns, style: {} }]
      for (let i = 0; i < 60; i++) {
        const ws = wb.addWorksheet(`sheet${i}`)
        ws.model = { ...ws.model, isLoaded: true, tables }
      }
      const partOf = await partsOf(wb)
      expect(partOf('xl/tables/table60.xml')).to.contain('B1+B1+1<')
    })

    it('removes only what a new style does not have', () => {
      const style = { numFmt: '0.00', ...bold }
      const [ws, table] = addTable([[1]], [{ name: 'a', style }])
      ws.getCell('A2').alignment = { horizontal: 'center' }
      table.getColumn(0).style = { numFmt: '0%' }
      table.commit()
      expect(ws.getCell('A2').style).to.deep.equal({
        numFmt: '0%',
        alignment: { horizontal: 'center' },
      })
    })

    it('has the names of columns with a property called column', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const columns = [{ name: 'Quantity', column: 'qty' }]
      ws.addTable({ name: 'table', ref: 'A1', columns, rows: [[1]] })
      wb.addWorksheet('copy').model = { ...ws.model, name: 'copy' }
      const partOf = await partsOf(wb)
      ;[1, 2].forEach((n) => {
        expect(partOf(`xl/tables/table${n}.xml`)).to.contain('name="Quantity"')
      })
    })
  })

  it('writes the default rank for null', async () => {
    const rule = { type: 'top10', rank: null, style: { font: { bold: true } } }
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addConditionalFormatting({
      ref: 'A1:A5',
      rules: [rule],
    })
    const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
    expect(xml).to.contain(' rank="10"')
  })

  it('writes whole numbers for ranks and the lengths of bars', async () => {
    const bar = {
      type: 'dataBar',
      gradient: false,
      cfvo: [{ type: 'min' }, { type: 'max' }],
      color: { argb: 'FF00FF00' },
    }
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ;[2.5, '7', '20%', NaN].forEach((rank) => {
      const rule = { type: 'top10', rank, style: { font: { bold: true } } }
      ws.addConditionalFormatting({ ref: 'A1:A5', rules: [rule] })
    })
    ;[12.5, '10%', NaN].forEach((minLength) => {
      const rule = { ...bar, minLength, maxLength: 87.5 }
      ws.addConditionalFormatting({ ref: 'A1:A5', rules: [rule] })
    })
    const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
    const ranks = [...xml.matchAll(/ rank="(.*?)"/g)].map(([, rank]) => rank)
    expect(ranks).to.deep.equal(['2', '7', '20', '10'])
    ;['<dataBar', '<x14:dataBar'].forEach((tag) => {
      const lengths = `${tag} minLength="(.*?)" maxLength="(.*?)"`
      expect(
        [...xml.matchAll(new RegExp(lengths, 'g'))].map((m) => m.slice(1)),
      ).to.deep.equal([
        ['12', '87'],
        ['10', '87'],
        ['0', '87'],
      ])
    })
  })

  ;[false, true].forEach((date1904) => {
    it(`writes numbers for the dates of a rule, 1904: ${date1904}`, async () => {
      const formulae = [new Date('2024-01-01'), new Date(NaN)]
      const rule = {
        type: 'cellIs',
        operator: 'between',
        formulae,
        style: { font: { bold: true } },
      }
      const wb = new ExcelJS.Workbook()
      wb.properties.date1904 = date1904
      wb.addWorksheet('sheet').addConditionalFormatting({
        ref: 'A1:A5',
        rules: [rule],
      })
      const [{ rules }] = (await saveAndLoad(wb)).worksheets[0]
        .conditionalFormattings
      expect(rules[0].formulae).to.deep.equal([
        date1904 ? '43830' : '45292',
        '#NUM!',
      ])
      expect(rule.formulae).to.equal(formulae)
    })
  })

  // (LibreOffice ignores the page setup if a file has it)
  it('adds no usePrinterDefaults to the page setup of a file', async () => {
    const wb = new ExcelJS.Workbook()
    const pageSetup = { paperSize: 8, orientation: 'landscape' }
    wb.addWorksheet('sheet', { pageSetup })
    const wb2 = await saveAndLoad(wb)
    const xml = (await partsOf(wb2))('xl/worksheets/sheet1.xml')
    expect(xml).to.contain('paperSize="8"')
    expect(xml).to.not.contain('usePrinterDefaults')
  })

  it('can save a workbook twice at the same time', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ;['one', 'two', 'three'].forEach((text, i) => {
      ws.addRow([text]).getCell(1).numFmt = `0.${'0'.repeat(i + 1)}`
    })
    const first = wb.xlsx.writeBuffer()
    ws.getCell('A1').value = 1
    ws.getCell('A1').style = {}
    const second = wb.xlsx.writeBuffer()
    const cells = await Promise.all(
      [first, second].map(async (buffer) => {
        const [ws2] = (await load(await buffer)).worksheets
        return ['A1', 'A2', 'A3'].map((ref) => {
          const { value, numFmt } = ws2.getCell(ref)
          return [value, numFmt]
        })
      }),
    )
    const rest = [
      ['two', '0.00'],
      ['three', '0.000'],
    ]
    expect(cells).to.deep.equal([
      [['one', '0.0'], ...rest],
      [[1, undefined], ...rest],
    ])
  })

  it('takes a negative count of a splice for 0', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.addRows([
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ])
    const valuesOf = () =>
      ws
        .getSheetValues()
        .slice(1)
        .map((row) => row.slice(1))
    const values = valuesOf()
    ws.spliceRows(2, -1)
    ws.spliceColumns(2, -1)
    ws.getRow(1).splice(2, -1)
    expect(valuesOf()).to.deep.equal(values)
    ws.spliceRows(2, -2, [0])
    ws.getRow(1).splice(2, -2, 'x')
    expect(valuesOf()).to.deep.equal([[1, 'x', 2, 3], [0], ...values.slice(1)])
  })

  describe('pivot tables', () => {
    const addPivotTable = (wb = new ExcelJS.Workbook(), unused = []) => {
      const sourceSheet = wb.addWorksheet('source')
      sourceSheet.addRows([
        ['A', 'B', 'C', ...unused],
        ['a', 'x', 1],
        ['b', 'y', 2],
      ])
      const ws = wb.addWorksheet('pivot')
      ws.addPivotTable({
        sourceSheet,
        rows: ['A'],
        columns: ['B'],
        values: ['C'],
        metric: 'sum',
      })
      return { wb, sourceSheet, ws }
    }

    it('have the values that the source has when it is saved', async () => {
      const { wb, sourceSheet } = addPivotTable()
      sourceSheet.addRow(['c', 'z', 3])
      sourceSheet.getCell('A1').value = 'new'
      sourceSheet.getCell('A2').value = 'aa'
      const partOf = await partsOf(wb)
      const xml = partOf('xl/pivotCache/pivotCacheDefinition1.xml')
      expect(
        [...xml.matchAll(/<s v="(.*?)"/g)].map(([, value]) => value),
      ).to.deep.equal(['aa', 'b', 'c', 'x', 'y', 'z'])
    })

    it('have a model that can be cloned', () => {
      const { ws } = addPivotTable()
      const [{ cacheFields }] = structuredClone(ws.model.pivotTables)
      expect(cacheFields[0].sharedItems).to.deep.equal(['a', 'b'])
    })

    // what each field has, and the fields of the rows, columns and values
    const fieldsOf = async (wb) => {
      const partOf = await partsOf(wb)
      const cache = partOf('xl/pivotCache/pivotCacheDefinition1.xml')
      const table = partOf('xl/pivotTables/pivotTable1.xml')
      const names = [...cache.matchAll(/<cacheField name="(.*?)"/g)]
      const items = [...cache.matchAll(/<s v="(.*?)"/g)]
      const used = [...table.matchAll(/(?:<field x|fld)="(\d+)"/g)]
      return [names, items, used].map((list) =>
        list.map(([, value]) => value).join(),
      )
    }

    const CHANGES = {
      'a new first column': [
        (sheet) => sheet.spliceColumns(1, 0, ['new', 5, 6]),
        ['new,A,B,C', 'a,b,x,y', '1,2,3'],
      ],
      'a new last column': [
        (sheet) => (sheet.getColumn(4).values = ['new', 5, 6]),
        ['A,B,C,new', 'a,b,x,y', '0,1,2'],
      ],
      'another name': [
        (sheet) => (sheet.getCell('A1').value = 'new'),
        ['new,B,C', 'a,b,x,y', '0,1,2'],
      ],
      'no rows': [
        (sheet) => sheet.spliceRows(2, 2),
        ['A,B,C', 'a,b,x,y', '0,1,2'],
      ],
      'no headers': [
        (sheet) => sheet.spliceRows(1, 1, []),
        ['A,B,C', 'a,b,x,y', '0,1,2'],
      ],
      'a header less': [
        (sheet) => (sheet.getCell('C1').value = null),
        ['A,B,C', 'a,b,x,y', '0,1,2'],
      ],
      'an empty header': [
        (sheet) => (sheet.getCell('B1').value = ''),
        ['A,B,C', 'a,b,x,y', '0,1,2'],
      ],
      'headers that are objects': [
        (sheet) => {
          sheet.getCell('A1').value = { richText: [{ text: 'new' }] }
          sheet.getCell('B1').value = { text: 'B', hyperlink: '#A1' }
          sheet.getCell('C1').value = { formula: '"C"', result: 'C' }
        },
        ['new,B,C', 'a,b,x,y', '0,1,2'],
      ],
    }
    Object.entries(CHANGES).forEach(([title, [change, expected]]) => {
      it(`follow a source with ${title}`, async () => {
        const { wb, sourceSheet } = addPivotTable()
        change(sourceSheet)
        expect(await fieldsOf(wb)).to.deep.equal(expected)
      })
    })

    it('can lose columns and headers that they do not use', async () => {
      const unused = ['D', 'E', 'F']
      const { wb, sourceSheet } = addPivotTable(undefined, unused)
      sourceSheet.spliceColumns(5, 1)
      expect((await fieldsOf(wb))[0]).to.equal('A,B,C,D,F')
      sourceSheet.getCell('D1').value = null
      expect(await fieldsOf(wb)).to.deep.equal([
        'A,B,C,Column4,F',
        'a,b,x,y',
        '0,1,2',
      ])
    })

    it('need the columns of their fields', async () => {
      const CASES = [
        (sheet) => sheet.spliceColumns(1, 1),
        // (or new could be the other name of A)
        (sheet) => {
          sheet.getCell('A1').value = 'another name'
          sheet.spliceColumns(1, 0, ['new', 5, 6])
        },
      ]
      const errors = CASES.map((change) => {
        const { wb, sourceSheet } = addPivotTable()
        change(sourceSheet)
        return wb.xlsx.writeBuffer().catch((err) => err.message)
      })
      expect(await Promise.all(errors)).to.deep.equal(
        CASES.map(() => 'The header name "A" was not found in source.'),
      )
    })

    it('do not take a column for one that is gone', async () => {
      const { wb, sourceSheet } = addPivotTable()
      // (two without a header, so the last one moves)
      sourceSheet.spliceColumns(2, 1, [null, 'x'], [null, 'y'])
      const error = await wb.xlsx.writeBuffer().catch((e) => e)
      expect(error.message).to.equal(
        'The header name "B" was not found in source.',
      )
    })

    describe('of a copied workbook', () => {
      const cacheOf = async (wb) =>
        (await partsOf(wb))('xl/pivotCache/pivotCacheDefinition1.xml')

      it('read the sheet in the copy', async () => {
        const { wb } = addPivotTable()
        const copy = new ExcelJS.Workbook()
        copy.model = wb.model
        // (or its own model)
        ;[copy, Object.assign(copy, { model: copy.model })].forEach(
          (book, i) => {
            const sheet = book.worksheets[0]
            sheet.name = `new name ${i}`
            sheet.getCell('A2').value = `value ${i}`
          },
        )
        const cache = await cacheOf(copy)
        expect(cache).to.contain('sheet="new name 1"').and.contain('"value 1"')
        const old = await cacheOf(wb)
        expect(old).to.contain('sheet="source"').and.contain('<s v="a"')
      })

      it('find the sheet whatever its number is', async () => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('removed')
        wb.addWorksheet('other')
        const { sourceSheet } = addPivotTable(wb)
        wb.removeWorksheet('removed')
        const { model } = wb
        const copy = new ExcelJS.Workbook()
        copy.model = {
          ...model,
          worksheets: model.worksheets.map((ws, i) => ({ ...ws, id: i + 1 })),
        }
        copy.getWorksheet('source').getCell('A2').value = 'new'
        expect(await cacheOf(copy)).to.contain('<s v="new"')

        // (another one has its number now)
        wb.removeWorksheet(sourceSheet.id)
        wb.addWorksheet('last').getCell('A1').value = 'x'
        copy.model = wb.model
        expect(await cacheOf(copy)).to.contain('sheet="source"')
      })
    })

    it('are saved from a proxy that is new at each read', async () => {
      const wb = inProxy(new ExcelJS.Workbook(), { isNew: true })
      addPivotTable(wb)
      wb.addWorksheet('removed').destroy()
      const partOf = await partsOf(wb)
      expect(partOf('xl/worksheets/_rels/sheet2.xml.rels')).to.include('pivot')
      expect(partOf('xl/worksheets/sheet3.xml')).to.be.undefined()

      wb.removeWorksheet('pivot')
      const { pivotTables } = wb
      expect(pivotTables).to.have.lengthOf(0)
    })

    it('can have fields whose headers are objects', async () => {
      const wb = new ExcelJS.Workbook()
      const sourceSheet = wb.addWorksheet('source')
      const link = { text: 'B', hyperlink: 'https://a.example' }
      sourceSheet.addRows([
        [{ richText: [{ text: 'A' }] }, link, { formula: 'D1', result: 'C' }],
        ['a', 'x', 1],
      ])
      const [rows, columns, values] = [['A'], ['B'], ['C']]
      const model = { sourceSheet, rows, columns, values, metric: 'sum' }
      wb.addWorksheet('pivot').addPivotTable(model)
      expect(await fieldsOf(wb)).to.deep.equal(['A,B,C', 'a,x', '0,1,2'])
    })

    it('belong to one sheet only', async () => {
      const { wb, ws } = addPivotTable()
      wb.addWorksheet('copy').model = { ...ws.model, name: 'copy' }
      const partOf = await partsOf(wb)
      const rels = [2, 3].map((n) =>
        partOf(`xl/worksheets/_rels/sheet${n}.xml.rels`),
      )
      expect(rels[0]).to.contain('pivotTable1.xml')
      expect(rels[1] || '').to.not.contain('pivotTable1.xml')
    })
  })

  it('writes an icon set with an empty list of icons as a plain one', async () => {
    const cfvo = [0, 33, 67].map((value) => ({ type: 'percent', value }))
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').addConditionalFormatting({
      ref: 'A1:A5',
      rules: [{ type: 'iconSet', iconSet: '3Stars', icons: [], cfvo }],
    })
    const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
    expect(xml).to.contain('<x14:iconSet iconSet="3Stars">')
  })

  it('reads the margins of a note in each unit', async () => {
    const wb = new ExcelJS.Workbook()
    const texts = [{ text: 'note', font: { bold: true } }]
    wb.addWorksheet('sheet').getCell('A1').note = { texts }
    const insets = ['.1in,.05in,.1in,.05in', '7.2pt,1.3mm, 0.25cm ,0.13CM']
    const notes = await Promise.all(
      insets.map(async (inset) => {
        const wb2 = await loadEdited(wb, (xml) =>
          xml.replace(/inset="[^"]*"/, `inset="${inset}"`),
        )
        return wb2.worksheets[0].getCell('A1').note.margins.inset
      }),
    )
    expect(notes).to.deep.equal(insets.map(() => [0.25, 0.13, 0.25, 0.13]))
  })

  it('has the text of a link with an error', async () => {
    const wb = new ExcelJS.Workbook()
    const link = { text: { error: '#N/A' }, hyperlink: 'http://a.example/' }
    wb.addWorksheet('sheet').getCell('A1').value = link
    expect((await saveAndLoad(wb)).worksheets[0].getCell('A1').text).to.equal(
      '#N/A',
    )
  })

  it('keeps a width that is the same as the default', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet', { properties: { defaultColWidth: 12 } })
    ws.getColumn(1).width = 12
    const [ws2] = (await saveAndLoad(wb)).worksheets
    expect(ws2.getColumn(1).width).to.equal(12)
  })

  it('loads the notes of a sheet whose buttons have line breaks', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').getCell('A1').note = 'note'
    // (Excel closes none of them)
    const TEXTS = ['a<br>b<BR >c<br/>d', 'a<br></br>b<br> </br >c<br/>d']
    const books = TEXTS.map((text) =>
      loadEdited(wb, (xml, path) =>
        path.endsWith('.vml')
          ? xml.replace('</v:textbox>', `<div>${text}</div></v:textbox>`)
          : xml,
      ),
    )
    ;(await Promise.all(books)).forEach((wb2) => {
      expect(wb2.worksheets[0].getCell('A1').note).to.equal('note')
    })
  })

  // (the parser keeps all that it has read from a part of the text)
  it('reads the notes of a sheet in small parts', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const inset = [0.1, 0.2, 0.3, 0.4]
    const note = {
      texts: [{ font: { bold: true }, text: 'note' }],
      margins: { insetmode: 'custom', inset },
    }
    for (let i = 1; i <= 50; i++) ws.getCell(i, 1).note = note
    const { parseStream } = VmlNotesXform.prototype
    let lengths
    VmlNotesXform.prototype.parseStream = function (parts) {
      lengths = [...parts].map((part) => part.length)
      return parseStream.call(this, parts)
    }
    try {
      const [ws2] = (await saveAndLoad(wb)).worksheets
      for (let i = 1; i <= 50; i++) {
        expect(ws2.getCell(i, 1).note.margins.inset).to.deep.equal(inset)
      }
    } finally {
      delete VmlNotesXform.prototype.parseStream
    }
    expect(lengths.length).to.be.above(1)
    expect(Math.max(...lengths)).to.be.below(20000)
  })

  it('merges new cells of a sheet in a proxy', () => {
    const ws = inProxy(new ExcelJS.Workbook().addWorksheet('sheet'))
    ws.mergeCells('A1:B2')
    ws.mergeCells('D1:D1048576')
    ws.getCell('A1').value = 'a'
    ws.getCell('D1').value = 'd'
    expect(ws.getCell('B2').value).to.equal('a')
    expect(ws.getCell('D9').value).to.equal('d')

    ws.unMergeCells('D1')
    ws.getCell('D10').value = 10
    expect(ws.getCell('D1').value).to.equal('d')
    expect(ws.getCell('B2').value).to.equal('a')
  })

  it('reads a circle of shared formulas in a proxy', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const { findCell } = ws
    let count = 0
    ws.findCell = function find(...args) {
      count++
      if (count > 99) throw new Error('It never ends')
      return findCell.apply(this, args)
    }
    ws.getCell('A1').value = { sharedFormula: 'A2' }
    ws.getCell('A2').value = { sharedFormula: 'A1' }
    const { formula } = inProxy(ws, { isNew: true }).getCell('A1')
    expect(formula).to.be.undefined()
  })

  it('renames a sheet and a table in a proxy', () => {
    const wb = inProxy(new ExcelJS.Workbook())
    const ws = wb.addWorksheet('a')
    ws.getCell('B2').name = 'name'
    ws.name = 'A'
    ws.name = 'b'
    const names = [{ name: 'name', ranges: ['b!$B$2'] }]
    expect(wb.definedNames.model).to.deep.equal(names)

    const columns = [{ name: 'x' }]
    ws.addTable({ name: 'old', ref: 'D1', columns, rows: [[1]] })
    const table = wb.getWorksheet('b').getTable('old')
    table.name = 'Old'
    table.name = 'new'
    expect(ws.getTable('old')).to.be.undefined()
    expect(ws.getTable('new').name).to.equal('new')
    ws.addTable({ name: 'other', ref: 'F1', columns, rows: [[1]] })
    expect(() => {
      ws.getTable('other').name = 'NEW'
    }).to.throw('Table name already exists: NEW')
  })

  it('moves the formulas of a validation in a proxy', async () => {
    const wb = inProxy(new ExcelJS.Workbook())
    const { dataValidations } = wb.addWorksheet('sheet')
    dataValidations.add('A1:A9', { type: 'custom', formulae: ['B1>1'] })
    dataValidations.remove('A1')
    const { add } = dataValidations
    add.call(dataValidations, 'C1:C5000', { type: 'whole', formulae: [1, 2] })
    wb.worksheets[0].getCell('C9').dataValidation = undefined
    const [ws] = (await saveAndLoad(wb)).worksheets
    expect(ws.getCell('A2').dataValidation.formulae).to.deep.equal(['B2>1'])
    const found = ['C8', 'C9', 'C10'].map((a) => ws.getCell(a).dataValidation)
    expect(found.map((dv) => dv?.type)).to.deep.equal(['whole', , 'whole'])
  })

  it('merges and fills a range in small letters', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.addRows([['a', 'b'], ['c'], ['d']])
    ws.mergeCells('c1:d3')
    ws.fillFormula('b2:b3', 'A1&"x"')
    ws.getCell('e1').value = 'e'
    const [ws2] = (await saveAndLoad(wb)).worksheets
    expect(ws2.model.merges).to.deep.equal(['C1:D3'])
    expect(ws2.getColumn(1).values).to.deep.equal([, 'a', 'c', 'd'])
    expect(ws2.getCell('B3').formula).to.equal('A2&"x"')
    expect(ws2.getCell('E1').value).to.equal('e')
  })

  it('streams an image from any kind of bytes', async () => {
    const bytes = Uint8Array.of(1, 2, 3)
    const list = [Buffer.from(bytes), bytes, bytes.buffer]
    const buffers = [...list, bytes.subarray(1), Readable.from([bytes])]
    const files = unzipSync(
      await stream((ws, wb) => {
        buffers.forEach((buffer) => wb.addImage({ buffer, extension: 'png' }))
      }),
    )
    const images = buffers.map((buffer, i) => [
      ...files[`xl/media/image${i}.png`],
    ])
    const all = [...bytes]
    expect(images).to.deep.equal([all, all, all, [2, 3], all])
  })

  describe('rows at the end of a sheet', () => {
    const LAST = 1048576
    const CHANGES = {
      'gets a row': (ws) => ws.addRow(['new']),
      'inserts a row': (ws) => ws.insertRow(1, ['new']),
      'inserts rows in place of one': (ws) => ws.spliceRows(1, 1, [], ['new']),
      'copies the last row': (ws) => ws.duplicateRow(LAST, 1),
      'gets a cell': (ws) => ws.getCell(LAST + 1, 1),
      'gets a merge': (ws) => ws.mergeCells(LAST, 2, LAST + 1, 2),
    }
    Object.entries(CHANGES).forEach(([title, change]) => {
      it(`stay the last ones if the sheet ${title}`, () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.addRow(['first'])
        ws.getCell(LAST, 1).value = 'last'
        expect(() => change(ws)).to.throw(`Row ${LAST + 1} is out of bounds`)
        expect(ws.rowCount).to.equal(LAST)
        expect(ws.getCell('A1').value).to.equal('first')
        expect(ws.getCell(LAST, 1).value).to.equal('last')
        expect(ws.getCell(LAST, 2).isMerged).to.be.false()
      })
    })

    it('give way to a new one if they have no values', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRow(['first'])
      ws.getRow(LAST).height = 20
      expect(ws.addRow(['new']).number).to.equal(2)
      ws.getRow(LAST).height = 20
      ws.insertRow(1, ['top'])
      expect(ws.rowCount).to.equal(3)
    })

    it('give way to a new one, but not the rows before a gap', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRow(['first'])
      ;[2, 3, LAST - 1, LAST].forEach((n) => (ws.getRow(n).height = 20))
      expect(ws.addRow(['new']).number).to.equal(4)
      expect(ws.getRow(2).height).to.equal(20)
      expect(ws.rowCount).to.equal(4)
    })
  })

  it('has the first cell of a table in a file', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const columns = [{ name: 'a' }, { name: 'b' }]
    ws.addTable({ name: 'table', ref: 'B3', columns, rows: [[1, 2]] })
    const [ws2] = (await saveAndLoad(wb)).worksheets
    expect(ws2.getTable('table').ref).to.equal('B3')
  })

  it('gives a new date the default style of a file', async () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('sheet').getCell('A1').value = 1
    const dates = ['General', '0.00', 'yyyy'].map(async (numFmt) => {
      const wb2 = await loadEdited(wb, (xml) =>
        xml
          .replace(
            /<numFmts.*?<\/numFmts>|(?=<fonts)/,
            `<numFmts count="1"><numFmt numFmtId="200" formatCode="${numFmt}"/></numFmts>`,
          )
          .replace(
            /(<cellXfs[^>]*>)<xf .*?\/>/,
            '$1<xf numFmtId="200" fontId="0" fillId="0" borderId="0" applyNumberFormat="1" applyAlignment="1"><alignment wrapText="1"/></xf>',
          ),
      )
      const date = new Date(Date.UTC(2020, 1, 1))
      wb2.worksheets[0].getCell('B1').value = date
      const cell = (await saveAndLoad(wb2)).worksheets[0].getCell('B1')
      expect(cell.value).to.deep.equal(date)
      expect(cell.alignment).to.deep.equal({ wrapText: true })
      return cell.numFmt
    })
    expect(await Promise.all(dates)).to.deep.equal([
      'mm-dd-yy',
      'mm-dd-yy',
      'yyyy',
    ])
  })

  it('has no editAs by default for a picture with a size', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const imageId = wb.addImage({ buffer: Buffer.from('x'), extension: 'png' })
    const EDIT_AS = [undefined, 'oneCell', 'absolute']
    EDIT_AS.forEach((editAs) => {
      const tl = { col: 0, row: 0 }
      ws.addImage(imageId, { tl, ext: { width: 9, height: 9 }, editAs })
    })
    const xml = (await partsOf(wb))('xl/drawings/drawing1.xml')
    expect(xml.match(/<xdr:oneCellAnchor.*?>/g)).to.deep.equal([
      '<xdr:oneCellAnchor>',
      '<xdr:oneCellAnchor>',
      '<xdr:oneCellAnchor editAs="absolute">',
    ])
    const [ws2] = (await saveAndLoad(wb)).worksheets
    expect(ws2.getImages().map(({ range }) => range.editAs)).to.deep.equal([
      'oneCell',
      'oneCell',
      'absolute',
    ])
  })

  it('writes a filter without rows', async () => {
    const add = (ws) => {
      ws.autoFilter = { from: { column: 1 }, to: { row: null, column: 3 } }
    }
    const wb = new ExcelJS.Workbook()
    add(wb.addWorksheet('sheet'))
    ;[await wb.xlsx.writeBuffer(), await stream(add)].forEach((buffer) => {
      expect(sheetOf(buffer)).to.contain('<autoFilter ref="A:C"/>')
    })
  })

  it('saves the picture of a frozen model', async () => {
    const wb = new ExcelJS.Workbook()
    const image = { buffer: Buffer.from('image'), extension: 'png' }
    wb.addWorksheet('sheet').addImage(wb.addImage(image), 'A1:B2')
    const { model } = wb
    model.media.forEach(Object.freeze)
    const copy = new ExcelJS.Workbook()
    copy.model = model
    const wb2 = await saveAndLoad(copy)
    expect(wb2.getImage(0).buffer.toString()).to.equal('image')
  })

  it('gives each table a first cell of its own', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const columns = [{ name: 'x' }]
    ws.addTable({ name: 't', ref: 'B2', columns, rows: [[1]] })
    const { tl } = ws.model.tables[0]
    tl.row += 10
    const { row } = new ExcelJS.Workbook().addWorksheet('other').getCell('B2')
    // (or it is another one in all other specs)
    tl.row -= 10
    expect(row).to.equal(2)
  })

  it('takes a model with a frozen list of columns', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const cols = [
      { min: 2, max: 2, width: 20 },
      { min: 1, max: 1, width: 10 },
    ]
    ws.model = { ...ws.model, cols: Object.freeze(cols) }
    expect([1, 2].map((n) => ws.getColumn(n).width)).to.deep.equal([10, 20])
  })

  // (or a file whose columns go up to the last one takes all memory)
  it('shares the getters of columns', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const gettersOf = (column) =>
      Object.values(Object.getOwnPropertyDescriptors(column))
        .map(({ get }) => get)
        .filter(Boolean)
    const getters = gettersOf(ws.getColumn(1))
    gettersOf(ws.getColumn(2)).forEach((get, i) => {
      expect(get).to.equal(getters[i])
    })
  })

  it('merges cells again after a change', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const merge = (range) => () => ws.mergeCells(range)
    merge('A1:B2')()
    merge('D1:E2')()
    expect(merge('B2:C3')).to.throw('Cannot merge already merged cells')
    ws.unMergeCells('A1')
    merge('B2:C3')()
    expect(merge('A1:B2')).to.throw('Cannot merge already merged cells')
    merge('A3:A4')()
    expect(ws.model.merges).to.have.members(['B2:C3', 'D1:E2', 'A3:A4'])
  })

  // (many programs do so for each merge of the sheet that they copy)
  it('merges cells of a copied sheet again', () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const RANGES = ['A1:B2', 'A4:C4', 'E1:E1048576']
    RANGES.forEach((range) => ws.mergeCells(range))
    ws.getCell('A4').value = 'title'
    const copy = wb.addWorksheet('copy')
    copy.model = { ...ws.model, id: copy.id, name: 'copy' }
    RANGES.forEach((range) => copy.mergeCells(range))
    expect(copy.model.merges).to.have.members(RANGES)
    expect(copy.getCell('C4').value).to.equal('title')

    // or others
    const copy2 = wb.addWorksheet('copy2')
    copy2.model = { ...ws.model, id: copy2.id, name: 'copy2' }
    ;['B2:C2', 'A4:D4', 'E5:F5'].forEach((range) => copy2.mergeCells(range))
    expect(copy2.model.merges).to.have.members(['B2:C2', 'A4:D4', 'E5:F5'])
    expect(copy2.getCell('A2').isMerged).to.be.false()
    expect(() => copy2.mergeCells('F5:F6')).to.throw('already merged')
    expect(() => ws.mergeCells('A2:A3')).to.throw('already merged')
  })

  Object.entries({
    'the document': [new ExcelJS.Workbook(), 2500],
    'a streaming writer': [new ExcelJS.stream.xlsx.WorkbookWriter(), 20000],
  }).forEach(([title, [wb, count]]) => {
    it(`is not slow to splice many rows with merges in ${title}`, function () {
      this.timeout(5000)
      const ws = wb.addWorksheet('sheet')
      for (let n = 1; n <= count; n++) ws.mergeCells(n, 1, n, 3)
      for (let n = 1; n <= count; n++) {
        ws.getRow(n).splice(2, 1)
        ws.mergeCells(n, 5, n, 6)
      }
      expect(ws.getCell(count, 2).master.address).to.equal(`A${count}`)
      expect(ws.getCell(count, 3).isMerged).to.be.false()
    })
  })

  it('merges cells again that a program has taken out of the list', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.mergeCells('A1:C1')
    ws._merges = {}
    ws.mergeCells('A1:C1')
    delete ws._merges.A1
    ws.mergeCells('A1:D2')
    expect(ws.model.merges).to.deep.equal(['A1:D2'])
    expect(ws.getCell('D2').master.address).to.equal('A1')
  })

  it('merges the cells where a merge was before it moved', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    ws.mergeCells('A2:B3')
    ws.insertRow(1, ['new'])
    ws.mergeCells('A2:B2')
    expect(ws.getCell('B2').master.address).to.equal('A2')
    expect(ws.getCell('B4').master.address).to.equal('A3')

    ws.mergeCells('D1:E1')
    ws.spliceColumns(4, 2)
    ws.mergeCells('D1:E1')
    expect(ws.getCell('E1').master.address).to.equal('D1')
  })

  it('merges only the cells it should where another merge has moved to', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.mergeCells('A2:C2')
    ws.mergeCells('A3:C4')
    ws.insertRows(1, [['new'], ['new']])
    ws.mergeCells('B4:B5')

    const wb2 = await saveAndLoad(wb)
    expect(wb2.getWorksheet('sheet').model.merges).to.deep.equal(['B4:B5'])
  })

  it('merges no cells beside those that a merge has lost', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const throws = (range) => {
      expect(() => ws.mergeCells(range)).to.throw(
        'Cannot merge already merged cells',
      )
    }
    ws.mergeCells('A1:A3')
    ws.getRow(2).values = ['own']
    throws('A2:B2')

    ws.mergeCells('F10:H11')
    ws.spliceColumns(4, 0, ['new'])
    throws('D11:F12')
  })

  it('merges a cell that gets the model of a merged one', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.mergeCells('B2:C3')
    ws.getCell('B2').value = 'title'
    const copy = wb.addWorksheet('copy')
    ws.eachRow((row, n) => {
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        copy.getCell(n, col).model = cell.model
      })
    })
    ws.getRow(3).eachCell((cell, col) => {
      copy.getCell(8, col + 1).model = cell.model
    })
    expect(copy.getCell('C3').value).to.equal('title')
    // (at another place there can be another merge, or cells with values)
    expect(copy.getCell('D8').isMerged).to.be.false()
    copy.getCell('D2').model = ws.getCell('C3').model
    copy.mergeCells('B2:C3')
    const wb2 = await saveAndLoad(wb)
    expect(wb2.getWorksheet('copy').model.merges).to.deep.equal(['B2:C3'])

    const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
    const cell = writer.addWorksheet('sheet').getCell('C3')
    cell.model = ws.getCell('C3').model
    expect(cell.isMerged).to.be.false()
  })

  describe('shared formulas', () => {
    // the formulas of a sheet, which are the same in its file and after a load
    const allFormulasOf = async (ws) => {
      const list = (sheet) => {
        const formulas = {}
        sheet.eachRow((row) => {
          row.eachCell(({ address, formula }) => {
            if (formula) formulas[address] = formula
          })
        })
        return formulas
      }
      const formulas = list(ws)
      const wb = ws.workbook
      const n = wb.worksheets.findIndex(({ name }) => name === ws.name) + 1
      const xml = (await partsOf(wb))(`xl/worksheets/sheet${n}.xml`)
      expect(formulasIn(xml)).to.deep.equal(formulas)
      const ws2 = (await saveAndLoad(wb)).getWorksheet(ws.name)
      expect(list(ws2)).to.deep.equal(formulas)
      return formulas
    }

    // those of a column
    const formulasOf = async (ws, col = 2) => {
      await allFormulasOf(ws)
      return Array.from(
        { length: ws.rowCount },
        (none, i) => ws.getCell(i + 1, col).formula,
      )
    }

    const fill = () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.addRows([[1], [2], [3], [4]])
      ws.fillFormula('B1:B4', 'A1*2', [2, 4, 6, 8])
      return ws
    }

    it('keep their text if the numbers of a splice are text', async () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.fillFormula('B2:F2', 'A1*2')
      ws.getRow(2).splice('2', '1')
      expect(await allFormulasOf(ws)).to.deep.equal({
        B2: 'B1*2',
        C2: 'C1*2',
        D2: 'D1*2',
        E2: 'E1*2',
      })
    })

    it('keep their text if a value changes them in a splice', async () => {
      const ws = fill()
      const other = ws.workbook.addWorksheet('other')
      // a getter of each value that is inserted
      const change = (value) => ({
        get richText() {
          ws.getCell('B1').value = value
          return [{ text: 'x' }]
        },
      })
      other.addRow([1, 2, 3])
      other.spliceRows(1, 0, [change(5)])
      ws.fillFormula('B1:B4', 'A1*2')
      other.getRow(2).splice(1, 0, change(6))
      ws.fillFormula('B1:B4', 'A1*2')
      other.spliceColumns(1, 0, [change(7)])
      expect(await formulasOf(ws)).to.deep.equal([
        undefined,
        'A2*2',
        'A3*2',
        'A4*2',
      ])
    })

    it('keep their text in copied rows', async () => {
      const ws = fill()
      const copy = ws.workbook.addWorksheet('copy')
      ;[1, 2].forEach((n) => {
        copy.getRow(n + 2).model = { ...ws.getRow(n).model, number: n + 2 }
        ws.getRow(n + 5).model = { ...ws.getRow(n + 1).model, number: n + 5 }
      })
      expect(copy.getCell('B3').value.ref).to.equal('B3:B6')
      expect(copy.getCell('B4').value.formula).to.equal('A2*2')
      expect(await formulasOf(copy)).to.deep.equal([, , 'A1*2', 'A2*2'])
      expect(await formulasOf(ws)).to.deep.equal([
        ...['A1*2', 'A2*2', 'A3*2', 'A4*2'],
        ...[, 'A2*2', 'A3*2'],
      ])
    })

    it('keep their text in rows that are copied from the last one up', async () => {
      const ws = fill()
      const copy = ws.workbook.addWorksheet('copy')
      ;[4, 3, 2, 1].forEach((n) => {
        copy.getRow(n + 2).model = { ...ws.getRow(n).model, number: n + 2 }
      })
      expect(await formulasOf(copy)).to.deep.equal([, , 'A1*2', ...REST])
    })

    // the models can also be no longer those of the cells
    const WAYS_TO_COPY = {
      'its model': (model) => model,
      'a copy of its model': cloneDeep,
    }
    const COPIES = {
      'a row': (ws, copyOf) => {
        ws.getRow(5).model = { ...copyOf(ws.getRow(2).model), number: 5 }
      },
      cells: (ws, copyOf) => {
        ;['B', 'C', 'D'].forEach((letter) => {
          const { model } = ws.getCell(`${letter}2`)
          ws.getCell(`${letter}5`).model = copyOf(model)
        })
      },
    }
    const MOVES = {
      'a new row': [(ws) => ws.insertRow(4, ['new']), 6],
      'a row less': [(ws) => ws.spliceRows(3, 1), 4],
      'a copy of a row': [(ws) => ws.duplicateRow(3, 1, true), 6],
    }
    Object.entries(COPIES).forEach(([title, copy]) => {
      Object.entries(WAYS_TO_COPY).forEach(([way, copyOf]) => {
        Object.entries(MOVES).forEach(([above, [move, row]]) => {
          it(`stay in ${title} copied by ${way} with ${above} above`, async () => {
            const ws = new ExcelJS.Workbook().addWorksheet('sheet')
            ws.fillFormula('B2:D2', 'A2*2')
            copy(ws, copyOf)
            move(ws)
            expect(await allFormulasOf(ws)).to.deep.equal({
              ...{ B2: 'A2*2', C2: 'B2*2', D2: 'C2*2' },
              ...{ [`B${row}`]: 'A2*2', [`C${row}`]: 'B2*2' },
              [`D${row}`]: 'C2*2',
            })
          })
        })
      })
    })

    const REST = ['A2*2', 'A3*2', 'A4*2']
    const CHANGES = {
      'a value': (ws) => (ws.getCell('B1').value = 7),
      'the model of a cell': (ws) =>
        (ws.getCell('B1').model = ws.getCell('A1').model),
      'the values of its row': (ws) => (ws.getRow(1).values = [1, 7]),
      'the model of its row': (ws) =>
        (ws.getRow(1).model = { number: 1, cells: [] }),
      'the values of its column': (ws) => (ws.getColumn(2).values = [7]),
      'a merge': (ws) => ws.mergeCells('A1:B1'),
    }
    Object.entries(CHANGES).forEach(([title, change]) => {
      it(`stay in the other cells if the first one gets ${title}`, async () => {
        const ws = fill()
        // (a save numbers them)
        await formulasOf(ws)
        change(ws)
        ws.fillFormula('D1:D4', 'A1+100')
        expect(await formulasOf(ws)).to.deep.equal([undefined, ...REST])
      })

      it(`stay without a range if the first one gets ${title}`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.addRows([[1], [2], [3], [4]])
        ws.getCell('B1').value = { formula: 'A1*2' }
        ;['B1', 'b1', '$B$1'].forEach((sharedFormula, i) => {
          ws.getCell(i + 2, 2).value = { sharedFormula }
        })
        expect(await formulasOf(ws)).to.deep.equal(['A1*2', ...REST])
        change(ws)
        expect(await formulasOf(ws)).to.deep.equal([undefined, ...REST])
      })
    })

    const SPLICES = [
      [[1, 1], { A1: 'B5+1', B1: 'C5+1', C1: 'D5+1' }],
      [[2, 1], { B1: 'C5+1', C1: 'D5+1' }],
      [[2, 2, 'x'], { C1: 'D5+1' }],
      [[1, 0, 'x'], { C1: 'B5+1', D1: 'C5+1', E1: 'D5+1' }],
      [[2, 0, 'x', 'y'], { D1: 'B5+1', E1: 'C5+1', F1: 'D5+1' }],
      // the first cell stays
      [[3, 1], { B1: 'B5+1', C1: 'D5+1' }],
      [[3, 0, 'x'], { B1: 'B5+1', D1: 'C5+1', E1: 'D5+1' }],
    ]
    SPLICES.forEach(([args, expected]) => {
      it(`keep their text in a row after splice(${args})`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.fillFormula('B1:D2', 'B5+1')
        ws.getRow(1).splice(...args)
        expect(await allFormulasOf(ws)).to.deep.equal({
          ...expected,
          ...{ B2: 'B6+1', C2: 'C6+1', D2: 'D6+1' },
        })
      })

      it(`keep their text in the last row after splice(${args})`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.fillFormula('B1:D2', 'B4+1')
        ws.getRow(2).splice(...args)
        const entries = Object.entries(expected).map(([address, text]) => [
          address.replace('1', '2'),
          text,
        ])
        expect(await allFormulasOf(ws)).to.deep.equal({
          ...{ B1: 'B4+1', C1: 'C4+1', D1: 'D4+1' },
          ...Object.fromEntries(entries),
        })
      })
    })

    const WAYS = {
      values: (row, change) => {
        const { values } = row
        change(values)
        row.values = values
      },
      model: (row, change) => {
        const { values } = row
        change(values)
        const cells = values.map((value, col) => ({
          address: `${'-ABCD'[col]}${row.number}`,
          type: Enums.ValueType.Formula,
          ...value,
        }))
        row.model = { number: row.number, cells: cells.filter(Boolean) }
      },
    }
    Object.entries(WAYS).forEach(([way, set]) => {
      it(`take cells that come with the ${way} of a row`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.fillFormula('A1:B1', 'X1+1')
        set(ws.getRow(1), (values) => {
          values[3] = { sharedFormula: 'A1' }
        })
        const formulas = { A1: 'X1+1', B1: 'Y1+1', C1: 'Z1+1' }
        expect(await allFormulasOf(ws)).to.deep.equal(formulas)
        ws.getCell('A1').value = 5
        delete formulas.A1
        expect(await allFormulasOf(ws)).to.deep.equal(formulas)
      })

      it(`are those of the ${way} in a new row`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.fillFormula('A1:B3', 'F1')
        ws.fillFormula('B1:B3', 'SUM(H1:H9)')
        set(ws.getRow(1), (values) => {
          values[1] = { formula: 'Z9', ref: 'A1:A2', shareType: 'shared' }
          values[2] = { sharedFormula: 'A1' }
        })
        expect(await allFormulasOf(ws)).to.deep.equal({
          ...{ A1: 'Z9', B1: 'AA9', A2: 'Z10', B2: 'SUM(H2:H10)' },
          ...{ A3: 'F3', B3: 'SUM(H3:H11)' },
        })
      })
    })

    it('can be set before their first cell', async () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.getCell('A2').value = { sharedFormula: 'A1' }
      ws.getCell('A1').value = { formula: 'B1' }
      expect(await allFormulasOf(ws)).to.deep.equal({ A1: 'B1', A2: 'B2' })
      ws.getCell('A1').value = 5
      expect(await allFormulasOf(ws)).to.deep.equal({ A2: 'B2' })
    })

    it('keep their text when the first one gets the value of another', async () => {
      const ws = fill()
      ws.getCell('B1').value = ws.getCell('B3').value
      expect(await formulasOf(ws)).to.deep.equal(['A1*2', ...REST])
    })

    it('keep their text in a clone of the sheet', async () => {
      const ws = fill()
      const [clone] = cloneDeep(ws.workbook).worksheets
      clone.getCell('B1').value = 5
      expect(await formulasOf(clone)).to.deep.equal([undefined, ...REST])
      expect(await formulasOf(ws)).to.deep.equal(['A1*2', ...REST])
    })

    it('stay below a merge in a file that covers the first one', async () => {
      const wb = fill().workbook
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(
          '</sheetData>',
          '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>',
        ),
      )
      const [ws] = wb2.worksheets
      expect(await formulasOf(ws)).to.deep.equal([undefined, ...REST])
    })

    it('take the last one of cells with the same address', async () => {
      const wb = fill().workbook
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(/<c r="B1">.*?<\/c>/, '$&<c r="B1"><f>A1*7</f></c>'),
      )
      const [ws] = wb2.worksheets
      const formulas = ['A1*7', 'A2*7', 'A3*7', 'A4*7']
      expect(await formulasOf(ws)).to.deep.equal(formulas)
    })

    it('load with a range that is too large', async () => {
      const wb = await loadEdited(fill().workbook, (xml) =>
        xml.replace('ref="B1:B4"', 'ref="B1:XFE4"'),
      )
      const [ws] = wb.worksheets
      expect(await formulasOf(ws)).to.deep.equal(['A1*2', ...REST])
      ws.getCell('B1').value = 7
      expect(await formulasOf(ws)).to.deep.equal([undefined, ...REST])
    })

    it('are not slow to follow a new first cell', () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.fillFormula('A1:A40000', 'B1*2')
      const cell = ws.getCell('A1')
      for (let result = 0; result < 1000; result++) {
        cell.value = { ...cell.value, result }
      }
      expect(ws.getCell('A40000').formula).to.equal('B40000*2')
    })

    it('are not slow to load below merged cells', async function () {
      this.timeout(5000)
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      const n = 15000
      for (let row = 1; row <= n; row++) {
        const ref = `B${row}:B${n}`
        ws.getCell(row, 2).value = { formula: 'A1', shareType: 'shared', ref }
      }
      const merges = Array.from(
        { length: n },
        (none, i) => `<mergeCell ref="A${i + 1}:B${i + 1}"/>`,
      )
      const wb2 = await loadEdited(wb, (xml) =>
        xml.replace(
          '</sheetData>',
          `</sheetData><mergeCells>${merges.join('')}</mergeCells>`,
        ),
      )
      expect(wb2.worksheets[0].getCell('B2').master.address).to.equal('A2')
    })

    const SHEET_SPLICES = {
      'a row above them': [(ws) => ws.insertRow(1, ['x']), [, 'A1*2', ...REST]],
      'a row with the same formula': [
        (ws, rest) => ws.insertRow(1, [0, { formula: `A1*2${rest}` }]),
        ['A1*2', 'A1*2', 'A3*2', 'A4*2', 'A5*2'],
      ],
      'a row with another formula': [
        (ws) => ws.insertRow(1, [0, { formula: 'A1*3' }]),
        ['A1*3', 'A1*2', ...REST],
      ],
      'a row between them': [
        (ws) => ws.insertRow(3, ['x']),
        ['A1*2', 'A2*2', , 'A4*2', 'A5*2'],
      ],
      'two rows for the first one': [
        (ws) => ws.spliceRows(1, 1, ['x'], ['y']),
        [, , ...REST],
      ],
      'no row for the first one': [(ws) => ws.spliceRows(1, 1), REST],
      'no rows for the first two': [(ws) => ws.spliceRows(1, 2), REST.slice(1)],
      'a column before them': [
        (ws) => ws.spliceColumns(2, 0, ['x']),
        ['A1*2', ...REST],
        3,
      ],
      'no column before them': [
        (ws) => ws.spliceColumns(1, 1),
        ['A1*2', ...REST],
        1,
      ],
    }
    Object.entries(SHEET_SPLICES).forEach(
      ([title, [change, expected, col]]) => {
        // (of a long one, not each cell gets its own text)
        ;['', `+${'0+'.repeat(100)}0`].forEach((rest) => {
          const kind = rest ? 'long' : 'short'
          it(`stay in a splice with ${title}, ${kind} text`, async () => {
            const ws = new ExcelJS.Workbook().addWorksheet('sheet')
            ws.addRows([[1], [2], [3], [4]])
            ws.fillFormula('B1:B4', `A1*2${rest}`)
            change(ws, rest)
            const formulas = await formulasOf(ws, col)
            const texts = formulas.map((text) => text?.replace(rest, ''))
            expect(texts).to.deep.equal([...expected])
          })
        })
      },
    )

    // (a small file can have a long one for very many cells)
    const LONG_ONES = {
      'the first one gets a value': [
        (ws) => {
          ws.getCell('B1').value = 7
        },
        1,
      ],
      'the first one is in a merge of the file': [
        async (ws) => {
          const merge = '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>'
          const wb = await loadEdited(ws.workbook, (xml) =>
            xml.replace('</sheetData>', `$&${merge}`),
          )
          return wb.worksheets[0]
        },
        1,
      ],
      'the first one is removed': [(ws) => ws.getRow(1).splice(2, 1), 1],
      'they move': [(ws) => ws.getRow(1).splice(1, 0, 'x'), 0],
      'their row is copied': [
        (ws) => {
          ws.getRow(2).model = { ...ws.getRow(1).model, number: 2 }
        },
        0,
      ],
    }
    Object.entries(LONG_ONES).forEach(([title, [change, nGone]]) => {
      it(`have few copies of a long text when ${title}`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.fillFormula('B1:OK1', `${'A1+'.repeat(300)}1`)
        const expected = Object.values(await allFormulasOf(ws)).slice(nGone)
        const result = await change(ws)
        const ws2 = result?.workbook ? result : ws
        const formulas = Object.values(await allFormulasOf(ws2))
        expect([...new Set(formulas)]).to.deep.equal(expected)
        const xml = (await partsOf(ws2.workbook))('xl/worksheets/sheet1.xml')
        expect(xml.match(/<\/f>/g).length).to.be.below(5)
      })
    })

    // (a long one is not kept in the same way)
    const LENGTHS = { short: '', long: '+0'.repeat(60) }
    Object.entries(LENGTHS).forEach(([length, rest]) => {
      const fillWith = () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.addRows([[1], [2], [3], [4], [5]])
        ws.fillFormula('B1:C5', `A1*2${rest}`)
        return ws
      }
      const textsOf = async (ws, col) => {
        const formulas = await formulasOf(ws, col)
        return formulas.map((text) => text?.replace(rest, ''))
      }
      const REVERSE = ['A5*2', 'A4*2', 'A3*2', 'A2*2', 'A1*2']
      const numbers = [5, 4, 3, 2, 1]

      const SORTS = {
        'models of rows': (ws) => {
          const models = numbers.map((n) => ws.getRow(n).model)
          models.forEach((model, i) => {
            ws.getRow(i + 1).model = { ...model, number: i + 1 }
          })
        },
        'models of cells': (ws) => {
          const models = numbers.map((n) => ws.getCell(n, 2).model)
          models.forEach((model, i) => {
            ws.getCell(i + 1, 2).model = model
          })
        },
      }
      Object.entries(SORTS).forEach(([what, sort]) => {
        it(`can be sorted by ${what} if they are ${length}`, async () => {
          const ws = fillWith()
          sort(ws)
          expect(await textsOf(ws)).to.deep.equal(REVERSE)
        })
      })

      it(`keep their text in the model of a cell if they are ${length}`, () => {
        const ws = fillWith()
        const { model } = ws.getCell('B3')
        ws.insertRow(1, ['new'])
        ws.getCell('B1').model = model
        expect(ws.getCell('B1').formula).to.equal(`A3*2${rest}`)
      })

      it(`can be cleared and filled again if they are ${length}`, async () => {
        const ws = fillWith()
        const rows = [5, 2, 4].map((n) => ws.getRow(n).values)
        ws.spliceRows(1, 5)
        ws.addRows(rows)
        const copy = ws.workbook.addWorksheet('copy')
        copy.addRows(rows)
        // the values are for the place that they come to
        const expected = ['A1*2', 'A2*2', 'A3*2']
        expect(await textsOf(ws)).to.deep.equal(expected)
        expect(await textsOf(copy)).to.deep.equal(expected)
        expect((await textsOf(copy, 3))[2]).to.equal('B3*2')
      })

      it(`change alone once they have moved if they are ${length}`, async () => {
        const ws = fillWith()
        ws.spliceRows(1, 1)
        ws.getCell('B1').value = { formula: `C1${rest}` }
        const expected = ['C1', 'A3*2', 'A4*2', 'A5*2']
        expect(await textsOf(ws)).to.deep.equal(expected)
      })

      it(`stay lost for the cells that share them if they are ${length}`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        const formula = `A1${rest}`
        ws.getCell('B1').value = { formula, shareType: 'shared', ref: 'A1:C3' }
        const share = (cells, sharedFormula) =>
          cells.forEach((address) => {
            ws.getCell(address).value = { sharedFormula }
          })
        share(['C1', 'A2'], 'B1')
        ws.getCell('B1').value = 5
        share(['B2', 'B3'], 'A2')
        const [C1, lost] = ['B1', '#REF!'].map((text) => `${text}${rest}`)
        await ws.workbook.xlsx.writeBuffer()
        expect(await allFormulasOf(ws)).to.deep.equal({
          ...{ C1, A2: lost, B2: lost, B3: lost },
        })
        const xml = sheetOf(await ws.workbook.xlsx.writeBuffer())
        expect(xml.match(/<\/f>/g)).to.have.lengthOf(2)
      })

      it(`come back as they were read, also after a save, if they are ${length}`, async () => {
        const ws = fillWith()
        const { model } = ws.getCell('B2')
        ws.getCell('B1').value = { formula: `A1*3${rest}` }
        await ws.workbook.xlsx.writeBuffer()
        ws.getCell('B2').value = { formula: `A1*4${rest}` }
        ws.getCell('B2').model = model
        expect((await textsOf(ws)).slice(0, 3)).to.deep.equal([
          ...['A1*3', 'A2*2', 'A3*3'],
        ])
      })

      it(`don't lose references of others if they are ${length}`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.getCell('D11').value = { formula: `D1*5${rest}` }
        ;['D7', 'D12', 'D13', 'D14'].forEach((address) => {
          ws.getCell(address).value = { sharedFormula: 'D11' }
        })
        ws.insertRow(7, ['new'])
        const texts = (await textsOf(ws, 4)).slice(7)
        expect(texts[0]).to.equal('#REF!*5')
        const rest4 = ['D1*5', 'D2*5', 'D3*5', 'D4*5']
        expect(texts.slice(-4)).to.deep.equal(rest4)
      })
    })

    // (with 12 properties, each takes twice the memory)
    it('have models that a save does not make larger', async () => {
      const ws = (await saveAndLoad(fill().workbook)).worksheets[0]
      await ws.workbook.xlsx.writeBuffer()
      const { model } = ws.getCell('B2')._value
      expect(Reflect.ownKeys(model).length).to.be.below(12)
    })

    // What moves to or from a merged cell is the value of the first one
    const IN_MERGES = {
      'a new cell in a merge': [
        'A1:C1',
        'A1:A2',
        (ws) => ws.getRow(2).splice(1, 0, 'x'),
      ],
      'a new cell in merged columns': [
        'A1:D1',
        'A:A',
        (ws) => ws.getRow(2).splice(1, 0, 'x'),
      ],
      'a cell of merged columns less': [
        'B1:B3',
        'A:A',
        (ws) => ws.getRow(2).splice(1, 1),
      ],
      'no first column': ['A1:C3', 'A1:B1', (ws) => ws.spliceColumns(1, 1)],
      'no second column': ['A1:C3', 'A1:B2', (ws) => ws.spliceColumns(2, 1)],
      'no column beside merged rows': [
        'B1:B3',
        'A1:A2',
        (ws) => ws.spliceColumns(1, 1),
      ],
      'a new column': ['C3:F6', 'D4:F6', (ws) => ws.spliceColumns(3, 0, ['x'])],
      'one row for two': ['A1:C3', 'A2:B3', (ws) => ws.spliceRows(1, 2, ['x'])],
    }
    Object.entries(IN_MERGES).forEach(([title, [range, merge, splice]]) => {
      it(`stay valid beside merged cells with ${title}`, async () => {
        const ws = new ExcelJS.Workbook().addWorksheet('sheet')
        ws.fillFormula(range, 'K20*2')
        ws.mergeCells(merge)
        splice(ws)
        expect(await allFormulasOf(ws)).to.not.be.empty()
      })
    })

    const BESIDE_MERGES = {
      'a new row above them': [
        ['A1:A6', 'B1*2', 'A4:A5'],
        (ws) => ws.insertRow(2, []),
        { A1: 'B1*2', A3: 'B3*2', A4: 'B4*2', A5: 'B5*2', A7: 'B7*2' },
      ],
      'a new row in those of the first one': [
        ['A1:A6', 'B1*2', 'A1:A2', 'A4:A5'],
        (ws) => ws.insertRow(2, []),
        { A1: 'B1*2', A4: 'B4*2', A5: 'B5*2', A7: 'B7*2' },
      ],
      'a new row after other values in a column': [
        ['B1:B6', 'C1*2', 'B4:B5'],
        (ws) => {
          ws.spliceColumns(1, 1, ['x'])
          ws.insertRow(2, [])
        },
        { B1: 'C1*2', B3: 'C3*2', B4: 'C4*2', B5: 'C5*2', B7: 'C7*2' },
      ],
      'a new column': [
        ['B1:E1', 'B2*2', 'F1:G1'],
        (ws) => ws.spliceColumns(3, 0, []),
        { B1: 'B2*2', D1: 'D2*2', E1: 'E2*2', F1: 'F2*2' },
      ],
    }
    Object.entries(BESIDE_MERGES).forEach(
      ([title, [args, splice, formulas]]) => {
        it(`refer to their place beside merged cells with ${title}`, async () => {
          const [range, formula, ...merges] = args
          const ws = new ExcelJS.Workbook().addWorksheet('sheet')
          ws.fillFormula(range, formula)
          merges.forEach((merge) => ws.mergeCells(merge))
          splice(ws)
          expect(await allFormulasOf(ws)).to.deep.equal(formulas)
        })
      },
    )

    it('share a long text with the ones below and beside only', async () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.fillFormula('B1:D4', `A1*2${'+0'.repeat(60)}`)
      ws.getCell('B1').value = 5
      const formulas = await allFormulasOf(ws)
      expect(Object.keys(formulas)).to.have.length(11)
      expect(formulas.B2).to.match(/^A2\*2/)
      const xml = (await partsOf(ws.workbook))('xl/worksheets/sheet1.xml')
      expect(xml.match(/\*2/g)).to.have.length(2)
    })

    it('keep their text if the first one changes after a splice', async () => {
      const ws = fill()
      ws.spliceRows(4, 1)
      ws.getCell('B1').value = 7
      expect(await formulasOf(ws)).to.deep.equal([undefined, 'A2*2', 'A3*2'])
    })

    it('leave a model that a program has kept as it was', async () => {
      const ws = fill()
      const wb = ws.workbook
      const { model } = wb
      ws.getCell('B1').value = { formula: 'A1*3' }
      ws.getCell('B1').value = 0
      wb.model = model
      const formulas = await formulasOf(wb.worksheets[0])
      expect(formulas).to.deep.equal(['A1*2', ...REST])
    })

    it('can get cells beyond their range', async () => {
      const ws = fill()
      ws.duplicateRow(4, 1)
      ws.getCell('C4').value = { sharedFormula: 'B1' }
      expect(await allFormulasOf(ws)).to.deep.equal({
        ...{ B1: 'A1*2', B2: 'A2*2', B3: 'A3*2' },
        ...{ B4: 'A4*2', B5: 'A5*2', C4: 'B4*2' },
      })
    })

    it('stay in copies of a row over a merge', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.fillFormula('B1:B2', 'A1*2')
      ws.mergeCells('B3:C5')
      ws.duplicateRow(2, 2, false)
      const [ws2] = (await saveAndLoad(wb)).worksheets
      expect(ws2.getCell('B4').formula).to.equal('A4*2')
      expect(ws2.model.merges).to.deep.equal(['B3:C3'])
    })

    it('stay below a copy of a row with merged cells', async () => {
      const ws = new ExcelJS.Workbook().addWorksheet('sheet')
      ws.mergeCells('A1:B1')
      ws.getCell('A1').value = { formula: 'K1+3' }
      ws.fillFormula('B2:B4', 'K2*2')
      ws.duplicateRow(1, 1)
      expect(await allFormulasOf(ws)).to.deep.equal({
        ...{ A1: 'K1+3', A2: 'K1+3', B3: 'K3*2', B4: 'K4*2' },
      })
    })

    it('can be the values of a new column', async () => {
      const ws = fill()
      const values = [1, 2, 3, 4].map((n) => ws.getCell(n, 2).value)
      ws.spliceColumns(3, 0, values)
      expect(await formulasOf(ws)).to.deep.equal(['A1*2', ...REST])
      expect((await formulasOf(ws, 3))[0]).to.equal('A1*2')
    })

    it('give way to an array formula', async () => {
      const ws = fill()
      const formula = 'SUM(A1:A4*2)'
      ws.getCell('B1').value = { formula, shareType: 'array' }
      expect((await formulasOf(ws))[0]).to.equal(formula)
      const xml = (await partsOf(ws.workbook))('xl/worksheets/sheet1.xml')
      expect(xml).to.contain(`<c r="B1"><f t="array" ref="B1">${formula}</f>`)
    })

    it('follow a new formula of the first cell in its range', async () => {
      const ws = fill()
      ws.fillFormula('B1:B2', 'A1*3')
      expect(await formulasOf(ws)).to.deep.equal([
        ...['A1*3', 'A2*3', 'A3*2', 'A4*2'],
      ])
      ws.getCell('B1').value = { formula: 'A1*4' }
      expect(await formulasOf(ws)).to.deep.equal([
        ...['A1*4', 'A2*4', 'A3*2', 'A4*2'],
      ])
      ws.getCell('B1').value = 7
      expect(await formulasOf(ws)).to.deep.equal([
        ...[undefined, 'A2*4', 'A3*2', 'A4*2'],
      ])
    })

    it('do not come from another one at the place of a copy', async () => {
      const ws = fill()
      ws.fillFormula('B6:B9', 'A1*5')
      ws.getCell('B8').model = ws.getCell('B3').model
      expect((await formulasOf(ws))[7]).to.equal('A3*2')
    })
  })

  describe('an array formula', () => {
    ;['', '+0'.repeat(60)].forEach((rest) => {
      const kind = rest ? 'long' : 'short'
      // (it is what a formula has without a type)
      it(`is none with the type "normal", ${kind} text`, async () => {
        const formula = `A1*2${rest}`
        const fill = (ws) => {
          ws.getCell('B1').value = { formula, shareType: 'normal' }
        }
        const wb = new ExcelJS.Workbook()
        fill(wb.addWorksheet('sheet'))
        const wb2 = await loadEdited(wb, (xml) =>
          xml.replace('<f>', '<f t="normal">'),
        )
        expect(wb2.worksheets[0].getCell('B1').value.shareType).to.equal(
          'normal',
        )
        const buffers = [
          await stream(fill),
          await wb.xlsx.writeBuffer(),
          await wb2.xlsx.writeBuffer(),
        ]
        buffers.forEach((buffer) => {
          expect(sheetOf(buffer)).to.contain(`<f>${formula}</f>`)
        })
      })
    })

    const MOVES = {
      'a new row above': [(ws) => ws.insertRow(1, ['x']), 'C3:C4'],
      'a row less above': [(ws) => ws.spliceRows(1, 1), 'C1:C2'],
      'a new column before it': [
        (ws) => ws.spliceColumns(1, 0, ['x']),
        'D2:D3',
      ],
      'a new cell before it': [(ws) => ws.getRow(2).splice(1, 0, 'x'), 'D2:D3'],
      'a copy of its value': [
        (ws) => {
          ws.getCell('E7').value = ws.getCell('C2').value
          ws.getCell('C2').value = null
        },
        'E7:E8',
      ],
      'a copy of its model further up': [
        (ws) => {
          ws.spliceRows(1, 0, [], [])
          ws.getCell('C1').model = ws.getCell('C4').model
          ws.getCell('C4').value = null
        },
        'C1:C2',
      ],
      'its own range': [() => {}, 'C2:C3'],
      'a range in small letters': [
        (ws) => {
          ws.getCell('C2').value = {
            ...ws.getCell('C2').value,
            ref: '$c$2:$c$3',
          }
        },
        'C2:C3',
      ],
    }
    Object.entries(MOVES).forEach(([title, [move, range]]) => {
      it(`has the range that starts at its cell with ${title}`, async () => {
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        ws.addRows([[1], [2]])
        const formula = 'A1:A2*2'
        ws.getCell('C2').value = { formula, shareType: 'array', ref: 'C2:C3' }
        move(ws)
        const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
        const [first] = range.split(':')
        expect(xml.match(/<c r="\w+"><f .*?<\/f>/g)).to.deep.equal([
          `<c r="${first}"><f t="array" ref="${range}">${formula}</f>`,
        ])
      })
    })
  })

  it('copies an array formula with its row if it has only that', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.fillFormula('A1:A3', 'D1:D3*2', [2, 4, 6], 'array')
    ws.fillFormula('B1:C1', 'D1:E1*2', [2, 4], 'array')
    ws.getCell('A4').value = 'x'
    ws.duplicateRow(1)
    expect(ws.getCell('A2').value).to.equal(2)
    const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
    expect(xml.match(/<c r="\w+"><f .*?<\/f>/g)).to.deep.equal([
      '<c r="A1"><f t="array" ref="A1:A3">D1:D3*2</f>',
      '<c r="B1"><f t="array" ref="B1:C1">D1:E1*2</f>',
      '<c r="B2"><f t="array" ref="B2:C2">D1:E1*2</f>',
    ])
  })

  describe('a link with a formula', () => {
    const hyperlink = 'https://example.com'
    const PLAIN = ['<f>B2</f>', '<f>B3</f>']
    const SHARED = [
      '<f t="shared" ref="A2:A3" si="0">B2</f>',
      '<f t="shared" si="0"/>',
    ]
    const insertCell = (ws) => ws.getRow(3).splice(1, 0, 'x')
    const MOVES = {
      'a new row': [PLAIN, (ws) => ws.insertRow(1, ['x']), ['A3', 'A4']],
      'a new column': [
        PLAIN,
        (ws) => ws.spliceColumns(1, 0, ['x']),
        ['B2', 'B3'],
      ],
      'a new cell': [PLAIN, insertCell, ['A2', 'B3']],
      'a new cell and a shared formula': [SHARED, insertCell, ['A2', 'B3']],
      'another first cell': [
        SHARED,
        (ws) => ws.spliceRows(2, 1, [7]),
        [undefined, 'A3'],
      ],
    }
    const loadLinks = (formulas) => {
      const wb = new ExcelJS.Workbook()
      const link = { text: 'x', hyperlink }
      wb.addWorksheet('sheet').addRows([[], [link], [link]])
      return loadEdited(wb, (xml) =>
        xml.replace(
          /<c r="A([23])".*?<\/c>/g,
          (cell, row) =>
            `<c r="A${row}" t="str">${formulas[row - 2]}<v>x</v></c>`,
        ),
      )
    }
    Object.entries(MOVES).forEach(([title, [formulas, move, addresses]]) => {
      it(`keeps the formula with ${title}`, async () => {
        const wb = await loadLinks(formulas)
        const [ws] = wb.worksheets
        move(ws)
        const expected = {}
        addresses.forEach((address, i) => {
          if (address) expected[address] = `B${i + 2}`
        })
        const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
        expect(formulasIn(xml)).to.deep.equal(expected)
        Object.keys(expected).forEach((address) => {
          expect(ws.getCell(address).hyperlink).to.equal(hyperlink)
        })
      })
    })

    it('has a copy with the same formula', async () => {
      const array = '<f t="array" ref="A3:A4">B3:B4</f>'
      const wb = await loadLinks([PLAIN[0], array])
      const [ws] = wb.worksheets
      ws.duplicateRow(2, 1, true)
      ws.duplicateRow(4)
      const xml = (await partsOf(wb))('xl/worksheets/sheet1.xml')
      // (an array formula over two rows stays alone)
      const formulas = { A2: 'B2', A3: 'B2', A4: 'B3:B4' }
      expect(formulasIn(xml)).to.deep.equal(formulas)
      expect(ws.getCell('A5').value).to.deep.equal({ text: 'x', hyperlink })
    })
  })

  ;[1, 2].forEach((n) => {
    it(`keeps the merges of a row that gets its own model, in row ${n}`, async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.mergeCells('A1:B2')
      ws.mergeCells('C1:D1')
      ws.getCell('A1').value = 1
      if (n > 1) ws.insertRow(1, [])
      const { merges: listed } = ws.model
      const row = ws.getRow(n)
      row.model = { ...row.model }
      const cell = ws.getCell(`D${n}`)
      cell.model = { ...cell.model }
      expect(ws.model.merges).to.have.members(listed)
      expect(cell.master.address).to.equal(`C${n}`)
      expect(ws.getCell(`B${n}`).master.address).to.equal(`A${n}`)
      const [ws2] = (await saveAndLoad(wb)).worksheets
      const merges = [`A${n}:B${n + 1}`, `C${n}:D${n}`]
      expect(ws2.model.merges).to.have.members(merges)
    })
  })

  it('takes models of cells and rows at another place', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.addRow([1, { formula: 'A1*2', result: 2 }])
    ws.getCell('A3').model = ws.getCell('B1').model
    ws.getRow(5).model = { ...ws.getRow(1).model, number: 5 }
    expect(ws.getCell('B5').address).to.equal('B5')
    const [ws2] = (await saveAndLoad(wb)).worksheets
    const result = { formula: 'A1*2', result: 2 }
    expect(ws2.getSheetValues()).to.deep.equal([
      ,
      [, 1, result],
      ,
      [, result],
      ,
      [, 1, result],
    ])
  })

  it('saves outlines of a sheet without properties', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.addRow([1])
    ws.properties = undefined
    ws.getRow(1).outlineLevel = 1
    ws.getColumn(1).outlineLevel = 2
    const [ws2] = (await saveAndLoad(wb)).worksheets
    expect(ws2.getRow(1).outlineLevel).to.equal(1)
    expect(ws2.getColumn(1).outlineLevel).to.equal(2)
  })

  it('keeps a new column width in a clone or after a delete', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.columns = [{ header: 'a' }, { header: 'b' }, { header: 'c' }]
    delete ws.getColumn(2).width
    ws.getColumn(2).width = 33
    const clone = cloneDeep(ws.getColumn(3))
    clone.width = 44
    ws.columns[2] = clone
    const [ws2] = (await saveAndLoad(wb)).worksheets
    const widths = [1, 2, 3].map((n) => ws2.getColumn(n).width)
    expect(widths).to.deep.equal([undefined, 33, 44])
  })

  it('reads the styles next to an unknown element with borders', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    ws.getCell('A1').value = new Date(Date.UTC(2020, 1, 1))
    ws.getCell('A2').font = { bold: true }
    const wb2 = await loadEdited(wb, (xml) =>
      xml.replace(
        '</borders>',
        '<x:border xmlns:x="urn:x"><left/><right/></x:border></borders>',
      ),
    )
    const [ws2] = wb2.worksheets
    expect(ws2.getCell('A1').value).to.deep.equal(ws.getCell('A1').value)
    expect(ws2.getCell('A2').font).to.deep.equal({ bold: true })
  })

  it('leaves out a sheet that a program has set to undefined', async () => {
    const wb = new ExcelJS.Workbook()
    ;['a', 'b', 'c'].forEach((name) => wb.addWorksheet(name))
    wb._worksheets[2] = undefined
    wb.getWorksheet('c').name = 'd'
    wb.addWorksheet('e')
    const { worksheets } = await saveAndLoad(wb)
    expect(worksheets.map(({ name }) => name)).to.deep.equal(['a', 'd', 'e'])
  })

  it('writes whole numbers where the format has no others', async () => {
    const wb = new ExcelJS.Workbook()
    const x = 72.5
    wb.views = [{ x, y: x, width: x, height: x, firstSheet: 0, activeTab: 0 }]
    const ws = wb.addWorksheet('sheet', {
      pageSetup: {
        ...{ scale: x, fitToWidth: 1.5, fitToHeight: 1.5, copies: NaN },
        ...{ paperSize: x, horizontalDpi: x, verticalDpi: NaN },
      },
      views: [{ zoomScale: x, zoomScaleNormal: x }],
      properties: { outlineLevelCol: 1.5, outlineLevelRow: 1.5 },
    })
    ws.pageSetup.firstPageNumber = 2.5
    ws.getColumn(1).outlineLevel = 1.5
    ws.getRow(1).outlineLevel = 1.5
    const partOf = await partsOf(wb)
    const xml = partOf('xl/workbook.xml') + partOf('xl/worksheets/sheet1.xml')
    const numbers = [
      ...['xWindow', 'yWindow', 'windowWidth', 'windowHeight'],
      ...['scale', 'zoomScale', 'zoomScaleNormal'],
      ...['paperSize', 'horizontalDpi'],
    ]
    numbers.forEach((name) => expect(xml).to.contain(` ${name}="72"`))
    expect(xml).to.not.match(/NaN|(72|1|2)\.5"/)
    expect(xml.match(/ outlineLevel="1"/g)).to.have.length(2)
  })

  // (a program does it to keep a framework from watching them)
  it('edits a frozen worksheet with a sealed cell', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('sheet')
    const [id] = ['a', 'b'].map((text) =>
      wb.addImage({ buffer: Buffer.from(text), extension: 'png' }),
    )
    ws.addRows([
      [1, 2],
      [3, 4],
    ])
    ws.addBackgroundImage(id + 1)
    Object.freeze(ws)
    Object.seal(ws.getCell('B2')).model = ws.getCell('A1').model
    ws.addBackgroundImage(id)
    ws.mergeCells('C1:D1')
    ws.insertRow(1, ['new'])
    ws.duplicateRow(1)
    ws.spliceColumns(1, 0, ['a', 'b', 'c'])
    ws.getRow(1).splice(1, 1)
    ws.getRow(3).model = { ...ws.getRow(3).model }
    const [ws2] = (await saveAndLoad(wb)).worksheets
    ;[ws, ws2].forEach((sheet) => {
      expect(sheet.getSheetValues()).to.deep.equal([
        ...[, [, 'new'], [, 'b', 'new'], [, 'c', 3, 1]],
      ])
      expect(sheet.getBackgroundImageId()).to.equal(id)
    })
  })

  it('copies the state of a sheet with its model', () => {
    const wb = new ExcelJS.Workbook()
    const { model } = wb.addWorksheet('sheet', { state: 'veryHidden' })
    const ws = wb.addWorksheet('copy', { state: 'hidden' })
    ws.model = { ...model, name: 'copy' }
    expect(ws.state).to.equal('veryHidden')
    ws.model = { ...model, name: 'copy', state: undefined }
    expect(ws.state).to.equal('veryHidden')
  })

  it('protects a sheet with frozen options', async () => {
    const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
    const sheets = [new ExcelJS.Workbook(), writer].map((wb) =>
      wb.addWorksheet('sheet'),
    )
    const options = Object.freeze({ hashValue: 'hash', spinCount: 10.4 })
    for (const password of ['password', undefined]) {
      sheets.forEach((ws) => ws.protect(password, options))
      const counts = sheets.map((ws) => ws.sheetProtection.spinCount)
      expect(counts).to.deep.equal([10, 10])
    }
  })

  // (sheets of a file can share one with thousands of columns)
  it('makes no copies of the tables in a file', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('sheet')
    const table = { name: 'table', ref: 'A1', columns: [{ name: 'a' }] }
    ws.model = { ...ws.model, isLoaded: true, tables: [table] }
    expect(ws.getTable('table').model).to.equal(table)
    ws.model = { ...ws.model, tables: [table] }
    expect(ws.getTable('table').model).to.not.equal(table)
  })
})
