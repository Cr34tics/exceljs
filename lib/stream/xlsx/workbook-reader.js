const fs = require('fs')
const { EventEmitter, on } = require('events')
const { PassThrough, Stream, finished: eos } = require('stream')
const { finished } = require('stream/promises')
const unzip = require('unzipper')
const utils = require('../../utils/utils')
const iterateStream = require('../../utils/iterate-stream')
const nextMacrotask = require('../../utils/next-macrotask')

const { checkOpen, CONSUMED } = iterateStream
const parseSax = require('../../utils/parse-sax')
const ZipLimits = require('../../utils/zip-limits')

const StyleManager = require('../../xlsx/xform/style/styles-xform')
const WorkbookXform = require('../../xlsx/xform/book/workbook-xform')
const RelationshipsXform = require('../../xlsx/xform/core/relationships-xform')

const WorksheetReader = require('./worksheet-reader')
const HyperlinkReader = require('./hyperlink-reader')

// The worksheets and their hyperlinks (relationships) parts
const SHEET = /xl\/worksheets\/sheet(\d+)[.]xml/
const SHEET_RELS = /xl\/worksheets\/_rels\/sheet(\d+)[.]xml[.]rels/

// Entries unzipper may parse ahead of the read loop before the input is held
// back (see parse())
const MAX_QUEUED_ENTRIES = 16

// An options object's own properties that are set (not undefined), as
// [name, value] pairs: non-enumerable ones too, as ZipLimits reads them
function setOptions(options) {
  return Object.getOwnPropertyNames(options || {})
    .map((name) => [name, options[name]])
    .filter(([, value]) => value !== undefined)
}

// Each of `options` over the last, except where undefined. Shallow: an
// option's value is taken as is, never walked into (it may be any object).
// Built with Object.fromEntries, so even a '__proto__' key is just a key.
function mergeOptions(...options) {
  // (a later pair for a name wins)
  return Object.fromEntries(options.flatMap(setOptions))
}

// The first of `items` for each key, as find() would give
function firstByKey(items, key) {
  const map = new Map()
  for (const item of items) {
    if (!map.has(item[key])) map.set(item[key], item)
  }
  return map
}

// Takes each item off `items` as it is iterated, so it can be freed
function* takeEach(items) {
  while (items.length) yield items.shift()
}

// Replays buffered chunks, letting each go once it has been handed on
function* drainChunks(chunks) {
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]
    chunks[i] = undefined
    yield chunk
  }
}

// The error for an input that closes before its end, with the code Node's own
// stream functions give it
function prematureClose() {
  const error = new Error(
    'Could not read input: the stream closed before its end',
  )
  error.code = 'ERR_STREAM_PREMATURE_CLOSE'
  return error
}

// Whether `stream` is one of the streamx package, such as an entry from
// tar-stream (this is how that package tells)
const isStreamx = (stream) => typeof stream._duplexState === 'number'

// A streamx stream can't be let go of: it has no unpipe(), and it fails when
// what it is piped into closes, which for an entry from tar-stream fails the
// whole extraction. So it is read through this stream of our own, which can be
// unpiped, and closes only with it. (Its pipe() listens for the errors of what
// it is piped into, so none goes uncaught once the reader stops listening.)
function readThrough(input) {
  const stream = input.pipe(new PassThrough())
  // What becomes of the input after its end doesn't matter: this stream may
  // still hold some of its data then, but has all of it
  const cutOff = (error) => {
    if (!stream.writableEnded) stream.destroy(error)
  }
  input.on('error', cutOff)
  input.on('close', () => cutOff(prematureClose()))
  return stream
}

// Resolves if `stream`, of a file just opened by its path, turns out to read a
// pipe (a FIFO, /dev/stdin in a pipeline) or anything else but a regular file;
// never settles otherwise. A pipe's stream closes only once the read it has
// pending returns: when the pipe's writer writes more or closes its end. (Asked
// of the open file: by the time the stream is closed, its path may name another
// file, or none.)
function pipeOpened(stream) {
  return new Promise((resolve) => {
    stream.once('open', (fd) => {
      fs.fstat(fd, (error, stats) => {
        if (stats && !stats.isFile()) resolve()
      })
    })
  })
}

const isLimit = (name) => Object.hasOwn(ZipLimits.STREAMING_DEFAULTS, name)

