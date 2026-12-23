const testXformHelper = require('../test-xform-helper')

const CommentXform = verquire('xlsx/xform/comment/comment-xform')

const comment = (texts) => ({
  type: 'note',
  ref: 'A1',
  authorId: '0',
  note: { texts },
})
const xml = (content) =>
  `<comment ref="A1" authorId="0"><text>${content}</text></comment>`

const expectations = [
  {
    title: 'runs',
    create: () => new CommentXform(),
    preparedModel: comment([
      { font: { bold: true }, text: 'by' },
      { text: 'me' },
    ]),
    xml: xml('<r><rPr><b/></rPr><t>by</t></r><r><t>me</t></r>'),
    get parsedModel() {
      return this.preparedModel
    },
    tests: ['render', 'parse'],
  },
  {
    title: 'plain text, with its phonetic reading',
    create: () => new CommentXform(),
    xml: xml('<t>役割</t><rPh sb="0" eb="2"><t>ヤクワリ</t></rPh>'),
    parsedModel: comment([{ text: '役割' }]),
    tests: ['parse'],
  },
  {
    title: 'no text',
    create: () => new CommentXform(),
    xml: xml(''),
    parsedModel: comment([]),
    tests: ['parse'],
  },
]

describe('CommentXform', () => {
  testXformHelper(expectations)
})
