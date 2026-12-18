/**
 * Minhas Leituras — API JSON (Google Apps Script Standalone)
 *
 * Planilha vinculada: Leitura (aba "linhas")
 * Colunas:
 *   A (1): Livro              [editável]
 *   B (2): Autor              [editável]
 *   C (3): Inicio da Leitura  [editável - Data]
 *   D (4): Fim Previsto       [FÓRMULA - preservada/espelhada]
 *   E (5): Ultima Leitura     [editável - Data]
 *   F (6): Fim da Leitura     [editável - Data (preserva se houver fórmula)]
 *   G (7): Páginas Totais     [editável - Número]
 *   H (8): Página Atual       [editável - Número]
 *   I (9): Porcentagem        [FÓRMULA - preservada/espelhada]
 *   J(10): Páginas/dia        [FÓRMULA - preservada/espelhada]
 */

const CONFIG = {
  SPREADSHEET_ID: 'TROQUE_PELO_ID_DA_PLANILHA', // <-- TROQUE PELO ID DA SUA PLANILHA
  SHEET_NAME: 'linhas',
  SUMMARY_ROW: 1,
  HEADER_ROW: 2,
  DATA_START_ROW: 3,
  TOTAL_COLS: 10,
  FORMULA_CHECK_COLS: [4, 6, 9, 10], // D, F (se houver), I, J
  TIMEZONE: 'America/Sao_Paulo',
  LOCK_TIMEOUT_MS: 10000
};

/**
 * PASSO ÚNICO DE CONFIGURAÇÃO:
 * Altere o PIN abaixo para um código pessoal e clique em "Executar" uma vez
 * no editor do Google Apps Script. O PIN fica salvo de forma segura no ScriptProperties.
 */
function definirMeuPin() {
  const MEU_PIN = '123456'; // <-- TROQUE PELO SEU PIN PESSOAL
  const pinLimpo = String(MEU_PIN).trim();
  if (!pinLimpo || pinLimpo.length < 4) {
    throw new Error('Escolha um PIN com pelo menos 4 caracteres.');
  }
  PropertiesService.getScriptProperties().setProperty('API_PIN', pinLimpo);
  Logger.log('API_PIN configurado com sucesso!');
}

/**
 * Health-check simples (não expõe dados da planilha).
 */
function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Minhas Leituras API',
    status: 'online',
    serverTime: new Date().toISOString()
  });
}

/**
 * Endpoint principal da API JSON.
 * Recebe POST com Content-Type: text/plain;charset=utf-8 para evitar CORS preflight.
 * Corpo esperado: JSON string { "token": "...", "action": "...", "payload": { ... } }
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Requisição vazia.' });
    }

    let req;
    try {
      req = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, error: 'JSON inválido na requisição.' });
    }

    const authCheck = validateToken_(req.token);
    if (!authCheck.ok) {
      return jsonResponse_(authCheck);
    }

    const action = String(req.action || '').trim();
    const payload = req.payload || {};

    switch (action) {
      case 'ping':
        return jsonResponse_(handlePing_());
      case 'getSnapshot':
        return jsonResponse_(buildSnapshot_());
      case 'addBook':
        return jsonResponse_(withLock_(function () { return handleAddBook_(payload); }));
      case 'updateProgress':
        return jsonResponse_(withLock_(function () { return handleUpdateProgress_(payload); }));
      case 'updateBook':
        return jsonResponse_(withLock_(function () { return handleUpdateBook_(payload); }));
      case 'deleteBook':
        return jsonResponse_(withLock_(function () { return handleDeleteBook_(payload); }));
      default:
        return jsonResponse_({ ok: false, error: 'Ação desconhecida: ' + action });
    }
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

/* ==========================================================================
 * Handlers de negócio
 * ========================================================================== */

function handlePing_() {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = getTargetSheet_(ss);
  return {
    ok: true,
    spreadsheetName: ss.getName(),
    sheetName: sheet.getName(),
    serverTime: new Date().toISOString()
  };
}