// `options` without the zip limits, which apply to one read() only. Without
// own limits, `options` itself, as earlier versions kept it. Otherwise a plain
// object of what else they set: their own properties, and any of the reader's
// options they inherit (undefined if that is nothing, as for
// `{ maxUncompressedSize: undefined }`). The values are read from `options`
// itself: on a copy, a class's getter that reads private fields would throw.
function withoutLimits(options) {
  const names = Object.getOwnPropertyNames(options)
  if (!names.some(isLimit)) return options
  const set = [...names, ...Object.keys(WorkbookReader.Options)]
    .map((name) => [name, options[name]])
    .filter(([name, value]) => !isLimit(name) && value !== undefined)
  return set.length ? Object.fromEntries(set) : undefined
}

// Drains the rest of a zip entry (unzipper's) and settles on its end or
// error. A consumer that stopped reading its part halfway, or never read it,
// is cut off: reading the part then fails with "Stream was already consumed".
async function drainEntry(raw) {
  const { part } = raw
  // unzipper drains an entry nothing reads by itself
  if (!part) return
  if (!part.readableEnded) {
    raw.unpipe(part)
    part.destroy(new Error(CONSUMED))
  }
  await finished(raw.resume())
}

class WorkbookReader extends EventEmitter {
  constructor(input, options) {
    super()

    this.input = input
    this.options = mergeOptions(
      {
        worksheets: 'emit',
        sharedStrings: 'cache',
        hyperlinks: 'ignore',
        styles: 'ignore',
        entries: 'ignore',
      },
      options,
    )
    // The zip limits a read()/parse() falls back to, checked now so an
    // invalid one fails fast (kept apart: reader.options may be replaced)
    this._constructorLimits = new ZipLimits(
      this.options,
      ZipLimits.STREAMING_DEFAULTS,
    )
    this._resetArchiveState()
  }

  // What the reader learns of the archive it reads. Each read starts afresh:
  // nothing learnt of a previous archive may leak into the next.
  _resetArchiveState() {
    this.workbookRels = undefined
    // workbookRels by Target, and the sheets in model by rId
    this._relsByTarget = new Map()
    this._sheetsByRId = new Map()
    // set from the workbook rels (see _parseRels)
    this._relsLack = {}
    // Filled from xl/workbook.xml; empty if an archive lacks it, so readers of
    // them don't crash
    this.model = {}
    this.properties = {}
    // set once xl/sharedStrings.xml is read, with sharedStrings: 'cache'
    this.sharedStrings = undefined
    this.styles = new StyleManager()
    this.styles.init()
    this.stylesRead = false
  }

  _getStream(input) {
    if (typeof input === 'string') {
      return fs.createReadStream(input)
    }
    if (
      typeof input === 'object' &&
      input !== null &&
      typeof input.pipe === 'function' &&
      typeof input.on === 'function'
    ) {
      return input
    }
    throw new Error(`Could not recognise input: ${input}`)
  }

  async read(input, options) {
    try {
      for await (const { eventType, value } of this.parse(input, options)) {
        switch (eventType) {
          case 'shared-strings':
            this.emit(eventType, value)
            break
          case 'worksheet':
            // read() reads each worksheet itself, emitting its rows: a
            // listener can't iterate it (see WorksheetReader#parse)
            value._readByEvents = true
            this.emit(eventType, value)
            await value.read()
            // a listener tried to iterate it (see WorksheetReader)
            if (value._misuse) throw value._misuse
            break
          case 'hyperlinks':
            this.emit(eventType, value)
            break
        }
      }
      this.emit('end')
      this.emit('finished')
    } catch (error) {
      this.emit('error', error)
    }
  }

  async *[Symbol.asyncIterator]() {
    for await (const { eventType, value } of this.parse()) {
      if (eventType === 'worksheet') {
        yield value
      }
    }
  }

