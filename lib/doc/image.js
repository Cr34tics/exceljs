const Anchor = require('./anchor')
const Range = require('./range')

class Image {
  constructor(worksheet, model) {
    this.worksheet = worksheet
    this.model = model
  }

  get model() {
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
          hyperlinks: this.range.hyperlinks && { ...this.range.hyperlinks },
          range: {
            tl: this.range.tl.model,
            br: this.range.br && this.range.br.model,
            ext: this.range.ext && { ...this.range.ext },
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
          ext: range.ext,
          editAs: range.editAs,
          hyperlinks: hyperlinks || range.hyperlinks,
        }
      }
    }
  }
}

module.exports = Image
