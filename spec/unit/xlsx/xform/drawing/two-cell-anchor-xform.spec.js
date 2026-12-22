const TwoCellAnchorXform = verquire('xlsx/xform/drawing/two-cell-anchor-xform')

describe('TwoCellAnchorXform', () => {
  describe('reconcile', () => {
    it('should not throw on null picture', () => {
      const twoCell = new TwoCellAnchorXform()
      expect(() => twoCell.reconcile({ picture: null }, {})).to.not.throw()
    })
    it('should not throw on null tl', () => {
      const twoCell = new TwoCellAnchorXform()
      expect(() =>
        twoCell.reconcile({ br: { col: 1, row: 1 } }, {}),
      ).to.not.throw()
    })
    it('should not throw on null br', () => {
      const twoCell = new TwoCellAnchorXform()
      expect(() =>
        twoCell.reconcile({ tl: { col: 1, row: 1 } }, {}),
      ).to.not.throw()
    })
    it('takes the target of a picture in one pass', () => {
      // the cube of the number of /media/ took 6 s
      const twoCell = new TwoCellAnchorXform()
      const model = { picture: { rId: 'rId1' } }
      const rels = { rId1: { Target: '/media/'.repeat(500) } }
      twoCell.reconcile(model, { rels, mediaIndex: {}, media: [] })
      expect(model.medium).to.be.undefined()
    })
    it('reads a target only once for all its pictures', () => {
      const twoCell = new TwoCellAnchorXform()
      let reads = 0
      const rel = {
        get Target() {
          reads++
          return '../media/../media/image2.png'
        },
      }
      const options = {
        rels: { rId1: rel },
        mediaIndex: { 'image2.png': 1 },
        media: [{}, {}],
      }
      const models = [1, 2].map(() => ({ picture: { rId: 'rId1' } }))
      models.forEach((model) => {
        twoCell.reconcile(model, options)
        expect(model.medium).to.equal(options.media[1])
      })
      expect(reads).to.equal(1)
    })
  })
})
