const { execFileSync } = require('child_process')
const { EventEmitter, once } = require('events')
const fs = require('fs')
const http = require('http')
const { createRequire } = require('module')
const net = require('net')
const os = require('os')
const path = require('path')
const { Duplex, PassThrough, Readable, Stream } = require('stream')
const { strFromU8, strToU8, unzipSync, zipSync } = require('fflate')
const readableStream = require('stream-browserify')

// archiver's own dependency. Its streams are those of the streamx package.
const tar = createRequire(require.resolve('archiver'))('tar-stream')
const {
  rezip,
  incompressible,
  withDeclaredSize,
  reorder,
} = require('../utils/zip-fixtures')
const { rejectionOf } = require('../utils/tools')

const ExcelJS = verquire('exceljs')
const { promiseImmediate } = verquire('utils/utils')
const unzipLimited = verquire('utils/unzip-limited')
const ZipLimits = verquire('utils/zip-limits')

const LIMIT_CODE = 'ERR_ZIP_LIMIT_EXCEEDED'
const MB = 1024 * 1024

async function writeWorkbook(rows = 1) {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('sheet')
  for (let i = 1; i <= rows; i++) {
    ws.getCell(`A${i}`).value = `row ${i}`
    ws.getCell(`B${i}`).value = i
  }
  return Buffer.from(await wb.xlsx.writeBuffer())
}

// Adds a highly compressible entry, as a zip bomb would
function withBomb(buffer, size, name = 'xl/media/bomb.bin') {
  return rezip(buffer, (files) => ({ ...files, [name]: new Uint8Array(size) }))
}

// A zip64 archive whose one central directory record keeps its uncompressed
// size in a zip64 extra field: cut off by the end of the file, or holding
// `high` as the size's upper 32 bits in a field that declares `fieldLength`
// bytes
function withZip64Size(high, fieldLength = 8) {
  const truncated = high === undefined
  const name = Buffer.from('xl/media/x.bin')
  const record = Buffer.alloc(46 + name.length + (truncated ? 6 : 12))
  record.writeUInt32LE(0x02014b50, 0)
  record.writeUInt32LE(1, 20) // compressed size (stored)
  record.writeUInt32LE(0xffffffff, 24) // uncompressed size: see zip64 extra
  record.writeUInt16LE(name.length, 28)
  record.writeUInt16LE(truncated ? 6 : 12, 30) // extra field length
  name.copy(record, 46)
  record.writeUInt16LE(1, 46 + name.length) // zip64 extra field id
  // truncated: runs past the end
  record.writeUInt16LE(truncated ? 8 : fieldLength, 48 + name.length)
  if (!truncated) {
    record.writeUInt32LE(1, 50 + name.length)
    record.writeUInt32LE(high, 54 + name.length)
  }
  const recordOffset = 56 + 20 + 22
  const zip64End = Buffer.alloc(56)
  zip64End.writeUInt32LE(0x06064b50, 0)
  zip64End.writeUInt32LE(1, 32) // total entries
  zip64End.writeUInt32LE(recordOffset, 48) // central directory offset
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0) // zip64 end record at offset 0
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(recordOffset, 16)
  return Buffer.concat([zip64End, locator, end, record])
}

// Puts the parts a worksheet depends on first, so the streaming reader
// streams the worksheet rather than buffering it (Excel and exceljs write
// the worksheet first)
function streamedLayoutFiles(files, last = []) {
  return reorder(files, {
    first: [
      'xl/_rels/workbook.xml.rels',
      'xl/workbook.xml',
      'xl/sharedStrings.xml',
    ].filter((name) => !last.includes(name)),
    last,
  })
}

// Puts a worksheet first, before every part it depends on, as Excel and
// exceljs write it, so the streaming reader buffers it
function sheetFirst(buffer) {
  return rezip(buffer, (files) =>
    reorder(files, { first: ['xl/worksheets/sheet1.xml'] }),
  )
}

const BROKEN_RELS = strToU8('<Relationships><Relationship Id="rId1" <<<broken')
const BROKEN_SHEET = strToU8('<worksheet><sheetData><row r="1" <<<broken')

// A workbook whose sheet has `count` hyperlinked cells
async function hyperlinkWorkbook(count) {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('sheet')
  for (let i = 1; i <= count; i++) {
    ws.getCell(`A${i}`).value = {
      text: `link ${i}`,
      hyperlink: `https://example.com/${i}`,
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer())
}

// A 50-row workbook laid out to stream, followed by 3000 tiny entries
async function paddedWorkbook() {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('sheet')
  // strings, so the worksheet streams (after the shared strings)
  for (let i = 1; i <= 50; i++) ws.addRow([i, 'row'])
  return rezip(
    streamedLayout(Buffer.from(await wb.xlsx.writeBuffer())),
    (files) => {
      const padded = { ...files }
      for (let i = 0; i < 3000; i++) {
        padded[`xl/media/pad${i}`] = [strToU8('x'), { level: 0 }]
      }
      return padded
    },
  )
}

// An input that hands out `buffer` 4096 bytes at a time, each on its own
// macrotask; `offset` is how far it has got
function pacedInput(buffer) {
  const paced = { offset: 0 }
  paced.input = new Readable({
    read() {
      setImmediate(() =>
        this.push(
          paced.offset < buffer.length
            ? buffer.subarray(paced.offset, (paced.offset += 4096))
            : null,
        ),
      )
    },
  })
  return paced
}

// Streams three worksheets, each a row of its name and a date: one before the
// shared strings, one between them and the styles, and one after both. The
// input holds back all but the start of the last one's entry until that
// worksheet is handed out. Resolves with the rows, in the order they come.
async function streamAcrossStrings(options) {
  const wb = new ExcelJS.Workbook()
  for (const name of ['one', 'two', 'three']) {
    wb.addWorksheet(name).addRow([name, new Date(Date.UTC(2021, 0, 1))])
  }
  const last = 'xl/worksheets/sheet3.xml'
  const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
    reorder(files, {
      first: [
        'xl/_rels/workbook.xml.rels',
        'xl/workbook.xml',
        'xl/worksheets/sheet1.xml',
        'xl/sharedStrings.xml',
        'xl/worksheets/sheet2.xml',
        'xl/styles.xml',
        last,
      ],
    }),
  )
  const start = buffer.indexOf(last) + last.length
  let release
  const handedOut = new Promise((resolve) => {
    release = resolve
  })
  const input = Readable.from(
    (async function* () {
      yield buffer.subarray(0, start)
      await handedOut
      yield buffer.subarray(start)
    })(),
  )
  const rows = []
  const reading = (async () => {
    for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
      input,
      options,
    )) {
      if (worksheet.name === 'three') release()
      for await (const row of worksheet) {
        rows.push([row.getCell(1).value, row.getCell(2).value])
      }
    }
  })()
  await withinTime(reading, 'the last worksheet, which should stream,')
  return rows
}

// A legacy (pre-streams2) input: it emits the next of `chunks` as soon as it
// is resumed, and 'end' right after the last
function legacyInput(chunks) {
  const input = new Stream()
  let paused = false
  let sent = 0
  input.pause = () => {
    paused = true
  }
  input.resume = () => {
    paused = false
    while (!paused && sent < chunks.length) input.emit('data', chunks[sent++])
    if (sent === chunks.length) input.emit('end')
  }
  setImmediate(input.resume)
  return input
}

// `buffer` in chunks of 4096 bytes
function chunksOf(buffer) {
  const chunks = []
  for (let i = 0; i < buffer.length; i += 4096) {
    chunks.push(buffer.subarray(i, i + 4096))
  }
  return chunks
}

// Extracts a tar archive of `files`, which comes in chunks of 4096 bytes
async function extractTar(files) {
  const pack = tar.pack()
  for (const file of files) pack.entry({ name: 'book.xlsx' }, file)
  pack.finalize()
  const archive = Buffer.concat(await Readable.from(pack).toArray())
  return Readable.from(chunksOf(archive)).pipe(tar.extract())
}

// Streams a 2000-row workbook of numbers, laid out to stream and edited by
// `edit`, with a stored megabyte after the worksheet, through a paced input.
// Resolves with its rows and how far into the archive (of `length` bytes)
// the reader had got at the first row.
async function firstRowOfNumbers(edit, options) {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('sheet')
  for (let i = 1; i <= 2000; i++) ws.addRow([i, i * 2])
  const buffer = rezip(
    streamedLayout(Buffer.from(await wb.xlsx.writeBuffer())),
    (files) => ({
      ...edit(files),
      'xl/media/after.bin': [incompressible(MB), { level: 0 }],
    }),
  )
  const paced = pacedInput(buffer)
  let readAtFirstRow
  let rows = 0
  for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
    paced.input,
    options,
  )) {
    for await (const row of worksheet) {
      if (readAtFirstRow === undefined) readAtFirstRow = paced.offset
      if (row) rows++
    }
  }
  return { rows, readAtFirstRow, length: buffer.length }
}

function streamedLayout(buffer) {
  return rezip(buffer, streamedLayoutFiles)
}

// Pads an xlsx with stored, empty directory records until it has `total`
// entries: both readers count them, and load() skips them, which keeps the
// fixture cheap to build and to read
function withEntryCount(buffer, total) {
  return rezip(buffer, (files) => {
    const padded = { ...files }
    for (let i = Object.keys(files).length; i < total; i++) {
      padded[`xl/media/pad${i}`] = [{}, { level: 0 }]
    }
    return padded
  })
}

// Adds `copies` more central directory records for `entryName`, all pointing
// at its one compressed body, the way overlapping-entry zip bombs are built
function withOverlappingEntries(buffer, entryName, copies) {
  const eocd = buffer.length - 22
  const count = buffer.readUInt16LE(eocd + 10)
  const cdSize = buffer.readUInt32LE(eocd + 12)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  let record
  for (let i = cdOffset; i < cdOffset + cdSize;) {
    const nameLength = buffer.readUInt16LE(i + 28)
    const length =
      46 +
      nameLength +
      buffer.readUInt16LE(i + 30) +
      buffer.readUInt16LE(i + 32)
    if (buffer.toString('latin1', i + 46, i + 46 + nameLength) === entryName) {
      record = buffer.subarray(i, i + length)
    }
    i += length
  }
  if (!record) throw new Error(`entry not found: ${entryName}`)
  const trailer = Buffer.from(buffer.subarray(eocd))
  trailer.writeUInt16LE(count + copies, 8)
  trailer.writeUInt16LE(count + copies, 10)
  trailer.writeUInt32LE(cdSize + copies * record.length, 12)
  return Buffer.concat([
    buffer.subarray(0, cdOffset + cdSize),
    ...Array(copies).fill(record),
    trailer,
  ])
}

// Cuts an xlsx off halfway through an entry's compressed data, as an
// interrupted upload would
function truncatedIn(buffer, entryName) {
  const zipped = rezip(buffer, (files) => files)
  let offset = 0
  while (zipped.readUInt32LE(offset) === 0x04034b50) {
    const compressedSize = zipped.readUInt32LE(offset + 18)
    const nameLength = zipped.readUInt16LE(offset + 26)
    const name = zipped.toString(
      'latin1',
      offset + 30,
      offset + 30 + nameLength,
    )
    const dataStart =
      offset + 30 + nameLength + zipped.readUInt16LE(offset + 28)
    if (name === entryName) {
      return zipped.subarray(0, dataStart + Math.ceil(compressedSize / 2))
    }
    offset = dataStart + compressedSize
  }
  throw new Error(`entry not found: ${entryName}`)
}

// The error load() rejects an archive it can't read with
function expectInvalidZip(error, cause) {
  expect(error, 'expected the load to fail').to.be.an.instanceOf(Error)
  expect(error.code).to.equal('ERR_INVALID_ZIP')
  expect(error.message).to.match(/not a valid zip archive/)
  if (cause) expect(error.cause.message).to.equal(cause)
}

async function expectLimitError(promise, pattern) {
  const error = await rejectionOf(promise)
  expect(error, 'expected a zip limit error').to.be.an.instanceOf(Error)
  expect(error.code).to.equal(LIMIT_CODE)
  expect(error.message).to.match(pattern)
}

// Runs a read() to its end: resolves with its 'error', or undefined on 'end'
function settle(reader) {
  return new Promise((resolve) => {
    reader.on('error', resolve)
    reader.on('end', () => resolve(undefined))
    reader.read()
  })
}

// Runs `fn`, then resolves with the unhandled rejections it caused
async function unhandledRejectionsOf(fn) {
  const unhandled = []
  const onUnhandled = (error) => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  try {
    await fn()
    // let the rejections of promises it dropped be reported
    await promiseImmediate()
    await promiseImmediate()
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
  }
  return unhandled
}

// Retries, as a file a reader closes asynchronously can still be open on
// Windows, which then refuses to remove it
function removeDir(dir) {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 50,
  })
}

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exceljs-zip-limits-'))
  try {
    return await fn(dir)
  } finally {
    removeDir(dir)
  }
}

