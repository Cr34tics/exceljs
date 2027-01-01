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
    // (the build only changes the syntax, and a polyfill comes too late for that of a
    // regular expression)
    it('should load a workbook in a browser of 2018', async () => {
      const code = fs.readFileSync('./dist/exceljs.min.js', 'utf8');
      expect(code).to.not.match(/[^\\]\\p\{/);
      const context = vm.createContext({ setTimeout, TextDecoder, TextEncoder });
      const value = await vm.runInContext(
        `delete Object.hasOwn;
        delete Object.fromEntries;
        delete Array.prototype.at;
        delete Array.prototype.flat;
        delete Array.prototype.toSorted;
        delete String.prototype.matchAll;
        ${code};
        (async () => {
          const wb = new ExcelJS.Workbook();
          const ws = wb.addWorksheet('sheet');
          ws.getCell('A1').value = 'a';
          ws.fillFormula('B1:B2', 'A1', ['a', '']);
          const wb2 = new ExcelJS.Workbook();
          await wb2.xlsx.load(await wb.xlsx.writeBuffer());
          const wb3 = new ExcelJS.Workbook();
          wb3.model = wb2.model;
          const ws3 = wb3.getWorksheet('sheet');
          return ws3.getCell('A1').value + ws3.getCell('B2').formula;
        })()`,
        context
      );
      expect(value).to.equal('aA2');
    });
    it('should include cjs/index', async () => {
      expect(await exists('./dist/cjs/index.js')).to.be.true();
    });
  });
});