function buildSnapshot_() {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = getTargetSheet_(ss);
  const maxRow = sheet.getLastRow();

  const summaryDisplay = sheet
    .getRange(CONFIG.SUMMARY_ROW, 1, 1, CONFIG.TOTAL_COLS)
    .getDisplayValues()[0];

  const books = [];
  if (maxRow >= CONFIG.DATA_START_ROW) {
    const numRows = maxRow - CONFIG.DATA_START_ROW + 1;
    const range = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, CONFIG.TOTAL_COLS);
    const values = range.getValues();
    const displays = range.getDisplayValues();

    for (let i = 0; i < numRows; i++) {
      const rowNum = CONFIG.DATA_START_ROW + i;
      const rowVals = values[i];
      const rowDisp = displays[i];

      const title = String(rowVals[0] || '').trim();
      if (!title) continue;

      const author = String(rowVals[1] || '').trim();
      const totalPages = toSafeInt_(rowVals[6], 0);
      const currentPage = toSafeInt_(rowVals[7], 0);
      const startIso = toIsoDate_(rowVals[2]);
      const lastReadIso = toIsoDate_(rowVals[4]);
      const endIso = toIsoDate_(rowVals[5]);
      const predictedIso = toIsoDate_(rowVals[3]);

      const pctRaw = typeof rowVals[8] === 'number' && isFinite(rowVals[8])
        ? rowVals[8]
        : (totalPages > 0 ? currentPage / totalPages : 0);
      const pagesPerDayRaw = typeof rowVals[9] === 'number' && isFinite(rowVals[9])
        ? rowVals[9]
        : null;

      const completed = Boolean(endIso) || (totalPages > 0 && currentPage >= totalPages);

      books.push({
        rowNumber: rowNum,
        title: title,
        author: author,
        startDate: startIso,
        startDateDisplay: cleanDisplay_(rowDisp[2]),
        predictedEnd: predictedIso,
        predictedEndDisplay: cleanDisplay_(rowDisp[3]),
        lastRead: lastReadIso,
        lastReadDisplay: cleanDisplay_(rowDisp[4]),
        endDate: endIso,
        endDateDisplay: cleanDisplay_(rowDisp[5]),
        totalPages: totalPages,
        currentPage: currentPage,
        percentage: Math.max(0, Math.min(1, pctRaw)),
        percentageDisplay: cleanDisplay_(rowDisp[8]) || formatPercent_(pctRaw),
        pagesPerDay: pagesPerDayRaw,
        pagesPerDayDisplay: cleanDisplay_(rowDisp[9]),
        completed: completed
      });
    }
  }

  const completedBooks = books.filter(function (b) { return b.completed; }).length;
  const totalPagesSum = books.reduce(function (acc, b) { return acc + b.totalPages; }, 0);
  const currentPagesSum = books.reduce(function (acc, b) { return acc + b.currentPage; }, 0);

  const kpis = {
    completedCount: completedBooks,
    totalBooks: books.length,
    completedDisplay: completedBooks + ' de ' + books.length,
    sheetCompletedDisplay: cleanDisplay_(summaryDisplay[5]),
    pagesRead: currentPagesSum,
    pagesTotal: totalPagesSum,
    pagesDisplay: cleanDisplay_(summaryDisplay[6]) || (currentPagesSum + ' de ' + totalPagesSum),
    percentageDisplay: cleanDisplay_(summaryDisplay[8]) || (totalPagesSum > 0 ? formatPercent_(currentPagesSum / totalPagesSum) : '0,00%'),
    pagesPerDayDisplay: cleanDisplay_(summaryDisplay[9]) || '0,00',
    predictedEndDisplay: cleanDisplay_(summaryDisplay[3])
  };

  const payload = {
    ok: true,
    spreadsheetName: ss.getName(),
    sheetName: sheet.getName(),
    kpis: kpis,
    books: books,
    serverTime: new Date().toISOString()
  };

  payload.hash = computeHash_(JSON.stringify({ kpis: kpis, books: books }));
  return payload;
}

function handleAddBook_(payload) {
  const title = String(payload.title || '').trim();
  const author = String(payload.author || '').trim();
  const totalPages = toSafeInt_(payload.totalPages, 0);
  const currentPage = toSafeInt_(payload.currentPage, 0);

  if (!title) throw new Error('O título do livro é obrigatório.');
  if (totalPages <= 0) throw new Error('Páginas Totais deve ser maior que zero.');
  if (currentPage < 0 || currentPage > totalPages) {
    throw new Error('Página Atual deve estar entre 0 e ' + totalPages + '.');
  }

  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = getTargetSheet_(ss);

  const targetRow = findFirstEmptyRow_(sheet);
  const todayIso = getTodayIso_();
  const startDate = parseIsoDate_(payload.startDate || todayIso);
  const lastReadDate = parseIsoDate_(payload.lastRead || (currentPage > 0 ? todayIso : ''));
  let endDate = parseIsoDate_(payload.endDate || '');
  if (!endDate && currentPage >= totalPages) {
    endDate = lastReadDate || parseIsoDate_(todayIso);
  }

  // Escreve apenas nas colunas editáveis (nunca sobrescreve células com fórmula)
  setCellIfNotFormula_(sheet, targetRow, 1, title);
  setCellIfNotFormula_(sheet, targetRow, 2, author);
  setDateCellIfNotFormula_(sheet, targetRow, 3, startDate);
  setDateCellIfNotFormula_(sheet, targetRow, 5, lastReadDate);
  setDateCellIfNotFormula_(sheet, targetRow, 6, endDate);
  setCellIfNotFormula_(sheet, targetRow, 7, totalPages);
  setCellIfNotFormula_(sheet, targetRow, 8, currentPage);

  // Garante que as fórmulas (D, I, J e F se aplicável) estejam presentes; se não, espelha da linha acima
  ensureRowFormulas_(sheet, targetRow);

  SpreadsheetApp.flush();
  const snapshot = buildSnapshot_();
  snapshot.createdRow = targetRow;
  return snapshot;
}

