/**
 * Backend dos painéis "Gestão Fabio Iba" (GitHub Pages).
 * Os dados ficam nesta planilha (uma aba por coleção) e os arquivos na pasta do Drive.
 *
 * Propriedades do script (Configurações do projeto > Propriedades do script):
 *   CHAVE           (obrigatória) senha de acesso digitada no site na primeira vez
 *   PASTA_ASSETS    (opcional) ID da pasta do Drive dos arquivos; padrão: "Arquivos dos painéis"
 *   ANTHROPIC_KEY   (opcional) chave da API da Anthropic, para as funções de IA
 *   ANTHROPIC_MODEL (opcional) modelo da API (padrão: claude-sonnet-4-5)
 */

var PROPS = PropertiesService.getScriptProperties();

function doGet(e) {
  var p = (e && e.parameter) || {}, cb = p.callback;
  var req = {}; try { req = p.q ? JSON.parse(p.q) : {}; } catch (err) { return responder({ ok: false, code: 'invalid_argument', message: 'Pedido mal formado.' }, cb); }
  var res;
  if (req.op === 'resultado') {
    // resultado de um pedido grande enviado antes por POST (rid)
    var pm = /^([\w-]+)\.([a-z0-9]+)$/i.exec(String(req.portal || ''));
    if (req.key !== PROPS.getProperty('CHAVE') && !(req.key && (req.key === tokenCopia('leitor') || req.key === tokenCopia('editor') || Object.keys(COPIAS).some(function (c) { return req.key === tokenCopia(c); }))) && !(pm && codProf(pm[1]) === pm[2].toLowerCase())) res = { ok: false, code: 'not_granted', message: 'Chave de acesso incorreta.' };
    else { var t = CacheService.getScriptCache().get('rid_' + req.rid); res = t ? JSON.parse(t) : { ok: false, code: 'pending', message: 'Aguardando.' }; }
  } else res = tratar(req);
  return responder(res, cb);
}

function doPost(e) {
  var req = {};
  try { req = JSON.parse(e.postData.contents); } catch (err) { return responder({ ok: false, code: 'invalid_argument', message: 'Pedido mal formado.' }); }
  var res = tratar(req);
  if (req.rid) { var t = JSON.stringify(res); if (t.length < 95000) CacheService.getScriptCache().put('rid_' + req.rid, t, 600); }
  return responder(res);
}

