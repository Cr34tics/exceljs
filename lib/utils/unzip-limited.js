const { Inflate, deflateSync, inflateSync, strFromU8 } = require('fflate')
// Only Node's own zlib is used: the browser bundle stubs it as an empty
// module, and a browser polyfill may ignore maxOutputLength
const zlib = require('zlib')
const ZipLimits = require('./zip-limits')

const nodeZlib =
  typeof zlib.inflateRawSync === 'function' &&
  typeof process !== 'undefined' &&
  Boolean(process.versions && process.versions.node) &&
  !process.browser

// Unzips an archive held in memory like fflate's unzipSync, whose central
// directory parsing this mirrors, but with the zip limits enforced.
// unzipSync trusts the size each entry declares: it inflates a deflated entry
// into a buffer of that size and keeps inflating whatever the real size, so
// an entry that under-declares its size costs inflate time no limit sees.
// Here the declared sizes are checked against maxUncompressedSize before
// anything is inflated, which rejects an honest bomb at once, and the bytes
// each entry actually inflates to are counted too, as it inflates, so one
// that lies about its size can't get past the limit either. An entry whose
// declared size is merely wrong is still read in full: that size only sizes
// its first buffer.

// An entry with at most this many compressed bytes is inflated in one go with
// fflate: deflate expands at most ~1032x, so ~64 MiB
const CHUNK_SIZE = 64 * 1024

// Compressed bytes fed to fflate's streaming inflater at a time, for a bigger
// entry. It makes room for 131,072 more bytes only at each push, block and
// match, and silently drops what a longer run of literals (of a bit or more
// each) writes past that, so a push must hold fewer bits. The size also bounds
// the work wasted on the entry that crosses the limit (~8 MiB) before the
// whole unzip is abandoned.
const PUSH_SIZE = 8 * 1024

// and for an entry that declares too little
const LIAR_PUSH_SIZE = 1024

// A stored deflate block, with its header: what a run of pushes can take in
// without producing any output
const MAX_STORED_BLOCK = 65535 + 5

const INVALID_ZIP = 'ERR_INVALID_ZIP'

// `cause`: what failed, e.g. the inflater's own error for deflate data that
// can't be inflated
function invalid(cause) {
  const error = new Error('invalid zip data', cause && { cause })
  error.code = INVALID_ZIP
  return error
}

function inBounds(d, b, length) {
  if (!(b >= 0 && b + length <= d.byteLength)) {
    throw invalid()
  }
}

// Little-endian reads from a DataView of the archive. Past the end of the data
// they throw, as invalid zip data: a size that silently came out wrong would
// defeat every limit check after it.
function read(get) {
  try {
    return get()
  } catch {
    // only a RangeError can come from a DataView getter
    throw invalid()
  }
}
function u16(d, b) {
  return read(() => d.getUint16(b, true))
}
function u32(d, b) {
  return read(() => d.getUint32(b, true))
}
// A 64-bit value, or undefined if a Number can't hold it exactly (over 2^53;
// no real archive has a size, offset or entry count anywhere near that)
function u64OrUndefined(d, b) {
  const high = u32(d, b + 4)
  return high < 0x200000 ? u32(d, b) + high * 0x100000000 : undefined
}
function u64(d, b) {
  const value = u64OrUndefined(d, b)
  if (value === undefined) {
    throw invalid()
  }
  return value
}

// End of central directory: returns [entry count, central directory offset,
// zip64]
function readEnd(data) {
  let e = data.byteLength - 22
  while (e < 0 || u32(data, e) !== 0x06054b50) {
    if (e <= 0 || data.byteLength - e > 65558) {
      throw invalid()
    }
    e -= 1
  }
  // A zip64 locator is followed only if the zip64 end record it points to is
  // there: otherwise, like fflate, fall back to the regular record's values
  const z = e >= 20 && u32(data, e - 20) === 0x07064b50 && zip64End(data, e)
  if (z === false) {
    return [u16(data, e + 8), u32(data, e + 16), false]
  }
  // zip64 fields are 8 bytes (fflate reads only their low 4)
  return [u64(data, z + 32), u64(data, z + 48), true]
}

// The offset of the zip64 end of central directory record the zip64 locator
// before the end record at `e` points to, or false if it isn't there
function zip64End(data, e) {
  const z = u64OrUndefined(data, e - 12)
  // the record runs to at least its central directory offset field
  return z !== undefined &&
    z + 56 <= data.byteLength &&
    u32(data, z) === 0x06064b50
    ? z
    : false
}

// The values a zip64 extra field can replace, in the order it lists them
const ZIP64_FIELDS = ['originalSize', 'size', 'offset']

