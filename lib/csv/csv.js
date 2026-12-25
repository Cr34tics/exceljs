const fs = require('fs')
const { finished } = require('stream')
const fastCsv = require('fast-csv')
const customParseFormat = require('dayjs/plugin/customParseFormat')
const utc = require('dayjs/plugin/utc')
const dayjs = require('dayjs').extend(customParseFormat).extend(utc)
const StreamBuf = require('../utils/stream-buf')

const {
  checkWritable,
  fs: { exists },
} = require('../utils/utils')

const SpecialValues = {
  __proto__: null,
  true: true,
  false: false,
  // as Excel writes them
  TRUE: true,
  FALSE: false,
  '#N/A': { error: '#N/A' },
  '#REF!': { error: '#REF!' },
  '#NAME?': { error: '#NAME?' },
  '#DIV/0!': { error: '#DIV/0!' },
  '#NULL!': { error: '#NULL!' },
  '#VALUE!': { error: '#VALUE!' },
  '#NUM!': { error: '#NUM!' },
}
/* eslint-ensable quote-props */

class CSV {
  constructor(workbook) {
    this.workbook = workbook
    this.worksheet = null
  }

  async readFile(filename, options) {
    options = options || {}
    if (!(await exists(filename))) {
      throw new Error(`File not found: ${filename}`)
    }
    const stream = fs.createReadStream(filename)
    try {
      return await this.read(stream, options)
    } finally {
      stream.close()
    }
  }

  read(stream, options) {
    options = options || {}

    return new Promise((resolve, reject) => {
      const worksheet = this.workbook.addWorksheet(options.sheetName)

      const dateFormats = options.dateFormats || [
        'YYYY-MM-DD[T]HH:mm:ssZ',
        'YYYY-MM-DD[T]HH:mm:ss',
        'MM-DD-YYYY',
        'YYYY-MM-DD',
      ]
      const map =
        options.map ||
        function (datum) {
          if (datum === '') {
            return null
          }
          // Number() takes blanks for 0, and an id such as 0x12 for a number
          const datumNumber = /^\s*($|0[box])/i.test(datum)
            ? NaN
            : Number(datum)
          if (Number.isFinite(datumNumber)) {
            return datumNumber
          }
          const dt = dateFormats.reduce((matchingDate, currentDateFormat) => {
            if (matchingDate) {
              return matchingDate
            }
            const dayjsObj = dayjs(datum, currentDateFormat, true)
            if (dayjsObj.isValid()) {
              return dayjsObj
            }
            return null
          }, null)
          if (dt) {
            return new Date(dt.valueOf())
          }
          const special = SpecialValues[datum]
          if (special !== undefined) {
            return special
          }
          return datum
        }

      const fail = (error) => {
        if (error) {
          worksheet.destroy()
          reject(error)
        }
      }

      const parserOptions = { ...options.parserOptions, objectMode: true }
      // The parser makes an object of each row, where these would have no key of their own
      const keysOf = (names) =>
        names.map((name) =>
          name === '' || name === '__proto__' ? Symbol(name) : name,
        )
      const { headers: given, renameHeaders } = parserOptions
      if (Array.isArray(given)) {
        parserOptions.headers = keysOf(given)
      } else if (typeof given === 'function') {
        parserOptions.headers = (row) => keysOf(given(row))
      } else if (given === true && !renameHeaders) {
        parserOptions.headers = keysOf
      }
      let headers
      const csvStream = fastCsv
        .parse(parserOptions)
        .on('headers', (names) => {
          // undefined and null stand for a column to leave out
          headers = names.filter((name) => (name ?? null) !== null)
        })
        .on('data', (data) => {
          // with headers, a row is an object
          const values = headers
            ? headers.map((name) =>
                Object.prototype.hasOwnProperty.call(data, name)
                  ? data[name]
                  : '',
              )
            : data
          worksheet.addRow(values.map(map))
        })
        .on('end', () => {
          csvStream.emit('worksheet', worksheet)
        })

      csvStream.on('worksheet', resolve).on('error', fail)

      // also fails if the stream closes before its end
      finished(stream, { writable: false }, fail)
      stream.pipe(csvStream)
    })
  }

  /**
   * @deprecated since version 4.0. You should use `CSV#read` instead. Please follow upgrade instruction: https://github.com/exceljs/exceljs/blob/master/UPGRADE-4.0.md
   */
  createInputStream() {
    throw new Error(
      '`CSV#createInputStream` is deprecated. You should use `CSV#read` instead. This method will be removed in version 5.0. Please follow upgrade instruction: https://github.com/exceljs/exceljs/blob/master/UPGRADE-4.0.md',
    )
  }

  write(stream, options) {
    return new Promise((resolve, reject) => {
      checkWritable(stream)

      options = options || {}
      // const encoding = options.encoding || 'utf8';
      // const separator = options.separator || ',';
      // const quoteChar = options.quoteChar || '\'';

      const worksheet = this.workbook.getWorksheet(
        options.sheetName || options.sheetId,
      )

      const csvStream = fastCsv.format(options.formatterOptions)
      finished(stream, { readable: false }, (error) => {
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      })
      csvStream.on('error', reject)
      // it gives bytes in UTF-8, which a file can't store in another encoding
      if (options.encoding) csvStream.setEncoding('utf8')
      csvStream.pipe(stream)
      // pipe() never ends these two
      if (stream === process.stdout || stream === process.stderr) {
        csvStream.on('end', resolve)
      }

      const { dateFormat, dateUTC } = options
      const map =
        options.map ||
        ((value) => {
          if (value) {
            if (value.text || value.hyperlink) {
              return value.hyperlink || value.text || ''
            }
            if (value.formula || value.result) {
              return value.result || ''
            }
            if (value instanceof Date) {
              if (dateFormat) {
                return dateUTC
                  ? dayjs.utc(value).format(dateFormat)
                  : dayjs(value).format(dateFormat)
              }
              return dateUTC ? dayjs.utc(value).format() : dayjs(value).format()
            }
            if (value.error) {
              return value.error
            }
            if (typeof value === 'object') {
              return JSON.stringify(value)
            }
          }
          return value
        })

      const includeEmptyRows =
        options.includeEmptyRows === undefined || options.includeEmptyRows
      let lastRow = 1
      if (worksheet) {
        worksheet.eachRow((row, rowNumber) => {
          if (includeEmptyRows) {
            while (lastRow++ < rowNumber - 1) {
              csvStream.write([])
            }
          }
          const { values } = row
          values.shift()
          csvStream.write(values.map(map))
          lastRow = rowNumber
        })
      }
      csvStream.end()
    })
  }

  async writeFile(filename, options) {
    // (opening the file empties it, so not before the text is complete)
    const buffer = await this.writeBuffer(options)
    const encoding = options?.encoding
    await fs.promises.writeFile(
      filename,
      encoding ? buffer.toString() : buffer,
      encoding,
    )
  }

  async writeBuffer(options) {
    const stream = new StreamBuf()
    await this.write(stream, options)
    return stream.read()
  }
}

module.exports = CSV
