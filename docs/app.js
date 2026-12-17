(() => {
  'use strict';

  const STORAGE_KEYS = {
    CONFIG: 'leitura_pwa_config_v1',
    SNAPSHOT: 'leitura_pwa_snapshot_v1',
    QUEUE: 'leitura_pwa_queue_v1',
    THEME: 'leitura_pwa_theme_v1',
    IOS_DISMISSED: 'leitura_pwa_ios_hint_v1'
  };

  const POLL_INTERVAL_MS = 15000;

  const state = {
    config: null,       // { apiUrl, pin }
    snapshot: null,     // { spreadsheetName, sheetName, kpis, books, hash, serverTime }
    queue: [],          // [{ id, action, payload, createdAt }]
    filter: 'reading',  // 'reading' | 'completed' | 'all'
    sort: 'lastRead',   // 'lastRead' | 'progress' | 'title' | 'sheet'
    search: '',
    syncing: false,
    lastSyncAt: null,
    pollTimer: null,
    activeBook: null,   // book object currently open in quick/edit sheet
    editingBook: null,  // null for add, book object for edit
    deferredInstallPrompt: null,
    toastTimer: null
  };

  const $ = (id) => document.getElementById(id);

  /* ========================================================================
   * Inicialização & PWA (Service Worker + Install Prompt)
   * ======================================================================== */

  function init() {
    applyTheme(localStorage.getItem(STORAGE_KEYS.THEME) || 'auto');
    registerServiceWorker();
    setupPwaInstall();
    bindEvents();

    state.config = readJsonStorage(STORAGE_KEYS.CONFIG, null);
    state.snapshot = readJsonStorage(STORAGE_KEYS.SNAPSHOT, null);
    state.queue = readJsonStorage(STORAGE_KEYS.QUEUE, []);

    // Permite pré-preencher URL via query string (?api=...) sem expor PIN
    const params = new URLSearchParams(window.location.search);
    const prefillApi = params.get('api');
    if (prefillApi && !state.config) {
      $('setupUrl').value = prefillApi;
    }

    if (!state.config || !state.config.apiUrl || !state.config.pin) {
      showSetupView();
    } else {
      showAppView();
      if (state.snapshot) {
        renderAll();
      } else {
        renderSkeletons();
      }
      syncNow({ silent: false });
      startPolling();
    }
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  function setupPwaInstall() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('installBtn').classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      $('installBtn').classList.add('hidden');
      showToast('App instalado na tela inicial!');
    });

    // Dica discreta para iOS Safari quando ainda não está em modo standalone
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const dismissed = localStorage.getItem(STORAGE_KEYS.IOS_DISMISSED) === '1';
    if (isIos && !isStandalone && !dismissed) {
      $('iosInstallBanner').classList.remove('hidden');
    }
  }

  /* ========================================================================
   * Eventos da UI
   * ======================================================================== */

  function bindEvents() {
    // Setup form
    $('setupForm').addEventListener('submit', handleSetupSubmit);

    // Header actions
    $('installBtn').addEventListener('click', handleInstallClick);
    $('refreshBtn').addEventListener('click', () => syncNow({ silent: false, forceToast: true }));
    $('themeBtn').addEventListener('click', cycleTheme);
    $('settingsBtn').addEventListener('click', openSettingsSheet);
    $('dismissIosBanner').addEventListener('click', () => {
      $('iosInstallBanner').classList.add('hidden');
      localStorage.setItem(STORAGE_KEYS.IOS_DISMISSED, '1');
    });
    $('flushQueueBtn').addEventListener('click', () => syncNow({ silent: false, forceToast: true }));

    // Search, Sort & Filter chips
    $('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value.trim().toLowerCase();
      renderBookList();
    });

    $('sortSelect').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderBookList();
    });

    document.querySelectorAll('.chip[data-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.filter = chip.dataset.filter;
        document.querySelectorAll('.chip[data-filter]').forEach((c) => {
          const active = c === chip;
          c.classList.toggle('active', active);
          c.setAttribute('aria-selected', String(active));
        });
        renderBookList();
      });
    });

    // FAB
    $('addBookFab').addEventListener('click', () => openBookSheet(null));

    // Quick update sheet
    document.querySelectorAll('.stepper-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = parseInt(btn.dataset.delta, 10);
        const input = $('quickPageInput');
        const max = state.activeBook ? state.activeBook.totalPages : 99999;
        const next = Math.max(0, Math.min(max, (parseInt(input.value, 10) || 0) + delta));
        input.value = String(next);
        updateQuickPreview();
      });
    });

    $('quickPageInput').addEventListener('input', updateQuickPreview);
    $('quickCompleteBtn').addEventListener('click', () => {
      if (!state.activeBook) return;
      $('quickPageInput').value = String(state.activeBook.totalPages);
      updateQuickPreview();
    });
    $('quickForm').addEventListener('submit', handleQuickSubmit);

    // Add / Edit book sheet
    $('bookForm').addEventListener('submit', handleBookSubmit);
    $('deleteBookTriggerBtn').addEventListener('click', openDeleteModal);
    $('confirmDeleteBtn').addEventListener('click', handleConfirmDelete);

    // Settings sheet
    $('settingsForm').addEventListener('submit', handleSettingsSubmit);
    $('disconnectBtn').addEventListener('click', handleDisconnect);

    // Modal close buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });

    // Sync reativa: foco na aba e retorno de internet
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.config && !isAnyModalOpen()) {
        syncNow({ silent: true });
      }
    });

    window.addEventListener('online', () => {
      updateSyncStatus();
      if (state.config) {
        showToast('Conexão restabelecida. Sincronizando...');
        syncNow({ silent: true });
      }
    });

    window.addEventListener('offline', () => {
      updateSyncStatus();
      showToast('Sem internet — alterações serão salvas na fila offline.');
    });
  }

  async function handleInstallClick() {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('installBtn').classList.add('hidden');
  }

  /* ========================================================================
   * API Client (POST text/plain sem CORS preflight)
   * ======================================================================== */

  async function apiRequest(action, payload = {}, overrideConfig = null) {
    const cfg = overrideConfig || state.config;
    if (!cfg || !cfg.apiUrl) throw new Error('API não configurada.');

    const response = await fetch(cfg.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        token: cfg.pin,
        action,
        payload
      }),
      redirect: 'follow'
    });

    if (!response.ok) {
      throw new Error(`Erro HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!data || data.ok !== true) {
      const err = new Error((data && data.error) || 'Erro desconhecido na API.');
      err.code = data && data.code;
      throw err;
    }
    return data;
  }

  /* ========================================================================
   * Sincronização em Tempo Real + Fila Offline
   * ======================================================================== */

  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => {
      if (document.hidden || !navigator.onLine || isAnyModalOpen() || state.syncing) {
        return;
      }
      syncNow({ silent: true });
    }, POLL_INTERVAL_MS);
  }

  async function syncNow({ silent = true, forceToast = false } = {}) {
    if (!state.config || state.syncing) return;
    if (!navigator.onLine) {
      updateSyncStatus();
      if (forceToast) showToast('Você está offline. Mostrando dados salvos.');
      return;
    }

    state.syncing = true;
    updateSyncStatus();
    $('refreshIcon').classList.add('spinning');

    try {
      // 1. Primeiro drena a fila offline em ordem FIFO
      await flushOfflineQueue();

      // 2. Depois busca o snapshot mais recente da planilha
      const prevHash = state.snapshot ? state.snapshot.hash : null;
      const snap = await apiRequest('getSnapshot');
      state.snapshot = snap;
      state.lastSyncAt = new Date();
      writeJsonStorage(STORAGE_KEYS.SNAPSHOT, snap);

      if (snap.hash !== prevHash || !prevHash) {
        renderAll();
      }
      if (forceToast) {
        showToast('Planilha sincronizada!');
      }
    } catch (err) {
      if (!silent || forceToast) {
        showToast(err.message || 'Falha ao sincronizar com a planilha.');
      }
    } finally {
      state.syncing = false;
      $('refreshIcon').classList.remove('spinning');
      updateSyncStatus();
    }
  }

  async function flushOfflineQueue() {
    if (!state.queue.length || !navigator.onLine) return;

    while (state.queue.length > 0) {
      const item = state.queue[0];
      const snap = await apiRequest(item.action, item.payload);
      state.queue.shift();
      writeJsonStorage(STORAGE_KEYS.QUEUE, state.queue);
      if (snap && snap.books) {
        state.snapshot = snap;
        writeJsonStorage(STORAGE_KEYS.SNAPSHOT, snap);
      }
    }
    renderAll();
    showToast('Alterações offline sincronizadas com a planilha!');
  }

  async function executeMutation(action, payload, optimisticUpdater, successMsg) {
    // Se offline, enfileira imediatamente e aplica atualização otimista
    if (!navigator.onLine) {
      enqueueOffline(action, payload, optimisticUpdater);
      return;
    }

    try {
      state.syncing = true;
      updateSyncStatus();
      const snap = await apiRequest(action, payload);
      state.snapshot = snap;
      state.lastSyncAt = new Date();
      writeJsonStorage(STORAGE_KEYS.SNAPSHOT, snap);
      renderAll();
      showToast(successMsg);
    } catch (err) {
      // Se for erro de rede (TypeError / Failed to fetch), guarda na fila offline
      if (err instanceof TypeError || !navigator.onLine) {
        enqueueOffline(action, payload, optimisticUpdater);
      } else {
        showToast(err.message || 'Não foi possível salvar na planilha.');
      }
    } finally {
      state.syncing = false;
      updateSyncStatus();
    }
  }

  function enqueueOffline(action, payload, optimisticUpdater) {
    state.queue.push({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      action,
      payload,
      createdAt: new Date().toISOString()
    });
    writeJsonStorage(STORAGE_KEYS.QUEUE, state.queue);

    if (typeof optimisticUpdater === 'function' && state.snapshot) {
      optimisticUpdater(state.snapshot);
      recomputeLocalKpis(state.snapshot);
      writeJsonStorage(STORAGE_KEYS.SNAPSHOT, state.snapshot);
      renderAll();
    }

    updateSyncStatus();
    showToast('Salvo offline! Será sincronizado assim que a internet voltar.');
  }

  function recomputeLocalKpis(snap) {
    const books = snap.books || [];
    const completedCount = books.filter((b) => b.completed).length;
    const pagesRead = books.reduce((s, b) => s + (b.currentPage || 0), 0);
    const pagesTotal = books.reduce((s, b) => s + (b.totalPages || 0), 0);
    const avgPct = books.length
      ? books.reduce((s, b) => s + (b.percentage || 0), 0) / books.length
      : 0;

    snap.kpis = Object.assign({}, snap.kpis, {
      completedCount,
      totalBooks: books.length,
      completedDisplay: `${completedCount} de ${books.length}`,
      pagesRead,
      pagesTotal,
      pagesDisplay: `${pagesRead} de ${pagesTotal}`,
      percentageDisplay: formatPercent(avgPct)
    });
  }

  /* ========================================================================
   * Handlers de Formulários
   * ======================================================================== */

  async function handleSetupSubmit(e) {
    e.preventDefault();
    const apiUrl = $('setupUrl').value.trim();
    const pin = $('setupPin').value.trim();
    const errEl = $('setupError');
    const btn = $('setupSubmitBtn');

    errEl.classList.add('hidden');
    if (!apiUrl || !pin) {
      errEl.textContent = 'Preencha a URL do Apps Script e o PIN.';
      errEl.classList.remove('hidden');
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Conectando...';

    try {
      await apiRequest('ping', {}, { apiUrl, pin });
      state.config = { apiUrl, pin };
      writeJsonStorage(STORAGE_KEYS.CONFIG, state.config);
      showAppView();
      renderSkeletons();
      await syncNow({ silent: false });
      startPolling();
      showToast('Planilha conectada com sucesso!');
    } catch (err) {
      errEl.textContent = err.message || 'Não foi possível conectar. Verifique a URL e o PIN.';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Conectar planilha';
    }
  }

  async function handleQuickSubmit(e) {
    e.preventDefault();
    if (!state.activeBook) return;

    const book = state.activeBook;
    const currentPage = parseInt($('quickPageInput').value, 10);
    const lastRead = $('quickDateInput').value || getTodayIso();

    if (isNaN(currentPage) || currentPage < 0 || currentPage > book.totalPages) {
      showToast(`Informe uma página entre 0 e ${book.totalPages}.`);
      return;
    }

    const payload = {
      rowNumber: book.rowNumber,
      originalTitle: book.title,
      currentPage,
      lastRead
    };

    closeModal('quickSheet');

    await executeMutation(
      'updateProgress',
      payload,
      (snap) => {
        const target = snap.books.find((b) => b.rowNumber === book.rowNumber && b.title === book.title);
        if (!target) return;
        target.currentPage = currentPage;
        target.lastRead = lastRead;
        target.lastReadDisplay = formatIsoToBr(lastRead);
        target.percentage = target.totalPages > 0 ? currentPage / target.totalPages : 0;
        target.percentageDisplay = formatPercent(target.percentage);
        target.completed = currentPage >= target.totalPages;
        if (target.completed) {
          target.endDate = lastRead;
          target.endDateDisplay = formatIsoToBr(lastRead);
          target.predictedEndDisplay = '';
        } else {
          target.endDate = '';
          target.endDateDisplay = '';
        }
      },
      currentPage >= book.totalPages ? 'Livro concluído e salvo na planilha!' : 'Progresso salvo na planilha!'
    );
  }

  async function handleBookSubmit(e) {
    e.preventDefault();
    const errEl = $('bookFormError');
    errEl.classList.add('hidden');

    const title = $('bookTitleInput').value.trim();
    const author = $('bookAuthorInput').value.trim();
    const totalPages = parseInt($('bookTotalInput').value, 10);
    const currentPage = parseInt($('bookCurrentInput').value, 10) || 0;
    const startDate = $('bookStartInput').value;
    const lastRead = $('bookLastInput').value;
    const endDate = $('bookEndInput').value;

    if (!title) {
      errEl.textContent = 'O nome do livro é obrigatório.';
      errEl.classList.remove('hidden');
      return;
    }
    if (!totalPages || totalPages <= 0) {
      errEl.textContent = 'Páginas totais deve ser maior que zero.';
      errEl.classList.remove('hidden');
      return;
    }
    if (currentPage < 0 || currentPage > totalPages) {
      errEl.textContent = `Página atual deve estar entre 0 e ${totalPages}.`;
      errEl.classList.remove('hidden');
      return;
    }

    const editing = state.editingBook;
    closeModal('bookSheet');

    if (editing) {
      const payload = {
        rowNumber: editing.rowNumber,
        originalTitle: editing.title,
        title,
        author,
        totalPages,
        currentPage,
        startDate,
        lastRead,
        endDate
      };
      await executeMutation(
        'updateBook',
        payload,
        (snap) => {
          const target = snap.books.find((b) => b.rowNumber === editing.rowNumber && b.title === editing.title);
          if (!target) return;
          Object.assign(target, {
            title,
            author,
            totalPages,
            currentPage,
            startDate,
            startDateDisplay: formatIsoToBr(startDate),
            lastRead,
            lastReadDisplay: formatIsoToBr(lastRead),
            endDate,
            endDateDisplay: formatIsoToBr(endDate),
            percentage: currentPage / totalPages,
            percentageDisplay: formatPercent(currentPage / totalPages),
            completed: Boolean(endDate) || currentPage >= totalPages
          });
        },
        'Livro atualizado na planilha!'
      );
    } else {
      const payload = {
        title,
        author,
        totalPages,
        currentPage,
        startDate: startDate || getTodayIso(),
        lastRead: lastRead || (currentPage > 0 ? getTodayIso() : ''),
        endDate
      };
      await executeMutation(
        'addBook',
        payload,
        (snap) => {
          const pct = currentPage / totalPages;
          const completed = Boolean(endDate) || currentPage >= totalPages;
          snap.books.push({
            rowNumber: -Date.now(),
            title,
            author,
            startDate: payload.startDate,
            startDateDisplay: formatIsoToBr(payload.startDate),
            predictedEnd: '',
            predictedEndDisplay: '',
            lastRead: payload.lastRead,
            lastReadDisplay: formatIsoToBr(payload.lastRead),
            endDate: completed ? (endDate || payload.lastRead || getTodayIso()) : '',
            endDateDisplay: completed ? formatIsoToBr(endDate || payload.lastRead || getTodayIso()) : '',
            totalPages,
            currentPage,
            percentage: pct,
            percentageDisplay: formatPercent(pct),
            pagesPerDay: null,
            pagesPerDayDisplay: '',
            completed
          });
        },
        'Livro adicionado na planilha!'
      );
    }
  }

  async function handleConfirmDelete() {
    const book = state.editingBook;
    if (!book) return;
    closeModal('deleteModal');
    closeModal('bookSheet');

    await executeMutation(
      'deleteBook',
      { rowNumber: book.rowNumber, originalTitle: book.title },
      (snap) => {
        snap.books = snap.books.filter((b) => !(b.rowNumber === book.rowNumber && b.title === book.title));
      },
      'Livro excluído da planilha.'
    );
  }

  async function handleSettingsSubmit(e) {
    e.preventDefault();
    const apiUrl = $('settingsUrl').value.trim();
    const pin = $('settingsPin').value.trim();
    const btn = $('saveSettingsBtn');

    btn.disabled = true;
    btn.textContent = 'Testando...';

    try {
      await apiRequest('ping', {}, { apiUrl, pin });
      state.config = { apiUrl, pin };
      writeJsonStorage(STORAGE_KEYS.CONFIG, state.config);
      closeModal('settingsSheet');
      showToast('Configurações salvas!');
      syncNow({ silent: false });
    } catch (err) {
      showToast(err.message || 'Falha ao validar URL/PIN.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Salvar e testar';
    }
  }

  function handleDisconnect() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    localStorage.removeItem(STORAGE_KEYS.CONFIG);
    localStorage.removeItem(STORAGE_KEYS.SNAPSHOT);
    localStorage.removeItem(STORAGE_KEYS.QUEUE);
    state.config = null;
    state.snapshot = null;
    state.queue = [];
    closeModal('settingsSheet');
    showSetupView();
    showToast('Dispositivo desconectado.');
  }

  /* ========================================================================
   * Renderização
   * ======================================================================== */

  function showSetupView() {
    $('appView').classList.add('hidden');
    $('setupView').classList.remove('hidden');
  }

  function showAppView() {
    $('setupView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    updateSyncStatus();
  }

  function renderAll() {
    if (!state.snapshot) return;
    renderKpis();
    renderFilterCounts();
    renderBookList();
    updateSyncStatus();
  }

  function renderKpis() {
    const k = state.snapshot.kpis || {};
    $('kpiCompleted').textContent = k.completedDisplay || '—';
    $('kpiPages').textContent = k.pagesDisplay || '—';
    $('kpiPercent').textContent = k.percentageDisplay || '—';
    $('kpiSpeed').textContent = k.pagesPerDayDisplay ? `${k.pagesPerDayDisplay}/dia` : '—';
  }

  function renderFilterCounts() {
    const books = state.snapshot.books || [];
    const completed = books.filter((b) => b.completed).length;
    const reading = books.length - completed;
    $('countReading').textContent = String(reading);
    $('countCompleted').textContent = String(completed);
    $('countAll').textContent = String(books.length);
  }

  function getFilteredAndSortedBooks() {
    let list = (state.snapshot && state.snapshot.books ? state.snapshot.books : []).slice();

    if (state.filter === 'reading') {
      list = list.filter((b) => !b.completed);
    } else if (state.filter === 'completed') {
      list = list.filter((b) => b.completed);
    }

    if (state.search) {
      list = list.filter((b) =>
        b.title.toLowerCase().includes(state.search) ||
        (b.author || '').toLowerCase().includes(state.search)
      );
    }

    if (state.sort === 'lastRead') {
      list.sort((a, b) => (b.lastRead || b.startDate || '').localeCompare(a.lastRead || a.startDate || ''));
    } else if (state.sort === 'progress') {
      list.sort((a, b) => (b.percentage || 0) - (a.percentage || 0));
    } else if (state.sort === 'title') {
      list.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
    } else if (state.sort === 'sheet') {
      list.sort((a, b) => a.rowNumber - b.rowNumber);
    }

    return list;
  }

  function renderBookList() {
    const container = $('bookList');
    const books = getFilteredAndSortedBooks();

    if (!books.length) {
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>Nenhum livro encontrado</strong></p>
          <p>Tente outro filtro ou toque no botão <strong>+</strong> para adicionar um livro.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = books.map((book) => {
      const pctNum = Math.round((book.percentage || 0) * 10000) / 100;
      const barWidth = Math.max(0, Math.min(100, pctNum));
      const statusBadge = book.completed
        ? '<span class="badge badge-done">Concluído</span>'
        : '<span class="badge">Em andamento</span>';

      const dateInfo = book.completed
        ? `<span>Concluído em: <strong>${escapeHtml(book.endDateDisplay || book.lastReadDisplay || '—')}</strong></span>`
        : `<span>Última leitura: <strong>${escapeHtml(book.lastReadDisplay || '—')}</strong></span>` +
          (book.predictedEndDisplay ? `<span>Previsto: <strong>${escapeHtml(book.predictedEndDisplay)}</strong></span>` : '');

      const speedInfo = book.pagesPerDayDisplay
        ? `<span>Ritmo: <strong>${escapeHtml(book.pagesPerDayDisplay)} págs/dia</strong></span>`
        : '';

      return `
        <article class="book-card ${book.completed ? 'is-completed' : ''}" data-row="${book.rowNumber}">
          <div class="book-top">
            <div>
              <h2 class="book-title">${escapeHtml(book.title)}</h2>
              <p class="book-author">${escapeHtml(book.author || 'Autor não informado')}</p>
            </div>
            ${statusBadge}
          </div>

          <div class="progress-block">
            <div class="progress-header">
              <span class="progress-pages">${book.currentPage} / ${book.totalPages} págs</span>
              <span class="progress-pct">${escapeHtml(book.percentageDisplay || formatPercent(book.percentage))}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${book.completed ? 'done' : ''}" style="width: ${barWidth}%"></div>
            </div>
          </div>

          <div class="book-meta">
            ${dateInfo}
            ${speedInfo}
          </div>

          <div class="book-actions">
            <button type="button" class="btn btn-primary btn-sm btn-grow" data-action="quick" data-row="${book.rowNumber}">
              Atualizar página
            </button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="edit" data-row="${book.rowNumber}">
              Editar
            </button>
          </div>
        </article>
      `;
    }).join('');

    container.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = Number(btn.dataset.row);
        const book = (state.snapshot.books || []).find((b) => b.rowNumber === row);
        if (!book) return;
        if (btn.dataset.action === 'quick') openQuickSheet(book);
        if (btn.dataset.action === 'edit') openBookSheet(book);
      });
    });
  }

  function renderSkeletons() {
    $('bookList').innerHTML = '<div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div>';
  }

  function updateSyncStatus() {
    const pill = $('syncPill');
    const label = $('syncLabel');
    const queueBanner = $('queueBanner');
    const qLen = state.queue.length;

    pill.classList.remove('sync-ok', 'sync-busy', 'sync-warn', 'sync-offline');

    if (state.syncing) {
      pill.classList.add('sync-busy');
      label.textContent = 'Sincronizando...';
    } else if (!navigator.onLine) {
      pill.classList.add('sync-offline');
      label.textContent = qLen > 0 ? `Offline (${qLen} pendente${qLen > 1 ? 's' : ''})` : 'Offline';
    } else if (qLen > 0) {
      pill.classList.add('sync-warn');
      label.textContent = `${qLen} pendente${qLen > 1 ? 's' : ''}`;
    } else {
      pill.classList.add('sync-ok');
      label.textContent = 'Sincronizado';
    }

    if (qLen > 0) {
      $('queueBannerText').textContent = `${qLen} alteração${qLen > 1 ? 'ões' : ''} na fila offline.`;
      queueBanner.classList.remove('hidden');
    } else {
      queueBanner.classList.add('hidden');
    }
  }

  /* ========================================================================
   * Modais / Bottom Sheets
   * ======================================================================== */

  function openQuickSheet(book) {
    state.activeBook = book;
    $('quickTitle').textContent = book.title;
    $('quickAuthor').textContent = book.author || '';
    $('quickPageInput').max = String(book.totalPages);
    $('quickPageInput').value = String(book.currentPage);
    $('quickDateInput').value = getTodayIso();
    updateQuickPreview();
    openModal('quickSheet');
  }

  function updateQuickPreview() {
    if (!state.activeBook) return;
    const total = state.activeBook.totalPages || 1;
    const current = Math.max(0, Math.min(total, parseInt($('quickPageInput').value, 10) || 0));
    const pct = (current / total) * 100;

    $('quickPageSummary').textContent = `${current} / ${total} págs`;
    $('quickPercentPreview').textContent = `${pct.toFixed(1).replace('.', ',')}%`;
    const bar = $('quickProgressBar');
    bar.style.width = `${pct}%`;
    bar.classList.toggle('done', current >= total);
  }

  function openBookSheet(book) {
    state.editingBook = book;
    $('bookFormError').classList.add('hidden');

    if (book) {
      $('bookSheetTitle').textContent = 'Editar livro';
      $('bookTitleInput').value = book.title;
      $('bookAuthorInput').value = book.author || '';
      $('bookTotalInput').value = String(book.totalPages);
      $('bookCurrentInput').value = String(book.currentPage);
      $('bookStartInput').value = book.startDate || '';
      $('bookLastInput').value = book.lastRead || '';
      $('bookEndInput').value = book.endDate || '';
      $('deleteBookTriggerBtn').classList.remove('hidden');
    } else {
      $('bookSheetTitle').textContent = 'Novo livro';
      $('bookForm').reset();
      $('bookCurrentInput').value = '0';
      $('bookStartInput').value = getTodayIso();
      $('bookLastInput').value = getTodayIso();
      $('deleteBookTriggerBtn').classList.add('hidden');
    }

    openModal('bookSheet');
  }

  function openDeleteModal() {
    if (!state.editingBook) return;
    $('deleteModalMessage').textContent = `Tem certeza que deseja excluir "${state.editingBook.title}" da planilha? Essa ação não pode ser desfeita.`;
    openModal('deleteModal');
  }

  function openSettingsSheet() {
    $('settingsUrl').value = state.config ? state.config.apiUrl : '';
    $('settingsPin').value = state.config ? state.config.pin : '';
    $('settingsSheetInfo').textContent = state.snapshot
      ? `${state.snapshot.spreadsheetName || 'Leitura'} (${state.snapshot.sheetName || 'linhas'})`
      : '—';
    $('settingsLastSync').textContent = state.lastSyncAt
      ? state.lastSyncAt.toLocaleTimeString('pt-BR')
      : '—';
    $('settingsQueueCount').textContent = String(state.queue.length);
    openModal('settingsSheet');
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
    if (!isAnyModalOpen()) {
      document.body.style.overflow = '';
    }
  }

  function isAnyModalOpen() {
    return Array.from(document.querySelectorAll('.modal-backdrop')).some((el) => !el.classList.contains('hidden'));
  }

  /* ========================================================================
   * Tema & Utilitários
   * ======================================================================== */

  function cycleTheme() {
    const current = localStorage.getItem(STORAGE_KEYS.THEME) || 'auto';
    const next = current === 'auto' ? 'dark' : (current === 'dark' ? 'light' : 'auto');
    localStorage.setItem(STORAGE_KEYS.THEME, next);
    applyTheme(next);
    const labels = { auto: 'Tema automático', dark: 'Tema escuro', light: 'Tema claro' };
    showToast(labels[next]);
  }

  function applyTheme(mode) {
    if (mode === 'dark' || mode === 'light') {
      document.documentElement.setAttribute('data-theme', mode);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function getTodayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatIsoToBr(iso) {
    if (!iso) return '';
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
  }

  function formatPercent(ratio) {
    return `${(Math.max(0, Math.min(1, ratio || 0)) * 100).toFixed(2).replace('.', ',')}%`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function readJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJsonStorage(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  init();
})();