  async *parse(input, options) {
    // The zip limits: the constructor's, then any set on reader.options,
    // then this call's (checked before the options are taken on)
    const limits = new ZipLimits(
      mergeOptions(this.options, options),
      this._constructorLimits,
    )
    // Options that set only limits leave the reader's options as they are.
    // Any other `options` replace them, as they always have (callers rely on
    // it, e.g. to leave shared strings unset), less the limits they set,
    // which apply to this call only.
    if (options) this.options = withoutLimits(options) || this.options
    this._resetArchiveState()
    input = input || this.input
    // a stream we open ourselves is ours to close
    const ownsStream = typeof input === 'string'
    this.stream = this._getStream(input)
    const readsPipe = ownsStream && pipeOpened(this.stream)
    // Piping a stream that failed or closed would leave the zip parser
    // waiting forever
    checkOpen(
      this.stream,
      'Could not read input: the stream has failed or closed',
    )
    const viaOwn = isStreamx(this.stream)
    const stream = viaOwn ? readThrough(this.stream) : this.stream
    // a legacy (pre-streams2) stream has no unpipe()
    const canUnpipe = typeof stream.unpipe === 'function'
    const mayCloseSilently = canUnpipe && !stream._readableState?.emitClose
    const zip = unzip.Parse()
    // unzipper doesn't wait for the read loop below: once entries are queued
    // for it, hold the input back until the loop catches up, so a slow
    // consumer doesn't let small entries pile up in memory. Writes then report
    // backpressure, which pauses the input however many streams it feeds.
    // unzipper itself accepts up to 16 input chunks before it reports any (in
    // object mode), and parses on through all of them, so it is handed one
    // chunk at a time: the next once it has taken in the last.
    let heldBack = false
    // input chunks handed to unzipper that it hasn't taken in yet
    let inFlight = 0
    // whether the input was told to wait, and so waits for a 'drain'
    let waiting = false
    // whether the input has come to its end
    let over = false
    // whether unzipper needs no more input: the archive ended or failed, or
    // the reader stops
    let done = false
    // set once an input that failed or closed gave up all it had (see takeRest)
    let inputError
    // Lets the input write again once unzipper has taken in its chunk and the
    // loop has caught up, or once unzipper needs no more
    const release = () => {
      // an input that has failed would only drop what it still holds, which
      // takeRest() is about to take
      if (stream.errored) return
      // The same goes for one that was destroyed and may never tell, as with
      // `emitClose: false` (its 'error', if it has one, comes first). Any
      // other tells once it has closed: that may take it a while, and fail
      // with an error of its own.
      if (mayCloseSilently && stream.destroyed && !over && !done) {
        nextMacrotask().then(onInputClose)
        return
      }
      if (waiting && (done || (inFlight === 0 && !heldBack))) {
        waiting = false
        zip.emit('drain')
        // the pipe() of a legacy (pre-streams2) stream resumes it only while
        // its .readable is true (one of another kind may have a pipe() of its
        // own, which a resume() would upset, as it does highland's)
        if (!over && !stream.readable && stream instanceof Stream) {
          stream.resume?.()
        }
      }
    }
    // Lets the input write on for good, dropping what it writes: one that
    // feeds other streams too must not be left waiting once unzipper needs no
    // more. This must come before pipe() lets go of `zip`: a 'drain' emitted
    // after that reaches nobody.
    const letGo = () => {
      done = true
      release()
    }
    const write = zip.write.bind(zip)
    zip.write = (chunk, encoding, callback) => {
      if (typeof encoding === 'function') {
        callback = encoding
        encoding = undefined
      }
      // unzipper ends itself at the end record, a few ticks before 'finish'
      // tells (see letGo): a write in between would fail the read
      if (zip.writableEnded) done = true
      // Drop what unzipper no longer needs, and the empty chunks an
      // object-mode input can push: unzipper never finishes writing one,
      // which would hang the read
      if (!done && (chunk == null || chunk.length !== 0)) {
        inFlight += 1
        write(chunk, encoding, (error) => {
          inFlight -= 1
          if (callback) callback(error)
          if (inputError && inFlight === 0) failIfCutOff(inputError)
          // If the archive ended with this chunk, unzipper sees that only a
          // few ticks from now, and the next chunk may be for the input's
          // owner (see mayStayOpen)
          if (mayStayOpen) nextMacrotask().then(release)
          else release()
        })
      } else if (callback) {
        process.nextTick(callback)
      }
      if (done || (inFlight === 0 && !heldBack)) return true
      waiting = true
      return false
    }
    // An input that fails, or closes before its end (e.g. a cancelled
    // upload), fails the zip parser, which would otherwise hang or crash the
    // process: pipe() passes on neither. (finished() can't tell: it takes an
    // HTTP/2 request that closes, once answered, with data still to be read
    // for a failed one, and an input destroyed just before its 'end', which
    // then never comes, for a complete one.)
    const onInputEnd = () => {
      // it must not be resumed any more (see release)
      over = true
    }
    // Fails the archive with the input's error, unless it was complete: what
    // becomes of the input after that doesn't matter. (unzipper sees the end
    // of the archive only a few ticks after it has taken it in.)
    const failIfCutOff = async (error) => {
      // At once if the input can't be unpiped: its pipe() may be about to
      // destroy the parser too, with no error to tell of it, as that of a
      // legacy stream does when the stream closes
      if (canUnpipe) await nextMacrotask()
      if (!zip.writableEnded) zip.destroy(error)
    }
    // Nor does it matter once the input has all its data in. Node fails an
    // HTTP request whose client leaves without waiting for the answer: the
    // upload is complete by then, but the request won't deliver what it still
    // holds, so take that from it. (The archive may be cut off all the same:
    // Node ends an HTTP/2 stream that is cancelled halfway too.)
    const takeRest = (error) => {
      // (its 'close' follows its 'error')
      if (inputError) return
      inputError = error
      stream.unpipe(zip)
      for (let chunk = stream.read(); chunk !== null; chunk = stream.read()) {
        zip.write(chunk)
      }
      onInputEnd()
      if (inFlight === 0) failIfCutOff(error)
    }
    // (a legacy stream has no such state, nor could the rest be taken from it)
    const hasEnded = () => canUnpipe && Boolean(stream._readableState?.ended)
    const onInputError = (error) => {
      if (hasEnded()) takeRest(error)
      // (it may go on all the same, for another stream it feeds: failArchive()
      // lets it)
      else failIfCutOff(error)
    }
    const onInputClose = () => {
      if (hasEnded()) {
        // otherwise it still delivers what it holds, and then its 'end'
        if (stream.destroyed) takeRest(prematureClose())
      } else if (!over) {
        // (a legacy stream with a pipe() of its own may emit both its 'end'
        // and its 'close' before it has handed over its last chunk)
        onInputEnd()
        failIfCutOff(prematureClose())
      }
    }
    stream.on('end', onInputEnd)
    stream.on('error', onInputError)
    stream.on('close', onInputClose)
    const stopWatchingInput = () => {
      stream.removeListener('end', onInputEnd)
      stream.removeListener('error', onInputError)
      stream.removeListener('close', onInputClose)
    }
    // Whether the input may stay open after the archive, for its owner to read
    // what follows, as a duplex stream (a socket, a piped stdin) may. (A
    // transform is one too, but ends with what it transforms.) Not told by
    // instanceof: the readable-stream package has classes of its own.
    const mayStayOpen =
      Boolean(stream._writableState) && typeof stream._transform !== 'function'

    // unzipper parses on to the next entry as soon as it has buffered one,
    // without waiting for it to be read, so the limits are checked as it
    // parses each entry rather than when this loop gets to it: otherwise an
    // archive of many small entries would be buffered whole first. A limit
    // hit stops the parser.
    // Each entry (`raw`, unzipper's) is piped into the part its parser reads,
    // so the entry can still be drained if a consumer stops reading the part
    // halfway.
    // the entry unzipper is writing: only the latest can be unfinished
    let lastEntry
    // entries handed out but not yet taken by the loop (see heldBack)
    let queued = 0
    // Stops the parser with `error`, failing the entry it was still writing
    // too (see the 'error' listener below)
    const failArchive = (error) => {
      if (lastEntry && !lastEntry.writableFinished) {
        lastEntry.destroy(error)
      }
      letGo()
      // pipe() lets go only once the parser's 'error' comes, a tick later: an
      // input that always has more at hand would run on to its end first
      if (canUnpipe) stream.unpipe(zip)
      zip.destroy(error)
    }
    const onEntry = (raw) => {
      lastEntry = raw
      // Its errors reach its part (below) and the loop's drain of it; this
      // stops failArchive() failing an entry nothing listens to yet from
      // being an uncaught 'error'
      raw.on('error', utils.nop)
      queued += 1
      if (queued >= MAX_QUEUED_ENTRIES) heldBack = true
      try {
        limits.addEntry()
      } catch (error) {
        failArchive(error)
        return
      }
      // Counted with the limit disabled too, which can't trip it: one path.
      // An entry that is only drained counts its compressed bytes (see
      // below), so it is bounded too, should unzipper ever inflate it.
      raw.on('data', (chunk) => {
        try {
          limits.addBytes(chunk.length)
        } catch (error) {
          // it may have been written whole, with this data still queued
          raw.destroy(error)
          failArchive(error)
        }
      })
      if (!this._readsPart(raw.path)) {
        // unzipper then skips inflating it: what isn't inflated can't be a
        // bomb
        raw.drained = true
        raw.autodrain()
        return
      }
      const part = new PassThrough()
      // Its errors reach its reader's iterator, and the loop's drain of the
      // entry, not an 'error' event: once neither listens (it was read, or
      // the read stopped) there is nobody to tell
      part.on('error', utils.nop)
      // a failed or cut-off entry fails its part too
      eos(raw, (error) => {
        if (error) part.destroy(error)
      })
      raw.pipe(part)
      raw.part = part
    }
    zip.on('entry', onEntry)

    let currentEntry
    // the reader handed out for the current entry, if any
    let currentReader
    let failed = false
    // whether this loop, too, has the whole archive (unzipper reads ahead)
    let complete = false
    // whether to let the input run on to its end once the consumer has it all
    let runsOn = false

    // worksheets, deferred for parsing after shared strings reading
    const waitingWorkSheets = []
    // those after the shared strings, which wait only for the styles (or for
    // xl/workbook.xml) and are handed out as soon as these have been read
    const waitingForStyles = []

    try {
      stream.pipe(zip)
      // unzipper reports a truncated or corrupt archive on the zip stream
      // only, leaving an entry it was still writing open forever: fail that
      // entry too, so whatever reads or drains it settles (it may still be
      // queued for this loop, which gets queued entries before the error), and
      // stop the parser. Ahead of pipe()'s own listener, which unpipes the
      // input (see letGo).
      zip.prependListener('error', failArchive)
      // The same goes for 'finish': unzipper has the whole archive. When bytes
      // trail it in the same chunk, only 'end' comes.
      zip.prependListener('finish', letGo)
      zip.on('end', letGo)
      // unzipper hands entries out as 'entry' events, pushing nothing on its
      // readable side, and ends that side at the end of central directory
      // record. Flowing, it then emits 'end', which ends this loop, also when
      // bytes trail the record. (It emits 'end' itself too when the input
      // ends, wherever that is: see the check after the loop.)
      zip.resume()
      for await (const [raw] of on(zip, 'entry', { close: ['end'] })) {
        currentEntry = raw
        queued -= 1
        if (heldBack && queued < MAX_QUEUED_ENTRIES / 2) {
          heldBack = false
          release()
        }
        // what the entry's parser reads, its bytes counted as they arrive
        // (see onEntry); a part nothing reads (media etc.) is drained
        // without being inflated
        const { part } = raw
        // the entry that hit a limit still arrives, before the parser's error
        if (!part && !raw.drained) throw zip.errored
        switch (raw.path) {
          case 'xl/_rels/workbook.xml.rels':
            await this._parseRels(part)
            break
          case 'xl/workbook.xml':
            await this._parseWorkbook(part)
            break
          // The parts below are read only if the entry got a part to read
          // (see onEntry), decided when unzipper parsed it, whatever
          // reader.options say by now
          case 'xl/sharedStrings.xml':
            if (part) {
              yield* this._parseSharedStrings(part)
            } else {
              this._emitEntry({ type: 'shared-strings' })
            }
            break
          case 'xl/styles.xml':
            if (part) {
              await this._parseStyles(part)
            } else {
              this._emitEntry({ type: 'styles' })
            }
            break
          default: {
            let match = raw.path.match(SHEET)
            if (match) {
              const sheetNo = match[1]
              // As before, a worksheet after the shared strings (and the
              // workbook rels) comes in its place, and one before them last.
              // Without shared strings they come in archive order, so one
              // then also waits for any buffered before it.
              const inPlace = Boolean(this.sharedStrings && this.workbookRels)
              if (!part) {
                // nothing reads it: it is only drained
                this._emitEntry({ type: 'worksheet', id: sheetNo })
              } else if (
                this._canStreamWorksheet() &&
                (inPlace || !waitingWorkSheets.length)
              ) {
                const worksheetReader = this._createWorksheetReader(
                  iterateStream(part),
                  sheetNo,
                )
                currentReader = worksheetReader
                yield { eventType: 'worksheet', value: worksheetReader }
                // A read() of it runs by itself: let it finish. A consumer
                // iterating it is done with it once this loop moves on.
                await worksheetReader._reading
              } else {
                // buffer worksheet data in memory for deferred parsing
                const chunks = await part.toArray()
                const list = inPlace ? waitingForStyles : waitingWorkSheets
                list.push({ sheetNo, chunks })
              }
              break
            }
            match = raw.path.match(SHEET_RELS)
            if (match) {
              const sheetNo = match[1]
              this._emitEntry({ type: 'hyperlinks', id: sheetNo })
              // Only 'emit' hands them out; nothing reads them otherwise
              if (part) {
                const hyperlinksReader = new HyperlinkReader({
                  id: sheetNo,
                  iterator: iterateStream(part),
                })
                currentReader = hyperlinksReader
                yield { eventType: 'hyperlinks', value: hyperlinksReader }
                // Read them before the entry is drained. A consumer's own
                // read(), now or later, shares this read, so it must listen
                // for 'hyperlink' before this loop moves on.
                await hyperlinksReader.read()
              }
            }
            // package rels and entries we don't parse are only drained
            break
          }
        }
        await drainEntry(raw)
        currentEntry = undefined
        currentReader = undefined
        // this entry may be what these waited for
        if (this._canStreamWorksheet()) yield* this._replay(waitingForStyles)
      }
      // This relies on unzipper 0.12's event order, which every read in the
      // specs pins: a complete archive must not read as truncated.
      // unzipper also ends when the input does, even between two entries.
      // At the end record it ends its readable side (push(null)), whose 'end'
      // comes just after unzipper's own when the input ends right after the
      // record, as it has read the record's bytes by then.
      await nextMacrotask()
      if (!zip.readableEnded) {
        throw new Error(
          'Zip archive is truncated: it ends before its end of central directory record',
        )
      }
      complete = true
    } catch (error) {
      failed = true
      throw error
    } finally {
      // Stop reading the archive once we are done with it, including when
      // reading stops early: a zip limit or parse error (also one raised while
      // the consumer iterates a worksheet) or the consumer breaking out of the
      // iteration. Detach from the input, and destroy the parser and the entry
      // it was writing so they release their buffers and inflater. Settles
      // once a file we opened has closed.
      const cleanUp = async () => {
        zip.removeListener('entry', onEntry)
        // Unpiping leaves an input that feeds nothing else paused. After a
        // complete read it runs on to its end instead (see below), which its
        // owner may wait for, unless what follows is the owner's to read (and
        // unzipper hasn't been handed some of it already).
        runsOn =
          !ownsStream && canUnpipe && complete && (inFlight > 0 || !mayStayOpen)
        // From here on an input's errors are its owner's, but for those that
        // come of what the reader does to it: one we opened may fail to
        // close, and one that runs on (as one that can't be unpiped does) may
        // fail before its end. With nobody listening, that would crash the
        // process.
        if (
          (ownsStream || runsOn || !canUnpipe) &&
          // (only once: a legacy connection may bring several archives)
          !stream.listeners('error').includes(utils.nop)
        ) {
          stream.on('error', utils.nop)
        }
        stopWatchingInput()
        letGo()
        if (canUnpipe) stream.unpipe(zip)
        // tar-stream waits for an entry's end before it goes on to the next
        if (viaOwn) stream.resume()
        // the entry unzipper was writing ahead, so its inflater goes now
        if (lastEntry && lastEntry !== currentEntry && !lastEntry.destroyed) {
          lastEntry.destroy(new Error(CONSUMED))
        }
        zip.destroy()
        // Close a file we opened ourselves; a caller-supplied stream is
        // theirs. unzipper stops reading at the end of the archive, so even a
        // complete read may not reach the end of the file. Let it close before
        // the read settles (a caller may delete it then), but don't wait for a
        // pipe's writer.
        if (ownsStream) {
          stream.destroy()
          if (!stream.closed) {
            // (finished() would also settle on an 'end' before the 'close')
            const closed = new Promise((resolve) => {
              stream.once('close', resolve)
            })
            await Promise.race([closed, readsPipe])
          }
        }
        // Cut off a read of the current part still under way, which fails with
        // "Stream was already consumed". Last, just before the read settles:
        // the consumer's loop waits for that, so nothing handles the rejection
        // of a `return readRows(worksheet)` it was left with until then.
        if (currentEntry && !currentEntry.readableEnded) {
          currentEntry.destroy(new Error(CONSUMED))
        }
      }
      // A consumer that stops early while a read() of the current part it
      // didn't await is under way gets the rest of that part first. The read
      // isn't awaited (nor its rejection handled) here: an error in it is
      // the consumer's to catch, or reported as unhandled.
      if (
        !failed &&
        currentReader &&
        currentReader._reading &&
        !currentReader._settled
      ) {
        currentReader._afterRead = cleanUp
      } else {
        await cleanUp()
      }
    }

    // (any still here waited for styles or a list of sheets the archive lacks)
    yield* this._replay(waitingForStyles)
    yield* this._replay(waitingWorkSheets)
    // only now: a consumer that stopped at one of these stopped early
    if (runsOn) stream.resume()
  }

