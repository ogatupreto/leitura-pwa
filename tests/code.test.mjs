import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const CODE_PATH = '/home/antigravity/leitura-webapp/apps-script/Code.gs';

/**
 * Cria um ambiente mock fiel ao Google Apps Script (SpreadsheetApp, PropertiesService, LockService, Utilities, ContentService)
 */
function createGasEnv() {
  const props = new Map();
  let lockAcquired = 0;
  let lockReleased = 0;

  // Matriz de células { value, formula, numberFormat }
  // Linhas 1-indexed, colunas 1-indexed (10 colunas)
  const rows = [];
  function ensureRow(r) {
    while (rows.length < r) {
      rows.push(Array.from({ length: 10 }, () => ({ value: '', formula: '', numberFormat: '' })));
    }
  }

  // Linha 1: Resumo
  ensureRow(1);
  rows[0][3] = { value: new Date(2070, 6, 9), formula: '=AVERAGE(D2:D)' };
  rows[0][5] = { value: '2 de 3', formula: '=CONCATENATE(COUNTA(F2:F);" de ";COUNTA(A2:A))' };
  rows[0][6] = { value: '178 de 1113', formula: '=CONCATENATE(SUM(H2:H);" de ";SUM(G2:G))' };
  rows[0][8] = { value: 0.5263, formula: '=AVERAGE(I2:I)' };
  rows[0][9] = { value: 4.57, formula: '=AVERAGE(J2:J)' };

  // Linha 2: Cabeçalho
  ensureRow(2);
  ['Livro', 'Autor', 'Inicio da Leitura', 'Fim Previsto', 'Ultima Leitura', 'Fim da Leitura', 'Páginas Totais', 'Página Atual', 'Porcentagem', 'Páginas/dia']
    .forEach((h, idx) => { rows[1][idx].value = h; });

  // Linha 3: Livro em andamento com fórmulas em D, I, J
  ensureRow(3);
  rows[2][0].value = 'Redes de Computadores 2º Edição';
  rows[2][1].value = 'Gabriel Torres';
  rows[2][2].value = new Date(2026, 11, 8, 12);
  rows[2][3] = { value: new Date(2027, 5, 5, 12), formula: '=IF(H3="";;IF(F3<>"";;TODAY()+(G3/(H3/(IF(F3="";TODAY()-C3;F3))))))' };
  rows[2][4].value = new Date(2026, 11, 17, 12);
  rows[2][5].value = '';
  rows[2][6].value = 987;
  rows[2][7].value = 52;
  rows[2][8] = { value: 52 / 987, formula: '=IF(H3="";;H3/G3)' };
  rows[2][9] = { value: 5.2, formula: '=IF(C3="";;H3/(E3-C3+1))' };

  // Linha 4: Livro concluído com fórmulas em D, I, J
  ensureRow(4);
  rows[3][0].value = 'O velho e o mar';
  rows[3][1].value = 'Ernest Hemingway';
  rows[3][2].value = new Date(2025, 11, 11, 12);
  rows[3][3] = { value: '', formula: '=IF(H4="";;IF(F4<>"";;TODAY()+(G4/(H4/(IF(F4="";TODAY()-C4;F4))))))' };
  rows[3][4].value = new Date(2026, 0, 11, 12);
  rows[3][5].value = new Date(2026, 0, 11, 12);
  rows[3][6].value = 126;
  rows[3][7].value = 126;
  rows[3][8] = { value: 1, formula: '=IF(H4="";;H4/G4)' };
  rows[3][9] = { value: 3.94, formula: '=IF(C4="";;H4/(E4-C4+1))' };

  // Linha 5: Linha vazia PROPOSITALMENTE SEM FÓRMULAS (para testar o espelhamento da linha 4!)
  ensureRow(5);

  function formatDisplay(cell, colIdx) {
    if (cell.value === '' || cell.value === null || cell.value === undefined) return '';
    if (cell.value instanceof Date) {
      const dd = String(cell.value.getDate()).padStart(2, '0');
      const mm = String(cell.value.getMonth() + 1).padStart(2, '0');
      const yyyy = cell.value.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    }
    if (colIdx === 8 && typeof cell.value === 'number') {
      return `${(cell.value * 100).toFixed(2).replace('.', ',')}%`;
    }
    if (colIdx === 9 && typeof cell.value === 'number') {
      return cell.value.toFixed(2).replace('.', ',');
    }
    return String(cell.value);
  }

  function recalcRow(rIdx) {
    const r = rows[rIdx];
    const total = Number(r[6].value) || 0;
    const curr = Number(r[7].value) || 0;
    if (r[8].formula) {
      r[8].value = total > 0 ? curr / total : '';
    }
    if (r[9].formula && r[2].value instanceof Date && r[4].value instanceof Date) {
      const days = Math.max(1, Math.round((r[4].value - r[2].value) / 86400000) + 1);
      r[9].value = curr / days;
    }
  }

  function makeRange(startRow, startCol, numRows = 1, numCols = 1) {
    ensureRow(startRow + numRows - 1);
    return {
      _startRow: startRow,
      _startCol: startCol,
      getValue() {
        return rows[startRow - 1][startCol - 1].value;
      },
      setValue(v) {
        rows[startRow - 1][startCol - 1].value = v;
      },
      setNumberFormat(fmt) {
        rows[startRow - 1][startCol - 1].numberFormat = fmt;
      },
      getFormula() {
        return rows[startRow - 1][startCol - 1].formula || '';
      },
      copyTo(destRange, copyType) {
        if (copyType === 'PASTE_FORMULA') {
          const srcFormula = rows[startRow - 1][startCol - 1].formula || '';
          const adjusted = srcFormula.replace(/([A-Z])(\d+)/g, (_, col, rNum) =>
            Number(rNum) === startRow ? `${col}${destRange._startRow}` : `${col}${rNum}`
          );
          rows[destRange._startRow - 1][destRange._startCol - 1].formula = adjusted;
        }
      },
      getValues() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const line = [];
          for (let c = 0; c < numCols; c++) {
            line.push(rows[startRow - 1 + r][startCol - 1 + c].value);
          }
          out.push(line);
        }
        return out;
      },
      getDisplayValues() {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const line = [];
          for (let c = 0; c < numCols; c++) {
            line.push(formatDisplay(rows[startRow - 1 + r][startCol - 1 + c], startCol - 1 + c));
          }
          out.push(line);
        }
        return out;
      }
    };
  }

  const sheet = {
    getName: () => 'linhas',
    getMaxRows: () => rows.length,
    getLastRow: () => {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].some((c) => c.value !== '' && c.value !== null)) return i + 1;
      }
      return 0;
    },
    getRange: (r, c, nr = 1, nc = 1) => makeRange(r, c, nr, nc),
    deleteRow: (r) => { rows.splice(r - 1, 1); }
  };

  const sandbox = {
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props.get(k) ?? null,
        setProperty: (k, v) => props.set(k, v)
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => { lockAcquired++; },
        releaseLock: () => { lockReleased++; }
      })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({
        _text: txt,
        setMimeType() { return this; },
        getContent() { return this._text; }
      })
    },
    SpreadsheetApp: {
      CopyPasteType: { PASTE_FORMULA: 'PASTE_FORMULA' },
      openById: () => ({
        getName: () => 'Leitura',
        getSheetByName: (name) => (name === 'linhas' ? sheet : null),
        getSheets: () => [sheet]
      }),
      flush: () => {
        for (let i = 2; i < rows.length; i++) recalcRow(i);
      }
    },
    Utilities: {
      formatDate: (date, _tz, fmt) => {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return fmt === 'yyyy-MM-dd' ? `${y}-${m}-${d}` : `${d}/${m}/${y}`;
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), sandbox);

  function post(body) {
    const out = sandbox.doPost({ postData: { contents: JSON.stringify(body) } });
    return JSON.parse(out.getContent());
  }

  return { sandbox, post, rows, props, getLocks: () => ({ lockAcquired, lockReleased }) };
}