// Replaces the sizes and local header offset of a central directory record
// that are marked 0xffffffff with the values in its zip64 extra field. A
// record can have one under a classic end record too (as Python's zipfile
// writes with force_zip64); without one, there a 0xffffffff is a real value.
function readZip64Fields(data, extra, extraLength, zip64, record) {
  const replaced = ZIP64_FIELDS.filter((name) => record[name] === 0xffffffff)
  if (!replaced.length) {
    return
  }
  const end = extra + extraLength
  for (let b = extra; b + 4 < end; b += 4 + u16(data, b + 2)) {
    if (u16(data, b) === 1) {
      // the field lists only the values it replaces, each within the field's
      // own length (past it lie the next field or record)
      const fieldEnd = Math.min(b + 4 + u16(data, b + 2), end)
      replaced.forEach((name, i) => {
        const field = b + 4 + i * 8
        if (field + 8 > fieldEnd) {
          throw invalid()
        }
        record[name] = u64(data, field)
      })
      return
    }
  }
  if (zip64) throw invalid()
}

// Reads the central directory, checking its stated entry count against
// maxEntries before walking any record, then each record's size
function readEntries(bytes, limits) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const [count, start, zip64] = readEnd(data)
  limits.checkEntryCount(count)
  const entries = []
  // the different stretches of data the records claim, and their total size
  const bodies = new Set()
  let claimed = 0
  let b = start
  for (let i = 0; i < count; i++) {
    if (u32(data, b) !== 0x02014b50) {
      throw invalid()
    }
    const nameLength = u16(data, b + 28)
    const extraLength = u16(data, b + 30)
    // general purpose flag bit 11: the name is UTF-8, otherwise CP437/latin1
    const utf8 = Math.floor(u16(data, b + 8) / 0x800) % 2 === 1
    inBounds(data, b + 46, nameLength + extraLength)
    const name = strFromU8(bytes.subarray(b + 46, b + 46 + nameLength), !utf8)
    const extra = b + 46 + nameLength
    const record = {
      size: u32(data, b + 20),
      originalSize: u32(data, b + 24),
      offset: u32(data, b + 42),
    }
    readZip64Fields(data, extra, extraLength, zip64, record)
    const { size, originalSize, offset } = record
    const compression = u16(data, b + 10)
    // a stored entry is copied as is: its compressed size is what it costs
    limits.addBytes(compression === 0 ? size : originalSize)
    // local header: fixed 30 bytes, then its own name and extra field
    const dataStart =
      offset + 30 + u16(data, offset + 26) + u16(data, offset + 28)
    // Data takes time to inflate even if nothing comes out of it (empty
    // deflate blocks), which the limits don't see. So that a small file can't
    // have its data inflated over and over, records that share an entry's data
    // have it inflated once, and the stretches of data that differ can't add
    // up to more than twice the file. (They add up to less than the file, but
    // for an entry that declares too large a compressed size: one can claim
    // the rest of the file as well.)
    const body = `${dataStart}+${size}`
    if (!bodies.has(body)) {
      bodies.add(body)
      claimed += size
    }
    entries.push({ name, compression, size, originalSize, dataStart, body })
    b = extra + extraLength + u16(data, b + 32)
  }
  // (only now: overlapping records that exceed a limit too, as a zip bomb's
  // do, fail with the limit's error, whatever their order)
  if (claimed > 2 * bytes.length) throw invalid()
  return entries
}

// Whether fflate's Inflate has decoded the final deflate block. Pushing more
// input after that would still be buffered, at a cost quadratic in its size,
// so an entry that over-declares its compressed size must stop there. (It
// reads fflate's private, undocumented state, pinned by a unit test so an
// fflate upgrade that changes it fails CI. Should it change, inflateWithFflate
// still stops once pushes no longer produce output, and fails the entry.
// DecompressionStream('deflate-raw') would avoid this, but it is async, and
// Chrome rejects data after the end of the deflate stream that fflate and
// zlib accept.)
function isDone(inflater) {
  return Boolean(inflater.s && inflater.s.f && !inflater.s.l)
}

// Whether isDone() works with this fflate: then a run of pushes without
// output (a long run of empty deflate blocks) is no sign the data has ended,
// and only isDone() stops the pushes. Should fflate's state change, the
// idle-push bound below stops them instead.
const TELLS_DONE = (() => {
  const inflater = new Inflate(() => {})
  inflater.push(deflateSync(new Uint8Array(1)), true)
  return isDone(inflater)
})()

// Inflates an entry of at most one chunk in one go, into a buffer of its
// declared size plus a byte to notice it inflating past that. Returns
// undefined if it does: it declares too little. (fflate still decodes the
// rest of the entry, dropping what doesn't fit, so an entry that declares too
// little is decoded twice: at most ~64 MiB each, for one chunk of input.)
function inflateSmall(compressed, entry, inflated) {
  let out
  try {
    out = inflateSync(compressed, {
      out: new Uint8Array(entry.originalSize + 1),
    })
  } catch {
    // a stored deflate block that doesn't fit throws rather than being cut
    // off (and corrupt data throws again when inflated the other way)
    return undefined
  }
  if (out.length > entry.originalSize) return undefined
  inflated.addBytes(out.length)
  return ownSize(out)
}