  // Hands out buffered worksheets: taken off the list as they are replayed,
  // and each chunk let go as its reader takes it, so a buffered sheet is
  // freed as it is read, even if the consumer keeps its reader
  async *_replay(worksheets) {
    for await (const { sheetNo, chunks } of takeEach(worksheets)) {
      const worksheetReader = this._createWorksheetReader(
        drainChunks(chunks),
        sheetNo,
      )
      yield { eventType: 'worksheet', value: worksheetReader }
      // as in parse(): a parse error of a read() under way fails this read
      await worksheetReader._reading
    }
  }

  // Whether parse() reads the part at `path`, rather than only draining it.
  // This must match the parts the loop in parse() reads.
  _readsPart(path) {
    const { options } = this
    switch (path) {
      case 'xl/_rels/workbook.xml.rels':
      case 'xl/workbook.xml':
        return true
      case 'xl/sharedStrings.xml':
        return (
          options.sharedStrings === 'cache' || options.sharedStrings === 'emit'
        )
      case 'xl/styles.xml':
        return options.styles === 'cache'
      default:
        if (SHEET.test(path)) return options.worksheets === 'emit'
        if (SHEET_RELS.test(path)) return options.hyperlinks === 'emit'
        return false
    }
  }

  // A worksheet streams straight away once the parts it depends on have been
  // read, and is otherwise buffered (parse() says for how long). As before,
  // only when shared strings are cached: with them emitted or ignored every
  // worksheet comes last, in archive order, after all other parts. A workbook
  // without shared strings doesn't wait for them, except with hyperlinks
  // emitted: as before, its worksheets then come after the hyperlinks.
  _canStreamWorksheet() {
    return Boolean(
      this.options.sharedStrings === 'cache' &&
      (this.sharedStrings !== undefined ||
        (this._relsLack.sharedStrings && this.options.hyperlinks !== 'emit')) &&
      this.workbookRels &&
      this.model.sheets &&
      (this.options.styles !== 'cache' ||
        this.stylesRead ||
        this._relsLack.styles),
    )
  }

