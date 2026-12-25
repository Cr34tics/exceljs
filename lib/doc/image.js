const _ = require('../utils/under-dash')
const Anchor = require('./anchor')
const Range = require('./range')

// (by name, because an element of a page has getters for them, for example)
const copyExt = (ext) => ext && { width: ext.width, height: ext.height }

class Image {
  constructor(worksheet, model) {
    this.worksheet = worksheet
    this.model = model
  }

  get model() {
    const { ext, hyperlinks } = this.range || {}
    switch (this.type) {
      case 'background':
        return {
          type: this.type,
          imageId: this.imageId,
        }
      case 'image':
        return {
          type: this.type,
          imageId: this.imageId,
          hyperlinks: hyperlinks && {
            hyperlink: hyperlinks.hyperlink,
            tooltip: hyperlinks.tooltip,
          },
          range: {
            tl: this.range.tl.model,
            br: this.range.br && this.range.br.model,
            ext: copyExt(ext),
            editAs: this.range.editAs,
          },
        }
      default:
        throw new Error('Invalid Image Type')
    }
  }

  set model({ type, imageId, range, hyperlinks }) {
    this.type = type
    this.imageId = imageId
    const link = hyperlinks || range?.hyperlinks

    if (type === 'image') {
      if (typeof range === 'string') {
        const { left, top, right, bottom } = new Range(range)
        this.range = {
          tl: new Anchor(this.worksheet, { col: left, row: top }, -1),
          br: new Anchor(this.worksheet, { col: right, row: bottom }, 0),
          editAs: 'oneCell',
        }
      } else {
        this.range = {
          tl: new Anchor(this.worksheet, range.tl, 0),
          br: range.br && new Anchor(this.worksheet, range.br, 0),
          ext: copyExt(range.ext),
          editAs: range.editAs,
          hyperlinks: link && _.plainCopy(link),
        }
      }
    }
  }
}

module.exports = Image