test('rejeita requisição quando PIN não está configurado ou é inválido', () => {
  const { post, props } = createGasEnv();
  const r1 = post({ token: '9999', action: 'ping' });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'PIN_NOT_CONFIGURED');

  props.set('API_PIN', '4321');
  const r2 = post({ token: '0000', action: 'ping' });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'UNAUTHORIZED');

  const r3 = post({ token: '4321', action: 'ping' });
  assert.equal(r3.ok, true);
  assert.equal(r3.sheetName, 'linhas');
});

test('getSnapshot retorna KPIs e livros corretamente', () => {
  const { post, props } = createGasEnv();
  props.set('API_PIN', '4321');

  const res = post({ token: '4321', action: 'getSnapshot' });
  assert.equal(res.ok, true);
  assert.equal(res.books.length, 2);
  assert.equal(res.books[0].title, 'Redes de Computadores 2º Edição');
  assert.equal(res.books[0].completed, false);
  assert.equal(res.books[1].title, 'O velho e o mar');
  assert.equal(res.books[1].completed, true);
  assert.equal(res.kpis.completedDisplay, '1 de 2');
});

test('addBook insere na próxima linha vazia e espelha fórmulas ausentes da linha acima', () => {
  const { post, props, rows, getLocks } = createGasEnv();
  props.set('API_PIN', '4321');

  // Confirma que linha 5 estava sem fórmulas
  assert.equal(rows[4][3].formula, '');
  assert.equal(rows[4][8].formula, '');
  assert.equal(rows[4][9].formula, '');

  const res = post({
    token: '4321',
    action: 'addBook',
    payload: {
      title: 'Arquitetura Limpa',
      author: 'Robert C. Martin',
      totalPages: 400,
      currentPage: 40,
      startDate: '2026-12-10',
      lastRead: '2026-12-17'
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.createdRow, 5);
  assert.equal(res.books.length, 3);
  // Verifica que as fórmulas foram espelhadas da linha 4 para a linha 5!
  assert.match(rows[4][3].formula, /H5/);
  assert.equal(rows[4][8].formula, '=IF(H5="";;H5/G5)');
  assert.equal(rows[4][9].formula, '=IF(C5="";;H5/(E5-C5+1))');
  assert.equal(rows[4][8].value, 0.1);
  assert.equal(getLocks().lockAcquired, 1);
  assert.equal(getLocks().lockReleased, 1);
});

test('updateProgress atualiza página, preserva fórmulas e conclui livro ao chegar em 100%', () => {
  const { post, props, rows } = createGasEnv();
  props.set('API_PIN', '4321');

  const res = post({
    token: '4321',
    action: 'updateProgress',
    payload: {
      rowNumber: 3,
      originalTitle: 'Redes de Computadores 2º Edição',
      currentPage: 987,
      lastRead: '2026-12-17'
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.books[0].currentPage, 987);
  assert.equal(res.books[0].completed, true);
  assert.equal(res.books[0].endDate, '2026-12-17');
  // Fórmulas intactas
  assert.equal(rows[2][8].formula, '=IF(H3="";;H3/G3)');
  assert.equal(rows[2][9].formula, '=IF(C3="";;H3/(E3-C3+1))');
});

test('deleteBook remove livro validando título e linha', () => {
  const { post, props } = createGasEnv();
  props.set('API_PIN', '4321');

  const res = post({
    token: '4321',
    action: 'deleteBook',
    payload: { rowNumber: 4, originalTitle: 'O velho e o mar' }
  });

  assert.equal(res.ok, true);
  assert.equal(res.books.length, 1);
  assert.equal(res.books[0].title, 'Redes de Computadores 2º Edição');
});
