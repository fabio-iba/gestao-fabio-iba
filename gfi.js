/*
 * Camada de compatibilidade: faz os painéis (feitos como Artifacts do Claude) funcionarem
 * no GitHub Pages, guardando dados na planilha do Google e arquivos no Google Drive
 * por meio do Apps Script (veja apps-script/Code.gs).
 *
 * Cada página define antes deste script:  <script>window.GFI_APP='gd'</script>
 * e carrega config.js (endereço do Apps Script).
 */
(function () {
  'use strict';
  var CFG = window.GFI_CONFIG || {};
  var API = /^https?:\/\//.test(CFG.api || '') ? CFG.api : '';
  var APP = window.GFI_APP || 'geral';
  var KEY_LS = 'gfi_chave';
  // link de visualização (#leitor=CODIGO): guarda o código e entra em modo somente leitura
  (function () {
    var m = /[#?&]leitor=([A-Za-z0-9]{10,40})/.exec((location.hash || '') + '&' + (location.search || ''));
    if (!m) return;
    try { localStorage.setItem(KEY_LS, m[1]); localStorage.setItem('gfi_leitor', '1'); } catch (e) {}
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  })();
  // link de edição (#editor=CODIGO): guarda o código e sai do modo somente leitura
  (function () {
    var m = /[#?&]editor=([A-Za-z0-9]{10,40})/.exec((location.hash || '') + '&' + (location.search || ''));
    if (!m) return;
    try { localStorage.setItem(KEY_LS, m[1]); localStorage.removeItem('gfi_leitor'); } catch (e) {}
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  })();
  var LEITOR = (function () { try { return localStorage.getItem('gfi_leitor') === '1'; } catch (e) { return false; } })();
  var LEITURA_OK = { ping: 1, listMany: 1, resultado: 1, arquivo: 1, driveSearch: 1, driveText: 1, driveDownload: 1 };
  if (LEITOR) {
    var faixa = function () {
      if (document.getElementById('gfi-leitor')) return;
      var b = document.createElement('div'); b.id = 'gfi-leitor';
      b.innerHTML = '👁 Modo visualização: você vê tudo, mas não pode editar <button type="button" style="margin-left:10px;background:#fff;color:#0F172A;border:0;border-radius:999px;padding:3px 10px;font:700 11.5px system-ui,sans-serif;cursor:pointer">Sou o coordenador</button>';
      b.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:99999;background:#0F172A;color:#fff;font:600 12.5px system-ui,sans-serif;padding:7px 8px 7px 14px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.25);opacity:.95;white-space:nowrap';
      b.querySelector('button').onclick = function () { window.GFI && GFI.entrar(); };
      document.body.appendChild(b);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', faixa); else faixa();
  }
  var POLL_MS = CFG.atualizarACada || 20000;

  function erro(code, message) { var e = new Error(message || code); e.code = code; return e; }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

  /* ---------------- chave de acesso ---------------- */
  // link do professor (gestao-docente.html#p=ID.CODIGO): acesso só às entregas dele, sem a chave
  function portal() {
    if (APP !== 'gd') return '';
    var src = (location.hash || '') + '&' + (location.search || '') + '&p=' + (lsGet('gdPortal') || '');
    var m = /[#?&]p=([\w-]+\.[a-z0-9]+)/i.exec(src);
    return m ? m[1] : '';
  }
  // página pública (ex.: Calendário Docente): quem não tem a chave só visualiza, sem pedido de senha
  var PUBLICO = !!window.GFI_PUBLICO;
  function chave() {
    var k = lsGet(KEY_LS);
    if (!k && PUBLICO) return '';
    if (!k && portal()) return '';
    while (!k) {
      k = window.prompt('Gestão Fabio Iba\n\nDigite a chave de acesso (definida no Apps Script, propriedade CHAVE).\nEla fica guardada neste navegador.');
      if (k === null) break;
      k = String(k).trim();
      if (k) lsSet(KEY_LS, k);
    }
    return k || '';
  }
  function trocarChave() { try { localStorage.removeItem(KEY_LS); } catch (e) {} location.reload(); }

  /* ---------------- chamadas ao Apps Script ----------------
   * O navegador bloqueia (CORS) a leitura direta das respostas do Apps Script.
   * Por isso: pedidos pequenos vão por JSONP (<script>); grandes vão por POST sem
   * leitura da resposta e o resultado é buscado depois por JSONP (op "resultado"). */
  var seqCb = 0;
  // Com várias contas Google logadas, o Apps Script redireciona para /macros/u/N/ e o navegador bloqueia a resposta (ORB).
  // Por isso a chamada sai primeiro por fetch SEM cookies; o <script> antigo fica como reserva.
  function viaFetch(obj) {
    var nome = '__gfiF';
    return fetch(API + '?callback=' + nome + '&q=' + encodeURIComponent(JSON.stringify(obj)), { credentials: 'omit', cache: 'no-store' })
      .then(function (r) { return r.text(); })
      .then(function (t) {
        var i = t.indexOf('('), j = t.lastIndexOf(')');
        if (t.slice(0, i).trim() !== nome || i < 0 || j < i) throw new Error('resposta inesperada');
        return JSON.parse(t.slice(i + 1, j));
      });
  }
  function jsonp(obj) {
    if (window.fetch) return viaFetch(obj).catch(function () { return jsonpScript(obj); });
    return jsonpScript(obj);
  }
  function jsonpScript(obj) {
    return new Promise(function (ok, no) {
      var nome = '__gfi' + Date.now().toString(36) + (seqCb++), s = document.createElement('script'), fim = false;
      var t = setTimeout(function () { limpar(); no(erro('server_unavailable', 'O servidor (Apps Script) não respondeu.')); }, 60000);
      function limpar() { fim = true; clearTimeout(t); try { delete window[nome]; } catch (e) { window[nome] = undefined; } if (s.parentNode) s.parentNode.removeChild(s); }
      window[nome] = function (j) { if (fim) return; limpar(); ok(j); };
      s.onerror = function () { if (fim) return; limpar(); no(erro('server_unavailable', 'Sem conexão com o servidor (Apps Script). Verifique a internet e o endereço em config.js.')); };
      s.src = API + '?callback=' + nome + '&q=' + encodeURIComponent(JSON.stringify(obj));
      (document.head || document.documentElement).appendChild(s);
    });
  }
  function esperar(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function postGrande(corpo) {
    var rid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    corpo.rid = rid;
    return fetch(API, { method: 'POST', mode: 'no-cors', credentials: 'omit', body: JSON.stringify(corpo), headers: { 'Content-Type': 'text/plain;charset=utf-8' } })
      .then(function () {
        var n = 0;
        function buscar() {
          return jsonp({ op: 'resultado', key: corpo.key, rid: rid }).then(function (j) {
            if (j && j.code === 'pending' && ++n < 80) return esperar(2000).then(buscar);
            return j;
          });
        }
        return buscar();
      });
  }
  function api(op, dados) {
    if (!API) return Promise.reject(erro('not_configured', 'Configure o endereço do Apps Script em config.js.'));
    if (LEITOR && !LEITURA_OK[op]) { aviso('Modo visualização: não é possível editar.'); return Promise.reject(erro('read_only', 'Modo visualização: não é possível editar.')); }
    var corpo = Object.assign({ op: op, key: chave(), app: APP }, dados || {});
    if (!corpo.key && portal()) corpo.portal = portal();
    var txt = JSON.stringify(corpo);
    var req = txt.length < 5000 ? jsonp(corpo) : postGrande(corpo);
    return req.then(function (j) {
        if (!j || !j.ok) {
          if (j && j.code === 'not_granted' && !corpo.portal) { try { localStorage.removeItem(KEY_LS); } catch (e) {} aviso('Chave de acesso incorreta. Recarregue a página e digite a chave de novo.'); }
          throw erro((j && j.code) || 'internal', (j && j.message) || 'Erro no servidor.');
        }
        return j.data;
      }, function (e) { console.error('GFI api', op, e); if (e && e.code) throw e; throw erro('server_unavailable', 'Sem conexão com o servidor (Apps Script).'); });
  }

  // dados lidos ANTES dos scripts da página (página inicial, calendário e chaves do navegador):
  // carregados por um <script> escrito durante a leitura do <head>, que roda antes do resto da página
  var PRE = window.GFI_PRE = { ok: false, data: null };
  window.__gfiPre = function (j) { PRE.ok = !!(j && j.ok); PRE.data = PRE.ok ? j.data : null; };
  if (API && document.readyState === 'loading') {
    var colsPre = []; if (APP === 'inicio' || APP === 'cal') colsPre.push('paginas'); if ((window.GFI_LS || []).length) colsPre.push('navegador');
    if (colsPre.length && (!PUBLICO || lsGet(KEY_LS))) {
      var urlPre = API + '?callback=__gfiPre&q=' + encodeURIComponent(JSON.stringify({ op: 'listMany', key: chave(), app: APP, cols: colsPre }));
      var feitoPre = false;
      try { // XHR síncrono não envia cookies a outro domínio: evita o bloqueio com várias contas Google
        var xp = new XMLHttpRequest(); xp.open('GET', urlPre, false); xp.send();
        var tp = xp.responseText || '', ip = tp.indexOf('('), jp = tp.lastIndexOf(')');
        if (xp.status === 200 && tp.slice(0, ip).trim() === '__gfiPre' && jp > ip) { window.__gfiPre(JSON.parse(tp.slice(ip + 1, jp))); feitoPre = true; }
      } catch (e) {}
      if (!feitoPre) document.write('<script src="' + urlPre + '"><\/script>');
    }
  }
  function apiSync(op, dados) { return PRE.ok ? PRE.data : null; }

  function aviso(msg) {
    var id = 'gfi-aviso', el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div'); el.id = id;
      el.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;background:#B92F26;color:#fff;padding:10px 16px;border-radius:10px;font:600 14px Arial,sans-serif;max-width:calc(100vw - 32px);box-shadow:0 8px 24px rgba(0,0,0,.25)';
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = msg; el.hidden = false;
    clearTimeout(el._t); el._t = setTimeout(function () { el.hidden = true; }, 9000);
  }

  /* ---------------- banco (planilha), mesma forma do db do Claude ---------------- */
  var cache = {}, ouvintes = {}, pendentes = {}, agendado = null, timer = null, escritasEmCurso = 0;

  function snapshot(col) {
    var m = cache[col] || {}, ids = Object.keys(m).sort();
    var docs = ids.map(function (id) { var d = m[id]; return { id: id, exists: true, data: function () { return clone(d); } }; });
    return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (f) { docs.forEach(f); } };
  }
  function avisar(col) { (ouvintes[col] || []).forEach(function (o) { try { o.cb(snapshot(col)); } catch (e) { console.error(e); } }); }

  function carregar(cols) {
    return api('listMany', { cols: cols }).then(function (res) {
      cols.forEach(function (col) {
        var m = {};
        (res[col] || []).forEach(function (d) { m[d.id] = d.data; });
        var antes = JSON.stringify(cache[col] || null), depois = JSON.stringify(m);
        cache[col] = m;
        if (antes !== depois || !ouvintes[col].primeira) { ouvintes[col].primeira = true; avisar(col); }
      });
    });
  }
  function agendarCarga(col) {
    pendentes[col] = 1;
    if (agendado) return;
    agendado = setTimeout(function () {
      var cols = Object.keys(pendentes); pendentes = {}; agendado = null;
      carregar(cols).catch(function (e) { cols.forEach(function (c) { (ouvintes[c] || []).forEach(function (o) { if (o.err) o.err(e); }); }); aviso(e.message); });
      if (!timer) timer = setInterval(function () {
        if (document.hidden || escritasEmCurso) return;
        carregar(Object.keys(ouvintes)).catch(function () {});
      }, POLL_MS);
    }, 0);
  }

  function partes(path) { var p = String(path).split('/'); return { col: p.slice(0, -1).join('/'), id: p[p.length - 1] }; }
  function novoId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }

  function aplicarLocal(col, id, op, data) {
    cache[col] = cache[col] || {};
    if (op === 'delete') delete cache[col][id];
    else if (op === 'set') cache[col][id] = clone(data);
    else {
      var alvo = cache[col][id] = cache[col][id] || {};
      Object.keys(data).forEach(function (k) {
        var ps = k.split('.'), o = alvo;
        for (var i = 0; i < ps.length - 1; i++) { if (typeof o[ps[i]] !== 'object' || o[ps[i]] === null) o[ps[i]] = {}; o = o[ps[i]]; }
        var v = data[k], u = ps[ps.length - 1];
        if (v && typeof v === 'object' && v.__delete__) delete o[u]; else o[u] = clone(v);
      });
    }
  }

  function docRef(col, id) {
    function escrever(op, data) {
      var antes = clone((cache[col] || {})[id]);
      aplicarLocal(col, id, op, data);
      if (ouvintes[col]) avisar(col);
      escritasEmCurso++;
      return api(op, { col: col, id: id, data: data }).then(function () { escritasEmCurso--; },
        function (e) {
          escritasEmCurso--;
          cache[col] = cache[col] || {};
          if (antes === undefined) delete cache[col][id]; else cache[col][id] = antes;
          if (ouvintes[col]) avisar(col);
          throw e;
        });
    }
    return {
      id: id, path: col + '/' + id,
      set: function (data) { return escrever('set', data || {}); },
      update: function (data) { return escrever('update', data || {}); },
      delete: function () { return escrever('delete'); },
      get: function () {
        var p = ouvintes[col] && cache[col] ? Promise.resolve() : carregar([col]).catch(function () {});
        return p.then(function () { var d = (cache[col] || {})[id]; return { id: id, exists: d !== undefined, data: function () { return clone(d); } }; });
      }
    };
  }

  var db = {
    collection: function (col) {
      return {
        doc: function (id) { return docRef(col, id || novoId()); },
        onSnapshot: function (cb, err) {
          var lista = ouvintes[col] = ouvintes[col] || [];
          var o = { cb: cb, err: err }; lista.push(o);
          if (cache[col] && lista.primeira) setTimeout(function () { cb(snapshot(col)); }, 0); else agendarCarga(col);
          return function () { var i = lista.indexOf(o); if (i >= 0) lista.splice(i, 1); };
        },
        get: function () { return carregar([col]).then(function () { return snapshot(col); }); },
        add: function (data) { var r = docRef(col, novoId()); return r.set(data).then(function () { return r; }); }
      };
    },
    doc: function (path) { var p = partes(path); return docRef(p.col, p.id); }
  };

  /* ---------------- usuário: o site é só do coordenador ---------------- */
  var user = {
    me: function () { return Promise.resolve({ id: 'coordenador', name: CFG.nome || 'Fabio Iba', isOwner: true }); },
    isOwner: function () { return Promise.resolve(true); },
    canEdit: function () { if (!PUBLICO) return Promise.resolve(true); if (!lsGet(KEY_LS)) return Promise.resolve(false); return api('ping').then(function () { return true; }, function () { return false; }); },
    can: function () { return Promise.resolve(true); }
  };

  /* ---------------- downloads ---------------- */
  var downloads = {
    save: function (o) {
      o = o || {};
      var data = o.data, blob = data instanceof Blob ? data : new Blob([data], { type: o.mimeType || o.type || 'application/octet-stream' });
      var u = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = u; a.download = o.filename || 'arquivo'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 30000);
      return Promise.resolve({ saved: true });
    }
  };

  /* ---------------- arquivos no Drive ---------------- */
  function base64DeBlob(b) {
    return new Promise(function (ok, no) {
      var r = new FileReader();
      r.onload = function () { ok(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { no(erro('invalid_argument', 'Não consegui ler o arquivo.')); };
      r.readAsDataURL(b);
    });
  }
  function bytesDeBase64(s) { var bin = atob(s), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  var assets = {
    upload: function (blob, opts) {
      if (!(blob instanceof Blob)) blob = new Blob([blob]);
      if (blob.size > 25 * 1024 * 1024) return Promise.reject(erro('too_large', 'Arquivo acima de 25 MB.'));
      return base64DeBlob(blob).then(function (b64) {
        var nome = (opts && opts.name) || blob.name || (APP + '_' + novoId() + (/jpeg/.test(blob.type) ? '.jpg' : /png/.test(blob.type) ? '.png' : /pdf/.test(blob.type) ? '.pdf' : ''));
        return api('upload', { name: nome, mime: blob.type, base64: b64 });
      }).then(function (r) { return { id: r.id, url: imgUrl(r.id), name: r.name, size: r.size }; });
    }
  };
  function imgUrl(id) { return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w2000'; }

  // fetch de arquivos do Drive (bytes) passa pelo Apps Script, que tem acesso à pasta
  var fetchOrig = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var m = /^https:\/\/drive\.google\.com\/(?:thumbnail\?id=|file\/d\/|uc\?(?:export=\w+&)?id=)([\w-]+)/.exec(url);
    if (m) return api('arquivo', { id: decodeURIComponent(m[1]) }).then(function (r) { return new Response(bytesDeBase64(r.base64), { status: 200, headers: { 'Content-Type': r.mime } }); });
    return fetchOrig(input, init);
  };

  /* ---------------- Google Drive (substitui o conector do Claude) ---------------- */
  var mcp = {
    callTool: function (server, tool, args) {
      args = args || {};
      if (tool === 'search_files') return api('driveSearch', { query: args.query, pageSize: args.pageSize }).then(function (r) { return { payload: r }; });
      if (tool === 'download_file_content') return api('driveDownload', { fileId: args.fileId, exportMimeType: args.exportMimeType }).then(function (r) { return { payload: r }; });
      if (tool === 'read_file_content') return api('driveText', { fileId: args.fileId }).then(function (t) { return { payload: { fileContent: t } }; });
      return Promise.reject(erro('tool_error', 'Ferramenta não disponível fora do Claude: ' + tool));
    }
  };

  /* ---------------- IA (opcional: API da Anthropic pelo Apps Script) ---------------- */
  // escapa quebras de linha/tabs cruas dentro de strings e fecha estruturas abertas (resposta cortada)
  function consertarJson(s) {
    var o = '', dentro = false, esc = false, pilha = [];
    for (var k = 0; k < s.length; k++) {
      var c = s[k];
      if (dentro) {
        if (esc) { o += c; esc = false; continue; }
        if (c === '\\') { o += c; esc = true; continue; }
        if (c === '"') { dentro = false; o += c; continue; }
        if (c === '\n') { o += '\\n'; continue; }
        if (c === '\r') { continue; }
        if (c === '\t') { o += '\\t'; continue; }
        o += c; continue;
      }
      if (c === '"') dentro = true;
      else if (c === '{' || c === '[') pilha.push(c === '{' ? '}' : ']');
      else if (c === '}' || c === ']') pilha.pop();
      o += c;
    }
    if (dentro) o += '"';
    o = o.replace(/,\s*$/, '');
    while (pilha.length) o += pilha.pop();
    return o;
  }
  function extrairJson(t) {
    t = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try { return JSON.parse(t); } catch (e) {}
    var i = t.indexOf('{'), j = t.lastIndexOf('}');
    if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch (e) {} }
    if (i >= 0) { try { return JSON.parse(consertarJson(t.slice(i, j > i ? j + 1 : undefined))); } catch (e) {} }
    throw erro('invalid_json', 'A resposta da IA veio fora do formato esperado.');
  }
  var sample = {
    text: function (prompt, o) { return api('ia', { prompt: String(prompt), max: o && o.maxTokens }); },
    json: function (prompt, o) { return api('ia', { prompt: String(prompt) + '\n\nResponda somente com JSON válido, sem texto antes ou depois.', max: (o && o.maxTokens) || 16000 }).then(extrairJson); }
  };

  /* ---------------- páginas que guardam os próprios dados (início e calendário) ---------------- */
  var artifact = {
    publish: function (html) {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var s = doc.querySelector('script[type="application/json"][id]');
      if (!s) return Promise.reject(erro('invalid_argument', 'Dados da página não encontrados.'));
      var dados = JSON.parse(s.textContent);
      return db.doc('paginas/' + s.id).set({ json: JSON.stringify(dados) }).then(function () {
        if (APP === 'inicio') setTimeout(function () { location.reload(); }, 800);
      });
    }
  };
  // dados salvos da página (carregados antes dos scripts dela)
  window.GFI_DADOS_PAGINA = function (idScript) {
    var r = apiSync('listMany', { cols: ['paginas'] });
    var d = r && (r.paginas || []).filter(function (x) { return x.id === idScript; })[0];
    if (d && d.data && d.data.json) { try { return JSON.parse(d.data.json); } catch (e) {} }
    return null;
  };

  // chaves do navegador que a página usa como "banco" (histórico da Validação, checklist do Roteiro):
  // passam a ser guardadas na planilha, para valer em qualquer computador
  var LS = window.GFI_LS || [];
  if (LS.length && API) {
    var setOrig = Storage.prototype.setItem, rmOrig = Storage.prototype.removeItem;
    // os valores guardados chegam pelo <script> pré-carregado, que roda logo depois deste arquivo
    var preOrig = window.__gfiPre;
    window.__gfiPre = function (j) {
      preOrig(j);
      var r0 = PRE.data;
      ((r0 && r0.navegador) || []).forEach(function (d) { if (LS.indexOf(d.id) >= 0 && d.data && typeof d.data.v === 'string') { try { setOrig.call(localStorage, d.id, d.data.v); } catch (e) {} } });
    };
    Storage.prototype.setItem = function (k, v) {
      setOrig.call(this, k, v);
      if (this === localStorage && !LEITOR && LS.indexOf(k) >= 0) db.doc('navegador/' + k).set({ v: String(v) }).catch(function (e) { aviso('Não foi possível salvar na planilha: ' + e.message); });
    };
    Storage.prototype.removeItem = function (k) {
      rmOrig.call(this, k);
      if (this === localStorage && !LEITOR && LS.indexOf(k) >= 0) db.doc('navegador/' + k).delete().catch(function () {});
    };
  }

  var CAPS = { db: db, user: user, downloads: downloads, assets: assets, mcp: mcp, sample: sample, artifact: artifact };
  window.claude = window.claude || {};
  window.claude.use = function (nome) { return Promise.resolve(CAPS[nome] || null); };
  // coordenador entra para editar uma página pública
  function entrar() { var k = window.prompt('Chave de acesso do coordenador (propriedade CHAVE do Apps Script):'); if (k && String(k).trim()) { lsSet(KEY_LS, String(k).trim()); try { localStorage.removeItem('gfi_leitor'); } catch (e) {} location.reload(); } }
  function sair() { try { localStorage.removeItem(KEY_LS); localStorage.removeItem('gfi_leitor'); } catch (e) {} location.reload(); }
  if (/#link-editor/.test(location.hash || '') && !LEITOR) {
    setTimeout(function () {
      api('linkEditor', {}).then(function (t) {
        var u = location.origin + location.pathname + '#editor=' + t;
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:99999;display:grid;place-items:center;font:14px system-ui,sans-serif';
        d.innerHTML = '<div style="background:#fff;border-radius:16px;padding:22px;max-width:560px;width:92%"><b style="font-size:16px">Link de edição</b><p style="color:#475569">Envie este link para quem deve editar a Gestão das Entregas e a Gestão Docente. Quem abrir verá os mesmos dados que você e poderá alterar, sem acesso aos outros painéis.</p><input readonly style="width:100%;padding:10px;border:1px solid #CBD5E1;border-radius:10px;font:13px monospace"><div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button data-c style="border:0;background:#0F6E7A;color:#fff;border-radius:999px;padding:8px 16px;font-weight:700;cursor:pointer">Copiar</button><button data-f style="border:1px solid #CBD5E1;background:#fff;border-radius:999px;padding:8px 16px;font-weight:700;cursor:pointer">Fechar</button></div></div>';
        d.querySelector('input').value = u;
        d.querySelector('[data-c]').onclick = function () { var i = d.querySelector('input'); i.select(); try { navigator.clipboard.writeText(u); } catch (e) { document.execCommand('copy'); } this.textContent = 'Copiado!'; };
        d.querySelector('[data-f]').onclick = function () { d.remove(); try { history.replaceState(null, '', location.pathname); } catch (e) {} };
        document.body.appendChild(d);
      }).catch(function (e) { alert('Não foi possível gerar o link: ' + (e && e.message)); });
    }, 1200);
  }
  function atualizar() {
    var cols = Object.keys(ouvintes);
    return (cols.length ? carregar(cols) : Promise.resolve());
  }
  document.addEventListener('DOMContentLoaded', function () {
    if (window.GFI_SEM_ATUALIZAR) return;
    var st = document.createElement('style');
    st.textContent = '#gfiAtualizar{position:fixed;right:16px;bottom:16px;z-index:9990;display:flex;align-items:center;gap:6px;border:1px solid #CBD5E1;background:#fff;color:#0F6E7A;border-radius:999px;padding:8px 14px;font:700 13px system-ui,sans-serif;box-shadow:0 4px 14px rgba(15,23,42,.12);cursor:pointer}#gfiAtualizar:hover{background:#F0FDFA}#gfiAtualizar.gira svg{animation:gfiGira .8s linear infinite}@keyframes gfiGira{to{transform:rotate(360deg)}}@media print{#gfiAtualizar{display:none}}';
    document.head.appendChild(st);
    var b = document.createElement('button');
    b.id = 'gfiAtualizar'; b.type = 'button'; b.title = 'Buscar os dados mais recentes da planilha';
    b.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>Atualizar</span>';
    b.onclick = function () {
      if (b.classList.contains('gira')) return;
      b.classList.add('gira'); b.lastChild.textContent = 'Atualizando...';
      atualizar().then(function () { b.lastChild.textContent = 'Atualizado ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); },
        function (e) { b.lastChild.textContent = 'Falhou, tente de novo'; aviso(e && e.message || 'Falha ao atualizar'); })
        .then(function () { b.classList.remove('gira'); setTimeout(function () { b.lastChild.textContent = 'Atualizar'; }, 4000); });
    };
    document.body.appendChild(b);
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && Object.keys(ouvintes).length && !escritasEmCurso) carregar(Object.keys(ouvintes)).catch(function () {}); });
  window.GFI = { atualizar: atualizar, entrar: entrar, sair: sair, temChave: function () { return !!lsGet(KEY_LS); }, leitor: function () { return LEITOR; }, api: api, trocarChave: trocarChave, imgUrl: imgUrl, db: db };
})();

/* Botão "casa" de todos os painéis leva à página inicial (index.html) */
(function () {
  if (/(^|\/)(index\.html)?$/.test(location.pathname)) return;
  if (window.GFI_APP === 'isis' || window.GFI_APP === 'bruno') return; // cópia da Ísis: a casa volta à visão geral do próprio painel
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-act="home"],#btnInicio,a.btn-home,.btn-home:not([data-act])');
    if (!b) return;
    if (window.GFI_PUBLICO && !(window.GFI && GFI.temChave && GFI.temChave())) return; // membro de projeto sem chave: mantém o comportamento
    e.preventDefault(); e.stopImmediatePropagation();
    location.href = 'index.html';
  }, true);
  document.addEventListener('DOMContentLoaded', function () {
    [].forEach.call(document.querySelectorAll('[data-act="home"],#btnInicio,a.btn-home,.btn-home:not([data-act])'), function (b) { b.title = 'Página inicial'; b.setAttribute('aria-label', 'Página inicial'); });
  });
})();