// Inflates an entry with fflate, where Node's zlib isn't available (the
// browser). `inflated` counts the bytes entries actually inflate to.
function inflateWithFflate(compressed, entry, inflated) {
  if (compressed.length <= CHUNK_SIZE) {
    const out = inflateSmall(compressed, entry, inflated)
    if (out) return out
    // It declares too little: inflate it again, counted as it goes, in
    // pushes small enough that one can't inflate far past the limit
    return inflateInPushes(compressed, entry, inflated, LIAR_PUSH_SIZE)
  }
  return inflateInPushes(compressed, entry, inflated, PUSH_SIZE)
}

// fflate's streaming Inflate, fed `pushSize` bytes at a time. Each push's
// output is counted before the next push, so a push inflates at most ~1032x
// its size past the limit.
function inflateInPushes(
  compressed,
  entry,
  inflated,
  pushSize,
  tellsDone = TELLS_DONE,
) {
  let out
  try {
    out = new Uint8Array(entry.originalSize)
  } catch {
    // a declared size too big to allocate (with the limit disabled): grow
    // to the real size instead
    out = new Uint8Array(16 * CHUNK_SIZE)
  }
  let length = 0
  const inflater = new Inflate((chunk) => {
    inflated.addBytes(chunk.length)
    if (length + chunk.length > out.length) {
      // It declares too little: grow, but not past what the limit leaves it
      const needed = length + chunk.length
      const allowed =
        needed + (inflated.maxUncompressedSize - inflated.uncompressedSize)
      const grown = new Uint8Array(
        Math.min(Math.max(out.length * 2, needed), allowed),
      )
      grown.set(out.subarray(0, length))
      out = grown
    }
    out.set(chunk, length)
    length += chunk.length
  })
  // Pushes that produced no output in a row. A stored block of up to 64 KiB
  // produces none until all of it is in (nine pushes of 8 KiB). Only a run of
  // empty deflate blocks produces none for longer, so should isDone() stop
  // working, more are taken to mean that the deflate data has ended.
  const maxIdle = tellsDone ? Infinity : Math.ceil(MAX_STORED_BLOCK / pushSize)
  let idle = 0
  let i = 0
  for (; i < compressed.length && !isDone(inflater) && idle < maxIdle;) {
    const end = i + pushSize
    const before = length
    inflater.push(compressed.subarray(i, end), end >= compressed.length)
    idle = length === before ? idle + 1 : 0
    i = end
  }
  // Stopped by idle pushes, with data left: fail the entry rather than risk
  // cutting it short (data after the end of the deflate stream looks the same
  // as a run of empty blocks inside it)
  if (i < compressed.length && !isDone(inflater)) throw invalid()
  return ownSize(out.subarray(0, length))
}

// Inflates an entry with Node's zlib, which stops at the end of the deflate
// data and at maxOutputLength by itself
function inflateWithZlib(compressed, entry, inflated) {
  const left = inflated.maxUncompressedSize - inflated.uncompressedSize
  // a byte more than the limit leaves it, to tell an entry that crosses it
  const maxOutputLength = Math.min(left + 1, MAX_BUFFER_LENGTH)
  // An honest entry inflates into a single buffer of its declared size (and a
  // byte, to tell one that declares too little), and its output is bounded by
  // that size. One that declares too little stops there, and is inflated
  // again in small chunks, so it can't take more than one small chunk past
  // what the limit leaves it. (The chunk is a byte bigger still: zlib checks
  // maxOutputLength only once a chunk is full, so a chunk of exactly that
  // size would have it fill a second one first.)
  // Over MAX_ZLIB_CHUNK, a chunk can't be a byte past that bound: the
  // first pass is skipped, so a liar can't fill a second 1 GiB chunk.
  const declared = Math.min(entry.originalSize + 1, maxOutputLength)
  // undefined: the first pass skipped, which always needs the second
  let out =
    declared < MAX_ZLIB_CHUNK
      ? inflateRaw(compressed, declared, declared + 1)
      : undefined
  if (out === undefined || (tooLarge(out) && declared < maxOutputLength)) {
    out = inflateRaw(compressed, maxOutputLength, MIN_ZLIB_CHUNK)
  }
  if (tooLarge(out)) {
    // it inflates past what the limit leaves it (this throws the limit
    // error), or past what a Buffer can hold (zlib's own error)
    inflated.addBytes(maxOutputLength)
    throw out
  }
  inflated.addBytes(out.length)
  return ownSize(out)
}

