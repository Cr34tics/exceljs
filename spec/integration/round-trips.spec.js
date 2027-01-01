const { execFile } = require('child_process')
const fs = require('fs')
const { promisify } = require('util')
const { PassThrough, Readable, Writable } = require('stream')
const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')

const { load, patch, read } = require('../utils/patch-xlsx')

const ExcelJS = verquire('exceljs')
const StreamBuf = verquire('utils/stream-buf')

const WORKBOOK = 'xl/workbook.xml'
const SHEET = 'xl/worksheets/sheet1.xml'
const TABLE = 'xl/tables/table1.xml'
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const write = async (fill) => {
  const workbook = new ExcelJS.Workbook()
  fill(workbook)
  return workbook.xlsx.writeBuffer()
}

const stream = async (fill) => {
  const target = new StreamBuf()
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: target })
  fill(workbook)
  await workbook.commit()
  return target.read()
}

// Resolves to the error of a promise
const errorOf = (promise) =>
  promise.then(
    () => undefined,
    (error) => error,
  )

describe('Round trips', () => {
  describe('print areas and titles', () => {
    const definedNames = (xml) =>
      [...xml.matchAll(/<definedName [^>]*>([^<]*)/g)].map(([, text]) =>
        text.replace(/&apos;/g, "'"),
      )

    ;[
      ['A1:B2', "'S'!$A$1:$B$2"],
      ['A1:B2&&D4:E5', "'S'!$A$1:$B$2,'S'!$D$4:$E$5"],
      ['A1', "'S'!$A$1"],
      ['A:C', "'S'!$A:$C"],
      ['1:3', "'S'!$1:$3"],
    ].forEach(([printArea, expected]) => {
      it(`keeps the print area ${printArea}`, async () => {
        const buffer = await write((workbook) => {
          workbook.addWorksheet('S').pageSetup.printArea = printArea
        })
        expect(definedNames(read(buffer, WORKBOOK))).to.deep.equal([expected])
        const workbook = await load(buffer)
        expect(workbook.worksheets[0].pageSetup.printArea).to.equal(printArea)
      })
    })

    it('takes one row, one column and absolute references', async () => {
      const buffer = await write((workbook) => {
        Object.assign(workbook.addWorksheet('S').pageSetup, {
          printArea: '$A$1:$B$2',
          printTitlesRow: '1',
          printTitlesColumn: 'A',
        })
      })
      expect(definedNames(read(buffer, WORKBOOK))).to.deep.equal([
        "'S'!$A$1:$B$2",
        "'S'!$A:$A,'S'!$1:$1",
      ])
    })

    it('reads the areas of earlier versions, and no formula', async () => {
      const readArea = async (names) => {
        const buffer = patch(
          await write((workbook) => {
            workbook.addWorksheet('S').pageSetup.printArea = 'A1'
          }),
          WORKBOOK,
          /<definedName .*<\/definedName>/,
          names
            .map(
              (text) =>
                `<definedName name="_xlnm.Print_Area" localSheetId="0">${text}</definedName>`,
            )
            .join(''),
        )
        return (await load(buffer)).worksheets[0].pageSetup.printArea
      }
      expect(await readArea(['S!$A1:$B2', 'S!$D4:$E5'])).to.equal(
        'A1:B2&&D4:E5',
      )
      // the program passed '$A$1:$B$2' and 'D4: E5'
      expect(await readArea(['S!$$A$1:$$B$2', 'S!$D4:$ E5'])).to.equal(
        'A1:B2&&D4:E5',
      )
      expect(await readArea(['OFFSET(S!$A$1,0,0,2,2)'])).to.be.undefined()
      expect(await readArea(['S!$ANaN:$CNaN'])).to.be.undefined()
      expect(await readArea(['S!#REF!'])).to.be.undefined()
    })
  })

  it('writes print areas however they are typed', async () => {
    const areas = async (printArea) => {
      const buffer = await write((workbook) => {
        workbook.addWorksheet('S').pageSetup.printArea = printArea
      })
      const [name] = read(buffer, WORKBOOK).match(/(?<=0">)[^<]+/) || []
      const [worksheet] = (await load(buffer)).worksheets
      return [name, worksheet.pageSetup.printArea]
    }
    expect(await areas('a1:b2 && C3 : D4&&')).to.deep.equal([
      '&apos;S&apos;!$A$1:$B$2,&apos;S&apos;!$C$3:$D$4',
      'A1:B2&&C3:D4',
    ])
    expect(await areas(' && ')).to.deep.equal([undefined, undefined])

    const buffer = await write((workbook) => {
      const { pageSetup } = workbook.addWorksheet('S')
      Object.assign(pageSetup, { printTitlesRow: ' ', printTitlesColumn: 'a' })
    })
    expect(read(buffer, WORKBOOK)).to.contain('>&apos;S&apos;!$A:$A<')
  })

  it('uses the number of a first page only if it is set', async () => {
    const pageSetup = async (buffer) =>
      read(buffer, SHEET)
        .match(/<pageSetup[^>]*>/)[0]
        .match(/\w*irstPageNumber="\d+"/g)
    const reload = async (options, change) => {
      const workbook = await load(
        await write((wb) => wb.addWorksheet('S', { pageSetup: options })),
      )
      Object.assign(workbook.worksheets[0].pageSetup, change)
      return pageSetup(await workbook.xlsx.writeBuffer())
    }
    const used = (number) => [
      `firstPageNumber="${number}"`,
      'useFirstPageNumber="1"',
    ]
    const landscape = { orientation: 'landscape' }
    expect(await reload(landscape)).to.deep.equal(['firstPageNumber="1"'])
    expect(await reload(landscape, { firstPageNumber: 5 })).to.deep.equal(
      used(5),
    )
    expect(await reload(landscape, { useFirstPageNumber: true })).to.deep.equal(
      used(1),
    )
    expect(await reload({ firstPageNumber: 1 })).to.deep.equal(used(1))
    expect(await reload({ firstPageNumber: 0 })).to.deep.equal(used(0))
    expect(await reload(landscape, { firstPageNumber: null })).to.deep.equal(
      null,
    )
  })
  ;[
    ['the older kind', 'password="CC1A"'],
    ['no spinCount', 'algorithmName="SHA-512" hashValue="a" saltValue="b"'],
  ].forEach(([title, attributes]) => {
    it(`keeps a password of a sheet with ${title}`, async () => {
      const protection = `<sheetProtection sheet="1" ${attributes}/>`
      const buffer = patch(
        await write((workbook) => {
          workbook.addWorksheet('S').sheetProtection = { sheet: true }
        }),
        SHEET,
        /<sheetProtection[^>]*>/,
        protection,
      )
      const saved = await (await load(buffer)).xlsx.writeBuffer()
      expect(read(saved, SHEET)).to.contain(protection)
    })

    it(`replaces a password of a sheet with ${title}`, async () => {
      const old = Object.fromEntries(
        [...attributes.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [
          key === 'password' ? 'passwordHash' : key,
          value,
        ]),
      )
      const fill = (workbook) => {
        const worksheet = workbook.addWorksheet('S')
        worksheet.protect('new', { sort: true, spinCount: 1, ...old })
      }
      for (const buffer of [await write(fill), await stream(fill)]) {
        const [xml] = read(buffer, SHEET).match(/<sheetProtection[^>]*>/)
        expect(xml).to.match(
          /^<sheetProtection sheet="1" sort="0" algorithmName="SHA-512" hashValue="[^"]{88}" saltValue="[^"]{24}" spinCount="1"\/>$/,
        )
      }
    })
  })

  it('protects a sheet with the password of another one', async () => {
    const worksheet = new ExcelJS.Workbook().addWorksheet('S')
    const protection = {
      sheet: true,
      algorithmName: 'SHA-512',
      hashValue: 'a',
      saltValue: 'b',
      spinCount: 5,
    }
    await worksheet.protect('', { ...protection })
    expect(worksheet.sheetProtection).to.deep.equal(protection)
    // which is of no use without a password
    await worksheet.protect('', { spinCount: 5 })
    expect(worksheet.sheetProtection).to.deep.equal({ sheet: true })
  })
  ;[
    ['xlsx.write()', write, []],
    [
      'the streaming writer',
      stream,
      ['colBreaks', 'drawing', 'tableParts', 'extLst'],
    ],
  ].forEach(([writer, save, optional]) => {
    it(`has the elements of a sheet in the order of the format in ${writer}`, async () => {
      const buffer = await save((workbook) => {
        const image = workbook.addImage({ base64: PNG, extension: 'png' })
        const worksheet = workbook.addWorksheet('S', {
          headerFooter: { oddHeader: 'x' },
          pageSetup: { fitToPage: true, showGridLines: true },
          properties: {
            tabColor: { argb: 'FFFF0000' },
            outlineProperties: { summaryBelow: false },
          },
          views: [{ showGridLines: false }],
        })
        worksheet.columns = [{ width: 20 }]
        worksheet.autoFilter = 'A1:B2'
        worksheet.sheetProtection = { sheet: true }
        worksheet.mergeCells('C1:D1')
        worksheet.getCell('A1').note = 'x'
        worksheet.getCell('A2').value = { text: 'x', hyperlink: 'http://x.y' }
        worksheet.getCell('A3').dataValidation = {
          type: 'whole',
          operator: 'equal',
          formulae: [1],
        }
        worksheet.addConditionalFormatting({
          ref: 'A1',
          rules: [
            {
              type: 'dataBar',
              gradient: false,
              cfvo: [{ type: 'num', value: 1 }, { type: 'max' }],
              color: { argb: 'FF00FF00' },
            },
          ],
        })
        worksheet.getRow(2).addPageBreak()
        worksheet.addBackgroundImage(image)
        if (save === stream) return
        worksheet.getColumn(2).addPageBreak()
        worksheet.addImage(image, 'E1:F2')
        worksheet.addTable({
          name: 'T',
          ref: 'G1',
          columns: [{ name: 'x' }],
          rows: [[1]],
        })
      })
      const order =
        'tabColor outlinePr pageSetUpPr sheetViews sheetFormatPr cols sheetData sheetProtection autoFilter mergeCells conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks drawing legacyDrawing picture tableParts extLst'.split(
          ' ',
        )
      // without the extLst of the rule
      const xml = read(buffer, SHEET).replace(/<cfRule.*?<\/cfRule>/g, '')
      const names = [...xml.matchAll(/<(\w+)/g)]
        .map(([, name]) => name)
        .filter((name) => order.includes(name))
      expect(names).to.deep.equal(
        order.filter(
          (name) => !optional.includes(name) || names.includes(name),
        ),
      )
    })
  })

  it('has the names of cells on a sheet with a line break in its name', async () => {
    const workbook = await load(
      await write((wb) => {
        const worksheet = wb.addWorksheet('a\nb\tc\u0001')
        worksheet.getCell('A1').name = 'x'
        expect(() => wb.addWorksheet('a b c')).to.throw('already exists')
      }),
    )
    const [worksheet] = workbook.worksheets
    expect(worksheet.name).to.equal('a b c')
    expect(worksheet.getCell('A1').names).to.deep.equal(['x'])
  })

  describe('sheets of a file', () => {
    ;['History', 'x'.repeat(32), "'quoted'", 'a/b'].forEach((name) => {
      it(`keeps the name ${name}`, async () => {
        const buffer = patch(
          await write((workbook) => workbook.addWorksheet('S')),
          WORKBOOK,
          /name="S"/,
          `name="${name}"`,
        )
        const workbook = await load(
          await (await load(buffer)).xlsx.writeBuffer(),
        )
        expect(workbook.worksheets.map((ws) => ws.name)).to.deep.equal([name])
      })
    })

    it('keeps two sheets with the same id', async () => {
      const buffer = patch(
        await write((workbook) => {
          ;['a', 'b', 'c'].forEach((name) => {
            workbook.addWorksheet(name).getCell('A1').value = name
          })
        }),
        WORKBOOK,
        /sheetId="2"/,
        'sheetId="1"',
      )
      const { worksheets } = await load(
        await (await load(buffer)).xlsx.writeBuffer(),
      )
      expect(
        worksheets.map((ws) => [ws.name, ws.getCell('A1').value]),
      ).to.deep.equal([
        ['a', 'a'],
        ['b', 'b'],
        ['c', 'c'],
      ])
    })

    it('leaves out the names of a sheet that is gone', async () => {
      const workbook = new ExcelJS.Workbook()
      ;['a', 'b'].forEach((name) => {
        workbook.addWorksheet(name).getCell('A1').name = 'both'
      })
      workbook.getWorksheet('b').getCell('A2').name = 'one'
      workbook.removeWorksheet('b')
      const names = async () =>
        (await load(await workbook.xlsx.writeBuffer())).definedNames.model
      expect(await names()).to.deep.equal([
        { name: 'both', ranges: ['a!$A$1'] },
      ])

      workbook.addWorksheet('B')
      expect(await names()).to.deep.equal([
        { name: 'both', ranges: ['a!$A$1', 'b!$A$1'] },
        { name: 'one', ranges: ['b!$A$2'] },
      ])
    })

    it('opens with a sheet that is still there', async () => {
      const workbook = new ExcelJS.Workbook()
      ;['a', 'b', 'c'].forEach((name) => workbook.addWorksheet(name))
      workbook.views = [{ firstSheet: 1, activeTab: 2 }]
      const view = async () =>
        read(await workbook.xlsx.writeBuffer(), WORKBOOK).match(
          /( firstSheet="\d")?( activeTab="\d")?\/><\/bookViews>/,
        )[0]
      workbook.removeWorksheet('b')
      expect(await view()).to.equal(' firstSheet="1"/></bookViews>')
      workbook.removeWorksheet('c')
      expect(await view()).to.equal('/></bookViews>')
      expect(workbook.views).to.deep.equal([{ firstSheet: 1, activeTab: 2 }])
      workbook.views = [{ activeTab: -1 }]
      expect(await view()).to.equal('/></bookViews>')

      // no list, so there is nothing to write
      workbook.views = { activeTab: 0 }
      const saved = await workbook.xlsx.writeBuffer()
      expect(read(saved, WORKBOOK)).not.to.contain('bookViews')
    })

    // or it would be shown
    it('opens with a sheet that is not hidden', async () => {
      const tabsOf = (saved) => {
        const views = /<workbookView .*?(?: activeTab="(\d)")?\/>/g
        return [...read(saved, WORKBOOK).matchAll(views)].map(([, tab]) => tab)
      }
      const save = async (states, views) => {
        const workbook = new ExcelJS.Workbook()
        const writer = new ExcelJS.stream.xlsx.WorkbookWriter()
        ;[workbook, writer].forEach((wb) => {
          wb.views = views
          states.forEach((state, i) => wb.addWorksheet(`sheet${i}`, { state }))
        })
        await writer.commit()
        const tabs = tabsOf(await workbook.xlsx.writeBuffer())
        expect(tabsOf(writer.stream.read())).to.deep.equal(tabs)
        return tabs
      }
      const states = ['hidden', 'veryHidden', undefined, 'hidden']
      expect(await save(states, [])).to.deep.equal(['2'])
      const views = [{}, { activeTab: 1 }, { activeTab: 2 }, { activeTab: 3 }]
      expect(await save(states, views)).to.deep.equal(['2', '2', '2', '2'])
      expect(views[1]).to.deep.equal({ activeTab: 1 })
      // not if there is none, or no need
      expect(await save(['hidden'], [])).to.deep.equal([])
      expect(await save(['visible', 'hidden'], [])).to.deep.equal([])
      expect(await save(['visible', 'hidden'], [{}])).to.deep.equal([undefined])
    })

    it('removes the pivot table of a sheet with the sheet', async () => {
      const workbook = new ExcelJS.Workbook()
      const sourceSheet = workbook.addWorksheet('source')
      sourceSheet.addRows([
        ['a', 'b', 'c'],
        ['x', 'y', 1],
      ])
      const add = () =>
        workbook.addWorksheet('pivot').addPivotTable({
          sourceSheet,
          rows: ['a'],
          columns: ['b'],
          values: ['c'],
          metric: 'sum',
        })
      add()
      workbook.removeWorksheet('pivot')
      const parts = Object.keys(unzipSync(await workbook.xlsx.writeBuffer()))
      expect(parts.filter((name) => /pivot/i.test(name))).to.deep.equal([])
      expect(add).not.to.throw()
    })

    it('takes a footer, a view and a pivot table on a loaded sheet', async () => {
      const buffer = await write((workbook) => {
        workbook.addWorksheet('S').addRows([
          ['a', 'b', 'c'],
          ['x', 'y', 1],
        ])
      })
      const workbook = await load(buffer)
      const [worksheet] = workbook.worksheets
      worksheet.headerFooter.oddFooter = 'Page &P'
      worksheet.views.push({ showGridLines: false })
      workbook.views.push({ activeTab: 0 })
      worksheet.addPivotTable({
        sourceSheet: worksheet,
        rows: ['a'],
        columns: ['b'],
        values: ['c'],
        metric: 'sum',
      })
      const saved = await workbook.xlsx.writeBuffer()
      expect(read(saved, SHEET)).to.contain('<oddFooter>Page &amp;P<')
      expect(read(saved, SHEET)).to.contain('showGridLines="0"')
      expect(read(saved, WORKBOOK)).to.contain('activeTab="0"')
      expect(unzipSync(saved)).to.include.keys('xl/pivotTables/pivotTable1.xml')
    })

    it('keeps the request to calculate a workbook when it is opened', async () => {
      const buffer = await write((workbook) => {
        workbook.addWorksheet('a')
        workbook.calcProperties.fullCalcOnLoad = true
      })
      const workbook = await load(buffer)
      expect(workbook.calcProperties.fullCalcOnLoad).to.equal(true)
      expect(read(await workbook.xlsx.writeBuffer(), WORKBOOK)).to.contain(
        'fullCalcOnLoad="1"',
      )
    })

    it('saves a file that has no workbook.xml', async () => {
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile('./spec/integration/data/missing-bits.xlsx')
      const { worksheets } = await load(await workbook.xlsx.writeBuffer())
      expect(worksheets).to.have.length(workbook.worksheets.length)
    })

    it('keeps the name of a cell on several sheets', async () => {
      const buffer = patch(
        await write((workbook) => {
          workbook.addWorksheet('a').getCell('A1').name = 'x'
          workbook.addWorksheet('b')
        }),
        WORKBOOK,
        />a!\$A\$1</,
        '>a:b!$A$1<',
      )
      const saved = await (await load(buffer)).xlsx.writeBuffer()
      expect(read(saved, WORKBOOK)).to.contain('>&apos;a:b&apos;!$A$1<')
    })

    it('keeps the names of cells on a sheet with commas in its name', async () => {
      const workbook = await load(
        await write((wb) => {
          wb.addWorksheet('a,,b').getCell('A1').name = 'x'
        }),
      )
      expect(workbook.worksheets[0].getCell('A1').names).to.deep.equal(['x'])
    })
  })

  it('reads true and false for 1 and 0, as LibreOffice writes them', async () => {
    const saved = await write((workbook) => {
      workbook.properties.date1904 = true
      const worksheet = workbook.addWorksheet('S', {
        headerFooter: { differentFirst: true, differentOddEven: true },
        properties: {
          outlineProperties: { summaryBelow: true, summaryRight: true },
        },
        pageSetup: {
          blackAndWhite: true,
          draft: true,
          usePrinterDefaults: true,
          firstPageNumber: 2,
          fitToPage: true,
          showRowColHeaders: true,
          showGridLines: true,
          horizontalCentered: true,
          verticalCentered: true,
        },
        views: [
          {
            rightToLeft: true,
            showRuler: false,
            showRowColHeaders: false,
            showGridLines: false,
          },
        ],
      })
      worksheet.getCell('A1').value = new Date(Date.UTC(2024, 0, 2))
      worksheet.getCell('A1').protection = { locked: false, hidden: true }
      worksheet.sheetProtection = {
        sheet: true,
        objects: false,
        scenarios: false,
        selectLockedCells: false,
        selectUnlockedCells: false,
        formatCells: true,
        sort: true,
      }
      worksheet.addTable({
        name: 'T',
        ref: 'C1',
        style: {
          showFirstColumn: true,
          showLastColumn: true,
          showRowStripes: true,
          showColumnStripes: true,
        },
        columns: [{ name: 'x', filterButton: true }, { name: 'y' }],
        rows: [],
      })
      worksheet.getRow(1).addPageBreak()
    })

    const names =
      'man|date1904|blackAndWhite|draft|useFirstPageNumber|usePrinterDefaults|fitToPage|headings|gridLines|different\\w+|summary\\w+|\\w+Centered|rightToLeft|show\\w+|locked|hidden|hiddenButton|sheet|objects|scenarios|select\\w+|formatCells|sort'
    let count = 0
    const parts = Object.entries(unzipSync(saved)).map(([name, data]) => [
      name,
      name.endsWith('.xml')
        ? strToU8(
            strFromU8(data).replace(
              new RegExp(` (${names})="([01])"`, 'g'),
              (match, attribute, value) => {
                count++
                return ` ${attribute}="${value === '1'}"`
              },
            ),
          )
        : data,
    ])
    expect(count).to.equal(34)

    const model = async (buffer) => {
      const { properties, worksheets } = await load(buffer)
      const [worksheet] = worksheets
      const { headerFooter, pageSetup, sheetProtection, views } = worksheet
      const { style, value } = worksheet.getCell('A1')
      return {
        properties,
        outline: worksheet.properties.outlineProperties,
        headerFooter,
        pageSetup,
        sheetProtection,
        views,
        rowBreaks: worksheet.rowBreaks,
        style,
        value,
        table: worksheet.getTable('T').model,
      }
    }
    expect(await model(zipSync(Object.fromEntries(parts)))).to.deep.equal(
      await model(saved),
    )
  })

  describe('tables', () => {
    const addTable = (workbook, options) =>
      workbook.addWorksheet('S').addTable({
        name: 'Sales',
        ref: 'A1',
        columns: [{ name: 'x' }, { name: 2024, filterButton: true }],
        rows: [['a', 1]],
        ...options,
      })

    it('keeps the header row of a table that Excel wrote', async () => {
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(
        './spec/integration/data/test-issue-1669.xlsx',
      )
      expect(workbook.worksheets[0].getTable('Table1').headerRow).to.be.true()
      expect(read(await workbook.xlsx.writeBuffer(), TABLE)).to.contain(
        'headerRowCount="1"',
      )
    })

    it('keeps the filter buttons that Excel leaves out of the file', async () => {
      const buffer = patch(
        await write((workbook) =>
          addTable(workbook, {
            columns: ['x', 'y', 'z'].map((name) => ({ name })),
          }),
        ),
        TABLE,
        /<filterColumn.*(?=<\/autoFilter>)/,
        '<filterColumn colId="2" hiddenButton="1"/><filterColumn colId="1"><filters><filter val="1"/></filters></filterColumn>',
      )
      const buttons = async (bytes) =>
        (await load(bytes)).worksheets[0]
          .getTable('Sales')
          .model.columns.map(({ filterButton }) => filterButton)
      expect(await buttons(buffer)).to.deep.equal([true, true, false])
      const saved = await (await load(buffer)).xlsx.writeBuffer()
      expect(await buttons(saved)).to.deep.equal([true, true, false])
    })

    it('can have no style, as those of LibreOffice', async () => {
      const buffer = patch(
        await write((workbook) => addTable(workbook)),
        TABLE,
        /<tableStyleInfo[^>]*>/,
        '',
      )
      const workbook = await load(buffer)
      const table = workbook.worksheets[0].getTable('Sales')
      expect(table.theme).to.be.undefined()
      const saved = await load(await workbook.xlsx.writeBuffer())
      expect(saved.worksheets[0].getTable('Sales').theme).to.equal(null)
    })

    it('has a filter only with a header row', async () => {
      const filter = async (headerRow) =>
        read(
          await write((workbook) => addTable(workbook, { headerRow })),
          TABLE,
        ).includes('<autoFilter')
      expect(await filter(true)).to.be.true()
      expect(await filter(false)).to.be.false()
    })

    it('has text in all cells of the header', async () => {
      const workbook = await load(await write((wb) => addTable(wb)))
      expect(workbook.worksheets[0].getCell('B1').value).to.equal('2024')
    })
  })

  describe('conditional formats', () => {
    const FORMAT = /<conditionalFormatting.*<\/conditionalFormatting>/

    const file = async (format) =>
      patch(
        await write((workbook) => {
          workbook.addWorksheet('S').addConditionalFormatting({
            ref: 'A1:A3',
            rules: [
              {
                type: 'expression',
                formulae: ['TRUE'],
                style: { font: { bold: true } },
              },
            ],
          })
        }),
        SHEET,
        FORMAT,
        format,
      )

    ;[
      '<cfRule type="containsText" dxfId="0" priority="1" text="x"><formula>NOT(ISERROR(SEARCH(&quot;x&quot;,A1)))</formula></cfRule>',
      '<cfRule type="notContainsText" dxfId="0" priority="1" operator="notContains" text="x"><formula>ISERROR(SEARCH(&quot;x&quot;,A1))</formula></cfRule>',
      '<cfRule type="beginsWith" dxfId="0" priority="1" operator="beginsWith" text="x"><formula>LEFT(A1,1)=&quot;x&quot;</formula></cfRule>',
      '<cfRule type="endsWith" dxfId="0" priority="1" operator="endsWith" text="x"><formula>RIGHT(A1,1)=&quot;x&quot;</formula></cfRule>',
      '<cfRule type="duplicateValues" dxfId="0" priority="1"/>',
      '<cfRule type="uniqueValues" dxfId="0" priority="1"/>',
      '<cfRule type="aboveAverage" dxfId="0" priority="1" stopIfTrue="1" equalAverage="1" stdDev="2"/>',
      '<cfRule type="expression" dxfId="0" priority="1" stopIfTrue="1"><formula>A1</formula></cfRule>',
      '<cfRule type="containsBlanks" dxfId="0" priority="1"><formula>LEN(TRIM(A1))=0</formula></cfRule>',
      '<cfRule type="expression" priority="1"/>',
      '<cfRule type="cellIs" priority="1" operator="equal"/>',
    ].forEach((rule) => {
      it(`keeps ${rule.match(/type="(\w+)".*?( dxf|\/>)/)[0]}`, async () => {
        const format = `<conditionalFormatting sqref="A1:A3">${rule}</conditionalFormatting>`
        const workbook = await load(await file(format))
        const saved = await workbook.xlsx.writeBuffer()
        expect(read(saved, SHEET).match(FORMAT)[0]).to.equal(format)
      })
    })

    it('leaves out a rule that has no values', async () => {
      const rules = ['colorScale', 'dataBar', 'iconSet'].map(
        (type) => `<cfRule type="${type}" priority="1"/>`,
      )
      const workbook = await load(
        await file(
          `<conditionalFormatting sqref="A1">${rules.join('')}</conditionalFormatting>`,
        ),
      )
      expect(workbook.worksheets[0].conditionalFormattings).to.have.length(1)
      const saved = await workbook.xlsx.writeBuffer()
      expect(read(saved, SHEET)).not.to.contain('onditionalFormatting')
    })

    it('reads true, and a style that is not in the file', async () => {
      const buffer = await file(
        '<conditionalFormatting sqref="A1"><cfRule type="expression" dxfId="0" priority="1" stopIfTrue="true"/></conditionalFormatting>',
      )
      const rule = async (bytes) =>
        (await load(bytes)).worksheets[0].conditionalFormattings[0].rules[0]
      const { stopIfTrue, style } = await rule(buffer)
      expect([stopIfTrue, style.font]).to.deep.equal([true, { bold: true }])

      const styles = 'xl/styles.xml'
      const dxfs = /<dxfs.*<\/dxfs>/
      expect((await rule(patch(buffer, styles, dxfs, ''))).style).to.equal(
        undefined,
      )
      const parts = unzipSync(buffer)
      delete parts[styles]
      expect((await rule(zipSync(parts))).style).to.equal(undefined)
    })
  })

  describe('new conditional formats', () => {
    const rule = async (writer, options) =>
      read(
        await writer((workbook) => {
          workbook
            .addWorksheet('S')
            .addConditionalFormatting({ ref: 'A1', rules: [options] })
        }),
        SHEET,
      ).match(/<cfRule.*<\/cfRule>/)[0]

    it('need no operator and no text', async () => {
      expect(await rule(write, { type: 'containsText' })).to.equal(
        '<cfRule type="containsText" priority="1"><formula>NOT(ISERROR(SEARCH(&quot;&quot;,A1)))</formula></cfRule>',
      )
    })
  })

  describe('extended conditional formats', () => {
    const bar = (gradient) => ({
      type: 'dataBar',
      gradient,
      cfvo: [{ type: 'min' }, { type: 'max' }],
      color: { argb: 'FF00FF00' },
    })
    const stars = {
      type: 'iconSet',
      iconSet: '3Stars',
      cfvo: [0, 33, 67].map((value) => ({ type: 'percent', value })),
    }

    it('are written if they are added after a save', async () => {
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('S')
      worksheet.addConditionalFormatting({ ref: 'A1', rules: [bar(true)] })
      await workbook.xlsx.writeBuffer()
      worksheet.addConditionalFormatting({ ref: 'A2', rules: [stars] })
      expect(read(await workbook.xlsx.writeBuffer(), SHEET)).to.contain(
        '<x14:iconSet iconSet="3Stars">',
      )
    })

    it('have an id only if there is an extended part', async () => {
      const workbook = new ExcelJS.Workbook()
      const rule = bar(false)
      workbook
        .addWorksheet('S')
        .addConditionalFormatting({ ref: 'A1', rules: [rule] })
      const ids = async () =>
        read(await workbook.xlsx.writeBuffer(), SHEET).match(
          /x14:id>\{[^}]+\}<|x14:cfRule [^>]*id="\{[^}]+\}"|x14:id\/>/g,
        )
      expect(await ids()).to.have.length(2)
      rule.gradient = true
      expect(await ids()).to.equal(null)
    })
  })

  describe('images', () => {
    const images = (buffer) =>
      Object.entries(unzipSync(buffer))
        .filter(([name]) => name.startsWith('xl/media/'))
        .map(([name, data]) => [name, Buffer.from(data).toString('base64')])
        .sort()

    it('takes an extension with a dot', async () => {
      const workbook = await load(
        await write((wb) => {
          const id = wb.addImage({
            buffer: Buffer.from(PNG, 'base64'),
            extension: '.png',
          })
          wb.addWorksheet('S').addImage(id, 'B2:C3')
        }),
      )
      expect(workbook.worksheets[0].getImages().length).to.equal(1)
    })

    it('has one type for png and PNG', async () => {
      const fill = (workbook) => {
        workbook.addWorksheet('S')
        ;['png', 'PNG'].forEach((extension) => {
          workbook.addImage({ base64: PNG, extension })
        })
      }
      const types = (buffer) =>
        read(buffer, '[Content_Types].xml').match(/Extension="png"/gi)
      const buffer = await write(fill)
      expect(types(buffer)).to.deep.equal(['Extension="png"'])
      expect(types(await stream(fill))).to.deep.equal(['Extension="png"'])

      const parts = unzipSync(buffer)
      parts['xl/media/image2.PNG'] = parts['xl/media/image2.png']
      delete parts['xl/media/image2.png']
      const workbook = await load(zipSync(parts))
      const saved = await workbook.xlsx.writeBuffer()
      expect(types(saved)).to.deep.equal(['Extension="png"'])
      expect(images(saved).length).to.equal(2)
    })

    it('can be in one cell', async () => {
      const workbook = await load(
        await write((wb) => {
          const id = wb.addImage({ base64: PNG, extension: 'png' })
          wb.addWorksheet('S').addImage(id, 'B2')
        }),
      )
      const { tl, br } = workbook.worksheets[0].getImages()[0].range
      expect([tl.col, tl.row, br.col, br.row]).to.deep.equal([1, 1, 2, 2])
    })

    it('can have any file name', async () => {
      const name = 'image-1 (\u00e5).v2.png'
      const parts = unzipSync(
        await write((wb) => {
          const id = wb.addImage({ base64: PNG, extension: 'png' })
          wb.addWorksheet('S').addImage(id, 'B2:C3')
        }),
      )
      const rels = 'xl/drawings/_rels/drawing1.xml.rels'
      parts[`xl/media/${name}`] = parts['xl/media/image1.png']
      delete parts['xl/media/image1.png']
      parts[rels] = strToU8(strFromU8(parts[rels]).replace('image1.png', name))

      const workbook = await load(zipSync(parts))
      expect(images(await workbook.xlsx.writeBuffer())).to.deep.equal([
        ['xl/media/image1.png', PNG],
      ])
    })

    it('can be files and links in the streaming writer', async function () {
      const file = './spec/out/round-trips.png'
      const link = './spec/out/round-trips-link.png'
      fs.mkdirSync('./spec/out', { recursive: true })
      fs.writeFileSync(file, PNG, 'base64')
      fs.rmSync(link, { force: true })
      try {
        fs.symlinkSync('round-trips.png', link)
      } catch {
        // Windows doesn't let everyone make links
        this.skip()
      }
      const buffer = await stream((workbook) => {
        ;[file, link].forEach((filename) => {
          workbook.addImage({ filename, extension: 'png' })
        })
      })
      expect(images(buffer)).to.deep.equal([
        ['xl/media/image0.png', PNG],
        ['xl/media/image1.png', PNG],
      ])
    })

    it('decodes base64 in both writers', async () => {
      const fill = (workbook) => {
        const worksheet = workbook.addWorksheet('S')
        ;[PNG, `data:image/png;base64,${PNG}`].forEach((base64) => {
          worksheet.addBackgroundImage(
            workbook.addImage({ base64, extension: 'png' }),
          )
        })
      }
      expect(images(await write(fill))).to.deep.equal([
        ['xl/media/image1.png', PNG],
        ['xl/media/image2.png', PNG],
      ])
      expect(images(await stream(fill))).to.deep.equal([
        ['xl/media/image0.png', PNG],
        ['xl/media/image1.png', PNG],
      ])
    })

    it('rejects a file that is missing in both writers', async () => {
      const fill = (workbook) =>
        workbook.addImage({ filename: './missing.png', extension: 'png' })
      expect((await errorOf(write(fill))).code).to.equal('ENOENT')
      expect((await errorOf(stream(fill))).code).to.equal('ENOENT')
    })

    it('rejects a folder in the streaming writer', async () => {
      const error = await errorOf(
        stream((workbook) =>
          workbook.addImage({ filename: './spec', extension: 'png' }),
        ),
      )
      expect(error.message).to.contain('not a file')
    })
  })

  describe('CSV', () => {
    const readRow = async (text) =>
      (await new ExcelJS.Workbook().csv.read(Readable.from([text])))
        .getRow(1)
        .values.slice(1)

    it('makes numbers of numbers only', async () => {
      expect(
        await readRow(
          '1,-3e2, 4 ,.5,007,-Infinity,Infinity,  ,\t,0x1F,0b11,NaN',
        ),
      ).to.deep.equal([
        1,
        -300,
        4,
        0.5,
        7,
        '-Infinity',
        'Infinity',
        '  ',
        '\t',
        '0x1F',
        '0b11',
        'NaN',
      ])
    })

    it('reads the booleans of Excel', async () => {
      expect(await readRow('TRUE,FALSE,true,false,True')).to.deep.equal([
        true,
        false,
        true,
        false,
        'True',
      ])
    })

    it('rejects if the stream or file fails', async () => {
      const { csv } = new ExcelJS.Workbook()
      const failing = () =>
        new PassThrough({
          read() {
            this.destroy(new Error('gone'))
          },
          write(chunk, encoding, callback) {
            callback(new Error('gone'))
          },
        })
      csv.workbook.addWorksheet('S').addRow([1])
      expect((await errorOf(csv.write(failing()))).message).to.equal('gone')
      expect((await errorOf(csv.read(failing()))).message).to.equal('gone')
      expect((await errorOf(csv.writeFile('./missing/x.csv'))).code).to.equal(
        'ENOENT',
      )
      // Windows can't open a folder, other systems can't read it
      expect((await errorOf(csv.readFile('./spec'))).code).to.match(
        /^(EISDIR|EPERM|EACCES)$/,
      )
    })
  })

  describe('CSV streams and headers', () => {
    it('rejects if a stream closes before its end', async () => {
      const { csv } = new ExcelJS.Workbook()
      csv.workbook.addWorksheet('S').addRow([1])
      const closing = (Stream) => {
        const target = new Stream({ read() {}, write() {} })
        setImmediate(() => target.destroy())
        return target
      }
      const code = 'ERR_STREAM_PREMATURE_CLOSE'
      expect((await errorOf(csv.read(closing(Readable)))).code).to.equal(code)
      expect((await errorOf(csv.write(closing(Writable)))).code).to.equal(code)
    })

    it('leaves no sheet behind if it fails', async () => {
      const workbook = new ExcelJS.Workbook()
      const source = new PassThrough()
      source.write('a,a\n1,2\n')
      const options = { sheetName: 'S', parserOptions: { headers: true } }
      const error = await errorOf(workbook.csv.read(source, options))
      expect(error.message).to.contain('Duplicate headers')
      expect(workbook.worksheets).to.deep.equal([])

      const worksheet = await workbook.csv.read(Readable.from(['1']), options)
      source.destroy()
      await new Promise((resolve) => setImmediate(resolve))
      expect(workbook.worksheets).to.deep.equal([worksheet])
    })

    it('settles for the output of the process', async () => {
      const code = `
        const { csv } = new (require('./spec/utils/verquire')('exceljs').Workbook)()
        csv.workbook.addWorksheet('S').addRow([1])
        csv.write(process.stdout).then(() => console.error('done'))
      `
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [
        '-e',
        code,
      ])
      expect([stdout, stderr.trim()]).to.deep.equal(['1', 'done'])
    })

    it('rejects a stream that has ended', async () => {
      const { csv } = new ExcelJS.Workbook()
      csv.workbook.addWorksheet('S').addRow([1])
      const target = new PassThrough()
      await csv.write(target)
      const error = await errorOf(csv.write(target))
      expect(error.message).to.contain('has ended')
      expect(`${target.read()}`).to.equal('1')
    })

    it('takes no built-in member of an object for a value', async () => {
      const worksheet = await new ExcelJS.Workbook().csv.read(
        Readable.from(['__proto__,b\n1,2\n']),
        { parserOptions: { headers: true } },
      )
      expect(worksheet.getRow(1).values).to.deep.equal([, 1, 2])
    })

    it('takes the headers of the parser', async () => {
      const values = async (text, headers, options) => {
        const worksheet = await new ExcelJS.Workbook().csv.read(
          Readable.from([text]),
          { parserOptions: { headers, objectMode: false }, ...options },
        )
        return worksheet.getSheetValues().slice(1)
      }
      expect(await values('1,2\n')).to.deep.equal([[, 1, 2]])
      expect(await values('a,,b,\n1,2,3,4\n', true)).to.deep.equal([
        [, 1, 2, 3, 4],
      ])
      const names = ['', '__proto__', 'b', '', '__proto__']
      const row = [, 1, 2, 3, 4, 5]
      const line = '1,2,3,4,5\n'
      expect(await values(line, names)).to.deep.equal([row])
      // (a function gets the first line)
      const rows = await values(line.repeat(2), () => names)
      expect(rows).to.deep.equal([row])
      const map = (value) => value.trim()
      expect(await values('a,b\n1 \n', true, { map })).to.deep.equal([
        [, '1', ''],
      ])
      expect(await values('b,1\nx,2\n', true)).to.deep.equal([[, 'x', 2]])
      expect(await values('x,-,2\n', ['b', undefined, '1'])).to.deep.equal([
        [, 'x', 2],
      ])
    })
  })

  it('writes no file to a stream that has ended or is destroyed', async () => {
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('S')
    const ended = new PassThrough()
    ended.end()
    const destroyed = new PassThrough()
    destroyed.destroy()
    const errors = []
    for (const target of [ended, destroyed]) {
      errors.push(errorOf(workbook.xlsx.write(target)))
      errors.push(errorOf(workbook.csv.write(target)))
      expect(
        () => new ExcelJS.stream.xlsx.WorkbookWriter({ stream: target }),
      ).to.throw('has ended')
    }
    ;(await Promise.all(errors)).forEach((error) => {
      expect(error.message).to.contain('has ended')
    })
  })

  it('closes the file if writing fails', async () => {
    const { createWriteStream } = fs
    const files = []
    fs.createWriteStream = (...args) => {
      files.push(createWriteStream(...args))
      return files.at(-1)
    }
    try {
      const filename = './spec/out/round-trips-failed'
      const workbook = new ExcelJS.Workbook()
      workbook.addWorksheet('S').addRow([1])
      const map = () => {
        throw new Error('no')
      }
      const errors = [await errorOf(workbook.csv.writeFile(filename, { map }))]

      const image = { filename: './missing.png', extension: 'png' }
      workbook.addImage(image)
      errors.push(await errorOf(workbook.xlsx.writeFile(filename)))

      const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ filename })
      writer.addImage(image)
      writer.addWorksheet('S').addRow([1])
      errors.push(await errorOf(writer.commit()))

      expect(errors.map(({ code, message }) => code || message)).to.deep.equal([
        'no',
        'ENOENT',
        'ENOENT',
      ])
      expect(files.filter(({ destroyed }) => !destroyed)).to.deep.equal([])
    } finally {
      fs.createWriteStream = createWriteStream
    }
  })

  describe('streaming writer', () => {
    it('rejects if its stream fails or closes before the end', async () => {
      const commit = async (options, wait) => {
        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter(options)
        workbook.addWorksheet('S').addRow([1]).commit()
        await wait
        const error = await errorOf(workbook.commit())
        return error.code
      }
      const wait = () => new Promise((resolve) => setTimeout(resolve, 50))
      const closing = () => {
        const target = new Writable({ write() {} })
        setImmediate(() => target.destroy())
        return target
      }
      const filename = './missing/x.xlsx'
      expect(await commit({ filename })).to.equal('ENOENT')
      expect(await commit({ filename }, wait())).to.equal('ENOENT')
      const code = 'ERR_STREAM_PREMATURE_CLOSE'
      expect(await commit({ stream: closing() })).to.equal(code)
      expect(await commit({ stream: closing() }, wait())).to.equal(code)
    })

    it('settles for the output of the process', async () => {
      const code = `
        const { WorkbookWriter } = require('./spec/utils/verquire')('exceljs').stream.xlsx
        const workbook = new WorkbookWriter({ stream: process.stdout })
        workbook.addWorksheet('S').addRow([1]).commit()
        workbook.commit().then(() => console.error('done'))
      `
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        ['-e', code],
        { encoding: 'buffer' },
      )
      expect(stderr.toString().trim()).to.equal('done')
      expect(
        (await load(stdout)).getWorksheet('S').getCell('A1').value,
      ).to.equal(1)
    })

    it('rejects a second commit', async () => {
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: new StreamBuf(),
      })
      workbook.addWorksheet('S')
      expect(await workbook.commit()).to.equal(workbook)
      const unhandled = []
      const listener = (error) => unhandled.push(error)
      process.on('unhandledRejection', listener)
      try {
        const error = await errorOf(workbook.commit())
        expect(error.message).to.contain('already finalizing')
        await new Promise((resolve) => setTimeout(resolve, 20))
      } finally {
        process.off('unhandledRejection', listener)
      }
      expect(unhandled).to.deep.equal([])
    })

    it('checks the names of sheets', () => {
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: new StreamBuf(),
      })
      expect(workbook.getWorksheet()).to.be.undefined()
      const worksheet = workbook.addWorksheet('Sheet2')
      expect(workbook.getWorksheet()).to.equal(worksheet)
      expect(() => workbook.addWorksheet('sheet2')).to.throw('already exists')
      expect(() => workbook.addWorksheet('a/b')).to.throw('cannot include')
      expect(workbook.addWorksheet().name).to.equal('sheet3')
    })

    it('checks a new name too, and gives it to the names of cells', async () => {
      const buffer = await stream((workbook) => {
        const worksheet = workbook.addWorksheet('a')
        workbook.addWorksheet('b')
        worksheet.getCell('A1').value = 1
        worksheet.getCell('A1').name = 'x'
        expect(() => {
          worksheet.name = 'B'
        }).to.throw('already exists')
        expect(() => {
          worksheet.name = 'a/b'
        }).to.throw('cannot include')
        worksheet.name = 'c d'
      })
      const workbook = await load(buffer)
      expect(workbook.worksheets.map(({ name }) => name)).to.deep.equal([
        'c d',
        'b',
      ])
      expect(workbook.definedNames.model[0].ranges).to.deep.equal([
        "'c d'!$A$1",
      ])
    })

    it('writes the company and the manager', async () => {
      const workbook = await load(
        await stream((writer) => {
          Object.assign(writer, { company: 'x', manager: 'y' })
          writer.addWorksheet('S')
        }),
      )
      expect([workbook.company, workbook.manager]).to.deep.equal(['x', 'y'])
    })

    it('finds cells', () => {
      const worksheet = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: new StreamBuf(),
      }).addWorksheet('S')
      worksheet.getCell('B2').value = 5
      expect(worksheet.findCell('B2').value).to.equal(5)
      expect(worksheet.findCell(2, 2).value).to.equal(5)
      expect(worksheet.findCell('C2')).to.be.undefined()
    })

    it('writes no merge of one cell', async () => {
      const buffer = await stream((workbook) => {
        const worksheet = workbook.addWorksheet('S')
        worksheet.mergeCells('A1')
        worksheet.mergeCells('B2:C3')
      })
      expect(read(buffer, SHEET)).to.contain(
        '<mergeCells count="1"><mergeCell ref="B2:C3"/></mergeCells>',
      )
    })
  })
})