// com "callback" responde em JSONP (lido por <script>, sem bloqueio de CORS)
function responder(obj, cb) {
  var txt = JSON.stringify(obj);
  if (cb && /^[\w.$]{1,80}$/.test(cb)) return ContentService.createTextOutput(cb + '(' + txt + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(txt).setMimeType(ContentService.MimeType.JSON);
}

function tratar(req) {
  try {
    var chave = PROPS.getProperty('CHAVE');
    if (!chave) return { ok: false, code: 'not_configured', message: 'Defina a propriedade CHAVE no Apps Script.' };
    if (req.key !== chave) {
      if (req.key && req.key === tokenCopia('leitor')) return tratarLeitor(req);
      if (req.key && req.key === tokenCopia('editor')) return tratarEditor(req, chave);
      var copia = acessoCopia(req);
      if (copia) return copia;
      if (req.op === 'entrarProjeto') return entrarProjeto(req);
      if (req.membro) return tratarMembro(req);
      if (req.portal) return tratarPortal(req);
      return { ok: false, code: 'not_granted', message: 'Chave de acesso incorreta.' };
    }
    // proteção: nunca gravar a chave de acesso como conteúdo (ex.: nome de projeto preenchido pelo navegador)
    if (req.op === 'set' && req.data && JSON.stringify(req.data).indexOf(chave) >= 0) return { ok: false, code: 'invalid_argument', message: 'O texto digitado é a chave de acesso. Use outro nome.' };
    var op = req.op;
    if (op === 'ping') return { ok: true };
    if (op === 'linkLeitor') return { ok: true, data: tokenCopia('leitor') };
    if (op === 'linkEditor') return { ok: true, data: tokenCopia('editor') };
    if (op === 'linkCopia') { if (!COPIAS[req.copia]) return { ok: false, code: 'invalid_argument', message: 'Cópia desconhecida.' }; return { ok: true, data: tokenCopia(req.copia) }; }
    // escolhas enviadas pelo link do professor, mesmo quando o navegador já tem a chave da coordenação
    if (op === 'escolhas') {
      var pe = /^([\w-]+)\.([a-z0-9]+)$/i.exec(String(req.portal || req.pid || ''));
      if (!pe || codProf(pe[1]) !== pe[2].toLowerCase()) return { ok: false, code: 'invalid_argument', message: 'Link do professor inválido.' };
      return comTrava(function () { return { ok: true, data: salvarEscolhas(pe[1], req.lista || [], req.obs || '', req.dias || []) }; });
    }
    if (op === 'listMany') { if (COPIAS[req.app]) clonarSeVazio(req.app); return { ok: true, data: listMany(req.app, req.cols || []) }; }
    if (op === 'set' || op === 'update' || op === 'delete') return comTrava(function () { return { ok: true, data: gravar(req) }; });
    if (op === 'batch') return comTrava(function () { (req.ops || []).forEach(gravar); return { ok: true }; });
    if (op === 'upload') return { ok: true, data: upload(req) };
    if (op === 'arquivo') return { ok: true, data: baixarArquivo(req.id) };
    if (op === 'driveSearch') return { ok: true, data: driveSearch(req.query, req.pageSize) };
    if (op === 'driveDownload') return { ok: true, data: driveDownload(req.fileId, req.exportMimeType) };
    if (op === 'driveText') return { ok: true, data: driveText(req.fileId) };
    if (op === 'ia') return { ok: true, data: ia(req.prompt, req.max) };
    return { ok: false, code: 'invalid_argument', message: 'Operação desconhecida: ' + op };
  } catch (err) {
    return { ok: false, code: err.code || 'internal', message: String(err.message || err) };
  }
}

/* ---------- link do professor: lê as entregas e marca "Entreguei", sem a chave ---------- */
function codProf(pid) {
  var s = String(pid) + '|gd-entregas', x = 7;
  for (var i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0;
  return x.toString(36).slice(-5);
}
// ---------- Projetos: link de cada membro da equipe (ver e conversar no chat do projeto) ----------
function codMembro(proj, mid) {
  var s = String(proj) + '|' + String(mid) + '|proj-membro', x = 11;
  for (var i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0;
  return x.toString(36).slice(-6);
}
// quem abre o link geral do projeto entra informando o e-mail cadastrado na equipe
function entrarProjeto(req) {
  var proj = String(req.proj || ''), em = String(req.email || '').trim().toLowerCase();
  var p = listMany('proj', ['projetos']).projetos.filter(function (d) { return d.id === proj; })[0];
  if (!p || !em) return { ok: false, code: 'not_found', message: 'Projeto ou e-mail não encontrado.' };
  var todos = ((p.data && p.data.equipe) || []).concat(p.data && p.data.coordenador ? [p.data.coordenador] : []).concat([{ id: 'tutora', nome: 'Nayara Emi Shimada', email: 'nayara.shimada@unicesumar.edu.br' }]);
  var m = todos.filter(function (x) { return x && x.id && String(x.email || '').trim().toLowerCase() === em; })[0];
  if (!m) return { ok: false, code: 'not_found', message: 'Este e-mail não está na equipe do projeto. Fale com a coordenação.' };
  return { ok: true, data: { token: proj + '.' + m.id + '.' + codMembro(proj, m.id), nome: m.nome } };
}
function tratarMembro(req) {
  var m = /^([\w-]+)\.([\w-]+)\.([a-z0-9]+)$/i.exec(String(req.membro || ''));
  if (!m || codMembro(m[1], m[2]) !== m[3].toLowerCase()) return { ok: false, code: 'not_granted', message: 'Link do membro inválido.' };
  var proj = m[1], mid = m[2];
  var p = listMany('proj', ['projetos']).projetos.filter(function (d) { return d.id === proj; })[0];
  if (!p) return { ok: false, code: 'not_found', message: 'Projeto não encontrado.' };
  var membro = ((p.data && p.data.equipe) || []).concat(p.data && p.data.coordenador ? [p.data.coordenador] : []).concat([{ id: 'tutora', nome: 'Nayara Emi Shimada', email: 'nayara.shimada@unicesumar.edu.br', funcao: 'Tutora' }]).filter(function (x) { return x && x.id === mid; })[0];
  if (!membro) return { ok: false, code: 'not_granted', message: 'Este link não pertence mais à equipe do projeto.' };
  if (req.op === 'ping') return { ok: true, data: { membro: membro } };
  if (req.op === 'listMany') {
    var r = listMany('proj', ['projetos', 'edicoes', 'chat', 'eventos']);
    return { ok: true, data: {
      projetos: [p],
      eventos: r.eventos.filter(function (d) { return d.data && d.data.projetoId === proj; }),
      edicoes: r.edicoes.filter(function (d) { return d.data && d.data.projetoId === proj; }),
      chat: r.chat.filter(function (d) { return d.data && d.data.projetoId === proj; }).slice(-400)
    } };
  }
  if (req.op === 'chat') {
    var txt = String(req.texto || '').trim().slice(0, 2000);
    if (!txt) return { ok: false, code: 'invalid_argument', message: 'Mensagem vazia.' };
    var id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    return comTrava(function () { gravar({ op: 'set', app: 'proj', col: 'chat', id: id, data: { projetoId: proj, autorId: mid, autor: membro.nome || '', texto: txt, em: new Date().toISOString(), registro: !!req.registro } }); return { ok: true, data: { id: id } }; });
  }
  if (req.op === 'evento') {
    // membros podem agendar e editar reuniões do próprio projeto (sempre ligadas a uma edição)
    var d = req.data || {}, eid = String(req.id || '');
    if (!/^[\w-]{3,40}$/.test(eid) || !d.edicaoId || !d.data) return { ok: false, code: 'invalid_argument', message: 'Agendamento incompleto.' };
    var atual = listMany('proj', ['eventos']).eventos.filter(function (x) { return x.id === eid; })[0];
    if (atual && atual.data && atual.data.projetoId !== proj) return { ok: false, code: 'not_granted', message: 'Agendamento de outro projeto.' };
    var campos = {}; ['edicaoId', 'tipo', 'titulo', 'data', 'hora', 'fim', 'local', 'pauta', 'participantes', 'teamsEm'].forEach(function (k) { if (k in d) campos[k] = d[k]; });
    var novo = Object.assign({}, atual ? atual.data : {}, campos, { projetoId: proj, atualizadoEm: new Date().toISOString() });
    if (!atual) { novo.criadoPor = membro.nome || mid; novo.criadoEm = novo.atualizadoEm; }
    return comTrava(function () { gravar({ op: 'set', app: 'proj', col: 'eventos', id: eid, data: novo }); return { ok: true, data: novo }; });
  }
  if (req.op === 'edicao') {
    // membros podem cadastrar um novo episódio do próprio projeto (edição de existentes fica com o sponsor)
    var de = req.data || {}, edid = String(req.id || '');
    if (!/^[\w-]{3,40}$/.test(edid) || !String(de.titulo || '').trim()) return { ok: false, code: 'invalid_argument', message: 'Informe o título do episódio.' };
    var jaExiste = listMany('proj', ['edicoes']).edicoes.filter(function (x) { return x.id === edid; })[0];
    if (jaExiste) {
      // em episódio existente o membro só completa título e tema (ao agendar reuniões)
      if (!jaExiste.data || jaExiste.data.projetoId !== proj) return { ok: false, code: 'not_granted', message: 'Episódio de outro projeto.' };
      var upd = Object.assign({}, jaExiste.data, { atualizadoEm: new Date().toISOString() });
      if ('titulo' in de) upd.titulo = String(de.titulo).slice(0, 200);
      if ('tema' in de) upd.tema = String(de.tema).slice(0, 300);
      return comTrava(function () { gravar({ op: 'set', app: 'proj', col: 'edicoes', id: edid, data: upd }); return { ok: true, data: upd }; });
    }
    var ce = {}; ['numero', 'titulo', 'tema', 'convidados', 'dataGravacao', 'dataPublicacao', 'status', 'link', 'obs', 'equipe'].forEach(function (k) { if (k in de) ce[k] = de[k]; });
    var agora = new Date().toISOString();
    var nova = Object.assign(ce, { projetoId: proj, criadoPor: membro.nome || mid, criadoEm: agora, atualizadoEm: agora });
    return comTrava(function () { gravar({ op: 'set', app: 'proj', col: 'edicoes', id: edid, data: nova }); return { ok: true, data: nova }; });
  }
  return { ok: false, code: 'not_granted', message: 'Operação não permitida pelo link do membro.' };
}

function tratarPortal(req) {
  var m = /^([\w-]+)\.([a-z0-9]+)$/i.exec(String(req.portal || ''));
  if (!m || codProf(m[1]) !== m[2].toLowerCase() || ['gd', 'bruno'].indexOf(req.app) < 0) return { ok: false, code: 'not_granted', message: 'Código do professor inválido.' };
  var pid = m[1], op = req.op, A = req.app;
  if (op === 'ping') return { ok: true };
  if (op === 'listMany') {
    var cols = (req.cols || []).filter(function (c) { return ['disciplinas', 'pessoas', 'entregas', 'confirmacoes', 'cursos', 'habilitacoes', 'escolhas', 'horarios'].indexOf(c) >= 0; });
    var r = listMany(A, cols);
    if (r.pessoas) r.pessoas = r.pessoas.filter(function (d) { return d.id === pid; });
    if (r.confirmacoes) r.confirmacoes = r.confirmacoes.filter(function (d) { return d.data && d.data.professorId === pid; });
    if (r.escolhas) r.escolhas = r.escolhas.filter(function (d) { return d.id === pid; });
    if (r.horarios) r.horarios = r.horarios.filter(function (d) { return d.id === pid || d.id.indexOf(pid + '-') === 0; });
    // das habilitações, o link só recebe as disciplinas fixas (para travar as de outros professores)
    if (r.habilitacoes) {
      var nomes = {}; listMany(A, ['pessoas']).pessoas.forEach(function (p) { nomes[p.id] = (p.data && p.data.nome) || p.id; });
      r.habilitacoes = r.habilitacoes.map(function (d) { var f = (d.data && d.data.fixas) || {}; return { id: d.id, data: { nome: nomes[d.id] || d.id, fixas: { ead: f.ead || [], estendida: f.estendida || [] } } }; });
    }
    return { ok: true, data: r };
  }
  if (op === 'horario') {
    // mediador informa a própria jornada (só grava no próprio cadastro)
    var h = req.data || {}, anoH = '2027', limpo = { ano: anoH, modalidade: ['EAD 40', 'EAD 20', 'Regente 40', 'Regente 20', 'Regente 12'].indexOf(String(h.modalidade || '')) >= 0 ? String(h.modalidade) : '', carga: String(h.carga || '').slice(0, 10), dias: {}, outros: [], obs: String(h.obs || '').slice(0, 500), atualizadoEm: new Date().toISOString() };
    var HR = function (x) { x = String(x || ''); return /^\d{2}:\d{2}$/.test(x) ? x : ''; };
    ['seg', 'ter', 'qua', 'qui', 'sex'].forEach(function (d) { var v = (h.dias || {})[d] || {}; limpo.dias[d] = { entrada: HR(v.entrada), almoco: HR(v.almoco), retorno: HR(v.retorno), saida: HR(v.saida) }; if (v.periodos) limpo.dias[d].periodos = { manha: !!v.periodos.manha, tarde: !!v.periodos.tarde, noite: !!v.periodos.noite };
      if (d === 'qua') { limpo.dias.qua.noiteInicio = HR(v.noiteInicio); limpo.dias.qua.noiteFim = HR(v.noiteFim); } });
    (h.outros || []).slice(0, 6).forEach(function (o) { limpo.outros.push({ local: String(o.local || '').slice(0, 120), dias: (o.dias || []).filter(function (d) { return ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'].indexOf(d) >= 0; }), inicio: HR(o.inicio), fim: HR(o.fim) }); });
    limpo.enviado = true;
    return comTrava(function () {
      var ja = listMany(A, ['horarios']).horarios.filter(function (d) { return d.id === pid + '-' + anoH; })[0];
      if (ja && ja.data && ja.data.enviado) return { ok: false, code: 'invalid_argument', message: 'O horário de ' + anoH + ' já foi enviado. Para alterar, fale com a coordenação.' };
      return { ok: true, data: gravar({ app: A, col: 'horarios', id: pid + '-' + anoH, op: 'set', data: limpo }) };
    });
  }
  if (op === 'medDados') {
    // link do mediador: disciplinas em que ele está alocado e os checks da mediação
    var g = listMany(A, ['disciplinas', 'alocacoes', 'cursos', 'gradeEntregas', 'pessoas']), minhas = {};
    g.alocacoes = g.alocacoes.filter(function (a) { return a.data && (a.data.mediadorIds || []).indexOf(pid) >= 0; });
    g.alocacoes.forEach(function (a) { minhas[a.data.disciplinaId] = 1; });
    var profs = {}; listMany(A, ['alocacoes']).alocacoes.forEach(function (a) { if (a.data && minhas[a.data.disciplinaId] && a.data.professorId) profs[a.data.professorId] = 1; });
    g.pessoas = g.pessoas.filter(function (p) { return p.id === pid || profs[p.id]; }).map(function (p) { return { id: p.id, data: { nome: p.data.nome, papel: p.data.papel } }; });
    g.alocacoesTodas = listMany(A, ['alocacoes']).alocacoes.filter(function (a) { return a.data && minhas[a.data.disciplinaId]; });
    g.checks = listMany('gdoc', ['checks']).checks;
    return { ok: true, data: g };
  }
  if (op === 'medMarcar') {
    // marca atividades como feitas (definitivo pelo link: não desmarca)
    var turma = String(req.turma || ''), ks = (req.itens || []).map(String).filter(function (k) { return /^[\w-]{2,40}$/.test(k); }).slice(0, 80);
    var modulo = String(req.modulo || ''), anoM = /^\d{4}$/.test(String(req.ano)) ? String(req.ano) : '2027';
    if (!ks.length || !/^Módulo \d+$/.test(modulo)) return { ok: false, code: 'invalid_argument', message: 'Nada para registrar.' };
    var nrm = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); };
    var dsAll = {}; listMany(A, ['disciplinas']).disciplinas.forEach(function (d) { dsAll[d.id] = d.data || {}; });
    var raizS = function (d) { var v = {}; while (d && d.sinergiaCom && dsAll[d.sinergiaCom] && !v[d.sinergiaCom]) { v[d.sinergiaCom] = 1; d = dsAll[d.sinergiaCom]; } return d; };
    var sin = function (d) { d = raizS(d); return [nrm(d.nome).replace(/[^a-z0-9]/g, ''), d.modulo || '', d.ordem == null ? '' : String(d.ordem), nrm(d.hora || '').replace(/\s/g, '')].join('|'); };
    var permitido = turma === 'med-' + pid;
    if (!permitido) {
      var ds = {}; listMany(A, ['disciplinas']).disciplinas.forEach(function (d) { ds[d.id] = d.data || {}; });
      permitido = listMany(A, ['alocacoes']).alocacoes.some(function (a) { var d = a.data && ds[a.data.disciplinaId]; return d && (a.data.mediadorIds || []).indexOf(pid) >= 0 && d.modulo === modulo && sin(d) === turma; });
    }
    if (!permitido) return { ok: false, code: 'not_granted', message: 'Disciplina de outro mediador.' };
    var did = anoM + '_' + modulo.replace(/\D/g, '') + '_' + turma.replace(/[^a-z0-9]/gi, '').slice(0, 80);
    return comTrava(function () {
      var atual = listMany('gdoc', ['checks']).checks.filter(function (d) { return d.id === did; })[0], dd = (atual && atual.data) || { ano: anoM, modulo: modulo, turma: turma, itens: {} };
      dd.itens = dd.itens || {}; dd.por = dd.por || {};
      var hojeS = Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd');
      ks.forEach(function (k) { if (!dd.itens[k]) { dd.itens[k] = hojeS; dd.por[k] = { mediador: pid, em: new Date().toISOString() }; } });
      dd.atualizadoEm = new Date().toISOString();
      gravar({ app: 'gdoc', col: 'checks', id: did, op: 'set', data: dd });
      return { ok: true, data: { id: did, data: dd } };
    });
  }
  if (op === 'escolhas') return comTrava(function () { return { ok: true, data: salvarEscolhas(pid, req.lista || [], req.obs || '', req.dias || []) }; });
  if ((op === 'set' || op === 'delete') && req.col === 'confirmacoes') {
    return comTrava(function () {
      var atual = listMany(A, ['confirmacoes']).confirmacoes.filter(function (d) { return d.id === String(req.id); })[0];
      if (atual && atual.data && atual.data.professorId !== pid) return { ok: false, code: 'not_granted', message: 'Entrega de outro professor.' };
      if (op === 'set' && (!req.data || req.data.professorId !== pid)) return { ok: false, code: 'not_granted', message: 'Entrega de outro professor.' };
      if (op === 'delete' && !atual) return { ok: true, data: null };
      return { ok: true, data: gravar({ app: A, col: 'confirmacoes', id: req.id, op: op, data: req.data }) };
    });
  }
  return { ok: false, code: 'not_granted', message: 'Operação não permitida pelo link do professor.' };
}

/* ---------- escolha de disciplinas pelos professores (preferencias.html) ---------- */
function chaveDisc(n) { return String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ''); }
function dataBR(d) { return Utilities.formatDate(d, 'America/Sao_Paulo', 'dd/MM/yyyy HH:mm'); }

function salvarEscolhas(pid, lista, obs, dias) {
  dias = (dias || []).map(String).slice(0, 7); var diasTxt = dias.join(', ');
  // não aceita disciplina fixa de outro professor
  var fixasOutros = {};
  listMany('gd', ['habilitacoes']).habilitacoes.forEach(function (h) {
    if (h.id === pid) return;
    var f = (h.data && h.data.fixas) || {};
    (f.ead || []).concat(f.estendida || []).forEach(function (k) { fixasOutros[k] = 1; });
  });
  lista = lista.filter(function (x) { return x && x.chave && !fixasOutros[x.chave]; });
  var agora = new Date();
  gravar({ app: 'gd', col: 'escolhas', id: pid, op: 'set', data: { professorId: pid, lista: lista, dias: dias, obs: String(obs).slice(0, 2000), enviadoEm: agora.toISOString() } });

  var pes = listMany('gd', ['pessoas']).pessoas.filter(function (d) { return d.id === pid; })[0];
  var nome = (pes && pes.data && pes.data.nome) || pid, email = (pes && pes.data && pes.data.email) || '';
  var sh = planilhaEscolhas(), dados = sh.getDataRange().getValues();
  if (sh.getRange(1, 11).getValue() !== 'Dias disponíveis') sh.getRange(1, 11).setValue('Dias disponíveis').setFontWeight('bold');
  for (var i = dados.length - 1; i >= 1; i--) if (String(dados[i][1]) === pid) sh.deleteRow(i + 1);
  var linhas = lista.map(function (x) { return [dataBR(agora), pid, nome, email, x.modulo || '', x.nome || '', x.cursos || '', x.ano || '', x.fixa ? 'Fixa' : '', obs || '', diasTxt]; });
  if (!linhas.length) linhas = [[dataBR(agora), pid, nome, email, '', '(nenhuma disciplina marcada)', '', '', '', obs || '', diasTxt]];
  sh.getRange(sh.getLastRow() + 1, 1, linhas.length, linhas[0].length).setValues(linhas);
  abaProfessor(sh.getParent(), nome, email, agora, lista, obs, diasTxt);
  return { total: lista.length, enviadoEm: agora.toISOString() };
}

// professor excluído do cadastro: apaga as linhas dele e a aba dele na planilha de escolhas
function apagarRespostasEscolhas(pid) {
  var pes = listMany('gd', ['pessoas']).pessoas.filter(function (d) { return d.id === pid; })[0];
  var nome = (pes && pes.data && pes.data.nome) || '';
  var sh = planilhaEscolhas(), dados = sh.getDataRange().getValues();
  for (var i = dados.length - 1; i >= 1; i--) if (String(dados[i][1]) === pid) sh.deleteRow(i + 1);
  if (!nome) return;
  var ss = sh.getParent(), aba1 = ss.getSheetByName(String(nome).replace(/[\/\\?*\[\]:]/g, ' ').slice(0, 90));
  if (aba1 && ss.getSheets().length > 1) ss.deleteSheet(aba1);
}

// uma aba por professor, refeita a cada envio
function abaProfessor(ss, nome, email, agora, lista, obs, diasTxt) {
  var titulo = String(nome).replace(/[\/\\?*\[\]:]/g, ' ').slice(0, 90) || 'Professor';
  var sh = ss.getSheetByName(titulo);
  if (!sh) sh = ss.insertSheet(titulo); else sh.clear();
  sh.getRange(1, 1, 5, 2).setValues([['Professor', nome], ['E-mail', email], ['Enviado em', dataBR(agora)], ['Dias disponíveis', diasTxt || '(não informado)'], ['Observação', obs || '']]);
  sh.getRange(1, 1, 5, 1).setFontWeight('bold');
  var cab = [['Módulo', 'Disciplina', 'Cursos / matrizes', 'Ano', 'Situação']];
  sh.getRange(7, 1, 1, 5).setValues(cab).setFontWeight('bold').setBackground('#DDF1F1');
  var linhas = lista.map(function (x) { return [x.modulo || '', x.nome || '', x.cursos || '', x.ano || '', x.fixa ? 'Fixa' : '']; });
  if (!linhas.length) linhas = [['', '(nenhuma disciplina marcada)', '', '', '']];
  sh.getRange(8, 1, linhas.length, 5).setValues(linhas);
  sh.setFrozenRows(7);
  sh.setColumnWidth(1, 110); sh.setColumnWidth(2, 360); sh.setColumnWidth(3, 260); sh.setColumnWidth(4, 70); sh.setColumnWidth(5, 90);
}

function planilhaEscolhas() {
  var id = PROPS.getProperty('ESCOLHAS_PLANILHA'), ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('Escolha de disciplinas - professores');
    try { DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFileById(SpreadsheetApp.getActive().getId()).getParents().next()); } catch (e) {}
    PROPS.setProperty('ESCOLHAS_PLANILHA', ss.getId());
    var s0 = ss.getSheets()[0];
    s0.setName('Escolhas');
    s0.getRange(1, 1, 1, 10).setValues([['Enviado em', 'ID professor', 'Professor', 'E-mail', 'Módulo', 'Disciplina', 'Cursos / matrizes', 'Ano', 'Situação', 'Observação']]).setFontWeight('bold');
    s0.setFrozenRows(1);
  }
  return ss.getSheetByName('Escolhas') || ss.getSheets()[0];
}

function comTrava(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- planilha: uma aba por coleção (app__colecao), colunas id | dados | atualizadoEm ---------- */

function nomeAba(app, col) { return (app + '__' + col).replace(/[\/\\?*\[\]:]/g, '_').slice(0, 99); }

function aba(app, col, criar) {
  var ss = SpreadsheetApp.getActive(), nome = nomeAba(app, col), sh = ss.getSheetByName(nome);
  if (!sh && criar) {
    sh = ss.insertSheet(nome);
    sh.getRange(1, 1, 1, 3).setValues([['id', 'dados (JSON)', 'atualizadoEm']]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.setColumnWidth(2, 600);
  }
  return sh;
}

function linhas(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
}

function listMany(app, cols) {
  var out = {};
  cols.forEach(function (col) {
    var docs = [];
    linhas(aba(app, col, false)).forEach(function (r) {
      if (!r[0]) return;
      var d = {}; try { d = JSON.parse(lerJson(r[1])); } catch (e) {}
      docs.push({ id: String(r[0]), data: d });
    });
    out[col] = docs;
  });
  return out;
}

// células têm limite de 50 mil caracteres: documentos maiores ficam num arquivo JSON no Drive
function lerJson(v) {
  v = String(v || '');
  if (v.indexOf('drive:') === 0) return DriveApp.getFileById(v.slice(6)).getBlob().getDataAsString('UTF-8');
  return v || '{}';
}
function guardarJson(app, col, id, txt, antigo) {
  if (String(antigo || '').indexOf('drive:') === 0) { try { DriveApp.getFileById(String(antigo).slice(6)).setTrashed(true); } catch (e) {} }
  if (txt.length < 45000) return txt;
  var f = pastaAssets().createFile(Utilities.newBlob(txt, 'application/json', 'dados_' + nomeAba(app, col) + '_' + id + '.json'));
  return 'drive:' + f.getId();
}

function gravar(req) {
  var sh = aba(req.app, req.col, true), id = String(req.id), rows = linhas(sh), idx = -1;
  for (var i = 0; i < rows.length; i++) if (String(rows[i][0]) === id) { idx = i; break; }
  var linha = idx + 2;
  if (req.op === 'delete') {
    if (req.app === 'gd' && req.col === 'pessoas') { try { apagarRespostasEscolhas(id); } catch (e) {} }
    if (idx >= 0) { guardarJson(req.app, req.col, id, '', rows[idx][1]); sh.deleteRow(linha); }
    return null;
  }
  var atual = {};
  if (idx >= 0) { try { atual = JSON.parse(lerJson(rows[idx][1])); } catch (e) {} }
  var novo = req.op === 'set' ? (req.data || {}) : aplicar(atual, req.data || {});
  var txt = guardarJson(req.app, req.col, id, JSON.stringify(novo), idx >= 0 ? rows[idx][1] : '');
  var vals = [[id, txt, new Date()]];
  if (idx >= 0) sh.getRange(linha, 1, 1, 3).setValues(vals); else sh.appendRow(vals[0]);
  return novo;
}

// update com campos "a.b.c" e remoção ({__delete__:true})
function aplicar(alvo, patch) {
  Object.keys(patch).forEach(function (k) {
    var partes = k.split('.'), o = alvo;
    for (var i = 0; i < partes.length - 1; i++) { if (typeof o[partes[i]] !== 'object' || o[partes[i]] === null) o[partes[i]] = {}; o = o[partes[i]]; }
    var v = patch[k], ult = partes[partes.length - 1];
    if (v && typeof v === 'object' && v.__delete__) delete o[ult]; else o[ult] = v;
  });
  return alvo;
}

/* ---------- arquivos ---------- */

function pastaAssets() {
  var id = PROPS.getProperty('PASTA_ASSETS') || '13GWOql2vpgmWeqdcyVP60v8hfHBpAE7f';
  if (!id) throw { code: 'not_configured', message: 'Defina a propriedade PASTA_ASSETS no Apps Script.' };
  return DriveApp.getFolderById(id);
}

function upload(req) {
  var blob = Utilities.newBlob(Utilities.base64Decode(req.base64), req.mime || 'application/octet-stream', req.name || ('arquivo_' + Date.now()));
  var f = pastaAssets().createFile(blob);
  return { id: f.getId(), name: f.getName(), mime: f.getMimeType(), size: f.getSize(), url: 'https://drive.google.com/file/d/' + f.getId() + '/view' };
}

function baixarArquivo(id) {
  var f = DriveApp.getFileById(id), b = f.getBlob();
  return { id: id, name: f.getName(), mime: b.getContentType(), base64: Utilities.base64Encode(b.getBytes()) };
}

/* ---------- Google Drive (substitui o conector do Claude) ---------- */

function driveSearch(query, pageSize) {
  // aceita o subconjunto usado pelos painéis: parentId = 'X', title contains 'Y', mimeType != 'Z', ligados por "and"
  var PASTA = 'application/vnd.google-apps.folder';
  var partes = String(query || '').split(/\s+and\s+/i), base = [], mimeEq = null, semPastas = false, soPastas = false;
  partes.forEach(function (p) {
    var m;
    if ((m = /parentId\s*=\s*'([^']+)'/.exec(p))) base.push("'" + m[1] + "' in parents");
    else if ((m = /title contains\s*'((?:\\'|[^'])*)'/.exec(p))) base.push("title contains '" + m[1] + "'");
    else if ((m = /mimeType\s*(!=|=)\s*'([^']+)'/.exec(p))) {
      if (m[2] === PASTA) { if (m[1] === '=') soPastas = true; else semPastas = true; }
      else if (m[1] === '=') mimeEq = m[2];
    }
  });
  base.push('trashed = false');
  var files = [], max = pageSize || 100;
  if (!soPastas) {
    var it = DriveApp.searchFiles(base.concat(mimeEq ? ["mimeType = '" + mimeEq + "'"] : []).join(' and '));
    while (it.hasNext() && files.length < max) {
      var f = it.next();
      files.push({ id: f.getId(), title: f.getName(), mimeType: f.getMimeType(), modifiedTime: f.getLastUpdated().toISOString() });
    }
  }
  if (!semPastas && !mimeEq) {
    var pastas = DriveApp.searchFolders(base.join(' and '));
    while (pastas.hasNext() && files.length < max) { var d = pastas.next(); files.push({ id: d.getId(), title: d.getName(), mimeType: PASTA, modifiedTime: d.getLastUpdated().toISOString() }); }
  }
  return { files: files };
}

function driveDownload(fileId, exportMime) {
  var f = DriveApp.getFileById(fileId), blob;
  if (f.getMimeType() === MimeType.GOOGLE_SHEETS && exportMime) {
    var url = 'https://docs.google.com/spreadsheets/d/' + fileId + '/export?format=xlsx';
    blob = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }).getBlob();
  } else blob = f.getBlob();
  return { content: Utilities.base64Encode(blob.getBytes()), mimeType: blob.getContentType(), title: f.getName() };
}

function driveText(fileId) {
  var f = DriveApp.getFileById(fileId), mt = f.getMimeType();
  if (mt === MimeType.GOOGLE_DOCS) return DocumentApp.openById(fileId).getBody().getText();
  if (mt === MimeType.PLAIN_TEXT || /markdown|csv/.test(mt)) return f.getBlob().getDataAsString('UTF-8');
  // Word, PDF etc.: converte para Documento Google temporário (precisa do serviço avançado "Drive API")
  var copia = Drive.Files.copy({ title: 'tmp_leitura', mimeType: MimeType.GOOGLE_DOCS }, fileId, { ocr: mt === MimeType.PDF });
  try { return DocumentApp.openById(copia.id).getBody().getText(); }
  finally { DriveApp.getFileById(copia.id).setTrashed(true); }
}

/* ---------- Cópias independentes de painéis (ex.: Gestão Regulatória da Ísis) ----------
 * Cada cópia tem app próprio na planilha e senha própria na propriedade CHAVE_<APP> (ex.: CHAVE_ISIS).
 * A senha da cópia só lê e grava o app dela; na primeira leitura os dados do painel modelo são copiados. */
var COPIAS = { isis: { modelo: 'reg', cols: ['atas', 'config', 'cursos', 'docs', 'indicadores', 'membros', 'assinaturas'] },
  bruno: { modelo: 'gd', cols: ['afinidades', 'alocacoes', 'avisos', 'confirmacoes', 'coords', 'cursos', 'disciplinas', 'entregas', 'envios', 'gradeEntregas', 'habilitacoes', 'historicoAlocacoes', 'pessoas', 'escolhas', 'escolhasEnvio', 'horarios', 'config'] } };
function acessoCopia(req) {
  var app = String(req.app || ''), cfg = COPIAS[app];
  if (!cfg) {
    // senha/código de uma cópia pedindo algo fora dela: recusa sem 'not_granted' (que apagaria o acesso guardado no navegador)
    var ehCopia = Object.keys(COPIAS).some(function (a) { return req.key && req.key === tokenCopia(a); });
    if (ehCopia && !(app === 'isisgd' && req.op === 'listMany')) return { ok: false, code: 'invalid_argument', message: 'Operação fora deste painel.' };
    if (app === 'isisgd' && req.op === 'listMany' && req.key === tokenCopia('isis')) { var vz = {}; (req.cols || []).forEach(function (c) { vz[c] = []; }); return { ok: true, data: vz }; }
    // o painel da cópia também pede dados auxiliares de outros apps: devolve vazio para a senha da cópia
    var k0 = Object.keys(COPIAS).filter(function (a) { var s = PROPS.getProperty('CHAVE_' + a.toUpperCase()); return s && req.key === s; })[0];
    if (k0 && req.op === 'listMany') { var vaz = {}; (req.cols || []).forEach(function (c) { vaz[c] = []; }); return { ok: true, data: vaz }; }
    return null;
  }
  var senha = PROPS.getProperty('CHAVE_' + app.toUpperCase());
  if (req.key !== tokenCopia(app) && (!senha || req.key !== senha)) return null;
  try {
    var op = req.op;
    if (op === 'ping') return { ok: true };
    if (op === 'listMany') { clonarSeVazio(app); return { ok: true, data: listMany(app, req.cols || []) }; }
    if (op === 'set' || op === 'update' || op === 'delete') return comTrava(function () { return { ok: true, data: gravar(req) }; });
    if (op === 'batch') {
      if ((req.ops || []).some(function (o) { return o.app !== app; })) return { ok: false, code: 'invalid_argument', message: 'Operação fora deste painel.' };
      return comTrava(function () { (req.ops || []).forEach(gravar); return { ok: true }; });
    }
    if (op === 'upload') return { ok: true, data: upload(req) };
    if (op === 'arquivo') return { ok: true, data: baixarArquivo(req.id) };
    if (op === 'ia') return { ok: true, data: ia(req.prompt, req.max) };
    return { ok: false, code: 'invalid_argument', message: 'Operação não permitida neste painel.' };
  } catch (err) { return { ok: false, code: err.code || 'internal', message: String(err.message || err) }; }
}
/* ---------- Link de visualização (espelho somente leitura, ex.: Nayara) ----------
 * Código derivado da CHAVE: vê tudo o que o coordenador vê, mas nenhuma gravação é aceita.
 * Responde 'read_only' (e não 'not_granted') para o navegador não apagar o acesso guardado. */
/* ---------- Link de edição (ex.: Nayara): vê tudo e grava só nos painéis de professores (app gd) ---------- */
var EDITOR_APPS = { gd: 1, gdoc: 1 };
function tratarEditor(req, chave) {
  var op = req.op, ler = { ping: 1, listMany: 1, arquivo: 1, driveSearch: 1, driveText: 1, driveDownload: 1 };
  if (op === 'ping') return { ok: true, data: { editor: true } };
  if (ler[op]) { var r1 = Object.assign({}, req, { key: chave }); return tratar(r1); }
  if (op === 'set' || op === 'update' || op === 'delete') {
    if (!EDITOR_APPS[req.app]) return { ok: false, code: 'read_only', message: 'Este acesso só pode editar a Gestão das Entregas e a Gestão Docente.' };
    return tratar(Object.assign({}, req, { key: chave }));
  }
  if (op === 'batch') {
    if ((req.ops || []).some(function (o) { return !EDITOR_APPS[o.app || req.app]; })) return { ok: false, code: 'read_only', message: 'Este acesso só pode editar a Gestão das Entregas e a Gestão Docente.' };
    return tratar(Object.assign({}, req, { key: chave }));
  }
  if (/^link/.test(String(op || ''))) return { ok: false, code: 'read_only', message: 'Operação não permitida para este acesso.' };
  // demais operações (e-mails, escolha de disciplinas, anexos, Drive, IA) funcionam como para o coordenador
  return tratar(Object.assign({}, req, { key: chave }));
}
function tratarLeitor(req) {
  try {
    var op = req.op;
    if (op === 'ping') return { ok: true, data: { leitor: true } };
    if (op === 'listMany') return { ok: true, data: listMany(req.app, req.cols || []) };
    if (op === 'arquivo') return { ok: true, data: baixarArquivo(req.id) };
    if (op === 'driveSearch') return { ok: true, data: driveSearch(req.query, req.pageSize) };
    if (op === 'driveText') return { ok: true, data: driveText(req.fileId) };
    if (op === 'driveDownload') return { ok: true, data: driveDownload(req.fileId, req.exportMimeType) };
    return { ok: false, code: 'read_only', message: 'Acesso somente para visualização: não é possível editar.' };
  } catch (err) { return { ok: false, code: err.code || 'internal', message: String(err.message || err) }; }
}
// código de acesso embutido no link da cópia: derivado da CHAVE do coordenador (não fica no código-fonte)
function tokenCopia(app) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, PROPS.getProperty('CHAVE') + '|copia|' + app, Utilities.Charset.UTF_8);
  return 'c' + Utilities.base64EncodeWebSafe(b).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
}
function clonarSeVazio(app) {
  var cfg = COPIAS[app], marca = 'CLONADO_' + app.toUpperCase();
  if (!cfg || PROPS.getProperty(marca)) return;
  comTrava(function () {
    if (PROPS.getProperty(marca)) return;
    var dados = listMany(cfg.modelo, cfg.cols);
    cfg.cols.forEach(function (col) {
      var sh = aba(app, col, true), lin = [];
      (dados[col] || []).forEach(function (d) {
        // guardarJson cria arquivo novo no Drive para documentos grandes: a cópia nunca aponta para os arquivos do modelo
        lin.push([d.id, guardarJson(app, col, d.id, JSON.stringify(d.data), ''), new Date()]);
      });
      if (lin.length) sh.getRange(2, 1, lin.length, 3).setValues(lin);
    });
    PROPS.setProperty(marca, new Date().toISOString());
  });
}

/* ---------- IA (opcional, API da Anthropic) ---------- */

function ia(prompt, max) {
  var key = PROPS.getProperty('ANTHROPIC_KEY');
  if (!key) throw { code: 'sampling_disabled', message: 'Função de IA desativada: defina ANTHROPIC_KEY no Apps Script.' };
  var r = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: PROPS.getProperty('ANTHROPIC_MODEL') || 'claude-sonnet-4-5', max_tokens: Math.min(max || 16000, 16000), messages: [{ role: 'user', content: prompt }] })
  });
  var j = JSON.parse(r.getContentText());
  if (r.getResponseCode() >= 300) throw { code: r.getResponseCode() === 429 ? 'rate_limited' : 'upstream_error', message: (j.error && j.error.message) || 'Erro na API.' };
  if (j.stop_reason === 'max_tokens') Logger.log('Resposta da IA cortada no limite de tokens');
  return (j.content || []).filter(function (c) { return c.type === 'text'; }).map(function (c) { return c.text; }).join('');
}

/* Rode uma vez pelo editor para autorizar Planilha, Drive e chamadas externas. */
function autorizar() {
  SpreadsheetApp.getActive().getName();
  DriveApp.getRootFolder();
  UrlFetchApp.getRequest('https://api.anthropic.com');
  Logger.log('Autorizado. Pasta de assets: ' + (PROPS.getProperty('PASTA_ASSETS') || '(defina PASTA_ASSETS)'));
}