function handleUpdateProgress_(payload) {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = getTargetSheet_(ss);

  const row = findBookRow_(sheet, payload.rowNumber, payload.originalTitle);
  const totalPages = toSafeInt_(sheet.getRange(row, 7).getValue(), 0);
  const currentPage = toSafeInt_(payload.currentPage, -1);

  if (currentPage < 0 || (totalPages > 0 && currentPage > totalPages)) {
    throw new Error('Página Atual inválida (deve estar entre 0 e ' + totalPages + ').');
  }

  const lastReadIso = payload.lastRead || getTodayIso_();
  const lastReadDate = parseIsoDate_(lastReadIso);

  setCellIfNotFormula_(sheet, row, 8, currentPage);
  setDateCellIfNotFormula_(sheet, row, 5, lastReadDate);

  if (totalPages > 0 && currentPage >= totalPages) {
    const endDate = parseIsoDate_(payload.endDate || lastReadIso);
    setDateCellIfNotFormula_(sheet, row, 6, endDate);
  } else {
    // Se reduziu abaixo do total, limpa Fim da Leitura (caso não seja fórmula)
    setDateCellIfNotFormula_(sheet, row, 6, null);
  }

  ensureRowFormulas_(sheet, row);

  SpreadsheetApp.flush();
  return buildSnapshot_();
}

function handleUpdateBook_(payload) {
  const title = String(payload.title || '').trim();
  const author = String(payload.author || '').trim();
  const totalPages = toSafeInt_(payload.totalPages, 0);
  const currentPage = toSafeInt_(payload.currentPage, 0);

  if (!title) throw new Error('O título do livro é obrigatório.');
  if (totalPages <= 0) throw new Error('Páginas Totais deve ser maior que zero.');
  if (currentPage < 0 || currentPage > totalPages) {
    throw new Error('Página Atual deve estar entre 0 e ' + totalPages + '.');
  }

  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = getTargetSheet_(ss);
  const row = findBookRow_(sheet, payload.rowNumber, payload.originalTitle);

  const startDate = parseIsoDate_(payload.startDate || '');
  const lastReadDate = parseIsoDate_(payload.lastRead || '');
  let endDate = parseIsoDate_(payload.endDate || '');

  if (currentPage >= totalPages && !endDate) {
    endDate = lastReadDate || parseIsoDate_(getTodayIso_());
  } else if (currentPage < totalPages && payload.endDate === '') {
    endDate = null;
  }

  setCellIfNotFormula_(sheet, row, 1, title);
  setCellIfNotFormula_(sheet, row, 2, author);
  setDateCellIfNotFormula_(sheet, row, 3, startDate);
  setDateCellIfNotFormula_(sheet, row, 5, lastReadDate);
  setDateCellIfNotFormula_(sheet, row, 6, endDate);
  setCellIfNotFormula_(sheet, row, 7, totalPages);
  setCellIfNotFormula_(sheet, row, 8, currentPage);

  ensureRowFormulas_(sheet, row);

  SpreadsheetApp.flush();
  return buildSnapshot_();
}

function handleDeleteBook_(payload) {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = getTargetSheet_(ss);
  const row = findBookRow_(sheet, payload.rowNumber, payload.originalTitle);

  sheet.deleteRow(row);
  SpreadsheetApp.flush();
  return buildSnapshot_();
}

/* ==========================================================================
 * Formula Guard e Utilitários de Planilha
 * ========================================================================== */

/**
 * Localiza a primeira linha >= DATA_START_ROW cuja coluna A (Livro) esteja vazia.
 * Se todas as linhas existentes estiverem preenchidas, retorna maxRows + 1.
 */
function findFirstEmptyRow_(sheet) {
  const maxRows = sheet.getMaxRows();
  if (maxRows < CONFIG.DATA_START_ROW) {
    return CONFIG.DATA_START_ROW;
  }
  const numRows = maxRows - CONFIG.DATA_START_ROW + 1;
  const colA = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, 1).getValues();
  for (let i = 0; i < colA.length; i++) {
    if (String(colA[i][0] || '').trim() === '') {
      return CONFIG.DATA_START_ROW + i;
    }
  }
  return maxRows + 1;
}

