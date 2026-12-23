const utils = verquire('utils/utils')

describe('utils', () => {
  describe('xmlEncode', () => {
    it('encodes xml text', () => {
      expect(utils.xmlEncode('<')).to.equal('&lt;')
      expect(utils.xmlEncode('>')).to.equal('&gt;')
      expect(utils.xmlEncode('&')).to.equal('&amp;')
      expect(utils.xmlEncode('"')).to.equal('&quot;')
      expect(utils.xmlEncode("'")).to.equal('&apos;')

      expect(
        utils.xmlEncode(
          'abc\x00\x01\x02\x03\x04\x05\x06\x07\x08\x0b\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f\x20abc\x7f',
        ),
      ).to.equal('abc abc')

      expect(
        utils.xmlEncode('<a href="www.whatever.com">Talk to the H&</a>'),
      ).to.equal(
        '&lt;a href=&quot;www.whatever.com&quot;&gt;Talk to the H&amp;&lt;/a&gt;',
      )

      expect(utils.xmlEncode('new\x0aline')).to.equal('new\x0aline')
    })
  })
  describe('relativeToXl', () => {
    ;[
      'worksheets/sheet1.xml',
      '/xl/worksheets/sheet1.xml',
      ' /xl/worksheets/sheet1.xml',
    ].forEach((target) => {
      it(`resolves '${target}'`, () => {
        expect(utils.relativeToXl(target)).to.equal('worksheets/sheet1.xml')
      })
    })
  })
  describe('isDateFmt', () => {
    ;['yyyy-mm-dd', '"["yyyy', '_-yyyy', '\\_d'].forEach((fmt) => {
      it(`'${fmt}' a date`, () => {
        expect(utils.isDateFmt(fmt)).to.be.true()
      })
    })
    ;[
      '',
      '[Green]#,##0 ;[Red](#,##0)',
      '0\\d',
      '_-* #,##0.00\\ _D_M_-',
      '0*d',
      '0"days',
    ].forEach((fmt) => {
      it(`'${fmt}' is not a date`, () => {
        expect(utils.isDateFmt(fmt)).to.be.false()
      })
    })
    it('takes the [ of a format in one pass', () => {
      // every cell asks: the square of their number took 7 s for 100,000 cells
      const fmt = '['.repeat(255)
      for (let i = 0; i < 100000; i++) {
        utils.isDateFmt(fmt)
      }
    })
    it('reads only as much of a format as Excel allows', () => {
      const text = `"${'d'.repeat(260)}"`
      expect(utils.isDateFmt(`yyyy${text}`)).to.be.true()
      expect(utils.isDateFmt(`0${text}`)).to.be.false()
      expect(utils.isDateFmt(`${text}yyyy`)).to.be.false()
    })
  })

  describe('dateToExcel', () => {
    it('should convert date to excel properly', () => {
      const myDate = new Date(Date.UTC(2017, 11, 15, 17, 0, 0, 0))

      const excelDate = utils.dateToExcel(myDate, false)

      expect(excelDate).to.equal(43084.70833333333)
    })
  })

  describe('excelToDate', () => {
    it('should round to the nearest millisecond when parsing excel date', () => {
      const myDate = new Date(Date.UTC(2017, 11, 15, 17, 0, 0, 0))
      const excelDate = utils.dateToExcel(myDate, false)

      const dateConverted = utils.excelToDate(excelDate, false)

      expect(dateConverted).to.deep.equal(myDate)
    })
    it('should not lost millisecond precision when parsing excel date', () => {
      const myDate = new Date(Date.UTC(2017, 11, 15, 17, 0, 0, 0))
      const excelDate = utils.dateToExcel(myDate, false)

      const dateConverted = utils.excelToDate(excelDate, false)

      expect(dateConverted).to.deep.equal(myDate)
    })
  })
})