  _emitEntry(payload) {
    if (this.options.entries === 'emit') {
      this.emit('entry', payload)
    }
  }

  async _parseRels(entry) {
    const xform = new RelationshipsXform()
    const rels = await xform.parseStream(iterateStream(entry))
    // A part without a root element says nothing of the workbook: leave the
    // rels unread, as before, so worksheets wait (buffered) for every part
    // they may depend on
    if (!rels) return
    this.workbookRels = rels
    this._relsByTarget = firstByKey(rels, 'Target')
    // Parts the rels list none of, so there's nothing to wait for (a workbook
    // of only numbers has no shared strings). Any relationship that looks
    // like one counts (Strict OOXML has its own type URIs).
    const lists = (name) => {
      const type = new RegExp(`/${name}$`, 'i')
      const target = new RegExp(`(^|/)${name}\\.xml$`, 'i')
      return this.workbookRels.some(
        (rel) => type.test(rel.Type) || target.test(rel.Target),
      )
    }
    this._relsLack = {
      sharedStrings: !lists('sharedStrings'),
      styles: !lists('styles'),
    }
  }

  async _parseWorkbook(entry) {
    this._emitEntry({ type: 'workbook' })

    const workbook = new WorkbookXform()
    await workbook.parseStream(iterateStream(entry))

    this.properties = workbook.map.workbookPr
    // undefined if the part has no workbook root element (e.g. a prefixed one)
    this.model = workbook.model || {}
    this._sheetsByRId = firstByKey(this.model.sheets || [], 'rId')
  }