// Fails rather than hangs if `promise` doesn't settle in time
function withinTime(promise, what, ms = 1500) {
  let timer
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} never settled`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

// Runs `read` (a streamed read, resolving with its rows), counting the bytes
// zlib inflates meanwhile, for the parts the reader inflates
async function inflatedBytesOf(read) {
  const zlib = require('zlib')
  const { createInflateRaw } = zlib
  let bytes = 0
  // (zlib's exports are getters: replace this one with a property)
  Object.defineProperty(zlib, 'createInflateRaw', {
    configurable: true,
    writable: true,
    value: (...args) => {
      const inflater = createInflateRaw(...args)
      inflater.on('data', (chunk) => {
        bytes += chunk.length
      })
      return inflater
    },
  })
  try {
    const rows = await read()
    return { rows, bytes }
  } finally {
    Object.defineProperty(zlib, 'createInflateRaw', {
      configurable: true,
      writable: true,
      value: createInflateRaw,
    })
  }
}

async function streamRead(input, options) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, options)
  let rows = 0
  for await (const worksheet of reader) {
    for await (const row of worksheet) {
      if (row) rows++
    }
  }
  return rows
}

describe('zip decompression limits', function () {
  // some specs read thousands of rows, which takes a busy machine longer than
  // the default 2 seconds
  this.timeout(10000)

  let small
  let tooManyEntries
  before(async function () {
    this.timeout(30000)
    small = await writeWorkbook()
    tooManyEntries = withEntryCount(small, 10001)
  })

  describe('xlsx.load', () => {
    it('reads a highly compressible entry under the default limits', async function () {
      this.timeout(10000)
      const wb = new ExcelJS.Workbook()
      await wb.xlsx.load(withBomb(small, 8 * MB))
      expect(wb.getWorksheet('sheet').getCell('A1').value).to.equal('row 1')
    })

    it('rejects input that is not a zip archive with ERR_INVALID_ZIP', async () => {
      const errors = await Promise.all(
        [Buffer.from('not a zip file'), Buffer.alloc(0)].map((data) =>
          rejectionOf(new ExcelJS.Workbook().xlsx.load(data)),
        ),
      )
      errors.forEach((error) => expectInvalidZip(error))
    })

    it('rejects an entry whose deflate data is corrupt with ERR_INVALID_ZIP', async () => {
      const zip = Buffer.from(rezip(small))
      // the first entry's data: garbage, which can't be inflated
      const dataStart = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28)
      zip.fill(0xff, dataStart, dataStart + 16)
      const error = await rejectionOf(new ExcelJS.Workbook().xlsx.load(zip))
      expectInvalidZip(error)
      // the cause is zlib's own error, not an intermediate one
      expect(error.cause.code).to.equal('Z_DATA_ERROR')
    })

    it('loads a workbook from a view other than a Uint8Array, in place', async () => {
      // a DataView over the archive, at an offset into a bigger buffer
      const padded = Buffer.concat([Buffer.alloc(13), small, Buffer.alloc(7)])
      const views = [
        new DataView(padded.buffer, padded.byteOffset + 13, small.length),
        new Uint16Array(
          // (a copy with its own ArrayBuffer, of an even length)
          new Uint8Array(Buffer.concat([small, Buffer.alloc(small.length % 2)]))
            .buffer,
        ),
      ]
      const values = await Promise.all(
        views.map(async (view) => {
          const wb = new ExcelJS.Workbook()
          await wb.xlsx.load(view)
          return wb.getWorksheet('sheet').getCell('A1').value
        }),
      )
      expect(values).to.deep.equal(['row 1', 'row 1'])
    })

    it('rejects a corrupt archive of any supported type, from any realm, with ERR_INVALID_ZIP', async () => {
      const vm = require('vm')
      const bytes = Buffer.from('not a zip archive, but long enough to look')
      const foreign = vm.runInNewContext(`new Uint8Array(${bytes.length})`)
      foreign.set(bytes)
      const inputs = {
        Buffer: bytes,
        Uint8Array: new Uint8Array(bytes),
        ArrayBuffer: new Uint8Array(bytes).buffer,
        'Uint8Array of another realm': foreign,
        'ArrayBuffer of another realm': foreign.buffer,
      }
      const errors = await Promise.all(
        Object.values(inputs).map((input) =>
          rejectionOf(new ExcelJS.Workbook().xlsx.load(input)),
        ),
      )
      Object.keys(inputs).forEach((type, i) => {
        expect(errors[i] && errors[i].code, type).to.equal('ERR_INVALID_ZIP')
      })
      // not a supported type at all: no code
      const error = await rejectionOf(new ExcelJS.Workbook().xlsx.load({}))
      expect(error.message).to.match(/supported JavaScript type/)
      expect(error.code).to.equal(undefined)
    })

    it('reads its own copy of a stream it is given, even of one chunk', async () => {
      // stored entries are read in place: from the caller's buffer, they
      // would change as the caller reuses it
      const stored = Buffer.from(zipSync(unzipSync(small), { level: 0 }))
      const wb = new ExcelJS.Workbook()
      const { load } = wb.xlsx
      let loaded
      wb.xlsx.load = (data, options) => {
        loaded = data
        return load.call(wb.xlsx, data, options)
      }
      await wb.xlsx.read(Readable.from([stored]))
      expect(wb.getWorksheet('sheet').getCell('A1').value).to.equal('row 1')
      // what load() reads is a copy, not the caller's chunk: small buffers
      // can share Node's allocation pool, so compare the memory they span
      const overlaps =
        loaded.buffer === stored.buffer &&
        loaded.byteOffset < stored.byteOffset + stored.length &&
        stored.byteOffset < loaded.byteOffset + loaded.length
      expect(overlaps).to.equal(false)
    })

    it('reads a file too big to read whole through a stream', async () => {
      await withTempDir(async (dir) => {
        const filename = path.join(dir, 'big.xlsx')
        fs.writeFileSync(filename, small)
        // as if over the 2 GiB fs.promises.readFile can read
        const { stat, readFile } = fs.promises
        fs.promises.stat = async (...args) => ({
          ...(await stat(...args)),
          size: 2 ** 31,
        })
        fs.promises.readFile = async () => {
          throw Object.assign(
            new RangeError('File size is greater than 2 GiB'),
            {
              code: 'ERR_FS_FILE_TOO_LARGE',
            },
          )
        }
        try {
          const wb = new ExcelJS.Workbook()
          await wb.xlsx.readFile(filename)
          expect(wb.getWorksheet('sheet').getCell('A1').value).to.equal('row 1')
        } finally {
          fs.promises.stat = stat
          fs.promises.readFile = readFile
        }
      })
    })

    it('rejects invalid limits before reading the input', async () => {
      let pulled = 0
      const input = new Readable({
        read() {
          pulled++
          this.push(pulled > 200 ? null : Buffer.alloc(MB))
        },
      })
      const error = await rejectionOf(
        new ExcelJS.Workbook().xlsx.read(input, { maxUncompressedSize: '1' }),
      )
      expect(error).to.be.an.instanceOf(TypeError)
      expect(pulled).to.equal(0)
      input.destroy()
      // before even looking for the file
      const fileError = await rejectionOf(
        new ExcelJS.Workbook().xlsx.readFile('no-such-file.xlsx', {
          maxEntries: -1,
        }),
      )
      expect(fileError).to.be.an.instanceOf(TypeError)
    })

    it('reads normally within the limits', async () => {
      const wb = new ExcelJS.Workbook()
      await wb.xlsx.load(small, {
        maxEntries: 100,
        maxUncompressedSize: 10 * MB,
      })
      expect(wb.getWorksheet('sheet').getCell('B1').value).to.equal(1)
    })

    it('rejects an archive whose uncompressed size exceeds maxUncompressedSize', async () => {
      const bomb = withBomb(small, 8 * MB)
      expect(bomb.length).to.be.below(MB)
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(bomb, { maxUncompressedSize: 4 * MB }),
        /maxUncompressedSize/,
      )
    })

    it('rejects a huge declared size before allocating it', async () => {
      const lying = withDeclaredSize(
        withBomb(small, 1024),
        'xl/media/bomb.bin',
        0xfffffff0,
      )
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(lying, { maxUncompressedSize: MB }),
        /maxUncompressedSize/,
      )
    })

    it('counts every entry that shares compressed data', async () => {
      // Each copy is read in full, so each one counts
      const overlapping = withOverlappingEntries(
        withBomb(small, 8 * MB),
        'xl/media/bomb.bin',
        2,
      )
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(overlapping, {
          maxUncompressedSize: 20 * MB,
        }),
        /maxUncompressedSize/,
      )
    })

    it('loads a workbook whose records share an entry, inflating it once', async () => {
      // two equal sheets, of which the archive holds one
      const book = new ExcelJS.Workbook()
      for (const name of ['one', 'two']) book.addWorksheet(name).addRow([42])
      const zip = rezip(Buffer.from(await book.xlsx.writeBuffer()), (files) => {
        delete files['xl/worksheets/sheet2.xml']
        return files
      })
      const shared = withOverlappingEntries(zip, 'xl/worksheets/sheet1.xml', 1)
      shared.write('sheet2', shared.lastIndexOf('sheet1'))
      const zlib = require('zlib')
      const { inflateRawSync } = zlib
      let inflations = 0
      zlib.inflateRawSync = (...args) => {
        inflations++
        return inflateRawSync(...args)
      }
      const wb = new ExcelJS.Workbook()
      try {
        await wb.xlsx.load(shared)
      } finally {
        zlib.inflateRawSync = inflateRawSync
      }
      expect(
        wb.worksheets.map((ws) => [ws.name, ws.getCell('A1').value]),
      ).to.deep.equal([
        ['one', 42],
        ['two', 42],
      ])
      // each entry the archive holds
      expect(inflations).to.equal(Object.keys(unzipSync(zip)).length)
    })

    it('rejects a directory that claims more than maxEntries before walking it', async () => {
      const claimed = Buffer.from(small)
      const end = claimed.length - 22
      claimed.writeUInt16LE(60000, end + 8)
      claimed.writeUInt16LE(60000, end + 10)
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(claimed, { maxEntries: 20 }),
        /maxEntries/,
      )
    })

    it('rejects a zip64 size that runs past the end of the data', async () => {
      // read as NaN, it would make every later limit check pass
      const error = await rejectionOf(
        new ExcelJS.Workbook().xlsx.load(withZip64Size()),
      )
      expectInvalidZip(error, 'invalid zip data')
    })

    it('rejects a zip64 size too large to hold exactly', async () => {
      // 2^53 + 1 would silently read as 2^53
      const zip = withZip64Size(0x200000)
      const loads = [
        new ExcelJS.Workbook().xlsx.load(zip),
        new ExcelJS.Workbook().xlsx.load(zip, {
          maxEntries: null,
          maxUncompressedSize: null,
        }),
      ]
      for (const error of await Promise.all(loads.map(rejectionOf))) {
        expectInvalidZip(error, 'invalid zip data')
      }
    })

    it('rejects a zip64 size that runs past its extra field', async () => {
      // the field declares 4 bytes, so the 8-byte size would take in 4 bytes
      // that aren't part of it
      const error = await rejectionOf(
        new ExcelJS.Workbook().xlsx.load(withZip64Size(0, 4)),
      )
      expectInvalidZip(error, 'invalid zip data')
    })

    it('ignores a zip64 locator that points at no zip64 end record', async () => {
      // as fflate does: the archive's regular end record is still valid
      const zipped = rezip(small)
      const eocd = zipped.length - 22
      // out of range, and in range but not at a zip64 end record
      const locators = [
        0xffffffffffffffffn,
        BigInt(zipped.length + 1000),
        0n,
        10n,
        40n,
      ].map((offset) => {
        const locator = Buffer.alloc(20)
        locator.writeUInt32LE(0x07064b50, 0)
        locator.writeBigUInt64LE(offset, 8)
        return locator
      })
      await Promise.all(
        locators.map(async (locator) => {
          const stray = Buffer.concat([
            zipped.subarray(0, eocd),
            locator,
            zipped.subarray(eocd),
          ])
          const wb = new ExcelJS.Workbook()
          await wb.xlsx.load(stray)
          expect(wb.getWorksheet('sheet').getCell('A1').value).to.equal('row 1')
        }),
      )
    })

    it('reads an archive with an empty styles.xml or core.xml', async () => {
      // as earlier versions did: a part without any element isn't cut-off XML
      const contents = { empty: '', newline: '\n', bom: '\ufeff' }
      const cases = ['xl/styles.xml', 'docProps/core.xml'].flatMap((part) =>
        Object.entries(contents).map(([name, content]) => ({
          part,
          name,
          content,
        })),
      )
      await Promise.all(
        cases.map(async ({ part, name, content }) => {
          const wb = new ExcelJS.Workbook()
          await wb.xlsx.load(
            rezip(small, (files) => ({ ...files, [part]: strToU8(content) })),
          )
          expect(
            wb.getWorksheet('sheet').getCell('A1').value,
            `${part} ${name}`,
          ).to.equal('row 1')
        }),
      )
    })

    it('reads in full, or counts, a large entry that under-declares its size', async () => {
      // incompressible, so its compressed data is fed to the inflater in
      // several chunks, the output buffer growing past the declared size
      const random = incompressible(300 * 1024)
      const lying = withDeclaredSize(
        rezip(small, (files) => ({ ...files, 'xl/media/r.bin': random })),
        'xl/media/r.bin',
        1000,
      )
      const files = unzipLimited(
        lying,
        new ZipLimits({}, ZipLimits.BUFFERED_DEFAULTS),
      )
      expect(Buffer.from(files['xl/media/r.bin'])).to.deep.equal(
        Buffer.from(random),
      )
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(lying, {
          maxUncompressedSize: 200 * 1024,
        }),
        /maxUncompressedSize/,
      )
    })

    it('counts what an entry that under-declares its size inflates to', async () => {
      // Declares 1 byte but inflates to 8 MiB: counting declared sizes alone
      // would let it through while it is inflated in full
      const lying = withDeclaredSize(
        withBomb(small, 8 * MB),
        'xl/media/bomb.bin',
        1,
      )
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(lying, {
          maxUncompressedSize: 4 * MB,
        }),
        /maxUncompressedSize/,
      )
      // within the limit, its declared size being wrong doesn't matter
      const files = unzipLimited(
        lying,
        new ZipLimits({}, ZipLimits.BUFFERED_DEFAULTS),
      )
      expect(files['xl/media/bomb.bin'].length).to.equal(8 * MB)
    })

    it('rejects an archive with more than maxEntries entries', async () => {
      const entries = Object.keys(unzipSync(small)).length
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(small, { maxEntries: entries - 1 }),
        /maxEntries/,
      )
      await new ExcelJS.Workbook().xlsx.load(small, { maxEntries: entries })
    })

    it('applies the limits to xlsx.read', async () => {
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.read(
          Readable.from([withBomb(small, 8 * MB)]),
          { maxUncompressedSize: 4 * MB },
        ),
        /maxUncompressedSize/,
      )
    })

    it('applies the limits to xlsx.readFile', async () => {
      await withTempDir(async (dir) => {
        const filename = path.join(dir, 'bomb.xlsx')
        fs.writeFileSync(filename, withBomb(small, 8 * MB))
        await expectLimitError(
          new ExcelJS.Workbook().xlsx.readFile(filename, {
            maxUncompressedSize: 4 * MB,
          }),
          /maxUncompressedSize/,
        )
      })
    })

    it('treats a limit of 0 as rejecting everything', async () => {
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(small, { maxEntries: 0 }),
        /more than 0 entries/,
      )
      await expectLimitError(
        new ExcelJS.Workbook().xlsx.load(small, { maxUncompressedSize: 0 }),
        /exceeds 0 bytes/,
      )
      await expectLimitError(
        streamRead(Readable.from([small]), { maxEntries: 0 }),
        /more than 0 entries/,
      )
      await expectLimitError(
        streamRead(Readable.from([small]), { maxUncompressedSize: 0 }),
        /exceeds 0 bytes/,
      )
    })

    it('validates the limit options', async () => {
      const invalid = [-1, NaN, '10']
      const options = ['maxEntries', 'maxUncompressedSize'].flatMap((name) =>
        invalid.map((value) => ({ [name]: value })),
      )
      const errors = await Promise.all(
        options.map((option) =>
          rejectionOf(new ExcelJS.Workbook().xlsx.load(small, option)),
        ),
      )
      errors.forEach((error, i) => {
        const label = JSON.stringify(options[i])
        expect(error, label).to.be.an.instanceOf(TypeError)
      })
    })

    describe('defaults', () => {
      it('rejects a declared size over 1 GiB without any options', async () => {
        const lying = withDeclaredSize(
          withBomb(small, 1024),
          'xl/media/bomb.bin',
          0xfffffff0,
        )
        await expectLimitError(
          new ExcelJS.Workbook().xlsx.load(lying),
          /1073741824 bytes \(maxUncompressedSize\)/,
        )
      })

      it('rejects more than 10000 entries without any options', async () => {
        await expectLimitError(
          new ExcelJS.Workbook().xlsx.load(tooManyEntries),
          /more than 10000 entries/,
        )
      })

      it('can be disabled with null', async () => {
        const wb = new ExcelJS.Workbook()
        await wb.xlsx.load(tooManyEntries, { maxEntries: null })
        expect(wb.getWorksheet('sheet').getCell('A1').value).to.equal('row 1')
      })
    })
  })

  describe('stream WorkbookReader', () => {
    let large
    before(async () => {
      large = await writeWorkbook(5000)
    })

    it('keeps the limits given to a call to that call only', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
        { maxUncompressedSize: 64 * 1024 },
      )
      // lifted for this call
      for await (const { value } of reader.parse(undefined, {
        worksheets: 'emit',
        sharedStrings: 'cache',
        maxUncompressedSize: null,
      })) {
        if (value && value.read) await value.read()
      }
      // back to the constructor's
      await expectLimitError(
        (async () => {
          for await (const { value } of reader.parse(Readable.from([large]))) {
            if (value && value.read) await value.read()
          }
        })(),
        /maxUncompressedSize/,
      )
    })

    it("keeps the constructor's limits when reader.options is changed in place", async () => {
      const readAll = async (reader, ...args) => {
        for await (const { value } of reader.parse(...args)) {
          if (value && value.read) await value.read()
        }
      }
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
        { maxUncompressedSize: 64 * 1024 },
      )
      reader.options.maxUncompressedSize = null
      await readAll(reader)
      // these options replace reader.options, lift and all
      await readAll(reader, Readable.from([small]), {
        worksheets: 'emit',
        sharedStrings: 'cache',
      })
      await expectLimitError(
        readAll(reader, Readable.from([large])),
        /maxUncompressedSize/,
      )
    })

    it('reads the shared strings of an archive whose workbook rels hold no element', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('a').addRow([1, 'one'])
      wb.addWorksheet('b').addRow(['two', 2])
      // shared strings after the worksheets, as Excel writes them
      const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
        reorder(
          { ...files, 'xl/_rels/workbook.xml.rels': strToU8('') },
          {
            first: ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels'],
            last: ['xl/sharedStrings.xml'],
          },
        ),
      )
      const values = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        for await (const row of worksheet) {
          values.push([1, 2].map((col) => row.getCell(col).value))
        }
      }
      expect(values).to.deep.equal([
        [1, 'one'],
        ['two', 2],
      ])
    })

    it('reads an archive whose workbook rels hold no element', async () => {
      await Promise.all(
        ['', '  ', '<?xml version="1.0"?>'].map(async (rels) => {
          const buffer = streamedLayout(
            rezip(small, (files) => ({
              ...files,
              'xl/_rels/workbook.xml.rels': strToU8(rels),
            })),
          )
          expect(await streamRead(Readable.from([buffer]))).to.equal(1)
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(
            Readable.from([buffer]),
          )
          reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
          expect(await settle(reader)).to.equal(undefined)
        }),
      )
    })

    it('charges the parts it skips their compressed size', async function () {
      this.timeout(10000)
      const buffer = rezip(small, (files) => ({
        ...files,
        'xl/media/random.bin': incompressible(5 * MB),
      }))
      await expectLimitError(
        streamRead(Readable.from([buffer]), { maxUncompressedSize: MB }),
        /maxUncompressedSize/,
      )
    })

    it('closes a file it opened before reporting a failed worksheet read()', async function () {
      this.timeout(10000)
      const broken = streamedLayout(
        rezip(large, (files) => ({
          ...files,
          'xl/worksheets/sheet1.xml': strToU8(
            Buffer.from(files['xl/worksheets/sheet1.xml'])
              .toString()
              .replace('</sheetData>', '</sheetDatax>'),
          ),
          // so the file is still being read when the worksheet fails
          'xl/media/padding.bin': [incompressible(4 * MB), { level: 0 }],
        })),
      )
      await withTempDir(async (dir) => {
        const filename = path.join(dir, 'broken.xlsx')
        fs.writeFileSync(filename, broken)
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename)
        reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
        let closed
        const error = await new Promise((resolve) => {
          reader.on('error', (e) => {
            closed = reader.stream.closed
            resolve(e)
          })
          reader.on('end', () => resolve(undefined))
          reader.read()
        })
        expect(error).to.be.an.instanceOf(Error)
        expect(closed).to.equal(true)
      })
    })

    it('leaves the error of a read() it stopped waiting for unhandled', async () => {
      const broken = streamedLayout(
        rezip(large, (files) => ({
          ...files,
          'xl/worksheets/sheet1.xml': strToU8(
            Buffer.from(files['xl/worksheets/sheet1.xml'])
              .toString()
              .replace('</sheetData>', '</sheetDatax>'),
          ),
        })),
      )
      const unhandled = await unhandledRejectionsOf(async () => {
        let onUnhandled
        const reported = new Promise((resolve) => {
          onUnhandled = resolve
          process.once('unhandledRejection', resolve)
        })
        for await (const {
          eventType,
          value,
        } of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([broken]),
        ).parse()) {
          if (eventType === 'worksheet') {
            value.on('row', () => {})
            value.read()
            break
          }
        }
        try {
          await withinTime(reported, 'the unhandled rejection')
        } finally {
          process.removeListener('unhandledRejection', onUnhandled)
        }
      })
      expect(unhandled.length).to.be.above(0)
      expect(unhandled[0].message).to.match(/close tag/)
    })

    it('emits hyperlinks before the worksheets of a workbook without shared strings', async () => {
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      ws.getCell('A1').value = {
        text: 'link',
        hyperlink: 'https://example.com/',
      }
      ws.getCell('B1').value = 1
      const linked = Buffer.from(await wb.xlsx.writeBuffer())
      // the workbook parts first, rels listing no shared strings, then the
      // sheet, then its rels
      const buffer = rezip(linked, (files) => {
        const rels = 'xl/_rels/workbook.xml.rels'
        const noStrings = Buffer.from(files[rels])
          .toString()
          .replace(/<Relationship [^>]*sharedStrings[^>]*\/>/, '')
        const rest = { ...files, [rels]: strToU8(noStrings) }
        delete rest['xl/sharedStrings.xml']
        return reorder(rest, {
          first: [rels, 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'],
          last: ['xl/worksheets/_rels/sheet1.xml.rels'],
        })
      })
      const order = []
      for await (const { eventType } of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { hyperlinks: 'emit' },
      ).parse()) {
        if (eventType === 'worksheet' || eventType === 'hyperlinks') {
          order.push(eventType)
        }
      }
      expect(order).to.deep.equal(['hyperlinks', 'worksheet'])
    })

    it('streams the dates of a 1904 workbook, and its sheets with their names and ids', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        './spec/integration/data/1904.xlsx',
        { styles: 'cache' },
      )
      const sheets = []
      let date
      for await (const worksheet of reader) {
        sheets.push([worksheet.id, worksheet.name])
        for await (const row of worksheet) {
          if (worksheet.name === 'Sheet1' && row.number === 4) {
            date = row.getCell(2).value
          }
        }
      }
      // (in archive order)
      expect(sheets.sort()).to.deep.equal([
        [1, 'Sheet1'],
        [2, 'Sheet2'],
        [3, 'Sheet3'],
      ])
      expect(date).to.be.an.instanceOf(Date)
      expect(date.toISOString()).to.equal('1904-01-01T00:00:00.000Z')
      // and read() finishes
      const events = new ExcelJS.stream.xlsx.WorkbookReader(
        './spec/integration/data/1904.xlsx',
      )
      const finished = new Promise((resolve) => events.on('finished', resolve))
      expect(await settle(events)).to.equal(undefined)
      await withinTime(finished, "the 'finished' event")
    })

    it('reads a reused reader with nothing of the previous archive', async () => {
      const book = async (text) => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('sheet').addRow([text, new Date(Date.UTC(2021, 0, 1))])
        return Buffer.from(await wb.xlsx.writeBuffer())
      }
      const first = streamedLayout(await book('alpha'))
      const beta = await book('beta')
      // Reads `first`, then `second`, with one reader: the cell values of each
      const valuesOf = async (second, options) => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([first]),
          options,
        )
        const read = async (input) => {
          const values = []
          for await (const { eventType, value } of reader.parse(input)) {
            if (eventType === 'worksheet') {
              for await (const row of value) {
                values.push(row.getCell(1).value, row.getCell(2).value)
              }
            }
          }
          return values
        }
        expect((await read())[0]).to.equal('alpha')
        return read(Readable.from([second]))
      }
      const layout = (order) =>
        rezip(beta, (files) => reorder(files, { first: order }))
      const head = ['xl/_rels/workbook.xml.rels', 'xl/workbook.xml']
      // the sheet before its shared strings: the first archive's would
      // stream it with theirs
      const [text] = await valuesOf(
        layout([...head, 'xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml']),
      )
      expect(text).to.equal('beta')
      // the sheet before its styles: the first archive's having been read
      // would stream it with none, its date a number
      const [, date] = await valuesOf(
        layout([
          ...head,
          'xl/sharedStrings.xml',
          'xl/worksheets/sheet1.xml',
          'xl/styles.xml',
        ]),
        { styles: 'cache' },
      )
      expect(date).to.be.an.instanceOf(Date)
      // an archive without workbook rels leaves none of the previous one's
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([first]),
      )
      for await (const item of reader.parse()) expect(item).to.be.ok()
      expect(reader.workbookRels).to.be.an('array')
      const noRels = rezip(beta, (files) => {
        const rest = { ...files }
        delete rest['xl/_rels/workbook.xml.rels']
        return rest
      })
      for await (const item of reader.parse(Readable.from([noRels]))) {
        expect(item).to.be.ok()
      }
      expect(reader.workbookRels).to.equal(undefined)
    })

    it('takes the first of duplicate relationships and sheets, as before', async () => {
      const buffer = streamedLayout(
        rezip(small, (files) => {
          const rels = Buffer.from(files['xl/_rels/workbook.xml.rels'])
            .toString()
            .replace(
              '</Relationships>',
              '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
            )
          const workbook = Buffer.from(files['xl/workbook.xml'])
            .toString()
            .replace(
              '</sheets>',
              '<sheet sheetId="8" name="later rel" r:id="rId99"/><sheet sheetId="9" name="later sheet" r:id="rId4"/></sheets>',
            )
          return {
            ...files,
            'xl/_rels/workbook.xml.rels': strToU8(rels),
            'xl/workbook.xml': strToU8(workbook),
          }
        }),
      )
      const sheets = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        sheets.push([worksheet.id, worksheet.name])
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) {
          // read the rows
        }
      }
      expect(sheets).to.deep.equal([[1, 'sheet']])
    })

    it('gives a constructor option given as undefined its default', () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader('x.xlsx', {
        worksheets: undefined,
        sharedStrings: undefined,
        hyperlinks: undefined,
        styles: undefined,
        entries: undefined,
      })
      expect(reader.options).to.deep.equal({
        worksheets: 'emit',
        sharedStrings: 'cache',
        hyperlinks: 'ignore',
        styles: 'ignore',
        entries: 'ignore',
      })
    })

    it('takes options holding any object as they are', async () => {
      // e.g. a logger with a back-reference: never walked into
      const logger = { name: 'log' }
      logger.self = logger
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        { logger },
      )
      expect(reader.options.logger).to.equal(logger)
      let rows = 0
      for await (const worksheet of reader) {
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) rows++
      }
      expect(rows).to.equal(1)
    })

    describe('holding back a file input of 64 KiB chunks', () => {
      let dir
      let filename
      before(async function () {
        this.timeout(30000)
        const wb = new ExcelJS.Workbook()
        const ws = wb.addWorksheet('sheet')
        for (let i = 1; i <= 50; i++) ws.addRow([i, 'row'])
        // the sheet streams, then 6000 tiny entries follow it
        const buffer = rezip(
          streamedLayout(Buffer.from(await wb.xlsx.writeBuffer())),
          (files) => {
            const padded = { ...files }
            for (let i = 0; i < 6000; i++) {
              padded[`xl/media/pad${i}`] = [strToU8('x'), { level: 0 }]
            }
            return padded
          },
        )
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exceljs-zip-limits-'))
        filename = path.join(dir, 'padded.xlsx')
        fs.writeFileSync(filename, buffer)
      })
      after(() => {
        if (dir) removeDir(dir)
      })

      it('parses no more than about a chunk ahead of a stalled consumer', async () => {
        const unzipper = require('unzipper')
        const { Parse } = unzipper
        let entries = 0
        unzipper.Parse = (...args) => {
          const parser = Parse(...args)
          parser.on('entry', () => entries++)
          return parser
        }
        let parsedAhead
        try {
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {})
          for await (const worksheet of reader) {
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) {
              // read the rows
            }
            // stalled: the reader must not parse on through the file
            await new Promise((resolve) => setTimeout(resolve, 300))
            parsedAhead = entries
            break
          }
        } finally {
          unzipper.Parse = Parse
        }
        // one 64 KiB chunk holds about 1250 of these entries; unheld, the
        // reader parses all 6000
        expect(parsedAhead).to.be.below(2500)
      })

      it('lets an input that feeds another stream flow on after an early stop', async function () {
        this.timeout(10000)
        const input = fs.createReadStream(filename)
        const other = new PassThrough()
        let received = 0
        other.on('data', (chunk) => {
          received += chunk.length
        })
        const ended = new Promise((resolve) => other.on('end', resolve))
        input.pipe(other)
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {})
        for await (const worksheet of reader) {
          // eslint-disable-next-line no-unused-vars
          for await (const row of worksheet) {
            // read the rows
          }
          // held back by now: a stop must let the input go
          await new Promise((resolve) => setTimeout(resolve, 300))
          break
        }
        await withinTime(ended, 'the other stream', 5000)
        expect(received).to.equal(fs.statSync(filename).size)
      })
    })

    it('keeps the reader options for limits given with options set to undefined', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      let rows = 0
      for await (const { eventType, value } of reader.parse(undefined, {
        maxUncompressedSize: 10 * MB,
        styles: undefined,
      })) {
        if (eventType === 'worksheet') {
          // eslint-disable-next-line no-unused-vars
          for await (const row of value) rows++
        }
      }
      expect(rows).to.equal(1)
      expect(reader.options.worksheets).to.equal('emit')
    })

    it('applies a non-enumerable own limit, as load() does', async () => {
      const options = {}
      Object.defineProperty(options, 'maxUncompressedSize', { value: 5 })
      await expectLimitError(
        streamRead(Readable.from([small]), options),
        /maxUncompressedSize/,
      )
    })

    it('goes on after a worksheet read() the consumer caught', async () => {
      // read() of a worksheet already iterated rejects; the consumer's catch
      // is the end of it
      const names = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([streamedLayout(small)]),
      )) {
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) {
          // read the rows
        }
        const error = await rejectionOf(worksheet.read())
        expect(error && error.message).to.match(/already read/)
        names.push(worksheet.name)
      }
      expect(names).to.deep.equal(['sheet'])
    })

    it('keeps to the parts it set out to read when reader.options change mid-read', async () => {
      // xl/styles.xml after the sheet, which it skips, as styles are ignored
      const buffer = rezip(small, (files) =>
        reorder(streamedLayoutFiles(files), { last: ['xl/styles.xml'] }),
      )
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )
      let rows = 0
      for await (const worksheet of reader) {
        // long enough for unzipper to have parsed the styles ahead
        await new Promise((resolve) => setTimeout(resolve, 50))
        reader.options.styles = 'cache'
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) rows++
      }
      expect(rows).to.equal(1)
    })

    it('takes per-call options as they are, inherited and getters included', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      const names = []
      for await (const { eventType, value } of reader.parse(
        undefined,
        Object.create({ worksheets: 'emit', sharedStrings: 'cache' }),
      )) {
        if (eventType === 'worksheet') {
          names.push(value.name)
          // eslint-disable-next-line no-unused-vars
          for await (const row of value) {
            // read the rows
          }
        }
      }
      expect(names).to.deep.equal(['sheet'])
    })

    it('takes the options a call inherits beside a limit of its own', async () => {
      // its sharedStrings can be read off an instance only, not off a copy
      class Settings {
        #sharedStrings = 'emit'

        get worksheets() {
          return 'emit'
        }

        get sharedStrings() {
          return this.#sharedStrings
        }
      }
      const inherited = { worksheets: 'emit', sharedStrings: 'emit' }
      await Promise.all(
        [Object.create(inherited), new Settings()].map(async (options) => {
          options.maxEntries = 50
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(
            Readable.from([small]),
          )
          const events = []
          for await (const { eventType } of reader.parse(undefined, options)) {
            events.push(eventType)
          }
          // the reader's own options would cache the shared strings
          expect(events).to.deep.equal(['shared-strings', 'worksheet'])
          // kept for later calls, without the limit
          expect(reader.options).to.deep.equal(inherited)
        }),
      )
    })

    it('keeps the options of a call on reader.options, all but its limits', async () => {
      const optionsAfter = async (options) => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([small]),
        )
        for await (const item of reader.parse(undefined, options)) {
          expect(item).to.be.ok()
        }
        return reader.options
      }
      // one the reader doesn't know is kept too
      const options = { worksheets: 'emit', logger: {} }
      // the very object given, without a limit
      expect(await optionsAfter(options)).to.equal(options)
      expect(await optionsAfter({ ...options, maxEntries: 50 })).to.deep.equal(
        options,
      )
    })

    it('keeps the reader options for a limit given as undefined', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      let worksheets = 0
      reader.on('worksheet', (worksheet) => {
        worksheets++
        worksheet.on('row', () => {})
      })
      // e.g. { maxUncompressedSize: config.limit }, with the limit unset
      const done = new Promise((resolve) => reader.once('end', resolve))
      reader.read(undefined, { maxUncompressedSize: undefined })
      await done
      expect(worksheets).to.equal(1)
      expect(reader.options.worksheets).to.equal('emit')
    })

    it('hands worksheets out in archive order when only some must wait', async () => {
      const wb = new ExcelJS.Workbook()
      for (const name of ['one', 'two', 'three']) {
        wb.addWorksheet(name).addRow([1, 2])
      }
      // numbers only: the first two come before the workbook parts and wait;
      // the third, after them, could stream at once
      const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
        reorder(files, {
          first: [
            'xl/worksheets/sheet1.xml',
            'xl/worksheets/sheet2.xml',
            'xl/workbook.xml',
            'xl/_rels/workbook.xml.rels',
          ],
          last: ['xl/worksheets/sheet3.xml'],
        }),
      )
      const names = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        names.push(worksheet.name)
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) {
          // read the rows
        }
      }
      expect(names).to.deep.equal(['one', 'two', 'three'])
    })

    it('streams a worksheet after the shared strings ahead of one held before them', async () => {
      const rows = await streamAcrossStrings()
      expect(rows.map(([name]) => name)).to.deep.equal(['two', 'three', 'one'])
    })

    it('hands a worksheet held only for the styles out before one after them', async () => {
      const rows = await streamAcrossStrings({ styles: 'cache' })
      const date = new Date(Date.UTC(2021, 0, 1))
      expect(rows).to.deep.equal([
        ['two', date],
        ['three', date],
        ['one', date],
      ])
    })

    it('hands worksheets before the shared strings or the workbook rels out last, in every order of the parts', async function () {
      this.timeout(20000)
      const wb = new ExcelJS.Workbook()
      for (const name of ['first', 'second']) {
        wb.addWorksheet(name).addRow([name])
      }
      const files = unzipSync(Buffer.from(await wb.xlsx.writeBuffer()))
      const [first, second] = [1, 2].map((n) => `xl/worksheets/sheet${n}.xml`)
      const strings = 'xl/sharedStrings.xml'
      const rels = 'xl/_rels/workbook.xml.rels'
      const parts = [first, second, strings, rels, 'xl/workbook.xml']
      const ordersOf = (names) =>
        names.length
          ? names.flatMap((name, i) =>
              ordersOf(names.toSpliced(i, 1)).map((rest) => [name, ...rest]),
            )
          : [[]]
      // with the styles, and with the archive lacking those the rels list
      const orders = [
        ...ordersOf([...parts, 'xl/styles.xml']),
        ...ordersOf(parts),
      ]
      const inOrder = orders.filter(
        (order) => order.indexOf(first) < order.indexOf(second),
      )
      const read = await Promise.all(
        inOrder.map(async (order) => {
          const buffer = zipSync(
            Object.fromEntries(order.map((name) => [name, files[name]])),
            { level: 0 },
          )
          const names = []
          for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
            Readable.from([buffer]),
            { styles: 'cache' },
          )) {
            names.push(worksheet.name)
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) {
              // read the rows
            }
          }
          return names
        }),
      )
      inOrder.forEach((order, i) => {
        // as in earlier versions (where they could read the order at all)
        const comesLast = (name) =>
          order.indexOf(name) <
          Math.max(order.indexOf(strings), order.indexOf(rels))
        expect(read[i], order.join()).to.deep.equal(
          comesLast(first) && !comesLast(second)
            ? ['second', 'first']
            : ['first', 'second'],
        )
      })
    })

    it("emits hyperlinks of Strict OOXML's relationship type", async () => {
      const buffer = rezip(await hyperlinkWorkbook(1), (files) => {
        const rels = 'xl/worksheets/_rels/sheet1.xml.rels'
        return {
          ...files,
          [rels]: strToU8(
            Buffer.from(files[rels])
              .toString()
              .replace(
                'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
                'http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink',
              ),
          ),
        }
      })
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { hyperlinks: 'emit' },
      )
      const targets = []
      reader.on('hyperlinks', (hyperlinks) =>
        hyperlinks.on('hyperlink', ({ target }) => targets.push(target)),
      )
      reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
      expect(await settle(reader)).to.equal(undefined)
      expect(targets).to.deep.equal(['https://example.com/1'])
    })

    it('destroys the entry unzipper was writing ahead when the consumer stops', async function () {
      this.timeout(20000)
      const unzipper = require('unzipper')
      const { Parse } = unzipper
      const entries = []
      unzipper.Parse = (...args) => {
        const parser = Parse(...args)
        parser.on('entry', (entry) => entries.push(entry))
        return parser
      }
      try {
        // a small sheet, then a big one unzipper is still inflating
        const wb = new ExcelJS.Workbook()
        for (const [name, rows] of [
          ['a', 10],
          ['b', 30000],
        ]) {
          const ws = wb.addWorksheet(name)
          for (let i = 1; i <= rows; i++) ws.addRow([i, i * 2])
        }
        const buffer = streamedLayout(Buffer.from(await wb.xlsx.writeBuffer()))
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
        )) {
          expect(worksheet).to.be.ok()
          // long enough for unzipper to have got into the next sheet
          await new Promise((resolve) => setTimeout(resolve, 100))
          break
        }
      } finally {
        unzipper.Parse = Parse
      }
      // destroyed, its inflater with it, not left to the garbage collector
      expect(entries[entries.length - 1].destroyed).to.equal(true)
    })

    it('reads normally within the limits', async () => {
      const rows = await streamRead(Readable.from([large]), {
        maxEntries: 100,
        maxUncompressedSize: 10 * MB,
      })
      expect(rows).to.equal(5000)
    })

    it('rejects a worksheet that inflates past maxUncompressedSize', async () => {
      await expectLimitError(
        streamRead(Readable.from([large]), { maxUncompressedSize: 64 * 1024 }),
        /maxUncompressedSize/,
      )
    })

    it('keeps the constructor limits when read() is given options', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
        { maxUncompressedSize: 64 * 1024 },
      )
      let error
      reader.on('error', (e) => {
        error = e
      })
      reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
      await reader.read(undefined, { worksheets: 'emit' })
      expect(error && error.code).to.equal(LIMIT_CODE)
    })

    it('rejects a worksheet buffered before the shared strings', async () => {
      // Sheets that precede sharedStrings/rels are buffered for later parsing
      const reordered = sheetFirst(large)
      await expectLimitError(
        streamRead(Readable.from([reordered]), {
          maxUncompressedSize: 64 * 1024,
        }),
        /maxUncompressedSize/,
      )
    })

    it('skips a bomb in a part it does not read, without inflating it', async () => {
      // Styles are ignored by default: drained, not inflated. Its compressed
      // bytes are all that count, well under the limit.
      const bomb = withBomb(small, 8 * MB, 'xl/styles.xml')
      const inflated = await inflatedBytesOf(() =>
        streamRead(Readable.from([bomb]), { maxUncompressedSize: 4 * MB }),
      )
      expect(inflated.rows).to.equal(1)
      expect(inflated.bytes).to.be.below(MB)
    })

    it('reports the parts it skips as entries', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        {
          entries: 'emit',
          worksheets: 'ignore',
          sharedStrings: 'ignore',
          styles: 'ignore',
        },
      )
      const types = []
      reader.on('entry', ({ type }) => types.push(type))
      expect(await settle(reader)).to.equal(undefined)
      expect(types.sort()).to.deep.equal([
        'shared-strings',
        'styles',
        'workbook',
        'worksheet',
      ])
    })

    it('skips media without inflating it', async () => {
      const bomb = withBomb(small, 8 * MB)
      const inflated = await inflatedBytesOf(() =>
        streamRead(Readable.from([bomb]), { maxUncompressedSize: MB }),
      )
      expect(inflated.rows).to.equal(1)
      expect(inflated.bytes).to.be.below(MB)
    })

    it('reads an archive without xl/workbook.xml', async () => {
      // used to throw a TypeError on the missing workbook model
      expect(
        await streamRead(path.join(__dirname, 'data', 'missing-bits.xlsx'), {}),
      ).to.equal(2)
    })

    it('rejects an archive with more than maxEntries entries', async () => {
      await expectLimitError(
        streamRead(Readable.from([small]), { maxEntries: 2 }),
        /maxEntries/,
      )
    })

    it('rejects more than 10000 entries by default', async function () {
      // the reader walks all 10000 entries before rejecting
      this.timeout(30000)
      await expectLimitError(
        streamRead(Readable.from([tooManyEntries])),
        /more than 10000 entries/,
      )
    })

    it('rejects when reading from a file path', async () => {
      await withTempDir(async (dir) => {
        const filename = path.join(dir, 'large.xlsx')
        fs.writeFileSync(filename, large)
        await expectLimitError(
          streamRead(filename, { maxUncompressedSize: 64 * 1024 }),
          /maxUncompressedSize/,
        )
      })
    })

    it('rejects an archive cut off inside a part it drains or reads', async () => {
      // unzipper reports the truncation on the zip stream only; styles.xml is
      // drained under the default styles: 'ignore', the sheet is read
      const errors = await Promise.all(
        ['xl/styles.xml', 'xl/worksheets/sheet1.xml'].map((part) =>
          rejectionOf(streamRead(Readable.from([truncatedIn(small, part)]))),
        ),
      )
      errors.forEach((error) => {
        expect(error).to.be.an.instanceOf(Error)
      })
    })

    it('rejects when the file cannot be read', async () => {
      const error = await rejectionOf(
        streamRead(path.join(os.tmpdir(), 'exceljs-missing', 'none.xlsx')),
      )
      expect(error && error.code).to.equal('ENOENT')
    })

    describe('closes a file it opened', () => {
      let dir
      let filename
      before(() => {
        const files = unzipSync(small)
        // A ~2 MB sheet stored uncompressed after the parts that let the
        // reader stream it, so reading stops long before the file is consumed
        const rows = []
        for (let r = 1; r <= 40000; r++) {
          rows.push(`<row r="${r}"><c r="A${r}"><v>${r}</v></c></row>`)
        }
        const sheet = Buffer.from(files['xl/worksheets/sheet1.xml'])
          .toString()
          .replace(
            /<sheetData>.*<\/sheetData>|<sheetData\/>/s,
            `<sheetData>${rows.join('')}</sheetData>`,
          )
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exceljs-zip-limits-'))
        filename = path.join(dir, 'streamed.xlsx')
        const ordered = streamedLayoutFiles(
          { ...files, 'xl/worksheets/sheet1.xml': strToU8(sheet) },
          ['xl/worksheets/sheet1.xml'],
        )
        fs.writeFileSync(filename, zipSync(ordered, { level: 0 }))
      })
      after(() => {
        if (dir) removeDir(dir)
      })

      it('after a limit error raised while iterating a worksheet', async () => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {
          maxUncompressedSize: 64 * 1024,
        })
        let rows = 0
        const error = await rejectionOf(
          (async () => {
            for await (const worksheet of reader) {
              for await (const row of worksheet) {
                if (row) rows++
              }
            }
          })(),
        )
        expect(error && error.code).to.equal(LIMIT_CODE)
        expect(rows).to.be.above(0)
        expect(reader.stream.destroyed).to.equal(true)
      })

      it('once a worksheet read() it did not await settles', async () => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {})
        let reading
        let left
        for await (const worksheet of reader) {
          worksheet.on('row', () => {})
          reading = worksheet.read()
          left = worksheet
          break
        }
        // still reading the worksheet the consumer left it reading
        expect(reader.stream.destroyed).to.equal(false)
        await reading
        expect(reader.stream.destroyed).to.equal(true)
        // a worksheet the consumer keeps doesn't keep the stopped read alive
        expect(left._afterRead).to.equal(undefined)
      })

      // Runs `fn`, meanwhile failing the next fs.close() (once it has closed
      // the file). For that one call only: if nothing handled the error, it
      // would fail the spec as an uncaught exception, and leave fs.close as it
      // is for the specs after it.
      async function withFailingClose(fn) {
        const { close } = fs
        fs.close = (fd, callback) => {
          fs.close = close
          close(fd, () =>
            callback(Object.assign(new Error('EIO'), { code: 'EIO' })),
          )
        }
        try {
          await fn()
          expect(fs.close, 'expected fs.close() to be called').to.equal(close)
        } finally {
          fs.close = close
        }
      }

      it('even when the file fails to close', async () => {
        await withFailingClose(async () => {
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {})
          for await (const worksheet of reader) {
            expect(worksheet).to.be.ok()
            break
          }
          expect(reader.stream.destroyed).to.equal(true)
        })
      })

      it('even when it fails to close after a worksheet read() it did not await', async () => {
        await withFailingClose(async () => {
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {})
          let reading
          for await (const worksheet of reader) {
            worksheet.on('row', () => {})
            reading = worksheet.read()
            break
          }
          await reading
          if (!reader.stream.closed) {
            await new Promise((resolve) => {
              reader.stream.on('close', resolve)
            })
          }
        })
      })

      it('even when it cannot tell whether it is one', async () => {
        const { fstat } = fs
        // as when it is closed before that
        fs.fstat = (fd, callback) =>
          process.nextTick(
            callback,
            Object.assign(new Error('EBADF'), { code: 'EBADF' }),
          )
        try {
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {})
          for await (const worksheet of reader) {
            expect(worksheet).to.be.ok()
            break
          }
          expect(reader.stream.closed).to.equal(true)
        } finally {
          fs.fstat = fstat
        }
      })

      it('when the consumer stops early', async () => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {})
        for await (const worksheet of reader) {
          for await (const row of worksheet) {
            expect(row).to.be.ok()
            break
          }
          break
        }
        expect(reader.stream.destroyed).to.equal(true)
      })

      it('before the read settles, also one read to its end by then', async () => {
        // so small that the reader has the whole file by the time the consumer
        // gets its worksheet: the stream then emits 'end' before 'close'
        const file = path.join(dir, 'small.xlsx')
        fs.writeFileSync(file, streamedLayout(small))
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(file)
        for await (const worksheet of reader) {
          expect(worksheet.name).to.equal('sheet')
          break
        }
        expect(reader.stream.closed).to.equal(true)
      })

      it('without a worksheet the consumer returned mid-read rejecting unhandled', async () => {
        const countRows = async (worksheet) => {
          let rows = 0
          for await (const row of worksheet) if (row) rows++
          return rows
        }
        // it doesn't await the rows, and returning stops the reader: that cuts
        // them off, but the caller must get to handle the error
        const firstSheet = async (reader) => {
          for await (const worksheet of reader) return countRows(worksheet)
          return undefined
        }
        const { close } = fs
        // closing a file can take a while
        fs.close = (fd, callback) => setTimeout(() => close(fd, callback), 20)
        try {
          const unhandled = await unhandledRejectionsOf(async () => {
            const error = await rejectionOf(
              firstSheet(new ExcelJS.stream.xlsx.WorkbookReader(filename)),
            )
            expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
            expect(error.message).to.match(/already consumed/)
          })
          expect(unhandled).to.have.length(0)
        } finally {
          fs.close = close
        }
      })

      it('before the read settles, whatever its path names by then', async () => {
        const cwd = process.cwd()
        const reader = new ExcelJS.stream.xlsx.WorkbookReader('streamed.xlsx')
        try {
          process.chdir(dir)
          for await (const worksheet of reader) {
            expect(worksheet).to.be.ok()
            // where there is no streamed.xlsx
            process.chdir(cwd)
            break
          }
        } finally {
          process.chdir(cwd)
        }
        expect(reader.stream.closed).to.equal(true)
      })

      describe('that is a pipe', () => {
        let archive
        before(function () {
          // no mkfifo there
          if (process.platform === 'win32') this.skip()
          // without parts the reader skips, so that any pipe can hold it
          // whole: writing it then never blocks
          archive = rezip(streamedLayout(small), (files) => {
            const read = { ...files }
            delete read['xl/theme/theme1.xml']
            delete read['xl/styles.xml']
            return read
          })
          expect(archive.length).to.be.below(4096)
        })

        // Runs `read` on a reader of a pipe that holds the archive, and whose
        // writer stays open until it settles. Settles as it does, once the
        // pipe has closed too.
        async function readPipe(read, options) {
          const pipe = path.join(dir, 'pipe')
          execFileSync('mkfifo', [pipe])
          // open for reading too, so that it doesn't wait for a reader
          const writer = fs.openSync(pipe, 'r+')
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(pipe, options)
          try {
            fs.writeSync(writer, archive)
            return await withinTime(read(reader), 'the read of a pipe')
          } finally {
            // the read still pending returns, so the reader's stream closes
            fs.closeSync(writer)
            fs.unlinkSync(pipe)
            if (!reader.stream.closed) {
              await new Promise((resolve) => {
                reader.stream.on('close', resolve)
              })
            }
          }
        }

        it('without waiting for its writer', async function () {
          this.timeout(10000)
          // a complete read, one the consumer stops, and one that fails
          expect(await readPipe(settle)).to.equal(undefined)
          await readPipe(async (reader) => {
            for await (const worksheet of reader) {
              expect(worksheet.name).to.equal('sheet')
              break
            }
          })
          const error = await readPipe(settle, { maxUncompressedSize: 1 })
          expect(error && error.code).to.equal(LIMIT_CODE)
        })

        it('even when closing it fails, after the read', async () => {
          await withFailingClose(async () => {
            expect(await readPipe(settle)).to.equal(undefined)
          })
        })
      })
    })

    it('rejects a for await consumer on a limit hit in hyperlinks', async () => {
      const linked = await hyperlinkWorkbook(200)
      const rels = 'xl/worksheets/_rels/sheet1.xml.rels'
      let relsSize
      // the sheet rels first, so the limit is crossed while they stream
      const buffer = rezip(linked, (files) => {
        relsSize = files[rels].length
        return reorder(files, { first: [rels] })
      })
      await expectLimitError(
        streamRead(Readable.from([buffer]), {
          hyperlinks: 'emit',
          maxUncompressedSize: relsSize - 1,
        }),
        /maxUncompressedSize/,
      )
    })

    it('reports a limit hit in hyperlinks without an unhandled rejection', async () => {
      const linked = await hyperlinkWorkbook(200)
      const rels = 'xl/worksheets/_rels/sheet1.xml.rels'
      let relsSize
      // Put the sheet rels first so the limit is crossed while they stream
      const buffer = rezip(linked, (files) => {
        relsSize = files[rels].length
        return reorder(files, { first: [rels] })
      })

      let error
      const unhandled = await unhandledRejectionsOf(async () => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
          { hyperlinks: 'emit', maxUncompressedSize: relsSize - 1 },
        )
        // README "Readable stream" pattern: no 'error' listener on hyperlinks
        reader.on('hyperlinks', (hyperlinks) => {
          hyperlinks.on('hyperlink', () => {})
          hyperlinks.read()
        })
        error = await settle(reader)
      })
      expect(error, 'expected an error event').to.be.an.instanceOf(Error)
      expect(error.code).to.equal(LIMIT_CODE)
      expect(unhandled).to.have.length(0)
    })

    it('reports malformed hyperlinks XML on the workbook and finishes the read', async () => {
      const linked = await hyperlinkWorkbook(1)
      const buffer = rezip(linked, (files) => ({
        ...files,
        'xl/worksheets/_rels/sheet1.xml.rels': BROKEN_RELS,
      }))
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { hyperlinks: 'emit' },
      )
      const hyperlinkReads = []
      reader.on('hyperlinks', (hyperlinks) => {
        hyperlinkReads.push(
          hyperlinks.read().then(
            () => undefined,
            (error) => error,
          ),
        )
      })
      reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
      // the workbook read must settle, not hang on the abandoned entry
      const workbookError = await settle(reader)
      expect(workbookError, 'workbook error').to.be.an.instanceOf(Error)
      expect(workbookError.code).to.not.equal(LIMIT_CODE)
      expect(hyperlinkReads).to.have.length(1)
      expect(await hyperlinkReads[0]).to.equal(workbookError)
    })

    it('lets a hyperlinks listener defer its read()', async () => {
      const linked = await hyperlinkWorkbook(20)
      const buffer = linked
      const unhandled = await unhandledRejectionsOf(async () => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
          { hyperlinks: 'emit' },
        )
        const pending = []
        let delivered = 0
        reader.on('hyperlinks', (hyperlinks) => {
          // listening here, before the workbook reader reads them
          hyperlinks.on('hyperlink', () => delivered++)
          pending.push(hyperlinks)
        })
        reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
        expect(await settle(reader)).to.equal(undefined)
        expect(delivered).to.equal(20)
        // The workbook reader already read them before moving on; a late
        // read() shares that read instead of finding the entry consumed
        expect(pending).to.have.length(1)
        await pending[0].read()
        expect(delivered).to.equal(20)
      })
      expect(unhandled).to.have.length(0)
    })

    it('delivers every event to a listener that attaches after a few awaits', async () => {
      const wb = new ExcelJS.Workbook()
      for (const name of ['a', 'b']) {
        const ws = wb.addWorksheet(name)
        for (let i = 1; i <= 3; i++) {
          ws.addRow([i, { text: name, hyperlink: 'https://example.com/' }])
        }
      }
      const xlsx = Buffer.from(await wb.xlsx.writeBuffer())
      // stored, so a part is in memory whole when it is handed out: only the
      // reader itself can then leave a listener the time to attach
      const stored = (files) =>
        Object.fromEntries(
          Object.entries(files).map(([name, data]) => [
            name,
            [data, { level: 0 }],
          ]),
        )
      // the worksheets buffered (as exceljs writes them) and streamed
      const results = await Promise.all(
        [stored, (files) => stored(streamedLayoutFiles(files))].map(
          async (layout) => {
            const reader = new ExcelJS.stream.xlsx.WorkbookReader(
              Readable.from([rezip(xlsx, layout)]),
              { hyperlinks: 'emit' },
            )
            const events = []
            const listen = (type) => async (part) => {
              // each what awaiting a write() to a stream in memory takes
              await new Promise((resolve) => process.nextTick(resolve))
              await new Promise((resolve) => process.nextTick(resolve))
              for (const event of ['row', 'hyperlink', 'finished']) {
                part.on(event, () => events.push(`${type} ${event}`))
              }
            }
            reader.on('worksheet', listen('worksheet'))
            reader.on('hyperlinks', listen('hyperlinks'))
            expect(await settle(reader)).to.equal(undefined)
            return events
          },
        ),
      )
      const count = (events, event) => events.filter((e) => e === event).length
      for (const events of results) {
        expect(count(events, 'worksheet row')).to.equal(6)
        expect(count(events, 'worksheet hyperlink')).to.equal(6)
        expect(count(events, 'worksheet finished')).to.equal(2)
        expect(count(events, 'hyperlinks hyperlink')).to.equal(6)
        expect(count(events, 'hyperlinks finished')).to.equal(2)
      }
    })

    it('reads by events while setImmediate is faked', async () => {
      // in both places, as fake timers (e.g. node:test's) do
      const timers = require('timers/promises')
      const real = [global.setImmediate, timers.setImmediate]
      const never = () => new Promise(() => {})
      global.setImmediate = never
      timers.setImmediate = never
      try {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([small]),
        )
        let rows = 0
        reader.on('worksheet', (worksheet) => worksheet.on('row', () => rows++))
        const error = await withinTime(settle(reader), 'the read')
        expect(error).to.equal(undefined)
        expect(rows).to.equal(1)
      } finally {
        global.setImmediate = real[0]
        timers.setImmediate = real[1]
      }
    })

    it('drops what an input writes while the archive is ending', async () => {
      // unzipper ends itself some ticks before it says so
      async function* chunks(last, ticks) {
        yield small.subarray(0, -last)
        yield small.subarray(-last)
        await Array(ticks)
          .fill()
          .reduce((settled) => settled.then(() => {}), Promise.resolve())
        yield Buffer.from('more')
      }
      const reads = [1, 17].flatMap((last) =>
        Array.from({ length: 40 }, (_, ticks) =>
          streamRead(Readable.from(chunks(last, ticks))),
        ),
      )
      expect(new Set(await Promise.all(reads))).to.deep.equal(new Set([1]))
    })

    it('reads when the library was first loaded with fake timers installed', async () => {
      // as by a test that enables them before it loads the code it tests. In a
      // process of its own: this one has loaded the library already.
      const script = `
        require('node:test').mock.timers.enable()
        const { stream } = require(process.argv[1])('exceljs')
        ;(async () => {
          let rows = 0
          const reader = new stream.xlsx.WorkbookReader(process.argv[2])
          reader.on('worksheet', (worksheet) => worksheet.on('row', () => rows++))
          await reader.read()
          console.log('rows: ' + rows)
        })()
      `
      await withTempDir((dir) => {
        const filename = path.join(dir, 'small.xlsx')
        fs.writeFileSync(filename, small)
        // (a read that hangs leaves the process nothing to wait for: it exits)
        const output = execFileSync(
          process.execPath,
          ['-e', script, require.resolve('../utils/verquire'), filename],
          { encoding: 'utf8', stdio: 'pipe' },
        )
        expect(output).to.equal('rows: 1\n')
      })
    })

    it('rejects an input stream that was already partly read', async () => {
      const input = Readable.from([small.subarray(0, 100), small.subarray(100)])
      input.read()
      const error = await rejectionOf(streamRead(input))
      expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
    })

    it('reads an input stream that was peeked and unshifted', async () => {
      const input = Readable.from([small])
      await new Promise((resolve) => {
        input.once('readable', resolve)
      })
      const magic = input.read(4)
      expect(magic.readUInt32LE(0)).to.equal(0x04034b50)
      input.unshift(magic)
      expect(await streamRead(input)).to.equal(1)
    })

    it('reads a legacy stream input', async () => {
      const input = new Stream()
      input.readable = true
      setImmediate(() => {
        input.emit('data', small)
        input.emit('end')
      })
      expect(await streamRead(input)).to.equal(1)
    })

    it('reads a legacy stream input to its end, whether it sets .readable or not', async function () {
      this.timeout(10000)
      // more chunks than unzipper takes before it reports backpressure
      const chunks = chunksOf(large)
      expect(chunks.length).to.be.above(16)
      const reads = [undefined, true].map(async (readable) => {
        const input = Object.assign(legacyInput(chunks), { readable })
        let ends = 0
        input.on('end', () => ends++)
        const rows = await withinTime(streamRead(input), 'the read', 5000)
        expect(rows).to.equal(5000)
        // resumed once too often, it would emit another
        expect(ends).to.equal(1)
      })
      await Promise.all(reads)
    })

    it('reads on from a legacy stream input that calls itself destroyed', async () => {
      const input = legacyInput(chunksOf(large))
      // with most of its data still to come
      input.once('data', () => Object.assign(input, { destroyed: true }))
      const rows = await withinTime(streamRead(input), 'the read', 5000)
      expect(rows).to.equal(5000)
    })

    it('reads one archive after another from a legacy stream', async () => {
      const input = new Stream()
      const listeners = () =>
        input.eventNames().map((name) => [name, input.listenerCount(name)])
      const readNext = () => {
        setImmediate(() => input.emit('data', small))
        return streamRead(input)
      }
      expect(await readNext()).to.equal(1)
      const before = listeners()
      expect(await readNext()).to.equal(1)
      // they would pile up
      expect(listeners()).to.deep.equal(before)
    })

    it('reads an input with a pipe() of its own', async () => {
      const ownPipe = (endsEarly, state) => {
        // `state`: what it has in common with a newer stream, if anything
        const input = Object.assign(new EventEmitter(), {
          _readableState: state,
        })
        let ended = false
        const end = () => {
          ended = true
          input.destroyed = true
          input.emit('end')
          input.emit('close')
        }
        // such as highland's streams, which it would upset
        input.resume = () => input.emit('error', new Error('was resumed'))
        input.pipe = async (destination) => {
          for await (const chunk of chunksOf(large)) {
            if (!destination.write(chunk)) {
              // its source may be over before it has handed on the rest
              if (endsEarly && !ended) end()
              await once(destination, 'drain')
            }
          }
          destination.end()
          if (!ended) end()
        }
        return input
      }
      const inputs = [
        ownPipe(false),
        ownPipe(true),
        ownPipe(true, { ended: true }),
      ]
      const reads = inputs.map((input) =>
        withinTime(streamRead(input), 'the read'),
      )
      expect(await Promise.all(reads)).to.deep.equal([5000, 5000, 5000])
    })

    it("fails with the error an input's own pipe() hands on", async () => {
      // as a request of the superagent package does
      const failure = new Error('incorrect data check')
      const input = Object.assign(new EventEmitter(), {
        pipe(destination) {
          destination.write(large.subarray(0, 5000))
          setImmediate(() => destination.emit('error', failure))
        },
      })
      const error = await rejectionOf(withinTime(streamRead(input), 'the read'))
      expect(error).to.equal(failure)
    })

    it('reads a legacy stream input without pause() and resume()', async () => {
      const input = new Stream()
      setImmediate(() => input.emit('data', small))
      expect(await streamRead(input)).to.equal(1)
    })

    it('lets a legacy stream input end that clears .readable with its last chunk', async () => {
      const input = new Stream()
      const ended = new Promise((resolve) => input.on('end', resolve))
      let paused = false
      input.readable = true
      input.pause = () => {
        paused = true
      }
      // told to wait after its last chunk, it ends once it is resumed
      input.resume = () => input.emit('end')
      setImmediate(() => {
        input.readable = false
        input.emit('data', small)
        if (!paused) input.emit('end')
      })
      expect(await streamRead(input)).to.equal(1)
      await withinTime(ended, 'the input')
    })

    it('keeps the constructor limits when options leave them undefined', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
        { maxUncompressedSize: 64 * 1024 },
      )
      const error = await rejectionOf(
        (async () => {
          for await (const { value } of reader.parse(undefined, {
            worksheets: 'emit',
            sharedStrings: 'cache',
            maxUncompressedSize: undefined,
          })) {
            if (value && value.read) await value.read()
          }
        })(),
      )
      expect(error && error.code).to.equal(LIMIT_CODE)
    })

    it('checks the limits as entries are parsed, not as they are read', async () => {
      // unzipper buffers small entries without waiting for them to be read,
      // so a slow consumer would otherwise let the whole archive inflate
      const buffer = await paddedWorkbook()
      const paced = pacedInput(buffer)
      const { input } = paced
      const error = await rejectionOf(
        (async () => {
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {
            maxEntries: 50,
          })
          for await (const worksheet of reader) {
            for await (const row of worksheet) {
              expect(row).to.be.ok()
              await new Promise((resolve) => setTimeout(resolve, 2))
            }
          }
        })(),
      )
      expect(error && error.code).to.equal(LIMIT_CODE)
      expect(paced.offset).to.be.below(buffer.length / 2)
    })

    it('reads dates from an archive without xl/workbook.xml', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').getCell('A1').value = new Date(
        Date.UTC(2021, 0, 1),
      )
      const buffer = rezip(
        Buffer.from(await wb.xlsx.writeBuffer()),
        (files) => {
          const rest = { ...files }
          delete rest['xl/workbook.xml']
          return rest
        },
      )
      // used to throw a TypeError on the missing workbook properties
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { styles: 'cache' },
      )
      const values = []
      for await (const worksheet of reader) {
        for await (const row of worksheet) values.push(row.getCell(1).value)
      }
      expect(values).to.have.length(1)
      expect(values[0]).to.be.an.instanceOf(Date)
      expect(values[0].getTime()).to.equal(Date.UTC(2021, 0, 1))
    })

    it('fails the read on malformed hyperlinks XML despite an error listener', async () => {
      const linked = await hyperlinkWorkbook(1)
      const buffer = rezip(linked, (files) => ({
        ...files,
        'xl/worksheets/_rels/sheet1.xml.rels': BROKEN_RELS,
      }))
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { hyperlinks: 'emit' },
      )
      const hyperlinkErrors = []
      reader.on('hyperlinks', (hyperlinks) => {
        hyperlinks.on('error', (error) => hyperlinkErrors.push(error))
        hyperlinks.read()
      })
      reader.on('worksheet', (worksheet) => worksheet.on('row', () => {}))
      const workbookError = await settle(reader)
      expect(workbookError, 'workbook error').to.be.an.instanceOf(Error)
      expect(hyperlinkErrors).to.deep.equal([workbookError])
    })

    it('fails the read on malformed worksheet XML despite an error listener', async () => {
      const buffer = rezip(small, (files) => ({
        ...files,
        'xl/worksheets/sheet1.xml': BROKEN_SHEET,
      }))
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )
      const worksheetErrors = []
      reader.on('worksheet', (worksheet) => {
        worksheet.on('error', (error) => worksheetErrors.push(error))
        worksheet.on('row', () => {})
      })
      const workbookError = await settle(reader)
      expect(workbookError, 'workbook error').to.be.an.instanceOf(Error)
      expect(worksheetErrors).to.deep.equal([workbookError])
    })

    it('reads each worksheet itself in read(): a listener cannot iterate it', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
      )
      let rows = 0
      const attempts = []
      // what `attempt` throws, at once or by rejecting
      const errorOf = (attempt) => {
        try {
          return rejectionOf(attempt())
        } catch (error) {
          return Promise.resolve(error)
        }
      }
      reader.on('worksheet', (worksheet) => {
        worksheet.on('row', () => rows++)
        attempts.push(
          // iterating it, peeking at it (and dropping the iterator), its
          // parse(), and iterating it after an await
          errorOf(async () => {
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) {
              // read the rows
            }
          }),
          errorOf(() => worksheet[Symbol.asyncIterator]().next()),
          errorOf(() => worksheet.parse().next()),
          errorOf(async () => {
            await null
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) {
              // read the rows
            }
          }),
        )
      })
      // none of them can stall the read, which reads the worksheet, then
      // fails with the same error, so it is reported on the reader too
      const error = await withinTime(settle(reader), 'the read')
      expect(error && error.message).to.match(/listen for its 'row' events/)
      expect(rows).to.equal(5000)
      const errors = await Promise.all(attempts)
      expect(errors).to.have.length(4)
      errors.forEach((e) => {
        expect(e).to.be.an.instanceOf(Error)
        expect(e.message).to.match(/listen for its 'row' events/)
      })
      // and calling parse() throws at once, not at its first next()
      const another = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
      )
      let thrown
      another.on('worksheet', (worksheet) => {
        try {
          worksheet.parse()
        } catch (e) {
          thrown = e
        }
      })
      await settle(another)
      expect(thrown && thrown.message).to.match(/listen for its 'row' events/)
    })

    it('streams a worksheet only after xl/workbook.xml', async () => {
      const wb = new ExcelJS.Workbook()
      // strings, so the worksheet would stream after the shared strings
      wb.addWorksheet('sheet', { state: 'hidden' }).getCell('A1').value = 'a'
      wb.addWorksheet('other').getCell('A1').value = 'b'
      // the worksheet's other parts first, xl/workbook.xml last
      const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
        streamedLayoutFiles(files, ['xl/workbook.xml']),
      )
      const states = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        states.push(worksheet.state)
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) {
          // read the rows
        }
      }
      expect(states).to.deep.equal(['hidden', 'visible'])
    })

    it('fails parse() on an error in a worksheet read() it did not await', async () => {
      const broken = rezip(small, (files) => ({
        ...files,
        'xl/worksheets/sheet1.xml': BROKEN_SHEET,
      }))
      const unhandled = await unhandledRejectionsOf(async () => {
        // the worksheet buffered (as exceljs writes it) and streamed
        const results = await Promise.all(
          [broken, streamedLayout(broken)].map(async (buffer) => {
            const reader = new ExcelJS.stream.xlsx.WorkbookReader(
              Readable.from([buffer]),
            )
            const errors = []
            const error = await rejectionOf(
              (async () => {
                for await (const { eventType, value } of reader.parse()) {
                  if (eventType === 'worksheet') {
                    value.on('error', (e) => errors.push(e))
                    value.on('row', () => {})
                    // not awaited: parse() waits for it, and fails with it
                    value.read()
                  }
                }
              })(),
            )
            return { error, errors }
          }),
        )
        results.forEach(({ error, errors }) => {
          expect(error, 'parse() error').to.be.an.instanceOf(Error)
          expect(errors).to.deep.equal([error])
        })
      })
      expect(unhandled).to.have.length(0)
    })

    it('finishes a worksheet read() under way when the consumer stops', async () => {
      const buffer = streamedLayout(large)
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )
      let rows = 0
      let reading
      for await (const worksheet of reader) {
        worksheet.on('row', () => rows++)
        reading = worksheet.read()
        break
      }
      await reading
      expect(rows).to.equal(5000)
    })

    it('moves on from a worksheet whose iteration the consumer left', async () => {
      const wb = new ExcelJS.Workbook()
      for (const name of ['a', 'b']) {
        const ws = wb.addWorksheet(name)
        for (let i = 1; i <= 2000; i++) ws.addRow([i, `row ${i}`])
      }
      const buffer = streamedLayout(Buffer.from(await wb.xlsx.writeBuffer()))
      const firstRows = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        // peek at the first row only, never closing the iterator
        const { value } = await worksheet[Symbol.asyncIterator]().next()
        firstRows.push(value.number)
      }
      expect(firstRows).to.deep.equal([1, 1])
    })

    it('reads an archive with bytes after its end record', async () => {
      const padded = Buffer.concat([small, Buffer.alloc(100)])
      expect(await streamRead(Readable.from([padded]))).to.equal(1)
    })

    it('runs an input it was given on to its end past bytes after the archive', async () => {
      await withTempDir(async (dir) => {
        const filename = path.join(dir, 'padded.xlsx')
        // more than one chunk of the file
        fs.writeFileSync(filename, Buffer.concat([small, Buffer.alloc(70000)]))
        const input = fs.createReadStream(filename)
        const closed = new Promise((resolve) => input.on('close', resolve))
        try {
          expect(await streamRead(input)).to.equal(1)
          await withinTime(closed, 'the input')
          expect(input.readableEnded).to.equal(true)
        } finally {
          input.destroy()
        }
      })
    })

    it('runs an input it was given on to an end that comes after the read', async () => {
      const inputs = [new PassThrough(), new Readable({ read() {} })]
      const reads = inputs.map(async (input) => {
        const ended = new Promise((resolve) => input.on('end', resolve))
        input.push(small)
        expect(await streamRead(input)).to.equal(1)
        input.push(null)
        await withinTime(ended, 'the input')
      })
      await Promise.all(reads)
    })

    it('survives an input that fails after a complete read, with nobody listening', async () => {
      // the reader lets it run on to its end, which it never gets to
      const input = new PassThrough()
      const closed = new Promise((resolve) => input.on('close', resolve))
      input.write(small)
      expect(await streamRead(input)).to.equal(1)
      // uncaught, this would fail the spec
      input.destroy(new Error('late'))
      await withinTime(closed, 'the input')
      await promiseImmediate()
    })

    it('survives an input without unpipe() that fails after the read, with nobody listening', async () => {
      const input = legacyInput(chunksOf(streamedLayout(large)))
      let sheets = 0
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        input,
      )) {
        if (worksheet) sheets++
        break
      }
      expect(sheets).to.equal(1)
      // it runs on. With nobody listening, this would throw
      input.emit('error', new Error('late'))
    })

    it('reads the workbooks in a tar archive, going on after those it stops reading', async () => {
      const reads = [
        streamRead,
        async (entry) => {
          for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
            entry,
          )) {
            return worksheet && 'stopped early'
          }
          return undefined
        },
        async (entry) => {
          const options = { maxUncompressedSize: 64 * 1024 }
          return (await rejectionOf(streamRead(entry, options))).code
        },
        streamRead,
      ]
      // more than is buffered on its way to the parser
      const file = rezip(streamedLayout(large), (files) => ({
        ...files,
        'xl/media/after.bin': [incompressible(MB), { level: 0 }],
      }))
      const extract = await extractTar(reads.map(() => file))
      const results = []
      const extracting = (async () => {
        // it waits for each entry to end, and fails with one that does
        for await (const entry of extract) {
          results.push(await reads[results.length](entry))
        }
      })()
      await withinTime(extracting, 'the extraction', 5000)
      expect(results).to.deep.equal([5000, 'stopped early', LIMIT_CODE, 5000])
    })

    it('leaves an input of the streamx package open, and survives it failing later', async () => {
      const stopAtOnce = async (input) => {
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          input,
        )) {
          return worksheet && 1
        }
        return undefined
      }
      const reads = [streamRead, stopAtOnce].map(async (read) => {
        const input = tar.pack() // one that takes what is pushed into it
        const closed = new Promise((resolve) => input.on('close', resolve))
        input.push(streamedLayout(small))
        expect(await read(input)).to.equal(1)
        await promiseImmediate()
        expect(input.destroyed).to.equal(false)
        // uncaught, this would fail the spec
        input.destroy(new Error('late'))
        await withinTime(closed, 'the input')
        await promiseImmediate()
      })
      await Promise.all(reads)
    })

    it('rejects an input of the streamx package that closes before its end', async () => {
      const input = tar.pack()
      input.push(large.subarray(0, large.length - 100))
      const reading = streamRead(input)
      setTimeout(() => input.destroy(), 50)
      const error = await rejectionOf(withinTime(reading, 'the read'))
      expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
      expect(error.code).to.equal('ERR_STREAM_PREMATURE_CLOSE')
    })

    it('reads an input of the streamx package that fails after its end', async () => {
      const file = rezip(streamedLayout(large), (files) => ({
        ...files,
        'xl/media/after.bin': [incompressible(200 * 1024), { level: 0 }],
      }))
      const input = tar.pack()
      const closed = new Promise((resolve) => input.on('close', resolve))
      input.on('end', () => input.destroy(new Error('late')))
      // two pieces, each more than a stream buffers: the parser gets the
      // second only once the worksheet, in the first, is read
      input.push(file.subarray(0, file.length / 2))
      input.push(file.subarray(file.length / 2))
      input.push(null)
      let rows = 0
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        input,
      )) {
        await withinTime(closed, 'the input')
        for await (const row of worksheet) if (row) rows++
      }
      expect(rows).to.equal(5000)
    })

    it('fails with the entry it reads if a tar archive is cut off', async () => {
      const extract = await extractTar([large])
      const [, entry] = await once(extract, 'entry')
      const reading = streamRead(entry)
      const failed = new Promise((resolve) => extract.on('error', resolve))
      const cutOff = new Error('cut off')
      extract.destroy(cutOff)
      const error = await rejectionOf(withinTime(reading, 'the read'))
      expect(error).to.equal(cutOff)
      expect(await failed).to.equal(cutOff)
    })

    it('rejects a legacy stream input that closes before its end', async () => {
      const input = new Stream()
      setImmediate(() => {
        input.emit('data', large.subarray(0, large.length - 100))
        input.emit('close')
      })
      const error = await rejectionOf(withinTime(streamRead(input), 'the read'))
      expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
      expect(error.code).to.equal('ERR_STREAM_PREMATURE_CLOSE')
    })

    it('lets go of an input that cannot be piped', async () => {
      const input = Object.assign(new PassThrough(), {
        pipe() {
          throw new Error('Can only pipe to one destination')
        },
      })
      const listeners = () =>
        input.eventNames().map((name) => [name, input.listenerCount(name)])
      const before = listeners()
      const error = await rejectionOf(streamRead(input))
      expect(error && error.message).to.match(/Can only pipe/)
      expect(listeners()).to.deep.equal(before)
    })

    it('takes nothing of what waits behind the archive on a duplex stream', async () => {
      // e.g. on a socket, the next workbook its client has already sent
      const reads = [small.length, 1000].map(async (size) => {
        const input = new Duplex({
          read() {},
          write: (chunk, encoding, callback) => callback(),
        })
        for (let i = 0; i < small.length; i += size) {
          input.push(small.subarray(i, i + size))
        }
        input.push(small)
        expect(await streamRead(input)).to.equal(1)
        expect(input.isPaused()).to.equal(true)
        expect(input.readableLength).to.equal(small.length)
        const rows = await withinTime(streamRead(input), 'the second read')
        expect(rows).to.equal(1)
      })
      await Promise.all(reads)
    })

    it('leaves what follows the archive on a duplex stream to its owner', async () => {
      // such as a socket, on which a client sends one workbook after another
      const input = new Duplex({
        read() {},
        write: (chunk, encoding, callback) => callback(),
      })
      input.push(small)
      expect(await streamRead(input)).to.equal(1)
      // the next one comes before its owner reads on
      input.push(small)
      await promiseImmediate()
      await promiseImmediate()
      const rows = await withinTime(streamRead(input), 'the second read')
      expect(rows).to.equal(1)
      // but once the reader has taken in bytes after an archive, the rest of
      // them is no use to its owner: it runs on to its end
      const ended = new Promise((resolve) => input.on('end', resolve))
      input.push(Buffer.concat([small, Buffer.alloc(100)]))
      expect(await streamRead(input)).to.equal(1)
      await promiseImmediate()
      input.push(null)
      await withinTime(ended, 'the input')
    })

    it("leaves what follows the archive on another package's duplex stream", async () => {
      // readable-stream's, which many packages build on: not a Node Duplex
      const input = new readableStream.Duplex({
        read() {},
        write: (chunk, encoding, callback) => callback(),
      })
      expect(input).to.not.be.an.instanceOf(Duplex)
      input.push(small)
      expect(await streamRead(input)).to.equal(1)
      await promiseImmediate()
      input.push('answer')
      await promiseImmediate()
      expect(String(input.read())).to.equal('answer')
    })

    it('reads a duplex stream that closes once it has sent the archive', async () => {
      // its writable side, which the reader has no part in, never finishes
      const input = new Duplex({
        read() {},
        write: (chunk, encoding, callback) => callback(),
      })
      input.on('end', () => input.destroy())
      input.push(large)
      input.push(null)
      expect(await streamRead(input)).to.equal(5000)
    })

    it('rejects an archive cut off between two entries', async () => {
      // cut right before the worksheet's local header
      const zipped = rezip(small)
      const cut = zipped.indexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 30
      const error = await rejectionOf(
        streamRead(Readable.from([zipped.subarray(0, cut)])),
      )
      expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
      expect(error.message).to.match(/truncated/)
    })

    it('rejects when the input is destroyed partway', async () => {
      const input = new Readable({ read() {} })
      input.push(large.subarray(0, large.length / 2))
      setTimeout(() => input.destroy(), 50)
      const error = await rejectionOf(streamRead(input))
      expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
      expect(error.code).to.equal('ERR_STREAM_PREMATURE_CLOSE')
    })

    it('rejects an archive cut off where its input ends and closes at once', async () => {
      // such an input never emits 'end'
      const input = new Readable({ read() {} })
      const reading = streamRead(input)
      await promiseImmediate()
      input.push(small.subarray(0, small.length - 30))
      input.push(null)
      input.destroy()
      const error = await rejectionOf(withinTime(reading, 'the read'))
      expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
      expect(error.code).to.equal('ERR_STREAM_PREMATURE_CLOSE')
    })

    it('reads an input that fails or closes once all its data has arrived', async () => {
      const readFailing = (data, error, emitClose = true) => {
        const input = new Readable({ read() {}, emitClose })
        for (let i = 0; i < data.length; i += 1000) {
          input.push(data.subarray(i, i + 1000))
        }
        input.push(null)
        // with most of it still to be read
        const reading = streamRead(input)
        promiseImmediate().then(() => input.destroy(error))
        return withinTime(reading, 'the read')
      }
      const left = new Error('the client left')
      expect(await readFailing(large, left)).to.equal(5000)
      expect(await readFailing(large)).to.equal(5000)
      // one that doesn't tell
      expect(await readFailing(large, undefined, false)).to.equal(5000)
      // an archive that is cut off all the same fails with the input's error
      const cut = large.subarray(0, large.length - 100)
      expect(await rejectionOf(readFailing(cut, left))).to.equal(left)
      const closed = await rejectionOf(readFailing(cut))
      expect(closed.code).to.equal('ERR_STREAM_PREMATURE_CLOSE')
    })

    it("fails with an input's own error if that comes after it was destroyed", async () => {
      const failure = new Error('failed')
      // destroys `input` just as the parser is ready for more
      const readDestroying = (input, error) => {
        const { pipe } = input
        input.pipe = (parser) => {
          const { write } = parser
          parser.write = (chunk) => write(chunk, () => input.destroy(error))
          return pipe.call(input, parser)
        }
        input.push(large.subarray(0, 5000))
        return rejectionOf(withinTime(streamRead(input), 'the read'))
      }
      const read = () => {}
      const errors = await Promise.all([
        // a tick later, as with readable-stream 2 and 3
        readDestroying(new readableStream.Readable({ read }), failure),
        // the same for one that wouldn't tell if it just closed
        readDestroying(
          new readableStream.Readable({ read, emitClose: false }),
          failure,
        ),
        // once it has closed, which takes it a while
        readDestroying(
          new Readable({
            read,
            destroy(error, callback) {
              setTimeout(callback, 20, failure)
            },
          }),
        ),
      ])
      errors.forEach((error) => expect(error).to.equal(failure))
    })

    it("reads an HTTP upload whose client doesn't wait for the answer", async () => {
      const server = http.createServer()
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const readUpload = (data, length = data.length) => {
        const reading = new Promise((resolve, reject) => {
          server.once('request', (request) => {
            streamRead(request).then(resolve, reject)
          })
        })
        const client = net.connect(server.address().port, '127.0.0.1')
        client.write(
          `POST / HTTP/1.1\r\nHost: a\r\nContent-Length: ${length}\r\n\r\n`,
        )
        client.end(data)
        return withinTime(reading, 'the read')
      }
      try {
        expect(await readUpload(small)).to.equal(1)
        expect(await readUpload(streamedLayout(large))).to.equal(5000)
        // one that is cancelled
        const error = await rejectionOf(
          readUpload(small.subarray(0, small.length - 30), small.length),
        )
        expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
        expect(error.code).to.equal('ECONNRESET')
      } finally {
        server.close()
      }
    })

    it('reads an HTTP/2 upload that was answered first', async () => {
      // its request closes then, with data still to be read
      const http2 = require('http2')
      const server = http2.createServer()
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const client = http2.connect(`http://127.0.0.1:${server.address().port}`)
      const readUpload = (data) => {
        const reading = new Promise((resolve, reject) => {
          server.once('request', (request, response) => {
            response.end()
            streamRead(request).then(resolve, reject)
          })
        })
        client.request({ ':method': 'POST' }).resume().end(data)
        return withinTime(reading, 'the read')
      }
      try {
        expect(await readUpload(streamedLayout(large))).to.equal(5000)
        const error = await rejectionOf(
          readUpload(small.subarray(0, small.length - 30)),
        )
        expect(error, 'expected a rejection').to.be.an.instanceOf(Error)
        expect(error.message).to.match(/FILE_ENDED/)
      } finally {
        client.close()
        server.close()
      }
    })

    it('emits shared strings before the worksheets that use them', async () => {
      // the workbook parts first, then the worksheet, then shared strings
      const buffer = rezip(large, (files) =>
        reorder(files, {
          first: ['xl/_rels/workbook.xml.rels', 'xl/workbook.xml'],
          last: ['xl/sharedStrings.xml'],
        }),
      )
      const strings = []
      let resolved = 0
      let cells = 0
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { sharedStrings: 'emit' },
      )
      for await (const item of reader.parse()) {
        if (item.eventType === 'worksheet') {
          for await (const row of item.value) {
            const { value } = row.getCell(1)
            if (value && value.sharedString !== undefined) {
              cells++
              if (strings[value.sharedString] !== undefined) resolved++
            }
          }
        } else if (item.eventType === 'shared-strings') {
          strings[item.value.index] = item.value.text
        }
      }
      expect(cells).to.equal(5000)
      expect(resolved).to.equal(cells)
    })

    it('applies limits given to one read() call', async () => {
      // stricter than the constructor's
      const loose = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        { maxEntries: null },
      )
      await expectLimitError(
        (async () => {
          for await (const item of loose.parse(undefined, { maxEntries: 2 })) {
            expect(item).to.be.ok()
          }
        })(),
        /maxEntries/,
      )
      // looser than the constructor's
      const strict = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        { maxEntries: 2 },
      )
      for await (const { value } of strict.parse(undefined, {
        worksheets: 'emit',
        sharedStrings: 'cache',
        maxEntries: null,
      })) {
        if (value && value.read) await value.read()
      }
      // invalid
      const error = await rejectionOf(
        (async () => {
          for await (const item of loose.parse(Readable.from([small]), {
            maxEntries: '10',
          })) {
            expect(item).to.be.ok()
          }
        })(),
      )
      expect(error).to.be.an.instanceOf(TypeError)
    })

    it('fails an iteration the reader moved on from, rather than ending it empty', async () => {
      const wb = new ExcelJS.Workbook()
      for (const name of ['a', 'b', 'c']) {
        const ws = wb.addWorksheet(name)
        for (let i = 1; i <= 2000; i++) ws.addRow([i, `row ${i}`])
      }
      const buffer = streamedLayout(Buffer.from(await wb.xlsx.writeBuffer()))
      const jobs = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        // iterated in the background while the loop moves on
        jobs.push(
          (async () => {
            let rows = 0
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) rows++
            return rows
          })().catch((error) => error),
        )
      }
      const results = await Promise.all(jobs)
      expect(results).to.have.length(3)
      results.forEach((result) => {
        if (result instanceof Error) {
          expect(result.message).to.match(/already consumed/)
        } else {
          expect(result).to.equal(2000)
        }
      })
    })

    it('forgets what it read of a previous archive', async () => {
      const named = async (name) => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet(name).getCell('A1').value = name
        return Buffer.from(await wb.xlsx.writeBuffer())
      }
      const first = streamedLayout(await named('first'))
      // the worksheet before everything it depends on
      const second = sheetFirst(await named('second'))
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([first]),
      )
      const names = []
      const readNames = async (input) => {
        for await (const { eventType, value } of reader.parse(input)) {
          if (eventType === 'worksheet') {
            names.push(value.name)
            // eslint-disable-next-line no-unused-vars
            for await (const row of value) {
              // read the rows
            }
          }
        }
      }
      await readNames()
      await readNames(Readable.from([second]))
      // Without the part that names the sheets, or the rels that say which
      // worksheet is which, a worksheet has its default name: not one worked
      // out with the previous archive's
      const without = (name) =>
        rezip(second, (files) => {
          const rest = { ...files }
          delete rest[name]
          return rest
        })
      await readNames(Readable.from([without('xl/workbook.xml')]))
      await readNames(Readable.from([without('xl/_rels/workbook.xml.rels')]))
      expect(names).to.deep.equal(['first', 'second', 'Sheet1', 'Sheet1'])
    })

    it('holds the input back while the consumer is behind', async function () {
      // building a 3000-entry archive takes a while on a loaded machine
      this.timeout(10000)
      const buffer = await paddedWorkbook()
      const paced = pacedInput(buffer)
      const { input } = paced
      let readWhileBehind
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        input,
      )) {
        for await (const row of worksheet) {
          expect(row).to.be.ok()
          await new Promise((resolve) => setTimeout(resolve, 2))
        }
        readWhileBehind = paced.offset
      }
      expect(readWhileBehind).to.be.below(buffer.length / 2)
    })

    it('emits hyperlinks before their worksheet unless shared strings are cached', async () => {
      const linked = await hyperlinkWorkbook(1)
      // the workbook parts first, as Excel writes them, then the sheet
      const buffer = streamedLayout(linked)
      const order = []
      for await (const { eventType } of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { hyperlinks: 'emit', sharedStrings: 'ignore' },
      ).parse()) {
        if (eventType === 'worksheet' || eventType === 'hyperlinks') {
          order.push(eventType)
        }
      }
      expect(order).to.deep.equal(['hyperlinks', 'worksheet'])
    })

    it('accepts null options', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        null,
      )
      let worksheets = 0
      // eslint-disable-next-line no-unused-vars
      for await (const worksheet of reader) worksheets++
      expect(worksheets).to.equal(1)
    })

    it('reads a worksheet only once', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
      )
      for await (const worksheet of reader) {
        let rows = 0
        worksheet.on('row', () => rows++)
        const first = worksheet.read()
        // a second read() shares the first rather than finding no rows
        expect(worksheet.read()).to.equal(first)
        await first
        expect(rows).to.equal(5000)
        const error = await rejectionOf(
          (async () => {
            for await (const row of worksheet) {
              expect(row).to.be.ok()
            }
          })(),
        )
        expect(error, 'expected iterating again to fail').to.be.an.instanceOf(
          Error,
        )
        expect(error.message).to.match(/already read/)
      }
    })

    it('starts a read() when it is called, though its rows come later', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      const values = []
      let reading
      let iterating
      for await (const worksheet of reader) {
        worksheet.on('row', (row) => values.push(row.getCell('A').value))
        reading = worksheet.read()
        // too late to take the rows instead: it was read
        iterating = rejectionOf(worksheet[Symbol.asyncIterator]().next())
        break
      }
      // the reader forgets the archive, and its shared strings, for the next
      await reader.read(Readable.from([small]))
      await reading
      expect(values).to.deep.equal(['row 1'])
      const error = await iterating
      expect(error && error.message).to.match(/already read/)
    })

    it('reports a read() of a worksheet already iterated to its error listeners', async () => {
      const errors = []
      const unhandled = await unhandledRejectionsOf(async () => {
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([small]),
        )) {
          for await (const row of worksheet) {
            expect(row).to.be.ok()
            break
          }
          // not awaited: a second call shares the failure of the first
          worksheet.read()
          worksheet.read()
          // attached only after an await, as for any other read() that fails
          await new Promise((resolve) => process.nextTick(resolve))
          worksheet.once('error', (error) => errors.push(error))
        }
        // and the workbook's read doesn't fail with it
      })
      expect(errors).to.have.length(1)
      expect(errors[0].message).to.match(/already read/)
      expect(unhandled).to.have.length(0)
    })

    it('lets a parse() consumer read hyperlinks after moving on', async () => {
      const linked = await hyperlinkWorkbook(20)
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([linked]),
        { hyperlinks: 'emit' },
      )
      const pending = []
      let delivered = 0
      for await (const { eventType, value } of reader.parse()) {
        if (eventType === 'hyperlinks') {
          value.on('hyperlink', () => delivered++)
          pending.push(value)
        }
        if (eventType === 'worksheet') {
          // eslint-disable-next-line no-unused-vars
          for await (const rows of value) {
            // drain the rows
          }
        }
      }
      expect(pending).to.have.length(1)
      expect(delivered).to.equal(20)
      // parse() already read them before draining the entry
      await pending[0].read()
    })

    it('ignores the hyperlinks part unless hyperlinks are emitted', async () => {
      // nothing reads them in 'cache' mode, so a malformed part is harmless
      const buffer = rezip(small, (files) => ({
        ...files,
        'xl/worksheets/_rels/sheet1.xml.rels': BROKEN_RELS,
      }))
      expect(
        await streamRead(Readable.from([buffer]), { hyperlinks: 'cache' }),
      ).to.equal(1)
    })

    it("keeps only the links' relationship ids with hyperlinks cached", async () => {
      const linked = await hyperlinkWorkbook(2)
      const read = async (hyperlinks) => {
        const values = []
        let kept
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([linked]),
          { hyperlinks },
        )) {
          for await (const row of worksheet) values.push(row.getCell(1).value)
          kept = worksheet.hyperlinks
        }
        return { values, kept }
      }
      // the cells are the same as with them ignored
      const values = ['link 1', 'link 2']
      expect(await read('cache')).to.deep.equal({
        values,
        kept: {
          A1: { ref: 'A1', rId: 'rId1' },
          A2: { ref: 'A2', rId: 'rId2' },
        },
      })
      expect(await read('ignore')).to.deep.equal({ values, kept: undefined })
    })

    it('yields only rows from a worksheet iterated with hyperlinks emitted', async () => {
      const linked = await hyperlinkWorkbook(2)
      const rows = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([linked]),
        { hyperlinks: 'emit' },
      )) {
        for await (const row of worksheet) rows.push(row.number)
      }
      expect(rows).to.deep.equal([1, 2])
    })

    it("gives a hyperlinks reader its worksheet's id", async () => {
      const linked = rezip(await hyperlinkWorkbook(1), (files) => ({
        ...files,
        'xl/workbook.xml': strToU8(
          strFromU8(files['xl/workbook.xml']).replace(
            'sheetId="1"',
            'sheetId="7"',
          ),
        ),
      }))
      const ids = []
      for await (const {
        eventType,
        value,
      } of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([streamedLayout(linked)]),
        { hyperlinks: 'emit' },
      ).parse()) {
        ids.push([eventType, value.id])
      }
      expect(ids).to.have.deep.members([
        ['hyperlinks', 7],
        ['worksheet', 7],
      ])
    })

    it("emits a worksheet's linked cells as 'hyperlink' events", async () => {
      const linked = await hyperlinkWorkbook(2)
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([linked]),
        { hyperlinks: 'emit' },
      )
      const rows = []
      const hyperlinks = []
      reader.on('worksheet', (worksheet) => {
        worksheet.on('row', (row) => rows.push(row.number))
        worksheet.on('hyperlink', (hyperlink) => hyperlinks.push(hyperlink))
      })
      expect(await settle(reader)).to.equal(undefined)
      expect(rows).to.deep.equal([1, 2])
      expect(hyperlinks).to.deep.equal([
        { ref: 'A1', rId: 'rId1' },
        { ref: 'A2', rId: 'rId2' },
      ])
    })

    it('lets a consumer stop early while a part is still being read', async () => {
      const linked = await hyperlinkWorkbook(2000)
      const buffer = streamedLayout(linked)
      const errors = []
      const unhandled = await unhandledRejectionsOf(async () => {
        // a worksheet read() nobody awaits, and no 'error' listener
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
        )) {
          worksheet.on('row', () => {})
          worksheet.read()
          break
        }
        // a hyperlinks read() nobody awaits, with an 'error' listener
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([
            rezip(buffer, (files) =>
              reorder(files, {
                first: ['xl/worksheets/_rels/sheet1.xml.rels'],
              }),
            ),
          ]),
          { hyperlinks: 'emit' },
        )
        for await (const { eventType, value } of reader.parse()) {
          if (eventType === 'hyperlinks') {
            value.on('error', (error) => errors.push(error))
            value.on('hyperlink', () => {})
            value.read()
            break
          }
        }
      })
      expect(unhandled).to.have.length(0)
      expect(errors).to.have.length(0)
    })

    it('rejects an input stream that already failed or was closed', async () => {
      const errored = new Readable({ read() {} })
      errored.on('error', () => {})
      errored.destroy(new Error('input failed'))
      const closed = new Readable({ read() {} })
      closed.destroy()
      // let the 'error' and 'close' events fire before the reader sees them
      await promiseImmediate()

      const results = await Promise.all(
        [errored, closed].map((input) =>
          streamRead(input).then(
            () => undefined,
            (error) => error,
          ),
        ),
      )
      expect(results[0], 'errored input').to.be.an.instanceOf(Error)
      expect(results[0].message).to.equal('input failed')
      expect(results[1], 'closed input').to.be.an.instanceOf(Error)
      expect(results[1].message).to.match(/has failed or closed/)
    })

    it('rejects invalid limits when constructed', () => {
      for (const options of [
        { maxEntries: -1 },
        { maxUncompressedSize: '1' },
      ]) {
        expect(
          () =>
            new ExcelJS.stream.xlsx.WorkbookReader(
              Readable.from([small]),
              options,
            ),
          JSON.stringify(options),
        ).to.throw(TypeError)
      }
    })

    it('streams a worksheet once xl/styles.xml has been read, with styles cached', async () => {
      const linked = await hyperlinkWorkbook(1)
      // the sheet's rels come after the sheet: a streamed sheet is handed
      // out before them, a buffered one only at the end
      const buffer = rezip(linked, (files) =>
        reorder(files, {
          first: [
            'xl/_rels/workbook.xml.rels',
            'xl/workbook.xml',
            'xl/sharedStrings.xml',
            'xl/styles.xml',
            'xl/worksheets/sheet1.xml',
          ],
          last: ['xl/worksheets/_rels/sheet1.xml.rels'],
        }),
      )
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { styles: 'cache', entries: 'emit' },
      )
      const order = []
      reader.on('entry', ({ type }) => {
        if (type === 'hyperlinks') order.push('hyperlinks entry')
      })
      for await (const { eventType, value } of reader.parse()) {
        if (eventType === 'worksheet') {
          order.push('worksheet')

          for await (const row of value) expect(row).to.be.ok()
        }
      }
      expect(order).to.deep.equal(['worksheet', 'hyperlinks entry'])
    })

    it('waits for xl/styles.xml before streaming a worksheet with styles cached', async () => {
      const date = new Date(Date.UTC(2021, 0, 1))
      const wb = new ExcelJS.Workbook()
      // a string too, so the worksheet has shared strings to wait for
      wb.addWorksheet('sheet').addRow(['a', date])
      const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
        streamedLayoutFiles(files, ['xl/styles.xml']),
      )
      const values = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
        { styles: 'cache' },
      )) {
        for await (const row of worksheet) values.push(row.getCell(2).value)
      }
      expect(values).to.deep.equal([date])
    })

    it('waits for the workbook rels before streaming a worksheet', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('Report', { state: 'hidden' }).getCell('A1').value = 'a'
      wb.addWorksheet('Other').getCell('A1').value = 'b'
      const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
        streamedLayoutFiles(files, ['xl/_rels/workbook.xml.rels']),
      )
      const sheets = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        sheets.push([worksheet.name, worksheet.state])
        // eslint-disable-next-line no-unused-vars
        for await (const row of worksheet) {
          // read the rows
        }
      }
      expect(sheets).to.deep.equal([
        ['Report', 'hidden'],
        ['Other', 'visible'],
      ])
    })

    it('streams the worksheets of a workbook with no shared strings', async () => {
      const { rows, readAtFirstRow, length } = await firstRowOfNumbers(
        (files) => {
          expect(files['xl/sharedStrings.xml']).to.equal(undefined)
          return files
        },
      )
      expect(rows).to.equal(2000)
      // buffered, it would come only once the whole archive was read
      expect(readAtFirstRow).to.be.below(length - MB / 2)
    })

    it('hands worksheets out last unless shared strings are cached', async () => {
      const wb = new ExcelJS.Workbook()
      // only a number, so there are no shared strings to wait for
      wb.addWorksheet('sheet').getCell('A1').value = 1
      const buffer = rezip(Buffer.from(await wb.xlsx.writeBuffer()), (files) =>
        streamedLayoutFiles(files, ['xl/styles.xml']),
      )
      const orderOf = async (sharedStrings) => {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([buffer]),
          { sharedStrings, entries: 'emit' },
        )
        const order = []
        reader.on('entry', ({ type }) => order.push(type))
        for await (const worksheet of reader) expect(worksheet).to.be.ok()
        return order
      }
      const last = ['workbook', 'styles', 'worksheet']
      expect(await orderOf('emit')).to.deep.equal(last)
      expect(await orderOf('ignore')).to.deep.equal(last)
      // cached, it comes at its place in the archive
      expect(await orderOf('cache')).to.deep.equal([
        'workbook',
        'worksheet',
        'styles',
      ])
    })

    it('does not buffer a worksheet it does not emit', async () => {
      const { toArray } = Readable.prototype
      let buffered = 0
      Readable.prototype.toArray = function (...args) {
        buffered++
        return toArray.apply(this, args)
      }
      try {
        // the worksheet before the parts it depends on
        const buffer = sheetFirst(large)
        const count = async (worksheets) => {
          buffered = 0
          let emitted = 0
          for await (const {
            eventType,
          } of new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]), {
            worksheets,
          }).parse()) {
            if (eventType === 'worksheet') emitted++
          }
          return [emitted, buffered]
        }
        expect(await count('ignore')).to.deep.equal([0, 0])
        expect(await count('emit')).to.deep.equal([1, 1])
      } finally {
        Readable.prototype.toArray = toArray
      }
    })

    it('fails the later read of a worksheet the reader moved on from', async () => {
      const wb = new ExcelJS.Workbook()
      for (const name of ['a', 'b']) {
        wb.addWorksheet(name).addRow([1, name])
      }
      const buffer = streamedLayout(Buffer.from(await wb.xlsx.writeBuffer()))
      const skipped = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        skipped.push(worksheet)
      }
      expect(skipped).to.have.length(2)
      const [first, second] = skipped
      first.on('row', () => {})
      const readError = await withinTime(rejectionOf(first.read()), 'read()')
      expect(readError, 'read() error').to.be.an.instanceOf(Error)
      expect(readError.message).to.match(/already consumed/)
      const iterateError = await withinTime(
        rejectionOf(
          (async () => {
            // eslint-disable-next-line no-unused-vars
            for await (const row of second) {
              // read the rows
            }
          })(),
        ),
        'iteration',
      )
      expect(iterateError, 'iteration error').to.be.an.instanceOf(Error)
      expect(iterateError.message).to.match(/already consumed/)
    })

    it('cuts off the worksheet under way when the consumer stops', async () => {
      let rest
      const unhandled = await unhandledRejectionsOf(async () => {
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([streamedLayout(large)]),
        )) {
          const rows = worksheet[Symbol.asyncIterator]()
          expect((await rows.next()).value.number).to.equal(1)
          // stop reading the workbook, keeping the worksheet's iterator
          rest = (async () => {
            // eslint-disable-next-line no-await-in-loop, no-empty
            while (!(await rows.next()).done) {}
          })()
          break
        }
        const error = await withinTime(rejectionOf(rest), 'the iteration')
        expect(error, 'iteration error').to.be.an.instanceOf(Error)
        expect(error.message).to.match(/already consumed/)
      })
      expect(unhandled).to.have.length(0)
    })

    it('rejects a worksheet whose XML is cut off', async () => {
      const buffer = rezip(large, (files) => {
        const xml = Buffer.from(files['xl/worksheets/sheet1.xml']).toString()
        // after the second row
        const cut = xml.indexOf('</row>', xml.indexOf('</row>') + 1) + 6
        return {
          ...files,
          'xl/worksheets/sheet1.xml': strToU8(xml.slice(0, cut)),
        }
      })
      const streamed = await rejectionOf(streamRead(Readable.from([buffer])))
      expect(streamed, 'streamed read').to.be.an.instanceOf(Error)
      expect(streamed.message).to.match(/unclosed tag/)
      const loaded = await rejectionOf(new ExcelJS.Workbook().xlsx.load(buffer))
      expect(loaded, 'load()').to.be.an.instanceOf(Error)
    })

    it('rejects a worksheet cut off inside its root tag, but reads a prolog as empty', async () => {
      const xml = Buffer.from(
        unzipSync(large)['xl/worksheets/sheet1.xml'],
      ).toString()
      const root = xml.indexOf('<worksheet')
      const withSheet = (content) =>
        Readable.from([
          rezip(large, (files) => ({
            ...files,
            'xl/worksheets/sheet1.xml': strToU8(content),
          })),
        ])
      const [cut, prolog] = await Promise.all([
        rejectionOf(streamRead(withSheet(xml.slice(0, root + 20)))),
        // only the declaration and a comment: read as empty, as earlier
        // versions did
        streamRead(withSheet(`${xml.slice(0, root)}<!-- nothing -->`)),
      ])
      expect(cut, 'cut off').to.be.an.instanceOf(Error)
      expect(cut.message).to.match(/unclosed tag|unexpected end/)
      expect(prolog, 'prolog').to.equal(0)
    })

    it('loads an archive whose core.xml or rels hold only a declaration', async () => {
      const declaration =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      await Promise.all(
        ['docProps/core.xml', '_rels/.rels'].map(async (part) => {
          const wb = new ExcelJS.Workbook()
          await wb.xlsx.load(
            rezip(small, (files) => ({
              ...files,
              [part]: strToU8(declaration),
            })),
          )
          expect(wb.getWorksheet('sheet').getCell('A1').value, part).to.equal(
            'row 1',
          )
        }),
      )
    })

    it('waits for shared strings whose relationship has another type URI', async () => {
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('sheet').addRow(['alpha', 'beta', 1])
      // Strict OOXML's type URI, and the order Excel writes the parts in
      const buffer = rezip(
        Buffer.from(await wb.xlsx.writeBuffer()),
        (files) => {
          const rels = 'xl/_rels/workbook.xml.rels'
          const strictRels = Buffer.from(files[rels])
            .toString()
            .replace(
              'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings',
              'http://purl.oclc.org/ooxml/officeDocument/relationships/sharedStrings',
            )
          return reorder(
            { ...files, [rels]: strToU8(strictRels) },
            {
              first: [
                'xl/workbook.xml',
                rels,
                'xl/worksheets/sheet1.xml',
                'xl/sharedStrings.xml',
              ],
            },
          )
        },
      )
      const values = []
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([buffer]),
      )) {
        for await (const row of worksheet) {
          values.push([1, 2, 3].map((col) => row.getCell(col).value))
        }
      }
      expect(values).to.deep.equal([['alpha', 'beta', 1]])
    })

    it('applies the streaming defaults, or no limits with null or Infinity', async () => {
      // the limits a read checks its entries against
      const limitsOf = async (options) => {
        const { addEntry } = ZipLimits.prototype
        let checked
        ZipLimits.prototype.addEntry = function (...args) {
          checked = this
          return addEntry.apply(this, args)
        }
        let rows = 0
        try {
          const reader = new ExcelJS.stream.xlsx.WorkbookReader(
            Readable.from([large]),
            options,
          )
          for await (const worksheet of reader) {
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) rows++
          }
        } finally {
          ZipLimits.prototype.addEntry = addEntry
        }
        expect(rows).to.equal(5000)
        return [checked.maxEntries, checked.maxUncompressedSize]
      }
      const results = []
      for (const options of [
        {},
        { maxEntries: null, maxUncompressedSize: null },
        { maxEntries: Infinity, maxUncompressedSize: Infinity },
      ]) {
        // eslint-disable-next-line no-await-in-loop
        results.push(await limitsOf(options))
      }
      expect(results).to.deep.equal([
        [10000, 4 * 1024 * MB],
        [Infinity, Infinity],
        [Infinity, Infinity],
      ])
    })

    it('keeps the reader options when a call gives only limits', async () => {
      const parsed = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      let parsedRows = 0
      for await (const { eventType, value } of parsed.parse(undefined, {
        maxUncompressedSize: 1e9,
      })) {
        if (eventType === 'worksheet') {
          // eslint-disable-next-line no-unused-vars
          for await (const row of value) parsedRows++
        }
      }
      expect(parsedRows).to.equal(1)
      const read = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      let readRows = 0
      read.on('worksheet', (worksheet) => worksheet.on('row', () => readRows++))
      const error = await new Promise((resolve) => {
        read.on('error', resolve)
        read.on('end', () => resolve(undefined))
        read.read(undefined, { maxEntries: 50 })
      })
      expect(error).to.equal(undefined)
      expect(readRows).to.equal(1)
    })

    it('applies limits assigned to reader.options', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([large]),
      )
      reader.options = {
        worksheets: 'emit',
        sharedStrings: 'cache',
        maxUncompressedSize: 64 * 1024,
      }
      const error = await rejectionOf(
        (async () => {
          for await (const worksheet of reader) {
            // eslint-disable-next-line no-unused-vars
            for await (const row of worksheet) {
              // read the rows
            }
          }
        })(),
      )
      expect(error && error.code).to.equal(LIMIT_CODE)
    })

    it('replaces the reader options with empty ones, and ignores prototype keys', async () => {
      // {} sets no limits, so replaces the options as before: nothing emitted
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      const events = []
      for await (const { eventType } of reader.parse(undefined, {})) {
        events.push(eventType)
      }
      expect(events).to.deep.equal([])
      // options parsed from JSON can't reach Object.prototype
      const hostile = JSON.parse('{"__proto__": {"polluted": "yes"}}')
      try {
        const polluting = new ExcelJS.stream.xlsx.WorkbookReader(
          Readable.from([small]),
          hostile,
        )
        for await (const item of polluting.parse(undefined, hostile)) {
          expect(item).to.be.ok()
        }
        expect({}.polluted).to.equal(undefined)
      } finally {
        // a regression mustn't leave the prototype polluted for later specs
        delete Object.prototype.polluted
      }
    })

    it('reads with options assigned to reader.options', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
      )
      reader.options = { worksheets: 'emit', sharedStrings: 'ignore' }
      const values = []
      for await (const worksheet of reader) {
        for await (const row of worksheet) values.push(row.getCell(1).value)
      }
      expect(values).to.deep.equal([{ sharedString: 0 }])
    })

    it('reads an object-mode input that pushes empty chunks', async () => {
      const empty = Buffer.alloc(0)
      const inputs = [
        [empty, small],
        [small.subarray(0, 100), empty, small.subarray(100)],
        [small, empty],
        [small.subarray(0, 100), '', small.subarray(100)],
      ]
      const rows = await Promise.all(
        inputs.map((chunks) =>
          withinTime(streamRead(Readable.from(chunks)), 'the read'),
        ),
      )
      expect(rows).to.deep.equal([1, 1, 1, 1])
    })

    it('holds back an input that also feeds another stream, losing nothing', async function () {
      this.timeout(10000)
      // a slow worksheet, then 3000 tiny entries queued up behind it
      const buffer = await paddedWorkbook()
      const { input } = pacedInput(buffer)
      // a second consumer of the same input
      const copy = new PassThrough()
      let copied = 0
      copy.on('data', (chunk) => {
        copied += chunk.length
      })
      input.pipe(copy)
      let rows = 0
      for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
        input,
      )) {
        for await (const row of worksheet) {
          expect(row).to.be.ok()
          rows++
          await new Promise((resolve) => setTimeout(resolve, 2))
        }
      }
      expect(rows).to.equal(50)
      await promiseImmediate()
      expect(copied).to.equal(buffer.length)
    })

    it('lets an input that feeds another stream flow on after a failed read', async function () {
      this.timeout(10000)
      const corrupt = streamedLayout(large)
      // the first entry's data: garbage, which can't be inflated
      const dataStart = 30 + corrupt.readUInt16LE(26) + corrupt.readUInt16LE(28)
      corrupt.fill(0xff, dataStart, dataStart + 16)
      const failures = [
        [Buffer.from('a,b,c\n'.repeat(50000)), {}, /invalid signature/],
        [corrupt, {}, /invalid/],
        [large, { maxUncompressedSize: 64 * 1024 }, /maxUncompressedSize/],
      ]
      const inputs = [
        (buffer) => pacedInput(buffer).input,
        // writes on as soon as it is told to, and isn't resumed by its pipe()
        // when that lets go of the reader, as Node 26's is
        (buffer) =>
          Object.assign(legacyInput(chunksOf(buffer)), { readable: true }),
      ]
      const reads = failures.flatMap(([buffer, options, message]) =>
        inputs.map(async (inputOf) => {
          const input = inputOf(buffer)
          const copy = new PassThrough()
          let copied = 0
          copy.on('data', (chunk) => {
            copied += chunk.length
          })
          const ended = new Promise((resolve) => copy.on('end', resolve))
          input.pipe(copy)
          const error = await rejectionOf(streamRead(input, options))
          expect(error && error.message).to.match(message)
          await withinTime(ended, `the copy (${error.message})`, 5000)
          expect(copied).to.equal(buffer.length)
        }),
      )
      await Promise.all(reads)
    })

    it('lets an input that feeds another stream flow on after an error it survives', async () => {
      const { input } = pacedInput(large)
      // it comes while the reader has the input wait
      input.once('pause', () => input.emit('error', new Error('a warning')))
      const copy = new PassThrough()
      const copied = copy.toArray()
      input.pipe(copy)
      const error = await rejectionOf(streamRead(input))
      expect(error && error.message).to.equal('a warning')
      const copies = await withinTime(copied, 'the copy')
      expect(Buffer.concat(copies).equals(large)).to.equal(true)
    })

    it('lets go of an input once it has the whole archive, however far behind the consumer is', async () => {
      // enough entries queued up behind the worksheet to hold the input back
      const buffer = streamedLayout(withEntryCount(small, 40))
      const after = Buffer.alloc(100)
      const inputs = [
        [buffer, after],
        // unzipper never takes in all of the first chunk
        [Buffer.concat([buffer, after]), after],
      ]
      const reads = inputs.map(async (chunks) => {
        const input = legacyInput(chunks)
        input.readable = true
        const ended = new Promise((resolve) => input.on('end', resolve))
        let rows = 0
        for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(
          input,
        )) {
          await withinTime(ended, 'the input')
          // eslint-disable-next-line no-unused-vars
          for await (const row of worksheet) rows++
        }
        return rows
      })
      expect(await Promise.all(reads)).to.deep.equal([1, 1])
    })

    it('reports the hyperlinks parts as entries', async () => {
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([await hyperlinkWorkbook(2)]),
        { entries: 'emit', hyperlinks: 'emit' },
      )
      const types = []
      reader.on('entry', ({ type }) => types.push(type))
      reader.on('hyperlinks', (hyperlinks) =>
        hyperlinks.on('hyperlink', () => {}),
      )
      expect(await settle(reader)).to.equal(undefined)
      expect(types).to.include('hyperlinks')
    })

    it('marks an un-awaited read() reported to an error listener as handled', async () => {
      const broken = streamedLayout(
        rezip(small, (files) => ({
          ...files,
          'xl/worksheets/sheet1.xml': BROKEN_SHEET,
        })),
      )
      let error
      const unhandled = await unhandledRejectionsOf(async () => {
        error = await rejectionOf(
          (async () => {
            for await (const {
              eventType,
              value,
            } of new ExcelJS.stream.xlsx.WorkbookReader(
              Readable.from([broken]),
            ).parse()) {
              if (eventType === 'worksheet') {
                const failed = new Promise((resolve) => {
                  value.on('error', resolve)
                })
                value.on('row', () => {})
                value.read()
                // the read fails while nothing awaits it yet: wait until it
                // has, then long enough for an unhandled rejection to show
                await failed
                // eslint-disable-next-line no-await-in-loop
                for (let i = 0; i < 5; i++) await promiseImmediate()
              }
            }
          })(),
        )
      })
      expect(error, 'parse() error').to.be.an.instanceOf(Error)
      expect(unhandled).to.have.length(0)
    })

    it('streams worksheets with styles cached when the rels list no styles', async () => {
      const { rows, readAtFirstRow, length } = await firstRowOfNumbers(
        (files) => {
          const rels = Buffer.from(files['xl/_rels/workbook.xml.rels'])
            .toString()
            .replace(/<Relationship [^>]*styles[^>]*\/>/, '')
          const rest = { ...files, 'xl/_rels/workbook.xml.rels': strToU8(rels) }
          delete rest['xl/styles.xml']
          return rest
        },
        { styles: 'cache' },
      )
      expect(rows).to.equal(2000)
      // buffered, it would come only once the whole archive was read
      expect(readAtFirstRow).to.be.below(length - MB / 2)
    })

    it('reads an archive whose xl/workbook.xml has no workbook element', async () => {
      // e.g. a namespace-prefixed root, which the workbook xform doesn't know
      const buffer = rezip(streamedLayout(small), (files) => ({
        ...files,
        'xl/workbook.xml': strToU8(
          '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
        ),
      }))
      expect(await streamRead(Readable.from([buffer]))).to.equal(1)
    })

    it("emits each shared string as a 'shared-strings' event", async () => {
      const options = { sharedStrings: 'emit' }
      const parsed = []
      for await (const {
        eventType,
        value,
      } of new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        options,
      ).parse()) {
        if (eventType === 'shared-strings') parsed.push(value)
      }
      expect(parsed).to.deep.equal([{ index: 0, text: 'row 1' }])
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(
        Readable.from([small]),
        options,
      )
      const emitted = []
      reader.on('shared-strings', (value) => emitted.push(value))
      expect(await settle(reader)).to.equal(undefined)
      expect(emitted).to.deep.equal(parsed)
    })

    it('detaches from the input and destroys the zip parser once a read() it left settles', async () => {
      const unzipper = require('unzipper')
      const { Parse } = unzipper
      const parsers = []
      unzipper.Parse = (...args) => {
        const parser = Parse(...args)
        parsers.push(parser)
        return parser
      }
      const input = Readable.from([streamedLayout(large)])
      const events = ['end', 'error', 'close', 'finish']
      const listeners = () => events.map((name) => input.listenerCount(name))
      const before = listeners()
      try {
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {})
        let reading
        for await (const worksheet of reader) {
          worksheet.on('row', () => {})
          reading = worksheet.read()
          break
        }
        await reading
      } finally {
        unzipper.Parse = Parse
      }
      expect(parsers).to.have.length(1)
      expect(parsers[0].destroyed).to.equal(true)
      expect(listeners()).to.deep.equal(before)
    })

    it('leaves an input it was given paused when the consumer stops early', async () => {
      // the first streams its worksheet; the second holds it until the end of
      // the archive, so by then the reader has read all of that
      const reads = [streamedLayout(small), small].map(async (archive) => {
        const input = new PassThrough()
        input.write(archive)
        const reader = new ExcelJS.stream.xlsx.WorkbookReader(input)
        // eslint-disable-next-line no-unused-vars
        for await (const worksheet of reader) {
          // long enough for unzipper, which reads ahead, to get to the end
          await new Promise((resolve) => setTimeout(resolve, 50))
          break
        }
        return input.isPaused()
      })
      expect(await Promise.all(reads)).to.deep.equal([true, true])
    })

    it('stops reading an input that always has more at hand once a limit is hit', async () => {
      const reads = [{ maxEntries: 1 }, { maxUncompressedSize: 100 }].map(
        async (limits) => {
          // read synchronously, so nothing else gets a turn until it is paused
          let handedOut = 0
          const input = new Readable({
            read() {
              // (an end, so that this fails rather than hangs)
              this.push(handedOut < 1000 ? small : null)
              handedOut++
            },
          })
          await expectLimitError(streamRead(input, limits), /exceeds|more than/)
          await promiseImmediate()
          expect(input.isPaused()).to.equal(true)
          // (paused, it still fills its own buffer)
          expect(handedOut).to.be.below(100)
        },
      )
      await Promise.all(reads)
    })

    it('stops reading a caller-supplied stream when the consumer stops early', async function () {
      this.timeout(10000)
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('sheet')
      for (let i = 1; i <= 20000; i++) {
        ws.addRow([i, `row ${i % 100}`])
      }
      // Shared strings first, so rows stream while the input is still read
      const buffer = streamedLayout(Buffer.from(await wb.xlsx.writeBuffer()))
      // The input holds back everything past the first 32 KiB of the sheet
      // until the consumer has stopped, so the reader can't have read it all
      // by then, however slow the consumer is
      const gate = buffer.indexOf('xl/worksheets/sheet1.xml') + 32 * 1024
      expect(buffer.length).to.be.above(gate + 128 * 1024)
      let offset = 0
      let released = false
      let held
      const input = new Readable({
        read() {
          const push = () =>
            this.push(
              offset < buffer.length
                ? buffer.subarray(offset, (offset += 4096))
                : null,
            )
          if (offset >= gate && !released) {
            held = push
          } else {
            setImmediate(push)
          }
        },
      })
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {})
      for await (const worksheet of reader) {
        for await (const rows of worksheet) {
          expect(rows).to.be.ok()
          break
        }
        break
      }
      expect(input.listenerCount('data')).to.equal(0)
      released = true
      if (held) held()
      // The paused input may still fill its own buffer (highWaterMark, 64 KiB
      // by default), but nothing reads it any more, so it then stays put
      await withinTime(
        (async () => {
          while (input.readableLength < input.readableHighWaterMark) {
            // eslint-disable-next-line no-await-in-loop
            await promiseImmediate()
          }
        })(),
        'the paused input filling its buffer',
        5000,
      )
      // a push already scheduled may still land
      await promiseImmediate()
      const settled = offset
      // eslint-disable-next-line no-await-in-loop
      for (let i = 0; i < 10; i++) await promiseImmediate()
      expect(offset).to.equal(settled)
      expect(offset).to.be.at.most(gate + 96 * 1024)
      // the input is the caller's to close
      expect(input.destroyed).to.equal(false)
    })
  })
})
