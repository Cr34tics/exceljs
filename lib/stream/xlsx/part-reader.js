const { EventEmitter } = require('events')
const utils = require('../../utils/utils')
const nextMacrotask = require('../../utils/next-macrotask')

// A part's data, held back until the next macrotask: whatever a listener
// awaited has settled by then, unless it took macrotasks itself (a timer, I/O)
async function* fromNextMacrotask(data) {
  await nextMacrotask()
  yield* data
}

// Base of the readers WorkbookReader hands out for a streamed part (a
// worksheet, a worksheet's hyperlinks). The part's zip entry can be read only
// once, and only until the workbook reader moves on from it.
class PartReader extends EventEmitter {
  constructor({ id, iterator }) {
    super()

    this.id = id
    this.iterator = iterator
  }

  // Reads the part, emitting its events, then 'finished'. Later calls share
  // the first read. A read() runs by itself, so the workbook reader always
  // lets it finish.
  read() {
    if (!this._reading) {
      // An async 'worksheet' or 'hyperlinks' listener may attach its own
      // listeners only after a few awaits. Data already in memory (e.g. a
      // buffered worksheet's) would be read meanwhile, and its events lost,
      // so it is held back. Only the data: the read starts now, so a
      // worksheet counts as read from here on, and gets the shared strings
      // and styles there are now.
      this.iterator = fromNextMacrotask(this.iterator)
      this._reading = this._read()
    }
    return this._reading
  }

  async _read() {
    try {
      await this._readPart()
      this.emit('finished')
    } catch (error) {
      // always rethrown: a listener mustn't turn a corrupt part into a
      // successful workbook read
      this._report(error, this._reading)
      throw error
    } finally {
      this._settled = true
      // Set by the workbook reader to clean up after a read it stopped
      // waiting for, without handling the read's rejection itself. Let go of
      // here, as it holds the stopped zip parser: a consumer that keeps this
      // reader would otherwise keep that in memory too.
      const afterRead = this._afterRead
      this._afterRead = undefined
      if (afterRead) afterRead()
    }
  }

  // For a read() that can't start: it fails with `error` as any failing read()
  // does, once, however often it is called, and later, so a listener attached
  // after the call still gets the error. Kept apart from _reading, which the
  // workbook reader waits for (and fails with).
  _refuse(error) {
    if (!this._refused) {
      this._refused = nextMacrotask().then(() => {
        this._report(error, this._refused)
        throw error
      })
    }
    return this._refused
  }

  // Reports the error `reading` is about to reject with to the 'error'
  // listeners, if there are any (emitting 'error' with none would throw).
  // Once a listener has it, `reading` is marked handled: whoever awaits it
  // still sees the error, but a read() nobody awaits doesn't also reject
  // unhandled.
  _report(error, reading) {
    if (this.listenerCount('error') > 0) {
      this.emit('error', error)
      reading.catch(utils.nop)
    }
  }
}

module.exports = PartReader