  async *_parseSharedStrings(entry) {
    this._emitEntry({ type: 'shared-strings' })
    switch (this.options.sharedStrings) {
      case 'cache':
        this.sharedStrings = []
        break
      case 'emit':
        break
      default:
        return
    }

    let text = null
    // text outside a <t> isn't the string's: the XML may be indented
    let inText = false
    let richText = []
    let index = 0
    let font = null
    for await (const events of parseSax(iterateStream(entry))) {
      for (const { eventType, value } of events) {
        if (eventType === 'opentag') {
          const node = value
          switch (node.name) {
            case 'b':
              font = font || {}
              font.bold = true
              break
            case 'charset':
              font = font || {}
              font.charset = parseInt(node.attributes.charset, 10)
              break
            case 'color':
              font = font || {}
              font.color = {}
              if (node.attributes.rgb) {
                font.color.argb = node.attributes.argb
              }
              if (node.attributes.val) {
                font.color.argb = node.attributes.val
              }
              if (node.attributes.theme) {
                font.color.theme = node.attributes.theme
              }
              break
            case 'family':
              font = font || {}
              font.family = parseInt(node.attributes.val, 10)
              break
            case 'i':
              font = font || {}
              font.italic = true
              break
            case 'outline':
              font = font || {}
              font.outline = true
              break
            case 'rFont':
              font = font || {}
              font.name = node.value
              break
            case 'si':
              font = null
              richText = []
              text = null
              break
            case 'sz':
              font = font || {}
              font.size = parseInt(node.attributes.val, 10)
              break
            case 'strike':
              break
            case 't':
              text = null
              inText = true
              break
            case 'u':
              font = font || {}
              font.underline = true
              break
            case 'vertAlign':
              font = font || {}
              font.vertAlign = node.attributes.val
              break
          }
        } else if (eventType === 'text') {
          if (inText) text = text ? text + value : value
        } else if (eventType === 'closetag') {
          const node = value
          switch (node.name) {
            case 't':
              inText = false
              break
            case 'r':
              richText.push({
                font,
                text,
              })

              font = null
              text = null
              break
            case 'si':
              if (this.options.sharedStrings === 'cache') {
                this.sharedStrings.push(richText.length ? { richText } : text)
              } else if (this.options.sharedStrings === 'emit') {
                yield {
                  eventType: 'shared-strings',
                  value: {
                    index: index++,
                    text: richText.length ? { richText } : text,
                  },
                }
              }

              richText = []
              font = null
              text = null
              break
          }
        }
      }
    }
  }

