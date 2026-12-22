const fs = require('fs');
const vm = require('vm');

const exists = path =>
  new Promise(resolve => {
    fs.access(path, err => resolve(!err));
  });

describe('ExcelJS', () => {
  describe('dist folder', () => {
    it('should include LICENSE', async () => {
      expect(await exists('./dist/LICENSE')).to.be.true();
    });
    it('should include exceljs.js', async () => {
      expect(await exists('./dist/exceljs.js')).to.be.true();
    });
    it('should include exceljs.min.js', async () => {
      expect(await exists('./dist/exceljs.min.js')).to.be.true();
    });
    it('should include exceljs.bare.js', async () => {
      expect(await exists('./dist/exceljs.bare.js')).to.be.true();
    });
    it('should include exceljs.bare.min.js', async () => {
      expect(await exists('./dist/exceljs.bare.min.js')).to.be.true();
    });
    // a minifier renames the classes
    it('should move merged cells with exceljs.min.js', () => {
      vm.runInThisContext(fs.readFileSync('./dist/exceljs.min.js', 'utf8'));
      const ws = new globalThis.ExcelJS.Workbook().addWorksheet('s');
      ws.mergeCells('A5:B5');
      ws.insertRow(2, ['x']);
      expect(ws.getCell('B6').isMerged).to.be.true();
    });
    it('should include cjs/index', async () => {
      expect(await exists('./dist/cjs/index.js')).to.be.true();
    });
  });
});