// zlib's error for output past maxOutputLength, told by its code: an Error
// from Node's core isn't instanceof the Error of another realm (Jest, vm)
const tooLarge = (out) => out.code === 'ERR_BUFFER_TOO_LARGE'

// zlib's inflateRawSync, or zlib's ERR_BUFFER_TOO_LARGE error (returned, not
// thrown) if the output would exceed maxOutputLength. zlib takes no chunk
// under 64 bytes; over 1 GiB the output is inflated in 1 GiB chunks and
// concatenated.
function inflateRaw(compressed, maxOutputLength, chunkSize) {
  try {
    return zlib.inflateRawSync(compressed, {
      maxOutputLength,
      chunkSize: Math.max(
        Math.min(chunkSize, MAX_ZLIB_CHUNK),
        zlib.constants.Z_MIN_CHUNK,
      ),
    })
  } catch (error) {
    if (tooLarge(error)) return error
    throw error
  }
}

// An entry inflated into a buffer much bigger than itself (one that declares
// too much, grew past what it declares, or a view of Node's shared Buffer
// pool) is copied, so the buffer can be freed rather than kept alive by the
// entry. A buffer up to twice its size (or 64 KiB bigger, for a big one) is
// kept: copying it would cost more than it frees.
function ownSize(out) {
  const slack = out.buffer.byteLength - out.length
  if (slack <= Math.min(out.length, MIN_ZLIB_CHUNK)) return out
  // (Buffer#slice would return a view)
  return Uint8Array.prototype.slice.call(out)
}

// zlib's output chunks for an entry that declares too little
const MIN_ZLIB_CHUNK = 64 * 1024
const MAX_ZLIB_CHUNK = 2 ** 30
const { kMaxLength: MAX_BUFFER_LENGTH } = require('buffer')

const defaultInflate = nodeZlib ? inflateWithZlib : inflateWithFflate

// Deflate data that can't be inflated (zlib's Z_DATA_ERROR etc., or fflate's
// numbered errors) makes the archive invalid, the inflater's error its cause.
// The limits' errors, and running out of memory, are not the archive's fault.
function inflateEntry(inflate, compressed, entry, inflated) {
  try {
    return inflate(compressed, entry, inflated)
  } catch (error) {
    if (error.code === ZipLimits.ERROR_CODE || error.code === INVALID_ZIP) {
      throw error
    }
    // (by name, not instanceof: see tooLarge)
    if (error && error.name === 'RangeError') throw error
    throw invalid(error)
  }
}

// Returns { [name]: Uint8Array } like unzipSync, stored entries as views of
// `data` (load() copies what it keeps, so `data` must not change until it
// settles) and deflated ones that share their data as the same array. Every
// entry's declared size is checked against the limits before any is inflated.
// Also used with no limits: unzipSync silently truncates an entry that
// inflates past its declared size, where this reads it in full.
function unzipLimited(data, limits, inflate = defaultInflate) {
  const entries = readEntries(data, limits)
  // the bytes entries actually inflate to (their count is already checked)
  const inflated = limits.fresh()
  // keyed by names the archive chooses: a '__proto__' entry must be just a key
  const files = Object.create(null)
  // what deflate data inflated to, for the entries that share it
  const outputs = new Map()
  entries.forEach((entry) => {
    inBounds(data, entry.dataStart, entry.size)
    const compressed = data.subarray(
      entry.dataStart,
      entry.dataStart + entry.size,
    )
    if (entry.compression === 0) {
      // charged to the same count as what deflated entries inflate to: the
      // limit is on the entries' total size
      inflated.addBytes(compressed.length)
      files[entry.name] = compressed
    } else if (entry.compression === 8 && !compressed.length) {
      // no deflate data at all: empty, if that's what it declares (zlib
      // throws); one that declares content is damaged
      if (entry.originalSize !== 0) throw invalid()
      files[entry.name] = new Uint8Array(0)
    } else if (entry.compression === 8) {
      let out = outputs.get(entry.body)
      // (shared: counted again, as load() reads it again)
      if (out) inflated.addBytes(out.length)
      else out = inflateEntry(inflate, compressed, entry, inflated)
      outputs.set(entry.body, out)
      files[entry.name] = out
    } else {
      // a valid archive, in a method this can't read (e.g. Deflate64)
      const error = new Error(`unknown compression type ${entry.compression}`)
      error.code = 'ERR_UNSUPPORTED_ZIP_COMPRESSION'
      throw error
    }
  })
  return files
}

module.exports = unzipLimited
// exposed so both inflaters, and the fflate one's reliance on fflate's
// internals, can be tested
module.exports.INVALID_ZIP = INVALID_ZIP
module.exports.isDone = isDone
module.exports.inflateWithZlib = inflateWithZlib
module.exports.inflateWithFflate = inflateWithFflate
module.exports.inflateInPushes = inflateInPushes