  async _parseStyles(entry) {
    this._emitEntry({ type: 'styles' })
    if (this.options.styles === 'cache') {
      this.styles = new StyleManager()
      await this.styles.parseStream(iterateStream(entry))
      this.stylesRead = true
    }
  }

  _createWorksheetReader(iterator, sheetNo) {
    this._emitEntry({ type: 'worksheet', id: sheetNo })
    const worksheetReader = new WorksheetReader({
      workbook: this,
      id: sheetNo,
      iterator,
      options: this.options,
    })

    // indexed: an archive can have many worksheets and relationships
    const matchingRel = this._relsByTarget.get(`worksheets/sheet${sheetNo}.xml`)
    const matchingSheet = matchingRel && this._sheetsByRId.get(matchingRel.Id)
    if (matchingSheet) {
      worksheetReader.id = matchingSheet.id
      worksheetReader.name = matchingSheet.name
      worksheetReader.state = matchingSheet.state
    }
    return worksheetReader
  }
}

// for reference - these are the valid values for options (besides the zip
// limits, maxEntries and maxUncompressedSize: see ZipReadLimits in index.d.ts).
// withoutLimits() goes by their names.
WorkbookReader.Options = {
  worksheets: ['emit', 'ignore'],
  sharedStrings: ['cache', 'emit', 'ignore'],
  hyperlinks: ['cache', 'emit', 'ignore'],
  styles: ['cache', 'ignore'],
  entries: ['emit', 'ignore'],
}

module.exports = WorkbookReader
