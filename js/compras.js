(() => {
  'use strict';
  if (!window.AUTH) return;
  const API_BASE = 'https://premcellos-development.up.railway.app';
  const API_KEY  = 'fc8272e3ab3f8d533f0e3f244a10e677199bc84bda952ede';
  const RESOLVIDAS_KEY = 'compras.resolvidas';
  const MIGRACAO_KEY   = 'compras.migracao.devolucaoReal';
  const SHEETS_URL   = 'https://script.google.com/macros/s/AKfycbwTO-TXVdJQJHsPEtH4rbznEczRG9mX8Olq8Uf384uD8bGRUJ8wFn31VIOn0wNHN_H3UQ/exec';
  const SHEETS_TOKEN = 'b153623f945746bcbd03164a6e500354a1ad37a84a454df2b033e3864d304a53';
  const TIPOS = {
    'ANDAIME':         { label: 'Andaime',   cls: 'b-info'   },
    'METALICO':        { label: 'Metálico',  cls: 'b-warn'   },
    'QUATRO_X_QUATRO': { label: '4x4',       cls: 'b-ok'     },
    'GUINDASTE':       { label: 'Guindaste', cls: 'b-danger' }
  };
  const CAMPOS_DATA = ['dataNecessaria', 'dataEntregaReal', 'dataDevolucaoPrevista', 'dataDevolucaoReal'];
  const canonTipo = (v) => (String(v).toUpperCase() === '4X4' ? 'QUATRO_X_QUATRO' : v);
  const tipoInfo = (v) => TIPOS[canonTipo(v)] || { label: v ?? '—', cls: 'b-muted' };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dash = (p) => (p.value === null || p.value === undefined || p.value === '') ? '—' : p.value;
  const setText = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  const podeEditar = () => !!(window.AUTH && window.AUTH.canEdit('compras'));
  const dia = (v) => String(v || '').slice(0, 10);
  const fmtDate = (iso) => {
    if (!iso) return '—';
    const s = String(iso).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return String(iso);
    const [y, m, d] = s.split('-');
    return `${d}/${m}/${y}`;
  };
  const fmtDateTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d) ? '—' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  };
  const fmtBRL = (n) => (n === null || n === undefined || n === '' || isNaN(Number(n)))
    ? '—' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const valorTotal = (r) =>
    (Math.round((Number(r.valor) || 0) * 100) + Math.round((Number(r.valorExtra) || 0) * 100)) / 100;
  function nomeUsuario() {
    const eu = (window.AUTH && window.AUTH.eu) || {};
    for (const o of [eu, eu.usuario, eu.user, eu.cadastro]) {
      if (!o) continue;
      const v = [o.nome, o.nomeCompleto, o.nome_completo, o.Nome, o.NOME, o.name, o.displayName, o.login, o.email]
        .find(x => typeof x === 'string' && x.trim());
      if (v) return v.trim();
    }
    console.warn('Nome do usuário não encontrado. Campos de AUTH.eu:', Object.keys(eu));
    return null;
  }

  function toast(msg, kind) {
    const box = $('toasts');
    if (!box) { console.log(msg); return; }
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  async function api(path, options = {}) {
    const headers = { 'X-Api-Key': API_KEY };
    if (options.body) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(API_BASE + path, { ...options, headers });
    } catch (err) {
      console.error('Falha de rede/CORS ao chamar', path, err);
      throw new Error('Não foi possível conectar à API (rede ou CORS). Veja o Console (F12) para detalhes.');
    }
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) {
      console.error('API respondeu', res.status, data);
      throw new Error((data && data.error) || `Erro ${res.status} ao chamar a API.`);
    }
    return data;
  }
  async function enviarDevolucaoReal(id, dataDevolucaoReal, jaRegistrada) {
    const base = `/api/solicitacoes/${encodeURIComponent(id)}`;
    const body = JSON.stringify({ dataDevolucaoReal });
    const registrar = () => api(`${base}/devolver`, { method: 'POST', body });
    const corrigir  = () => api(`${base}/devolucao-real`, { method: 'PUT', body });
    const [primeiro, segundo, dica] = jaRegistrada
      ? [corrigir, registrar, '/devolver']
      : [registrar, corrigir, '/devolucao-real'];
    try {
      return await primeiro();
    } catch (e) {
      if (String(e.message).includes(dica)) return segundo();
      throw e;
    }
  }

  let pendentes = [];
  let resolvidas = loadResolvidas();
  let tab = 'pendentes';
  let gridApi = null;
  let current = null;
  let sincronizando = false;
  function loadResolvidas() {
    try {
      const raw = JSON.parse(localStorage.getItem(RESOLVIDAS_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter(r => r && r.id !== undefined && r.id !== '') : [];
    } catch (_) { return []; }
  }
  function saveResolvidas() {
    try { localStorage.setItem(RESOLVIDAS_KEY, JSON.stringify(resolvidas)); }
    catch (_) { toast('Não foi possível salvar o histórico neste navegador.', 'err'); }
  }
  const currentRows = () => (tab === 'pendentes' ? pendentes : resolvidas);
  const sheetsOk = () => SHEETS_URL.startsWith('https://') && SHEETS_TOKEN.length > 20;
  async function fetchSheets(url, options) {
    try {
      return await fetch(url, options);
    } catch (err) {
      console.error('Falha de rede/CORS ao acessar a planilha:', err);
      throw new Error(
        'Não consegui falar com a planilha. Confira se a implantação do Apps Script está como ' +
        '"Qualquer pessoa", se a URL /exec está correta e se nenhuma extensão/rede está bloqueando o Google.'
      );
    }
  }
  async function lerJsonSheets(res) {
    const texto = await res.text();
    try {
      return JSON.parse(texto);
    } catch (_) {
      console.error('Resposta do Apps Script não é JSON:', texto.slice(0, 500));
      throw new Error('A planilha não respondeu JSON. Verifique se a implantação está como "Qualquer pessoa" e se foi publicada uma nova versão.');
    }
  }
  function normalizarRegistro(r) {
    const o = { ...r };
    o.id = String(o.id ?? '').trim();
    ['valor', 'valorExtra', 'valorTotal'].forEach(k => {
      if (o[k] !== '' && o[k] !== null && o[k] !== undefined) {
        const n = Number(String(o[k]).replace(',', '.'));
        o[k] = isNaN(n) ? o[k] : n;
      }
    });
    CAMPOS_DATA.forEach(k => {
      if (o[k]) o[k] = String(o[k]).slice(0, 10);
    });
    ['quantidadeDias', 'especificacaoMetalico', 'periodoEntrega', 'enderecoEntrega',
     'responsavelRecebimento', 'observacao', 'resolvidoPor', 'dataDevolucaoReal',
     'valorExtra', 'observacaoExtra', 'editadoEm', 'editadoPor'].forEach(k => { if (o[k] === '') o[k] = null; });
    return o;
  }

  async function sheetsPost(registro) {
    const { _sync, ...dados } = registro;
    const res = await fetchSheets(SHEETS_URL, {
      method: 'POST',
      body: JSON.stringify({ action: 'salvar', token: SHEETS_TOKEN, registro: dados })
    });
    const out = await lerJsonSheets(res);
    if (!out.ok) throw new Error(out.error || 'Falha ao salvar na planilha.');
    return out;
  }

  async function sheetsList() {
    const url = `${SHEETS_URL}?action=list&token=${encodeURIComponent(SHEETS_TOKEN)}&_=${Date.now()}`;
    const res = await fetchSheets(url);
    const out = await lerJsonSheets(res);
    if (!out.ok) throw new Error(out.error || 'Falha ao ler a planilha.');
    const lista = out.registros || out.data || [];
    if (!Array.isArray(lista)) throw new Error('A planilha respondeu num formato inesperado.');
    return lista.map(normalizarRegistro).filter(r => r.id !== '');
  }

  function migrarReenvio() {
    try {
      if (localStorage.getItem(MIGRACAO_KEY)) return;
      resolvidas.forEach(r => { r._sync = false; });
      saveResolvidas();
      localStorage.setItem(MIGRACAO_KEY, new Date().toISOString());
    } catch (_) {}
  }
  async function syncResolvidas() {
    if (!sheetsOk() || sincronizando) return;
    sincronizando = true;
    try {
      migrarReenvio();
      for (const r of resolvidas.filter(r => r._sync !== true)) {
        await sheetsPost(r);
        r._sync = true;
      }
      saveResolvidas();

      const remotas = await sheetsList();
      console.log(`Registros vindos da planilha: ${remotas.length}`, remotas);

      const porId = new Map(resolvidas.map(r => [String(r.id), r]));
      remotas.forEach(r => {
        const local = porId.get(r.id);
        // Edição feita durante a sincronização e ainda não enviada: não sobrescrever
        if (local && local._sync !== true) return;
        const junto = { ...(local || {}), ...r, _sync: true };
        // A planilha não pode apagar a autoria / devolução real que já está gravada neste navegador
        ['resolvidoPor', 'resolvidoEm', 'editadoPor', 'editadoEm', 'dataDevolucaoReal'].forEach(k => {
          if (!junto[k] && local && local[k]) junto[k] = local[k];
        });
        porId.set(r.id, junto);
      });
      resolvidas = [...porId.values()].sort((a, b) =>
        String(b.resolvidoEm || '').localeCompare(String(a.resolvidoEm || '')));

      saveResolvidas();
      refresh();
    } catch (e) {
      console.error('Sync Sheets:', e);
      toast('Não foi possível sincronizar com a planilha: ' + e.message, 'err');
    } finally {
      sincronizando = false;
    }
  }

  /* ---------- GRID ---------- */
  const colsBase = [
    { field: 'id', headerName: 'ID', minWidth: 120, hide: true },
    { field: 'du', headerName: 'DU', minWidth: 150, pinned: 'left', cellStyle: { fontFamily: 'var(--font-mono)' } },
    { field: 'site', headerName: 'Site', minWidth: 160, pinned: 'left' },
    { field: 'equipe', headerName: 'Equipe', minWidth: 160 },
    { field: 'solicitadoPor', headerName: 'Solicitado por', minWidth: 170 },
    {
      field: 'tipo', headerName: 'Tipo', width: 130, pinned: 'left',
      cellRenderer: (p) => {
        if (p.node.group && !p.value) return '';
        const t = tipoInfo(p.value);
        return `<span class="badge ${t.cls}">${esc(t.label)}</span>`;
      }
    },
    { field: 'quantidadeDias', headerName: 'Qtd. dias', width: 110, valueFormatter: dash },
    { field: 'especificacaoMetalico', headerName: 'Especificação metálico', minWidth: 190, valueFormatter: dash },
    { field: 'dataNecessaria', headerName: 'Data necessária', width: 150, valueFormatter: (p) => fmtDate(p.value) },
    { field: 'periodoEntrega', headerName: 'Período de entrega', minWidth: 160, valueFormatter: dash },
    { field: 'enderecoEntrega', headerName: 'Endereço de entrega', minWidth: 220, valueFormatter: dash },
    { field: 'responsavelRecebimento', headerName: 'Responsável pelo recebimento', minWidth: 220, valueFormatter: dash },
    { field: 'observacao', headerName: 'Observação', minWidth: 220, valueFormatter: dash },
    {
      field: 'status', headerName: 'Status', width: 130,
      cellRenderer: (p) => {
        if (p.node.group && !p.value) return '';
        const s = String(p.value || '').toUpperCase();
        if (!s) return '—';
        const cls = s.startsWith('RESOLVID') || s.startsWith('FINALIZAD') ? 'b-ok'
          : s.startsWith('PENDENT') ? 'b-warn'
          : s.startsWith('CANCEL') ? 'b-danger' : 'b-info';
        return `<span class="badge ${cls}">${esc(s)}</span>`;
      }
    }
  ];

  // Coluna "Ações": botões de alteração só para quem pode editar
  const colAcoes = (id, width, acoes) => ({
    colId: 'acoes-' + id, headerName: 'Ações', width, minWidth: width, pinned: 'right',
    sortable: false, filter: false, floatingFilter: false, suppressAutoSize: true, enableRowGroup: false,
    cellRenderer: (p) => {
      const box = document.createElement('span');
      box.style.cssText = 'display:inline-flex;gap:6px;align-items:center';
      const botoes = podeEditar() && p.data ? acoes : [];
      botoes.forEach(([rotulo, abrir]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn sm';
        b.textContent = rotulo;
        b.addEventListener('click', () => abrir(p.data));
        box.appendChild(b);
      });
      return box;
    }
  });

  const colsPendentes = [
    ...colsBase,
    { field: 'criadoEm', headerName: 'Criado em', width: 160, valueFormatter: (p) => fmtDateTime(p.value) },
    colAcoes('pendentes', 110, [['Resolver', (r) => openModal(r)]])
  ];

  const colsResolvidas = [
    ...colsBase,
    { field: 'valor', headerName: 'Valor', width: 140, type: 'rightAligned', valueFormatter: (p) => fmtBRL(p.value) },
    { field: 'valorExtra', headerName: 'Valor extra', width: 140, type: 'rightAligned', valueFormatter: (p) => fmtBRL(p.value) },
    { colId: 'valorTotal', headerName: 'Valor total', width: 140, type: 'rightAligned', valueGetter: (p) => p.data ? valorTotal(p.data) : undefined, valueFormatter: (p) => fmtBRL(p.value) },
    { field: 'dataEntregaReal', headerName: 'Entrega real', width: 140, valueFormatter: (p) => fmtDate(p.value) },
    { field: 'dataDevolucaoPrevista', headerName: 'Devolução prevista', width: 170, valueFormatter: (p) => fmtDate(p.value) },
    { field: 'dataDevolucaoReal', headerName: 'Devolução real', width: 160, valueFormatter: (p) => fmtDate(p.value) },
    { field: 'observacaoExtra', headerName: 'Motivo do valor extra', minWidth: 240, valueFormatter: dash },
    { field: 'resolvidoEm', headerName: 'Resolvido em', width: 160, valueFormatter: (p) => fmtDateTime(p.value) },
    { field: 'resolvidoPor', headerName: 'Resolvido por', minWidth: 160, valueFormatter: dash },
    { field: 'editadoEm', headerName: 'Editado em', width: 160, valueFormatter: (p) => fmtDateTime(p.value) },
    { field: 'editadoPor', headerName: 'Editado por', minWidth: 160, valueFormatter: dash },
    colAcoes('resolvidas', 210, [['Editar', (r) => openEdicao(r)], ['Editar tudo', (r) => openCompleta(r)]])
  ];

  // Filtro por lista: mostra os valores que já existem no grid, com caixas de seleção e contagem
  class FiltroLista {
    init(params) {
      this.params = params;
      this.selecionados = null; // null = todos (sem filtro)
      this.gui = document.createElement('div');
      this.gui.className = 'flt-lista';
      this.gui.innerHTML = `
        <input type="search" placeholder="Pesquisar…">
        <label class="flt-item flt-todos"><input type="checkbox" data-todos><span>(Selecionar tudo)</span></label>
        <div class="flt-scroll" data-lista></div>
        <div class="flt-foot"><button type="button" class="btn ghost sm" data-limpar>Limpar filtro</button></div>`;
      this.busca = this.gui.querySelector('input[type="search"]');
      this.todos = this.gui.querySelector('[data-todos]');
      this.lista = this.gui.querySelector('[data-lista]');
      this.busca.addEventListener('input', () => this.desenhar());
      this.todos.addEventListener('change', () => {
        const marcados = new Set(this.selecionados ?? this.valores().keys());
        this.visiveis().forEach(v => this.todos.checked ? marcados.add(v) : marcados.delete(v));
        this.aplicar(marcados);
      });
      this.gui.querySelector('[data-limpar]').addEventListener('click', () => {
        this.selecionados = null; this.desenhar(); this.params.filterChangedCallback();
      });
    }
    texto(data) { return String(this.params.texto(data) || '—'); }
    // Map valor -> quantidade de linhas
    valores() {
      const mapa = new Map();
      this.params.api.forEachLeafNode(n => { const t = this.texto(n.data); mapa.set(t, (mapa.get(t) || 0) + 1); });
      return new Map([...mapa].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR', { numeric: true })));
    }
    visiveis() {
      const q = this.busca.value.trim().toLowerCase();
      return [...this.valores().keys()].filter(v => v.toLowerCase().includes(q));
    }
    desenhar() {
      const todos = this.valores();
      const q = this.busca.value.trim().toLowerCase();
      const visiveis = [...todos.keys()].filter(v => v.toLowerCase().includes(q));
      const marcado = (v) => !this.selecionados || this.selecionados.has(v);
      this.lista.innerHTML = '';
      if (!visiveis.length) this.lista.innerHTML = '<div class="flt-vazio">Nada encontrado.</div>';
      visiveis.forEach(v => {
        const linha = document.createElement('label');
        linha.className = 'flt-item';
        const caixa = document.createElement('input');
        caixa.type = 'checkbox';
        caixa.checked = marcado(v);
        caixa.addEventListener('change', () => {
          const marcados = new Set(this.selecionados ?? todos.keys());
          caixa.checked ? marcados.add(v) : marcados.delete(v);
          this.aplicar(marcados);
        });
        const nome = document.createElement('span'); nome.className = 'flt-txt'; nome.textContent = v; nome.title = v;
        const n = document.createElement('span'); n.className = 'n'; n.textContent = todos.get(v);
        linha.append(caixa, nome, n);
        this.lista.appendChild(linha);
      });
      this.todos.checked = visiveis.length > 0 && visiveis.every(marcado);
    }
    aplicar(marcados) {
      const todos = this.valores();
      this.selecionados = [...todos.keys()].every(v => marcados.has(v)) ? null : marcados;
      this.desenhar();
      this.params.filterChangedCallback();
    }
    getGui() { return this.gui; }
    afterGuiAttached() { this.busca.value = ''; this.desenhar(); this.busca.focus(); }
    isFilterActive() { return this.selecionados !== null; }
    doesFilterPass(p) { return !this.selecionados || this.selecionados.has(this.texto(p.data)); }
    getModel() { return this.selecionados ? { values: [...this.selecionados] } : null; }
    setModel(model) { this.selecionados = model ? new Set(model.values) : null; }
  }

  // "Editor" somente leitura: entra na célula para selecionar e copiar, sem alterar o dado
  class CopiarCelula {
    init(params) {
      this.params = params;
      this.input = document.createElement('input');
      this.input.type = 'text';
      this.input.readOnly = true;
      this.input.value = params.texto(params.data) || '—';
      this.input.style.cssText = 'width:100%;height:100%;border:0;padding:0 8px;font:inherit;background:transparent;color:inherit';
    }
    getGui() { return this.input; }
    afterGuiAttached() { this.input.focus(); this.input.select(); }
    getValue() { return this.params.value; }
    isCancelAfterEnd() { return true; } // nunca grava
  }

  // Cada coluna filtra e copia o mesmo texto que aparece na tela
  function prepararFiltros(cols) {
    return cols.map(c => {
      const chave = c.field || c.colId;
      if (String(chave).startsWith('acoes-')) return c;
      const texto = (data) => {
        const v = chave === 'valorTotal' ? valorTotal(data) : data[chave];
        if (chave === 'tipo') return tipoInfo(v).label;
        if (['valor', 'valorExtra', 'valorTotal'].includes(chave)) return fmtBRL(v);
        if (CAMPOS_DATA.includes(chave)) return fmtDate(v);
        if (['criadoEm', 'resolvidoEm', 'editadoEm'].includes(chave)) return fmtDateTime(v);
        return v === null || v === undefined ? '' : String(v);
      };
      return {
        ...c,
        // Linhas de grupo (agrupamento) não têm dado próprio: ficam vazias, exceto a chave do grupo
        valueFormatter: c.valueFormatter
          ? (p) => (p.node && p.node.group && (p.value === null || p.value === undefined) ? '' : c.valueFormatter(p))
          : undefined,
        filter: FiltroLista, filterParams: { texto },
        editable: (p) => !p.node.group, cellEditor: CopiarCelula, cellEditorParams: { texto },
        valueSetter: () => false, // proteção: a célula nunca é alterada
        suppressKeyboardEvent: (p) => !p.editing && ['Delete', 'Backspace'].includes(p.event.key)
      };
    });
  }

  function initGrid() {
    // Chave do AG Grid Enterprise (opcional): sem ela o grid funciona, mas mostra marca d'água
    const licenca = window.FROTA_SUPABASE && window.FROTA_SUPABASE.agGridLicense;
    if (licenca && agGrid.LicenseManager) agGrid.LicenseManager.setLicenseKey(licenca);
    gridApi = agGrid.createGrid($('grid'), {
      columnDefs: prepararFiltros(colsPendentes),
      rowData: [],
      theme: 'legacy', // usa ag-theme-quartz + variáveis --ag-* do style.css (modo claro/escuro)
      defaultColDef: { sortable: true, resizable: true, minWidth: 90, maxWidth: 380, wrapHeaderText: false, filter: true, floatingFilter: false, enableRowGroup: true },
      // Layout compacto, colunas fixas, agrupamento por arrastar e paginação
      rowHeight: 25,
      headerHeight: 25,
      rowGroupPanelShow: 'always',
      groupDisplayType: 'singleColumn',
      autoGroupColumnDef: { headerName: 'Grupo', minWidth: 200, pinned: 'left' },
      pagination: true,
      paginationPageSize: 50,
      paginationPageSizeSelector: [20, 50, 100, 200],
      localeText: {
        filterOoo: 'Filtrar...', contains: 'Contém', notContains: 'Não contém', equals: 'Igual', notEqual: 'Diferente',
        startsWith: 'Começa com', endsWith: 'Termina com', blank: 'Vazio', notBlank: 'Não vazio',
        lessThan: 'Menor que', greaterThan: 'Maior que', lessThanOrEqual: 'Menor ou igual',
        greaterThanOrEqual: 'Maior ou igual', inRange: 'Entre', andCondition: 'E', orCondition: 'OU',
        rowGroupColumnsEmptyMessage: 'Arraste colunas aqui para agrupar', groups: 'Grupos', group: 'Grupo',
        page: 'Página', of: 'de', to: 'a', more: 'mais', pageSizeSelectorLabel: 'Linhas por página:',
        firstPage: 'Primeira página', lastPage: 'Última página', nextPage: 'Próxima página', previousPage: 'Página anterior',
        pinColumn: 'Fixar coluna', pinLeft: 'Fixar à esquerda', pinRight: 'Fixar à direita', noPin: 'Não fixar',
        autosizeThisColumn: 'Ajustar esta coluna', autosizeAllColumns: 'Ajustar todas as colunas',
        groupBy: 'Agrupar por', ungroupBy: 'Desagrupar por', resetColumns: 'Restaurar colunas',
        sortAscending: 'Ordenar crescente', sortDescending: 'Ordenar decrescente', sortUnSort: 'Remover ordenação',
        columnFilter: 'Filtro da coluna', columnChooser: 'Escolher colunas', chooseColumns: 'Escolher colunas',
        copy: 'Copiar', copyWithHeaders: 'Copiar com cabeçalhos', export: 'Exportar', noRowsToShow: 'Nenhum registro', loadingOoo: 'Carregando...'
      },
      // Duplo clique entra na célula para copiar; arrastar o mouse também seleciona o texto
      enableCellTextSelection: true,
      stopEditingWhenCellsLoseFocus: true,
      suppressColumnVirtualisation: true,
      // AG Grid exige id em string; números ou vazios faziam as linhas sumirem
      getRowId: (p) => String(p.data.id),
      animateRows: true,
      overlayNoRowsTemplate: '<span class="muted">Nenhum registro nesta aba.</span>',
      onModelUpdated: updateCount
    });
  }

  function updateCount() {
    if (!gridApi) return;
    let visiveis = 0;
    gridApi.forEachNodeAfterFilter(n => { if (!n.group) visiveis++; });
    setText('countInfo', `${visiveis} de ${currentRows().length} solicitações`);
  }

  function renderStats() {
    const list = currentRows();
    const count = (t) => list.filter(r => canonTipo(r.tipo) === t).length;
    const cards = [
      [tab === 'pendentes' ? 'Total pendentes' : 'Total resolvidas', list.length],
      ['Andaime', count('ANDAIME')], ['Metálico', count('METALICO')],
      ['4x4', count('QUATRO_X_QUATRO')], ['Guindaste', count('GUINDASTE')]
    ];
    const stats = $('stats');
    if (stats) {
      stats.innerHTML = cards.map(([l, v]) =>
        `<div class="stat-card"><div class="stat-value">${esc(v)}</div><div class="stat-label">${esc(l)}</div></div>`).join('');
    }
    setText('cntRes', resolvidas.length);
  }

  function applyFilters() {
    if (!gridApi) return;
    const q = $('fSearch').value.trim().toLowerCase();
    const tipo = $('fTipo').value;
    const ate = $('fAte').value;
    const filtered = currentRows().filter(r => {
      if (tipo && canonTipo(r.tipo) !== canonTipo(tipo)) return false;
      if (ate && (!r.dataNecessaria || String(r.dataNecessaria).slice(0, 10) > ate)) return false;
      if (q && ![r.du, r.site, r.equipe, r.solicitadoPor, r.observacao, r.observacaoExtra, r.enderecoEntrega, r.responsavelRecebimento, r.especificacaoMetalico, tipoInfo(r.tipo).label].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    gridApi.setGridOption('rowData', filtered);
    ajustarColunas();
  }

  // Ajusta a largura de cada coluna ao conteúdo (evita colunas desproporcionais)
  let tmrAjuste = null;
  function ajustarColunas() {
    clearTimeout(tmrAjuste);
    tmrAjuste = setTimeout(() => { if (gridApi) gridApi.autoSizeAllColumns(); }, 50);
  }

  function refresh() {
    renderStats();
    applyFilters();
    updateCount();
  }

  /* ---------- ABAS ---------- */
  function setTab(t) {
    if (!gridApi) return;
    tab = t;
    document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    setText('pageTitle', t === 'pendentes' ? 'Solicitações pendentes' : 'Solicitações resolvidas');
    setText('pageSub', t === 'pendentes'
      ? 'Andaime, Metálico, 4x4 e Guindaste'
      : 'Histórico salvo no banco de dados.');
    $('btnReload').hidden = t !== 'pendentes';
    gridApi.setGridOption('columnDefs', prepararFiltros(t === 'pendentes' ? colsPendentes : colsResolvidas));
    refresh();
    if (t === 'resolvidas') syncResolvidas();
  }

  /* ---------- 1. GET /api/solicitacoes/pendentes ---------- */
  async function load() {
    $('btnReload').disabled = true;
    $('loadErr').hidden = true;
    if (tab === 'pendentes') gridApi.setGridOption('loading', true);
    try {
      const data = await api('/api/solicitacoes/pendentes');
      const list = Array.isArray(data) ? data
        : (data && (data.content || data.data || data.items || data.solicitacoes)) || [];
      if (!Array.isArray(data)) console.warn('Resposta não é um array:', data);
      pendentes = Array.isArray(list) ? list : [];
      console.log(`Solicitações pendentes recebidas: ${pendentes.length}`, pendentes);
    } catch (e) {
      pendentes = [];
      $('loadErr').textContent = 'Erro ao carregar solicitações: ' + e.message;
      $('loadErr').hidden = false;
      toast(e.message, 'err');
    } finally {
      gridApi.setGridOption('loading', false);
      $('btnReload').disabled = false;
      refresh();
    }
  }

  /* ---------- MODAL "RESOLVER" ---------- */
  function setErr(field, msg) {
    const f = $('fld' + field), e = $('e' + field);
    if (f) f.classList.toggle('invalid', !!msg);
    if (e) e.textContent = msg || '';
  }

  function openModal(r) {
    if (!podeEditar()) {
      toast('Você não tem permissão para resolver solicitações.', 'err');
      return;
    }
    current = r;
    $('mErr').hidden = true;
    ['Valor', 'Entrega', 'Devol', 'Dias'].forEach(f => setErr(f, ''));
    const t = tipoInfo(r.tipo);
    $('mInfo').innerHTML = `
      <div><dt>DU</dt><dd>${esc(r.du)}</dd></div>
      <div><dt>Tipo</dt><dd><span class="badge ${t.cls}">${esc(t.label)}</span></dd></div>
      <div><dt>Site</dt><dd>${esc(r.site)}</dd></div>
      <div><dt>Equipe</dt><dd>${esc(r.equipe)}</dd></div>
      <div><dt>Solicitado por</dt><dd>${esc(r.solicitadoPor)}</dd></div>
      <div><dt>Data necessária</dt><dd>${fmtDate(r.dataNecessaria)}</dd></div>
      <div><dt>Qtd. dias</dt><dd>${esc(r.quantidadeDias ?? '—')}</dd></div>
      <div><dt>Especificação metálico</dt><dd>${esc(r.especificacaoMetalico ?? '—')}</dd></div>
      <div><dt>Período de entrega</dt><dd>${esc(r.periodoEntrega ?? '—')}</dd></div>
      <div><dt>Endereço de entrega</dt><dd>${esc(r.enderecoEntrega ?? '—')}</dd></div>
      <div><dt>Responsável pelo recebimento</dt><dd>${esc(r.responsavelRecebimento ?? '—')}</dd></div>
      <div><dt>Observação</dt><dd>${esc(r.observacao ?? '—')}</dd></div>
      <div><dt>Status</dt><dd>${esc(r.status ?? '—')}</dd></div>
      <div><dt>Criado em</dt><dd>${fmtDateTime(r.criadoEm)}</dd></div>`;
    $('mDu').textContent = r.du;
    $('iValor').value = '';
    $('iEntrega').value = r.dataNecessaria ? String(r.dataNecessaria).slice(0, 10) : '';
    $('iDevol').value = '';
    // Campos extras (a API devolve null; aqui a pessoa preenche)
    $('iDias').value     = r.quantidadeDias ?? '';
    $('iEspec').value    = r.especificacaoMetalico ?? '';
    $('iPeriodo').value  = r.periodoEntrega ?? '';
    $('iEndereco').value = r.enderecoEntrega ?? '';
    $('iResp').value     = r.responsavelRecebimento ?? '';
    $('iObs').value      = r.observacao ?? '';
    $('modal').hidden = false;
    $('iValor').focus();
  }

  function closeModal() { $('modal').hidden = true; current = null; }

  /* ---------- 2. POST /api/solicitacoes/{id}/resolver (+ grava na planilha) ---------- */
  async function save() {
    if (!current) return;
    if (!podeEditar()) {
      $('mErr').textContent = 'Você não tem permissão para resolver solicitações.';
      $('mErr').hidden = false;
      return;
    }
    const valor = parseFloat(String($('iValor').value).replace(',', '.'));
    const dataEntregaReal = $('iEntrega').value;
    const dataDevolucaoPrevista = $('iDevol').value;

    let ok = true;
    if (isNaN(valor) || valor < 0) { setErr('Valor', 'Informe um valor válido.'); ok = false; } else setErr('Valor', '');
    if (!dataEntregaReal) { setErr('Entrega', 'Informe a data.'); ok = false; } else setErr('Entrega', '');
    if (!dataDevolucaoPrevista) { setErr('Devol', 'Informe a data.'); ok = false; }
    else if (dataEntregaReal && dataDevolucaoPrevista < dataEntregaReal) { setErr('Devol', 'Deve ser igual ou posterior à entrega.'); ok = false; }
    else setErr('Devol', '');

    // Campos extras (opcionais)
    const txt = (id) => $(id).value.trim() || null;
    const diasRaw = String($('iDias').value).trim();
    let quantidadeDias = null;
    if (diasRaw !== '') {
      const n = Number(diasRaw);
      if (!Number.isInteger(n) || n < 1) { setErr('Dias', 'Informe um número inteiro maior que zero.'); ok = false; }
      else { quantidadeDias = n; setErr('Dias', ''); }
    } else setErr('Dias', '');
    if (!ok) return;

    const extras = {
      quantidadeDias,
      especificacaoMetalico: txt('iEspec'),
      periodoEntrega: txt('iPeriodo'),
      enderecoEntrega: txt('iEndereco'),
      responsavelRecebimento: txt('iResp'),
      observacao: txt('iObs')
    };

    const btn = $('mSave');
    btn.disabled = true;
    $('mErr').hidden = true;
    try {
      // A API só recebe valor e datas; os extras ficam na planilha e no cache local.
      await api(`/api/solicitacoes/${encodeURIComponent(current.id)}/resolver`, {
        method: 'POST',
        body: JSON.stringify({ valor, dataEntregaReal, dataDevolucaoPrevista })
      });

      // A API só lista PENDENTES; guardamos o resolvido localmente e na planilha.
      // "tipo" segue exatamente como veio da API (ex.: QUATRO_X_QUATRO).
      const registro = {
        ...current,
        ...extras,
        id: String(current.id),
        status: 'RESOLVIDA',
        valor, dataEntregaReal, dataDevolucaoPrevista,
        valorTotal: valor,
        resolvidoEm: new Date().toISOString(),
        resolvidoPor: nomeUsuario(),
        _sync: false
      };
      resolvidas = [registro, ...resolvidas.filter(r => String(r.id) !== registro.id)];
      saveResolvidas();

      const naPlanilha = await enviarParaPlanilha(registro);

      const du = current.du;
      pendentes = pendentes.filter(r => String(r.id) !== registro.id);
      refresh();
      toast(naPlanilha
        ? `Solicitação ${du} resolvida e salva na planilha.`
        : `Solicitação ${du} resolvida, mas ainda não foi para a planilha (será reenviada).`,
        naPlanilha ? 'ok' : 'err');
      closeModal();
    } catch (e) {
      $('mErr').textContent = e.message;
      $('mErr').hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  // Tenta gravar na planilha; se falhar, o registro fica com _sync=false e é reenviado depois
  async function enviarParaPlanilha(registro) {
    if (!sheetsOk()) return false;
    try {
      await sheetsPost(registro);
      registro._sync = true;
      saveResolvidas();
      return true;
    } catch (err) {
      console.error('Falha ao salvar no Sheets:', err);
      return false;
    }
  }

  /* ---------- ESTILO EXTRA (somente o card "Valor total") ---------- */
  let estiloCriado = false;
  function garantirEstilo() {
    if (estiloCriado) return;
    estiloCriado = true;
    const style = document.createElement('style');
    style.textContent = `
      .stat-card.stat-money { container-type: inline-size; grid-column: span 2; flex: 1 1 240px; min-width: 220px; }
      .stat-card.stat-money .stat-value { font-size: min(1.6rem, 9cqi); white-space: nowrap; }`;
    document.head.appendChild(style);
  }

  const el = (tag, classe, texto) => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  };

  function entradaDe(tag, atributos, valor) {
    const e = document.createElement(tag);
    Object.entries(atributos).forEach(([k, v]) => e.setAttribute(k, v));
    e.value = valor ?? '';
    return e;
  }

  /* ---------- JANELAS: mesmo markup do modal "Resolver" ---------- */
  let dlg = null;
  let editando = null;

  const SVG_X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';

  function novaJanela(id, titulo) {
    garantirEstilo();
    $(id)?.remove();

    const overlay = el('div', 'modal-overlay'); overlay.id = id; overlay.dataset.janela = ''; overlay.hidden = true;
    const card = el('div', 'modal-card');
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true');

    const header = el('div', 'modal-header');
    const h2 = el('h2', 'modal-title', titulo);
    const x = el('button', 'btn ghost sm'); x.type = 'button'; x.setAttribute('aria-label', 'Fechar'); x.innerHTML = SVG_X;
    header.append(h2, x);

    const content = el('div', 'modal-content');
    const form = el('div', 'form');
    const errBox = el('div', 'err-box'); errBox.setAttribute('role', 'alert'); errBox.hidden = true;
    content.append(errBox, form);

    const footer = el('div', 'modal-footer');
    const info = el('span', 'muted');
    const rodape = el('div', 'btn-row');
    footer.append(info, rodape);

    card.append(header, content, footer);
    overlay.appendChild(card);
    $('app').appendChild(overlay);

    const janela = {
      d: overlay, form, rodape, info,
      abrir: () => { overlay.hidden = false; },
      fechar: () => { overlay.hidden = true; },
      erro: (msg) => { errBox.textContent = msg || ''; errBox.hidden = !msg; }
    };
    x.addEventListener('click', janela.fechar);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) janela.fechar(); });
    return janela;
  }

  // Mesmas classes dos botões do "Resolver": Cancelar = "btn ghost", ação principal = "btn success"
  function botaoJanela(janela, texto, principal, acao) {
    const b = el('button', principal ? 'btn success' : 'btn ghost', texto);
    b.type = 'button';
    if (acao) b.addEventListener('click', acao);
    janela.rodape.appendChild(b);
    return b;
  }

  // Seção numerada (.sec). Devolve o contêiner onde entram os campos.
  function secao(janela, numero, titulo, tipo = 'grid12') {
    const s = el('div', 'sec');
    const h = el('h3', 'sec-title');
    if (numero) h.append(el('span', 'step', String(numero)), ' ');
    h.append(titulo);
    const corpo = el('div', tipo);
    s.append(h, corpo);
    janela.form.appendChild(s);
    return corpo;
  }

  // Campo no padrão do "Resolver": label.fld > span.fld-label + input
  function campo(rotulo, entrada, { col = 'c6', obrigatorio = false, bloqueado = false } = {}) {
    const l = el('label', 'fld ' + col);
    const sp = el('span', 'fld-label', rotulo);
    if (obrigatorio) sp.append(' ', el('span', 'req', '*'));
    if (bloqueado) {
      entrada.readOnly = true;
      entrada.tabIndex = -1;
      entrada.title = 'Informação recebida da API (bloqueada)';
      sp.append(el('span', 'lock', '🔒'));
    }
    l.append(sp, entrada);
    return l;
  }

  // Lista só de leitura (dl.kv)
  function listaKV(pares) {
    const dl = el('dl', 'kv');
    pares.forEach(([rotulo, valor]) => {
      const item = el('div', 'kv-item');
      item.append(el('dt', '', rotulo), el('dd', '', valor));
      dl.appendChild(item);
    });
    return dl;
  }

  /* ---------- EDITAR (postergação / valor extra / devolução real) ---------- */
  function openEdicao(r) {
    if (!podeEditar()) { toast('Você não tem permissão para editar solicitações.', 'err'); return; }
    editando = r;
    dlg = novaJanela('dlgEdit', `Editar solicitação ${r.du ?? ''}`);

    secao(dlg, 1, 'Solicitação', 'kv-wrap').appendChild(listaKV([
      ['DU', r.du ?? '—'], ['Tipo', tipoInfo(r.tipo).label], ['Valor', fmtBRL(r.valor)],
      ['Entrega real', fmtDate(r.dataEntregaReal)],
      ['Devolução prevista', fmtDate(r.dataDevolucaoPrevista)]
    ]));

    const real = entradaDe('input', { type: 'date' }, dia(r.dataDevolucaoReal));
    real.min = dia(r.dataEntregaReal);
    const extra = entradaDe('input', { type: 'number', min: '0', step: '0.01' }, r.valorExtra);
    const obs = entradaDe('textarea', { rows: '3' }, r.observacaoExtra);
    secao(dlg, 2, 'Valor extra e devolução real').append(
      campo('Data de devolução real', real),
      campo('Valor extra (R$)', extra),
      campo('Motivo do valor extra', obs, { col: 'c12' }));

    const atualizar = () => { dlg.info.textContent = 'Valor total: ' + fmtBRL(valorTotal({ valor: r.valor, valorExtra: extra.value })); };
    extra.addEventListener('input', atualizar);
    atualizar();

    botaoJanela(dlg, 'Cancelar', false, dlg.fechar);
    const salvar = botaoJanela(dlg, 'Salvar', true);
    const janela = dlg;
    salvar.addEventListener('click', () => salvarEdicao(janela, { real, extra, obs, salvar, mostrarErro: janela.erro }));
    dlg.abrir();
  }

  async function salvarEdicao(janela, { real, extra, obs, salvar, mostrarErro }) {
    if (!editando || !podeEditar()) return;

    const dataDevolucaoReal = real.value || null;
    const extraRaw = extra.value.trim();
    const valorExtra = extraRaw === '' ? null : Number(extraRaw);
    const observacaoExtra = obs.value.trim() || null;
    const entrega = dia(editando.dataEntregaReal);

    let erro = '';
    if (extra.validity.badInput || (valorExtra !== null && (isNaN(valorExtra) || valorExtra < 0))) {
      erro = 'Informe um valor extra válido.';
    } else if (dataDevolucaoReal && entrega && dataDevolucaoReal < entrega) {
      erro = 'A devolução real não pode ser anterior à entrega real.';
    } else if (valorExtra && !observacaoExtra) {
      erro = 'Informe o motivo do valor extra.';
    }
    mostrarErro(erro);
    if (erro) return;

    salvar.disabled = true;
    const registro = {
      ...editando,
      dataDevolucaoReal,
      valorExtra,
      observacaoExtra,
      valorTotal: valorTotal({ valor: editando.valor, valorExtra }),
      editadoEm: new Date().toISOString(),
      editadoPor: nomeUsuario(),
      _sync: false
    };
    // PUT envia o TOTAL (valor + extra). "valor" local continua o original, então não soma duas vezes.
    try {
      await api(`/api/solicitacoes/${encodeURIComponent(registro.id)}/valor`, {
        method: 'PUT',
        body: JSON.stringify({ valor: registro.valorTotal })
      });
    } catch (e) {
      mostrarErro('A API não aceitou a atualização: ' + e.message);
      salvar.disabled = false;
      return;
    }

    // Devolução real: só chama a API se foi preenchida/alterada
    if (dataDevolucaoReal && dataDevolucaoReal !== dia(editando.dataDevolucaoReal)) {
      try {
        await enviarDevolucaoReal(registro.id, dataDevolucaoReal, !!editando.dataDevolucaoReal);
      } catch (e) {
        mostrarErro('A API não aceitou a devolução real: ' + e.message);
        salvar.disabled = false;
        return;
      }
    }

    resolvidas = resolvidas.map(r => String(r.id) === String(registro.id) ? registro : r);
    saveResolvidas();
    refresh();

    const naPlanilha = await enviarParaPlanilha(registro);
    janela.fechar();
    toast(naPlanilha
      ? `Solicitação ${registro.du} atualizada e enviada para a planilha.`
      : `Solicitação ${registro.du} atualizada, mas ainda não foi para a planilha (será reenviada).`,
      naPlanilha ? 'ok' : 'err');
  }

  /* ---------- EDITAR A LINHA COMPLETA ---------- */
  // Vêm da API: aparecem na tela, mas ficam bloqueados
  const BLOQUEADOS = new Set(['du', 'site', 'equipe', 'solicitadoPor', 'tipo', 'dataNecessaria']);

  // [campo, rótulo, tipo de entrada, obrigatório]
  const CAMPOS_EDITAVEIS = [
    ['du', 'DU', 'text'], ['site', 'Site', 'text'], ['equipe', 'Equipe', 'text'],
    ['solicitadoPor', 'Solicitado por', 'text'], ['tipo', 'Tipo', 'text'],
    ['dataNecessaria', 'Data necessária', 'date'],
    ['quantidadeDias', 'Qtd. dias', 'inteiro'], ['especificacaoMetalico', 'Especificação metálico', 'text'],
    ['periodoEntrega', 'Período de entrega', 'text'],
    ['enderecoEntrega', 'Endereço de entrega', 'text'], ['responsavelRecebimento', 'Responsável pelo recebimento', 'text'],
    ['observacao', 'Observação', 'area'], ['valor', 'Valor (R$)', 'dinheiro', true], ['valorExtra', 'Valor extra (R$)', 'dinheiro'],
    ['dataEntregaReal', 'Entrega real', 'date', true], ['dataDevolucaoPrevista', 'Devolução prevista', 'date', true],
    ['dataDevolucaoReal', 'Devolução real', 'date'],
    ['observacaoExtra', 'Motivo do valor extra', 'area']
  ];
  const CAMPO = Object.fromEntries(CAMPOS_EDITAVEIS.map(c => [c[0], c]));
  const GRUPOS_EDICAO = [
    ['Dados da solicitação (da API, bloqueados)', ['du', 'site', 'equipe', 'solicitadoPor', 'tipo', 'dataNecessaria']],
    ['Detalhes da entrega', ['quantidadeDias', 'periodoEntrega', 'especificacaoMetalico', 'enderecoEntrega', 'responsavelRecebimento', 'observacao']],
    ['Valor e datas', ['valor', 'valorExtra', 'dataEntregaReal', 'dataDevolucaoPrevista', 'dataDevolucaoReal', 'observacaoExtra']]
  ];
  const LARGOS = new Set(['especificacaoMetalico', 'enderecoEntrega', 'responsavelRecebimento', 'observacao', 'observacaoExtra']);

  function openCompleta(r) {
    if (!podeEditar()) { toast('Você não tem permissão para editar solicitações.', 'err'); return; }
    const janela = novaJanela('dlgTudo', `Editar registro completo ${r.du ?? ''}`);
    janela.info.textContent = r.du ?? '';
    const entradas = {};
    let btnValor = null;
    janela.valorManual = false; // false = bloqueado (valor + extra automático)

    GRUPOS_EDICAO.forEach(([titulo, chaves], i) => {
      const grade = secao(janela, i + 1, titulo);
      chaves.forEach((k) => {
        const [, rotulo, tipo, obrigatorio] = CAMPO[k];

        // "Valor": já mostra valor + valor extra, bloqueado, com botão para desbloquear
        if (k === 'valor') {
          const inp = entradaDe('input', { type: 'number', min: '0', step: '0.01' }, valorTotal(r).toFixed(2));
          inp.style.flex = '1';
          btnValor = el('button', 'btn ghost sm');
          btnValor.type = 'button';
          const caixa = el('div');
          caixa.style.cssText = 'display:flex;gap:6px;align-items:center';
          caixa.append(inp, btnValor);
          entradas[k] = inp;
          grade.appendChild(campo('Valor (R$) — soma com o valor extra', caixa, { col: 'c6', obrigatorio: true }));
          return;
        }

        const bloqueado = BLOQUEADOS.has(k);
        let entrada;
        if (bloqueado) {
          const texto = k === 'tipo' ? tipoInfo(r[k]).label : k === 'dataNecessaria' ? fmtDate(r[k]) : r[k];
          entrada = entradaDe('input', { type: 'text' }, texto);
        } else if (tipo === 'area') {
          entrada = entradaDe('textarea', { rows: '2' }, r[k]);
        } else {
          const attrs = tipo === 'dinheiro' ? { type: 'number', min: '0', step: '0.01' }
            : tipo === 'inteiro' ? { type: 'number', min: '1', step: '1' }
            : { type: tipo };
          entrada = entradaDe('input', attrs, tipo === 'date' ? dia(r[k]) : r[k]);
        }
        entradas[k] = entrada;
        grade.appendChild(campo(rotulo, entrada, { col: LARGOS.has(k) ? 'c12' : 'c6', obrigatorio, bloqueado }));
      });
    });

    // Lógica do campo "Valor": automático (base + extra) e bloqueado, ou manual quando desbloqueado
    const valorInp = entradas.valor;
    const baseOriginal = Number(r.valor) || 0;
    const somaAtual = () => somaCentavos(baseOriginal, entradas.valorExtra.value).toFixed(2);
    const aplicarTrava = () => {
      const manual = janela.valorManual;
      valorInp.readOnly = !manual;
      valorInp.tabIndex = manual ? 0 : -1;
      valorInp.title = manual
        ? 'Valor digitado manualmente'
        : 'Calculado automaticamente: valor + valor extra (bloqueado)';
      btnValor.textContent = manual ? '🔒 Bloquear' : '🔓 Desbloquear';
      btnValor.title = manual
        ? 'Bloquear e voltar ao cálculo automático (valor + valor extra)'
        : 'Desbloquear para digitar o valor manualmente';
      if (!manual) valorInp.value = somaAtual();
    };
    btnValor.addEventListener('click', () => {
      janela.valorManual = !janela.valorManual;
      aplicarTrava();
      if (janela.valorManual) valorInp.focus();
    });
    entradas.valorExtra.addEventListener('input', () => {
      if (!janela.valorManual) valorInp.value = somaAtual();
    });
    aplicarTrava();

    botaoJanela(janela, 'Cancelar', false, janela.fechar);
    const salvar = botaoJanela(janela, 'Salvar', true);
    salvar.addEventListener('click', () => salvarCompleta(janela, r, { entradas, salvar, mostrarErro: janela.erro }));
    janela.abrir();
  }

  // Soma em centavos (a + b), aceitando string no segundo termo
  function somaCentavos(a, b) {
    return (Math.round((Number(a) || 0) * 100) + Math.round((Number(b) || 0) * 100)) / 100;
  }

  async function salvarCompleta(janela, original, { entradas, salvar, mostrarErro }) {
    if (!podeEditar()) return;

    const novo = {};
    for (const [k, rotulo, tipo, obrigatorio] of CAMPOS_EDITAVEIS) {
      if (BLOQUEADOS.has(k)) continue; // mantém exatamente o que veio da API
      if (k === 'valor') continue;     // tratado abaixo (o campo mostra valor + extra)
      const campo = entradas[k];
      const bruto = campo.value.trim();
      if (campo.validity.badInput) return mostrarErro(`Valor inválido em "${rotulo}".`);
      if (obrigatorio && !bruto) return mostrarErro(`Preencha "${rotulo}".`);
      if (bruto === '') { novo[k] = null; continue; }
      if (tipo === 'dinheiro' || tipo === 'inteiro') {
        const n = Number(bruto);
        if (isNaN(n) || n < 0 || (tipo === 'inteiro' && (!Number.isInteger(n) || n < 1))) return mostrarErro(`Valor inválido em "${rotulo}".`);
        novo[k] = n;
      } else novo[k] = bruto;
    }

    // Campo "Valor" = TOTAL (valor + extra). O valor base guardado é total − extra.
    const campoValor = entradas.valor;
    const brutoValor = campoValor.value.trim();
    if (campoValor.validity.badInput || brutoValor === '') return mostrarErro('Preencha "Valor (R$)".');
    const totalDigitado = Number(brutoValor);
    if (isNaN(totalDigitado) || totalDigitado < 0) return mostrarErro('Valor inválido em "Valor (R$)".');
    const totalFinal = Math.round(totalDigitado * 100) / 100;
    const baseCentavos = Math.round(totalFinal * 100) - Math.round((novo.valorExtra || 0) * 100);
    if (baseCentavos < 0) return mostrarErro('O valor não pode ser menor que o valor extra.');
    novo.valor = baseCentavos / 100;

    if (novo.dataDevolucaoPrevista < novo.dataEntregaReal) return mostrarErro('A devolução prevista deve ser igual ou posterior à entrega.');
    if (novo.dataDevolucaoReal && novo.dataDevolucaoReal < novo.dataEntregaReal) return mostrarErro('A devolução real não pode ser anterior à entrega real.');
    if (novo.valorExtra && !novo.observacaoExtra) return mostrarErro('Informe o motivo do valor extra.');
    mostrarErro('');
    salvar.disabled = true;

    const registro = {
      ...original,
      ...novo,
      valorTotal: totalFinal,
      editadoEm: new Date().toISOString(),
      editadoPor: nomeUsuario(),
      _sync: false
    };

    // A API só permite corrigir o valor: chama o PUT apenas se o total mudou
    if (registro.valorTotal !== valorTotal(original)) {
      try {
        await api(`/api/solicitacoes/${encodeURIComponent(registro.id)}/valor`, {
          method: 'PUT',
          body: JSON.stringify({ valor: registro.valorTotal })
        });
      } catch (e) {
        salvar.disabled = false;
        return mostrarErro('A API não aceitou a atualização: ' + e.message);
      }
    }

    // Devolução real: só chama a API se foi preenchida/alterada
    if (novo.dataDevolucaoReal && novo.dataDevolucaoReal !== dia(original.dataDevolucaoReal)) {
      try {
        await enviarDevolucaoReal(registro.id, novo.dataDevolucaoReal, !!original.dataDevolucaoReal);
      } catch (e) {
        salvar.disabled = false;
        return mostrarErro('A API não aceitou a devolução real: ' + e.message);
      }
    }

    resolvidas = resolvidas.map(r => String(r.id) === String(registro.id) ? registro : r);
    saveResolvidas();
    refresh();

    const naPlanilha = await enviarParaPlanilha(registro);
    janela.fechar();
    toast(naPlanilha
      ? `Registro ${registro.du} atualizado e enviado para a planilha.`
      : `Registro ${registro.du} atualizado, mas ainda não foi para a planilha (será reenviado).`,
      naPlanilha ? 'ok' : 'err');
  }

  /* ---------- EVENTOS ---------- */
  $('btnReload').addEventListener('click', load);
  $('fSearch').addEventListener('input', applyFilters);
  $('fTipo').addEventListener('change', applyFilters);
  $('fAte').addEventListener('change', applyFilters);
  $('fClear').addEventListener('click', () => {
    $('fSearch').value = ''; $('fTipo').value = ''; $('fAte').value = '';
    if (gridApi) gridApi.setFilterModel(null);
    applyFilters();
  });
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('mClose').addEventListener('click', closeModal);
  $('mCancel').addEventListener('click', closeModal);
  $('mSave').addEventListener('click', save);
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('[data-janela]').forEach(d => { d.hidden = true; });
    if ($('modal').hidden) return;
    if (e.key === 'Escape') closeModal();
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') save();
  });
  $('btnSidebar').addEventListener('click', () => $('sidebar').classList.toggle('collapsed'));

  /* ---------- TEMA (padrão: claro; a escolha do usuário é mantida) ---------- */
  const THEME_KEY = 'solicitacoes.tema';
  function setTheme(theme, persist) {
    $('app').setAttribute('data-theme', theme);
    document.querySelectorAll('[data-theme-btn]').forEach(b => b.classList.toggle('active', b.dataset.themeBtn === theme));
    if (persist) { try { localStorage.setItem(THEME_KEY, theme); } catch (_) {} }
  }
  let savedTheme = 'light';
  try { if (localStorage.getItem(THEME_KEY) === 'dark') savedTheme = 'dark'; } catch (_) {}
  setTheme(savedTheme, false);
  document.querySelectorAll('[data-theme-btn]').forEach(btn => {
    btn.addEventListener('click', () => setTheme(btn.dataset.themeBtn, true));
  });
  window.AUTH.pronto.then(() => {
    if (!window.AUTH.eu) return;
    initGrid();
    refresh();
    load();
    syncResolvidas();
  });
})();