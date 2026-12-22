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
      // the cube of the number of /media/ took 10 s
      const twoCell = new TwoCellAnchorXform()
      const model = { picture: { rId: 'rId1' } }
      const rels = { rId1: { Target: '/media/'.repeat(800) } }
      twoCell.reconcile(model, { rels, mediaIndex: {}, media: [] })
      expect(model.medium).to.be.undefined()
    })
    ;[
      ['../media/../media/image2.png ', 'image2'],
      ['image2.png', undefined],
    ].forEach(([target, medium]) => {
      it(`reads '${target}' only once for all its pictures`, () => {
        const twoCell = new TwoCellAnchorXform()
        let reads = 0
        const rel = {
          get Target() {
            reads++
            return target
          },
        }
        const options = {
          rels: { rId1: rel },
          mediaIndex: { 'image2.png': 0 },
          media: ['image2'],
        }
        ;[1, 2].forEach(() => {
          const model = { picture: { rId: 'rId1' } }
          twoCell.reconcile(model, options)
          expect(model.medium).to.equal(medium)
        })
        expect(reads).to.equal(1)
      })
    })
  })
})