/**
 * Verifica as colunas calculadas na linha alvo.
 * Se alguma estiver sem fórmula e a linha imediatamente acima possuir fórmula,
 * espelha automaticamente a fórmula da linha acima (ajustando referências relativas).
 */
function ensureRowFormulas_(sheet, targetRow) {
  if (targetRow <= CONFIG.DATA_START_ROW) return;

  const sourceRow = targetRow - 1;
  for (let i = 0; i < CONFIG.FORMULA_CHECK_COLS.length; i++) {
    const col = CONFIG.FORMULA_CHECK_COLS[i];
    const targetCell = sheet.getRange(targetRow, col);
    const targetFormula = targetCell.getFormula();
    if (!targetFormula) {
      const sourceCell = sheet.getRange(sourceRow, col);
      const sourceFormula = sourceCell.getFormula();
      if (sourceFormula) {
        sourceCell.copyTo(targetCell, SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
      }
    }
  }
}

function setCellIfNotFormula_(sheet, row, col, value) {
  const cell = sheet.getRange(row, col);
  if (cell.getFormula()) {
    return; // Nunca sobrescreve fórmula
  }
  cell.setValue(value === null || value === undefined ? '' : value);
}

function setDateCellIfNotFormula_(sheet, row, col, dateObj) {
  const cell = sheet.getRange(row, col);
  if (cell.getFormula()) {
    return; // Nunca sobrescreve fórmula
  }
  if (!dateObj) {
    cell.setValue('');
  } else {
    cell.setValue(dateObj);
    cell.setNumberFormat('dd/MM/yyyy');
  }
}

/**
 * Valida se rowNumber ainda corresponde ao originalTitle; caso a planilha tenha sido
 * reordenada manualmente, procura o livro pelo título na coluna A.
 */
function findBookRow_(sheet, rowNumber, originalTitle) {
  const expectedTitle = String(originalTitle || '').trim();
  const rowNum = parseInt(rowNumber, 10);

  if (rowNum >= CONFIG.DATA_START_ROW && rowNum <= sheet.getLastRow()) {
    const currentTitle = String(sheet.getRange(rowNum, 1).getValue() || '').trim();
    if (!expectedTitle || currentTitle === expectedTitle) {
      return rowNum;
    }
  }

  if (expectedTitle && sheet.getLastRow() >= CONFIG.DATA_START_ROW) {
    const numRows = sheet.getLastRow() - CONFIG.DATA_START_ROW + 1;
    const titles = sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, 1).getValues();
    for (let i = 0; i < titles.length; i++) {
      if (String(titles[i][0] || '').trim() === expectedTitle) {
        return CONFIG.DATA_START_ROW + i;
      }
    }
  }

  throw new Error('Livro não encontrado na planilha. Atualize os dados e tente novamente.');
}

function getTargetSheet_(ss) {
  if (CONFIG.SHEET_NAME) {
    const named = ss.getSheetByName(CONFIG.SHEET_NAME);
    if (named) return named;
  }
  return ss.getSheets()[0];
}

/* ==========================================================================
 * Autenticação, Lock e Helpers
 * ========================================================================== */

function validateToken_(providedToken) {
  const expected = PropertiesService.getScriptProperties().getProperty('API_PIN');
  if (!expected) {
    return {
      ok: false,
      code: 'PIN_NOT_CONFIGURED',
      error: 'API_PIN ainda não foi configurado no Apps Script. Execute a função definirMeuPin() uma vez.'
    };
  }
  const provided = String(providedToken || '').trim();
  if (!constantTimeEquals_(provided, expected)) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      error: 'PIN inválido.'
    };
  }
  return { ok: true };
}

function constantTimeEquals_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function toSafeInt_(val, fallback) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  return isFinite(n) ? Math.round(n) : fallback;
}

function toIsoDate_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }
  if (typeof val === 'string') {
    const s = val.trim();
    const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (br) return br[3] + '-' + br[2] + '-' + br[1];
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso) return s;
  }
  return '';
}

function parseIsoDate_(iso) {
  if (!iso) return null;
  const m = String(iso).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function getTodayIso_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

function cleanDisplay_(str) {
  const s = String(str || '').trim();
  if (!s) return '';
  if (/^#(DIV\/0!|VALUE!|REF!|N\/A|NUM!|NAME\?|ERROR!)/.test(s)) return '';
  return s;
}

function formatPercent_(ratio) {
  const pct = (Math.max(0, Math.min(1, ratio || 0)) * 100).toFixed(2).replace('.', ',');
  return pct + '%';
}

function computeHash_(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}
