/* ===== Painel de Apadrinhamentos — lógica ===== */
(function () {
"use strict";

const DATA = (window.APP_DATA || { meta: {}, registros: [], semPadrinho: [] });
const REGS = DATA.registros;
const SEM_PAD = DATA.semPadrinho || [];
const LS_KEY = "apadrinhamento_overrides_v1";

/* ---------- Estado persistente (localStorage) ---------- */
let store = loadStore();
function loadStore() {
  try { const s = JSON.parse(localStorage.getItem(LS_KEY)); if (s && s.records) return s; } catch (e) {}
  return { version: 1, records: {} };
}
function saveStore() { invalidarNomeMap(); localStorage.setItem(LS_KEY, JSON.stringify(store)); scheduleSync(); }
function rec(id) { return store.records[id] || (store.records[id] = { ativo: true, diaConf: null, pay: {} }); }
function recRead(id) { return store.records[id] || { ativo: true, diaConf: null, pay: {} }; }
/* estado por padrinho (chaveado por padrinhoKey) — ex.: "sem retorno" de contato */
function padRec(key) { if (!store.padrinhos) store.padrinhos = {}; return store.padrinhos[key] || (store.padrinhos[key] = {}); }
function padRead(key) { return (store.padrinhos && store.padrinhos[key]) || {}; }

/* ============================================================
   CAMADA DE RESOLUCAO (unificacao de animais + rateio de valor)
   ------------------------------------------------------------
   - store.aliases     = { chaveDuplicada -> chaveOficial }
   - store.animalNomes = { chaveOficial   -> "Nome oficial" }
   - store.records[id].rateio = [{animalKey, nome, valor}]  (divisao de 1
     registro multi-animal entre varios animais reais)
   Nada e apagado da base: tudo e resolvido em tempo de tela e reversivel.
   ============================================================ */
/* Segue a cadeia de aliases ate a chave oficial (com guarda anti-ciclo). */
function resolveAnimalKey(key){
  if (!key) return key;
  const al = store.aliases || {};
  let k = key; const seen = new Set();
  while (al[k] && !seen.has(k)) { seen.add(k); k = al[k]; }
  return k;
}
/* true se duas chaves ja apontam para o mesmo animal oficial */
function mesmoAnimal(a, b){ return resolveAnimalKey(a) === resolveAnimalKey(b); }

/* Mapa chaveOficial -> melhor nome de exibicao. NAO chama aggAnimais
   (evita recursao com nomeAnimal/knownAnimals).
   O mapa e caro de montar (varre REGS, SEM_PAD, extras e rateios) e e
   consultado muitas vezes por render (via nomeAnimal). Guardamos o
   resultado em cache e invalidamos sempre que os dados mudam
   (saveStore / mergeNovos). Ninguem muta o objeto retornado — so le. */
let _nomeMapCache = null;
function invalidarNomeMap(){ _nomeMapCache = null; }
function animalNomeMap(){
  if (_nomeMapCache) return _nomeMapCache;
  const m = {};
  const consider = (key, nome) => {
    if (!key) return;
    const k = resolveAnimalKey(key);
    if (store.animalNomes && store.animalNomes[k]) { m[k] = store.animalNomes[k]; return; }
    if (nome && (!m[k] || String(nome).length > m[k].length)) m[k] = nome;
  };
  REGS.forEach(r => { if (r.animalDefinido) consider(r.animalKey, r.animal); });
  SEM_PAD.forEach(a => consider(a.animalKey, a.animal));
  (store.animaisExtra || []).forEach(a => consider(a.key, a.nome));
  Object.values(store.records || {}).forEach(o => (o.rateio || []).forEach(it => consider(it.animalKey, it.nome)));
  // nomes oficiais escolhidos tem prioridade absoluta
  Object.keys(store.animalNomes || {}).forEach(k => { m[resolveAnimalKey(k)] = store.animalNomes[k]; });
  _nomeMapCache = m;
  return m;
}

/* Expande um registro em "parcelas" (padrinho -> animal -> valor).
   - com rateio: N parcelas (soma = valor do registro)
   - normal:     1 parcela (valor cheio, animal resolvido)
   O valor do padrinho continua contado UMA vez (soma das parcelas). */
function parcelasDe(r){
  const padKey = r.padrinhoKey || normKey(r.padrinho);
  const o = recRead(r.id);
  if (Array.isArray(o.rateio) && o.rateio.length){
    return o.rateio.map(it => ({
      animalKey: resolveAnimalKey(it.animalKey),
      nome: it.nome || null,
      valor: it.valor || 0,
      padrinhoKey: padKey, reg: r, forma: r.forma, definido: true,
    }));
  }
  const def = !!r.animalDefinido;
  return [{
    animalKey: def ? resolveAnimalKey(r.animalKey) : "__sem_animal__",
    nome: def ? r.animal : null,
    valor: r.valor || 0,
    padrinhoKey: padKey, reg: r, forma: r.forma, definido: def,
  }];
}
/* true se o registro contribui (em qualquer parcela) para o animal `key` */
function regTemAnimal(r, key){ return parcelasDe(r).some(p => p.animalKey === key); }

/* ============================================================
   ENCERRAMENTO DE APADRINHAMENTO (vínculo padrinho -> animal)
   ------------------------------------------------------------
   Um vínculo é uma PARCELA (padrinho -> um animal). Encerrar não
   apaga nada: grava um registro de encerramento em
       store.records[id].encerrado = { [animalKey]: {data, motivo, obs} }
   e, quando TODAS as parcelas do registro foram encerradas, marca o
   registro como inativo (ativo:false) para sair dos cálculos. Os
   pagamentos (pay) e todo o cadastro continuam intactos e consultáveis.
   Tudo é reversível (Reativar remove o encerramento).
   ============================================================ */
const MOTIVO_LABEL = { adotado:"Adotado", faleceu:"Faleceu", saiu:"Saiu do abrigo", outro:"Outro motivo" };
const MOTIVO_ICON  = { adotado:"🏡", faleceu:"🕊️", saiu:"🚪", outro:"✏️" };

function encMap(id){ return recRead(id).encerrado || {}; }
function parcelaEncerrada(id, ak){ return !!encMap(id)[ak]; }
/* parcelas que o padrinho AINDA apadrinha (exclui as encerradas) */
function parcelasAtivasDe(r){ const e = encMap(r.id); return parcelasDe(r).filter(p => !e[p.animalKey]); }
/* valor do registro que ainda conta (soma só das parcelas não encerradas) */
function valorAtivoDe(r){
  const e = encMap(r.id);
  if (!e || !Object.keys(e).length) return r.valor || 0;
  return parcelasDe(r).filter(p => !e[p.animalKey]).reduce((s,p)=>s+(p.valor||0), 0);
}
/* quantos recebimentos já foram confirmados neste registro (p/ mostrar no histórico) */
function pagRecebidos(id){
  const pay = recRead(id).pay || {}; let n = 0;
  for (const k in pay){ if (pay[k] && pay[k].status === "Recebido") n++; }
  return n;
}

/* Encerra o vínculo do animal `ak` dentro do registro `id`. */
function encerrarVinculo(id, ak, motivo, obs){
  const o = rec(id);
  o.encerrado = o.encerrado || {};
  o.encerrado[ak] = { data: todayISO(), motivo: motivo || "outro", obs: (obs||"").trim() };
  // se não sobrou nenhuma parcela ativa, o registro inteiro vira inativo
  const r = REGS.find(x => x.id === id);
  if (r && !parcelasAtivasDe(r).length) o.ativo = false;
  saveStore();
}
/* Reabre (reativa) um vínculo encerrado — ou um registro legado inativado sem motivo. */
function reabrirVinculo(id, ak){
  const o = rec(id);
  if (o.encerrado) delete o.encerrado[ak];
  if (o.encerrado && !Object.keys(o.encerrado).length) delete o.encerrado;
  o.ativo = true;
  saveStore();
}

/* Lista os vínculos de um padrinho separados em ativos x histórico.
   `regs` = registros do padrinho (de aggPadrinhos). */
function vinculosDe(regs){
  const ativos = [], historico = [];
  regs.forEach(r => {
    const o = recRead(r.id);
    const enc = o.encerrado || {};
    const regAtivo = o.ativo !== false;
    parcelasDe(r).forEach(pc => {
      const v = {
        id: r.id, animalKey: pc.animalKey, definido: pc.definido,
        nome: pc.definido ? nomeAnimal(pc.animalKey) : "⚠ s/ animal",
        valor: pc.valor || 0, desde: r.cadastro, forma: r.forma,
      };
      if (enc[pc.animalKey]) { v.encerrado = enc[pc.animalKey]; historico.push(v); }
      else if (!regAtivo)    { v.inativo = true; historico.push(v); }
      else                    ativos.push(v);
    });
  });
  // histórico: mais recentes primeiro (por data de encerramento)
  historico.sort((a,b)=> String((b.encerrado||{}).data||"").localeCompare(String((a.encerrado||{}).data||"")));
  return { ativos, historico };
}

/* ============================================================
   SINCRONIZACAO COM O SERVIDOR (Cloudflare D1, via /api/estado)
   Guarda o "store" no banco para que todos os voluntarios vejam e
   salvem no mesmo lugar. Salva automatico (debounce) e, a cada 15s,
   busca mudancas de outros. A mesclagem por registro/chave evita que
   dois voluntarios editando coisas diferentes se sobrescrevam.
   ============================================================ */
const API_ESTADO = "/api/estado";
let baseVersao = -1;          // versao do estado que temos (-1 = ainda nao sincronizado)
let snapshot = null;          // copia do store no ultimo envio (base para o diff)
let syncPendente = false;     // ha mudancas locais ainda nao enviadas
let syncEnviando = false;     // um PUT esta em andamento
let syncTimer = null;
const clone = o => JSON.parse(JSON.stringify(o || {}));

function setSyncStatus(txt, cls){
  const el = document.getElementById("sync-meta");
  if (el){ el.textContent = txt; el.className = "sync-tag sync-" + (cls || ""); }
}
function storeVazio(s){
  if (!s) return true;
  const semMapa = o => !o || Object.keys(o).length === 0;
  return semMapa(s.records) && semMapa(s.padrinhos) && semMapa(s.aliases) && semMapa(s.animalNomes)
    && !(s.novos||[]).length && !(s.animaisExtra||[]).length && !(s.animaisOcultos||[]).length;
}

/* Monta o patch (so o que mudou desde o ultimo envio) comparando store x snapshot. */
function montarPatch(){
  const snap = snapshot || {};
  const patch = {};
  for (const campo of ["records","padrinhos","aliases","animalNomes"]){
    const cur = store[campo] || {}, old = snap[campo] || {};
    const diff = {};
    new Set([...Object.keys(cur), ...Object.keys(old)]).forEach(k=>{
      const a = cur[k], b = old[k];
      if (a === undefined && b !== undefined) diff[k] = null;          // apagado
      else if (JSON.stringify(a) !== JSON.stringify(b)) diff[k] = a;   // novo/alterado
    });
    if (Object.keys(diff).length) patch[campo] = diff;
  }
  (function(){ // novos (lista por id)
    const cur = store.novos || [], old = snap.novos || [];
    const oldMap = new Map(old.map(n=>[n.id,n])), curMap = new Map(cur.map(n=>[n.id,n]));
    const ups = [], rem = [];
    curMap.forEach((n,id)=>{ if(JSON.stringify(n)!==JSON.stringify(oldMap.get(id))) ups.push(n); });
    oldMap.forEach((_,id)=>{ if(!curMap.has(id)) rem.push(id); });
    if (ups.length) patch.novosUpsert = ups;
    if (rem.length) patch.novosRemovidos = rem;
  })();
  (function(){ // animaisExtra (lista por key)
    const cur = store.animaisExtra || [], old = snap.animaisExtra || [];
    const oldMap = new Map(old.map(a=>[a.key,a])), curMap = new Map(cur.map(a=>[a.key,a]));
    const ups = [], rem = [];
    curMap.forEach((a,k)=>{ if(JSON.stringify(a)!==JSON.stringify(oldMap.get(k))) ups.push(a); });
    oldMap.forEach((_,k)=>{ if(!curMap.has(k)) rem.push(k); });
    if (ups.length) patch.animaisExtraUpsert = ups;
    if (rem.length) patch.animaisExtraRemovidos = rem;
  })();
  (function(){ // animaisOcultos (conjunto de keys)
    const cur = new Set(store.animaisOcultos || []), old = new Set(snap.animaisOcultos || []);
    const add = [...cur].filter(k=>!old.has(k)), rem = [...old].filter(k=>!cur.has(k));
    if (add.length) patch.animaisOcultosAdd = add;
    if (rem.length) patch.animaisOcultosRem = rem;
  })();
  if ((store.nextId||0) !== (snap.nextId||0)) patch.nextId = store.nextId || 0;
  return patch;
}
const patchVazio = p => !p || Object.keys(p).length === 0;

/* Adota o estado do servidor como verdade (usado na carga e no polling). */
function adotarServidor(dados, versao){
  store = (dados && typeof dados === "object") ? dados : { version:1, records:{} };
  if (!store.records) store.records = {};
  baseVersao = versao;
  snapshot = clone(store);
  localStorage.setItem(LS_KEY, JSON.stringify(store));   // cache offline
  mergeNovos();
  rerenderAtual();
}
function rerenderAtual(){
  const nav = document.querySelector(".nav-item.active");
  render(nav ? nav.dataset.view : "dashboard");
  if (typeof updateRevisaoBadge === "function") updateRevisaoBadge();
}

function scheduleSync(){
  syncPendente = true;
  setSyncStatus("Salvando…","saving");
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 600);
}

async function syncNow(){
  if (syncEnviando) return;                 // ja tem envio em curso; roda de novo depois
  const enviado = clone(store);             // o que estamos enviando (base do proximo diff)
  const patchAntes = snapshot; snapshot = snapshot || {};
  const patch = montarPatch();
  snapshot = patchAntes;                    // so usamos snapshot p/ diff; restaura
  if (patchVazio(patch)){ syncPendente = false; setSyncStatus("Tudo salvo ✓","ok"); return; }
  syncEnviando = true;
  try {
    const resp = await fetch(API_ESTADO, {
      method:"PUT",
      headers:{ "Content-Type":"application/json" },
      body: JSON.stringify({ base: baseVersao, patch }),
    });
    if (!resp.ok) throw new Error("HTTP "+resp.status);
    const { versao } = await resp.json();
    baseVersao = versao;
    snapshot = enviado;                     // diffs futuros comparam com o ja enviado
    const resta = !patchVazio(montarPatch());  // edicoes feitas durante o envio?
    syncPendente = resta;
    setSyncStatus(resta ? "Salvando…" : "Tudo salvo ✓", resta ? "saving" : "ok");
  } catch (e){
    setSyncStatus("Offline — salvo neste PC","offline");
    // mantem syncPendente; tenta de novo no proximo ciclo
  } finally {
    syncEnviando = false;
    if (syncPendente){ if (syncTimer) clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 1500); }
  }
}

/* Busca periodica p/ ver mudancas de outros voluntarios. */
async function pollServidor(){
  if (syncPendente || syncEnviando) return;   // temos edicoes locais; o sync cuida
  try {
    const resp = await fetch(API_ESTADO, { headers:{ "Cache-Control":"no-cache" } });
    if (!resp.ok) return;
    const { versao, dados } = await resp.json();
    if (versao !== baseVersao) adotarServidor(dados, versao);
    setSyncStatus("Tudo salvo ✓","ok");
  } catch(e){ /* offline: ignora */ }
}

/* Carga inicial: le o estado do servidor (ou usa o local se estiver offline). */
async function bootstrapSync(){
  const localTem = !storeVazio(store);   // store ja veio do localStorage (loadStore)
  let online = false;
  try {
    const resp = await fetch(API_ESTADO, { headers:{ "Cache-Control":"no-cache" } });
    if (resp.ok){
      const { versao, dados } = await resp.json();
      online = true;
      if (storeVazio(dados) && localTem){
        // 1a vez: servidor vazio e ja temos dados neste PC -> sobe o local
        baseVersao = versao; snapshot = {}; syncPendente = true;
        localStorage.setItem(LS_KEY, JSON.stringify(store));
        setSyncStatus("Enviando dados deste PC…","saving");
      } else {
        store = (dados && typeof dados === "object") ? dados : store;
        if (!store.records) store.records = {};
        baseVersao = versao; snapshot = clone(store);
        localStorage.setItem(LS_KEY, JSON.stringify(store));
        setSyncStatus("Tudo salvo ✓","ok");
      }
    }
  } catch(e){ /* offline */ }
  if (!online){
    setSyncStatus("Offline — usando dados deste PC","offline");
    snapshot = {}; baseVersao = -1; if (localTem) syncPendente = true;
  }
  setInterval(pollServidor, 15000);
  if (syncPendente) scheduleSync();          // sobe o que estava local
}

/* ---------- Helpers ---------- */
const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = n => BRL.format(n || 0);
const num = new Intl.NumberFormat("pt-BR");
const MESES = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
const DOW = ["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"];
const FORMA_COLOR = { "Cartão": "#e8923b", "PIX/Transferência": "#2f8f83", "Não informado": "#b8b2a6" };
const STATUS_COLOR = { Previsto:"#3b82c4", Recebido:"#2e9e5b", Pendente:"#d79a16", Atrasado:"#d9534f" };

const today = new Date();
today.setHours(0,0,0,0);
const ymOf = d => d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0");
const curYM = ymOf(today);
/* Início do acompanhamento financeiro: meses ANTES de dez/2026 não são
   contabilizados (sem previsto/recebido/pendente/atraso, sem calendário).
   A data de entrada do padrinho (cadastro/"desde") NÃO é afetada — isso é
   só o acompanhamento mês a mês. */
const START_YM = "2026-12";
/* não deixa a navegação de mês ir antes do início do acompanhamento */
function clampMonth(d){
  if (ymOf(d) < START_YM){ const [y,m]=START_YM.split("-").map(Number); d.setFullYear(y, m-1, 1); }
  return d;
}
function parseYM(ym){ const [y,m]=ym.split("-").map(Number); return {y, m:m-1}; }
function daysInMonth(y,m){ return new Date(y,m+1,0).getDate(); }
const esc = s => String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
/* data ISO (YYYY-MM-DD) -> dd/mm/aaaa, sem hora */
function fmtData(iso){ if(!iso) return "—"; const p=String(iso).slice(0,10).split("-"); return p.length===3 ? `${p[2]}/${p[1]}/${p[0]}` : "—"; }
/* meses decorridos desde a data de cadastro (sem fuso) */
function mesesDesde(iso){
  if(!iso) return null;
  const p=String(iso).slice(0,10).split("-").map(Number);
  if(p.length!==3) return null;
  let m=(today.getFullYear()-p[0])*12 + (today.getMonth()-(p[1]-1));
  if(today.getDate() < p[2]) m--;         // ainda não completou o mês
  return Math.max(0,m);
}
/* "há 5 anos e 2 meses" / "há 8 meses" / "há poucos dias" */
function tempoLabel(iso){
  const m=mesesDesde(iso); if(m==null) return "";
  if(m<1) return "há poucos dias";
  if(m<12) return `há ${m} ${m>1?"meses":"mês"}`;
  const y=Math.floor(m/12), r=m%12;
  return `há ${y} ano${y>1?"s":""}` + (r? ` e ${r} ${r>1?"meses":"mês"}` : "");
}
/* "5 anos e 2 meses" (sem o "há"), p/ médias */
function anosLabel(meses){
  if(meses==null) return "—";
  const y=Math.floor(meses/12), r=meses%12;
  if(y<1) return `${meses} ${meses!==1?"meses":"mês"}`;
  return `${y} ano${y>1?"s":""}` + (r? ` e ${r} ${r>1?"meses":"mês"}` : "");
}

/* --- Normalização (espelha o etl.py) p/ novos cadastros --- */
const _PARTS = new Set(["de","da","do","das","dos","e","di","du","del","van","von","y"]);
const _ALIASES = {sherek:"shrek",hana:"hanna",malboro:"marlboro","bob dilan":"bob dylan",bradok:"bradock",judith:"judite",radige:"radije",radiji:"radije",dayve:"dave"};
function stripAcc(s){ return String(s).normalize("NFKD").replace(/[̀-ͯ]/g,""); }
function normKey(s){ return stripAcc(s).toLowerCase().replace(/\s+/g," ").trim(); }
function titleCase(s){
  let t = String(s||"").trim().toLowerCase();
  t = t.replace(/(^|[\s(\-'/])([a-zà-ÿ])/g,(m,a,b)=>a+b.toUpperCase());
  let i=0;
  return t.replace(/[A-Za-zÀ-ÿ]+/g,(w)=>{ const r=(i>0 && _PARTS.has(w.toLowerCase()))?w.toLowerCase():w; i++; return r; });
}
function animalBase(s){ return String(s).replace(/\(.*?\)/g,"").replace(/[^\p{L}\p{N} \-'./]/gu,"").replace(/\s+/g," ").replace(/^[-\s]+|[-\s]+$/g,""); }
function animalKeyOf(raw){ let k = normKey(titleCase(animalBase(raw))); return _ALIASES[k]||k; }
/* mapa chaveOficial->nome dos animais já conhecidos (com e sem padrinho),
   já resolvendo duplicados unificados. */
function knownAnimals(){ return animalNomeMap(); }

const isAtivo = r => recRead(r.id).ativo !== false;
/* padrinho marcado "sem retorno" na Agenda: contato incerto, não respondeu —
   a contribuição dele deixa de ser contabilizada (igual a inativo), de forma
   reversível (desmarcou, volta a contar). Marca é por pessoa (padrinhoKey). */
const semRetornoDe = r => padRead(r.padrinhoKey || normKey(r.padrinho)).semRetorno === true;
/* entra nos cálculos financeiros/calendário: apadrinhamento ativo E padrinho com retorno */
const contaFin = r => isAtivo(r) && !semRetornoDe(r);
const effDia = r => { const o=recRead(r.id); return o.diaConf!=null ? o.diaConf : r.dia; };

/* Status de um apadrinhamento num mês (YYYY-MM) */
function statusOf(r, ym) {
  if (ym < START_YM) return "—";                   // antes do início do acompanhamento: não há mês a acompanhar
  const o = recRead(r.id);
  const p = o.pay[ym];
  if (p && p.status) return p.status;              // override manual
  const dia = effDia(r);
  const { y, m } = parseYM(ym);
  if (dia == null) {                                // sem dia definido
    if (ym < curYM) return "Atrasado";
    if (ym > curYM) return "Previsto";
    return "Pendente";
  }
  const due = new Date(y, m, Math.min(dia, daysInMonth(y,m))); due.setHours(0,0,0,0);
  if (ym > curYM) return "Previsto";
  if (ym < curYM) return "Atrasado";
  // mês atual
  if (due > today) return "Previsto";
  if (+due === +today) return "Pendente";
  return "Atrasado";
}
function dataEfetiva(r, ym){ const p = recRead(r.id).pay[ym]; return p && p.data ? p.data : ""; }

/* ---------- Navegação de visões ---------- */
let viewMonth = new Date(today.getFullYear(), today.getMonth(), 1); // dashboard/financeiro
let calMonth  = new Date(today.getFullYear(), today.getMonth(), 1);
let calFiltro = "todos";
let finFiltro = "todos";

const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

$$(".nav-item").forEach(b => b.addEventListener("click", () => {
  $$(".nav-item").forEach(x => x.classList.remove("active"));
  b.classList.add("active");
  const v = b.dataset.view;
  $$(".view").forEach(s => s.classList.add("hidden"));
  $("#view-" + v).classList.remove("hidden");
  $("#sidebar").classList.remove("open");
  render(v);
}));
$("#menu-toggle").addEventListener("click", () => $("#sidebar").classList.toggle("open"));

function render(v) {
  if (v === "dashboard") renderDashboard();
  else if (v === "calendario") renderCalendario();
  else if (v === "animais") renderAnimais();
  else if (v === "agenda") renderAgenda();
  else if (v === "financeiro") renderFinanceiro();
  else if (v === "relatorios") renderRelatorios();
  else if (v === "revisao") renderRevisao();
}

/* ============================================================
   DASHBOARD
   ============================================================ */
$$("#dash-nav-mes [data-mstep]").forEach(b => b.addEventListener("click", () => {
  viewMonth.setMonth(viewMonth.getMonth() + Number(b.dataset.mstep));
  clampMonth(viewMonth);
  renderDashboard();
}));

function activeRegs(){ return REGS.filter(contaFin); }

/* ---- Roster do abrigo: animais adicionados/removidos manualmente ---- */
function isOculto(key){
  const oc = store.animaisOcultos || [];
  return oc.includes(key) || oc.includes(resolveAnimalKey(key));
}
function nomeAnimal(key){
  const k = resolveAnimalKey(key);
  const m = animalNomeMap(); if (m[k]) return m[k];
  const ex = (store.animaisExtra||[]).find(a=>resolveAnimalKey(a.key)===k); if (ex) return ex.nome;
  return k;
}
function isExtra(key){ const k=resolveAnimalKey(key); return (store.animaisExtra||[]).some(a=>resolveAnimalKey(a.key)===k); }
/* base de animais sem padrinho = lista da planilha + adicionados no painel */
function semPadrinhoBase(){
  const map = {};
  SEM_PAD.forEach(a=>{ const k=resolveAnimalKey(a.animalKey); map[k] = { key:k, nome:nomeAnimal(k) }; });
  (store.animaisExtra||[]).forEach(a=>{ const k=resolveAnimalKey(a.key); map[k] = { key:k, nome:nomeAnimal(k) }; });
  return Object.values(map);
}
/* animais tirados do abrigo (fora do abrigo) */
function animaisRemovidos(){
  return (store.animaisOcultos||[])
    .map(k=>({ key:k, nome:nomeAnimal(k) }))
    .sort((a,b)=>a.nome.localeCompare(b.nome));
}

/* Animais cadastrados ainda sem padrinho (lista manual), excluindo os que já têm e os que saíram do abrigo */
function semPadrinhoAnimais(){
  const comPad = new Set();
  activeRegs().forEach(r => parcelasAtivasDe(r).forEach(p => { if (p.definido) comPad.add(p.animalKey); }));
  return semPadrinhoBase()
    .filter(a=>!comPad.has(a.key) && !isOculto(a.key))
    .map(a=>({
      key:a.key, nome:a.nome, definido:true, semPadrinho:true,
      padrinhos:0, total:0, forma:{}, regs:[]
    }));
}

function renderDashboard() {
  const ym = ymOf(viewMonth);
  const ativos = activeRegs();
  const comValor = ativos.filter(r => r.valor != null);
  const estimada = comValor.reduce((s,r)=>s+valorAtivoDe(r), 0);
  const padrinhos = new Set(ativos.map(r=>r.padrinhoKey)).size;
  const animais = aggAnimais(ativos).filter(a=>a.definido).length;
  const media = comValor.length ? estimada/comValor.length : 0;
  const comCad = ativos.filter(r=>r.cadastro);
  const avgMeses = comCad.length ? Math.round(comCad.reduce((s,r)=>s+(mesesDesde(r.cadastro)||0),0)/comCad.length) : null;

  let recebido=0, previsto=0, pendente=0, atrasado=0, nRec=0, nAtr=0;
  comValor.forEach(r => {
    const v = valorAtivoDe(r);
    previsto += v;
    const st = statusOf(r, ym);
    if (st==="Recebido"){ recebido += v; nRec++; }
    else if (st==="Atrasado"){ atrasado += v; nAtr++; }
  });
  pendente = previsto - recebido;

  $("#dash-nav-mes [data-mstep='-1']").disabled = (ym <= START_YM);   // trava antes de dez/2026
  $("#dash-mes-atual").textContent = MESES[viewMonth.getMonth()] + " " + viewMonth.getFullYear();
  $("#dash-mes-label").textContent = MESES[viewMonth.getMonth()] + "/" + viewMonth.getFullYear();
  $("#topbar-month").textContent = MESES[today.getMonth()].slice(0,3)+"/"+today.getFullYear();

  const cards = [
    ["💚","Arrecadação mensal estimada", money(estimada), comValor.length+" apadrinhamentos ativos","k-recebido"],
    ["👥","Padrinhos ativos", num.format(padrinhos), ativos.length+" apadrinhamentos no total",""],
    ["🐾","Animais apadrinhados", num.format(animais), "com padrinho ativo","k-accent"],
    ["📊","Valor médio", money(media), "por apadrinhamento",""],
    ["💰","Recebido no mês", money(recebido), nRec+" pagamento(s) confirmado(s)","k-recebido"],
    ["⏳","Pendente de receber", money(pendente), (nAtr?nAtr+" em atraso":"a confirmar"), nAtr? "k-atrasado":"k-pendente"],
    ["⏱️","Tempo médio de apadrinhamento", anosLabel(avgMeses), "fidelidade dos padrinhos ativos","k-accent"],
  ];
  $("#dash-cards").innerHTML = cards.map(c =>
    `<div class="kpi ${c[4]}"><div class="kpi-label">${c[0]} ${c[1]}</div>
     <div class="kpi-value">${c[2]}</div><div class="kpi-sub">${c[3]}</div></div>`).join("");

  // status chart (barras) — as 3 fatias somam o Previsto do mês.
  // "A vencer" + "Atrasado" = Pendente (o Atrasado é detalhe, não soma extra).
  const aVencer = previsto - recebido - atrasado;   // pendente ainda não vencido
  $("#dash-status-chart").innerHTML = barsHTML([
    ["Recebido", recebido, STATUS_COLOR.Recebido],
    ["A vencer", Math.max(aVencer,0), STATUS_COLOR.Previsto],
    ["Atrasado", atrasado, STATUS_COLOR.Atrasado],
  ], v=>money(v)) + `<p class="muted" style="margin-top:12px">As fatias somam o previsto do mês · <strong>Pendente = A vencer + Atrasado</strong> (o atrasado é parte do pendente).</p>`;

  // forma chart (donut)
  const fmap = {};
  comValor.forEach(r => fmap[r.forma] = (fmap[r.forma]||0) + r.valor);
  const fdata = Object.entries(fmap).map(([k,v]) => [k, v, FORMA_COLOR[k]||"#999"]);
  $("#dash-forma-chart").innerHTML = donutHTML(fdata, v=>money(v));

  // top animais
  const porAnimal = aggAnimais(ativos);
  const top = porAnimal.filter(a=>a.definido).sort((a,b)=>b.total-a.total).slice(0,8);
  $("#dash-top-animais").innerHTML = top.length ? barsHTML(
    top.map(a=>[a.nome, a.total, "#2f8f83"]), v=>money(v)) : emptyState("Sem dados");

  // alertas
  renderAlertas(ativos, porAnimal, ym);
}

function renderAlertas(ativos, porAnimal, ym) {
  const semAnimal = ativos.filter(r=>!r.animalDefinido).length;
  const revisarAnimal = ativos.filter(r=>r.animalRevisar).length;
  const semValor = ativos.filter(r=>r.valor==null).length;
  const semDia = ativos.filter(r=>effDia(r)==null).length;
  const semPad = semPadrinhoAnimais().length;
  const baixa = porAnimal.filter(a=>a.definido && a.total>0 && a.total<30).sort((a,b)=>a.total-b.total);
  const atrasados = ativos.filter(r=>r.valor!=null && statusOf(r,ym)==="Atrasado").length;
  const revisar = ativos.filter(r=>r.valorRevisar || r.diaRevisar).length;

  const items = [];
  if (semPad) items.push(["🏠", `<strong>${semPad}</strong> animal(is) ainda <strong>sem padrinho</strong> — precisam de apoio. Veja em Animais.`]);
  if (atrasados) items.push(["🔴", `<strong>${atrasados}</strong> pagamento(s) em atraso em ${MESES[viewMonth.getMonth()]}.`]);
  if (baixa.length) items.push(["🟠", `<strong>${baixa.length}</strong> animal(is) com baixa arrecadação (< R$30). Menor: <strong>${esc(baixa[0].nome)}</strong> (${money(baixa[0].total)}).`]);
  if (semDia) items.push(["📅", `<strong>${semDia}</strong> apadrinhamento(s) sem dia de pagamento definido — confirme no Calendário/Financeiro.`]);
  if (revisar) items.push(["✏️", `<strong>${revisar}</strong> registro(s) com valor/dia em texto livre marcados para revisão.`]);
  if (semAnimal) items.push(["🐾", `<strong>${semAnimal}</strong> apadrinhamento(s) sem animal definido no cadastro.`]);
  if (revisarAnimal) items.push(["🔎", `<strong>${revisarAnimal}</strong> registro(s) marcados <strong>“revisar”</strong> — podem não ser apadrinhamento (resgate, dúvida, doação geral). Veja no Financeiro e inative se não contam.`]);
  if (semValor) items.push(["💵", `<strong>${semValor}</strong> registro(s) sem valor informado.`]);
  if (!items.length) items.push(["✅","Nenhum ponto de atenção no momento."]);

  $("#dash-alertas").innerHTML = `<div class="alert-list">` +
    items.map(i=>`<div class="alert"><span class="a-ic">${i[0]}</span><div>${i[1]}</div></div>`).join("") + `</div>`;
}

/* ============================================================
   CALENDÁRIO
   ============================================================ */
$("#cal-prev").addEventListener("click", ()=>{ calMonth.setMonth(calMonth.getMonth()-1); clampMonth(calMonth); renderCalendario(); });
$("#cal-next").addEventListener("click", ()=>{ calMonth.setMonth(calMonth.getMonth()+1); renderCalendario(); });
$("#cal-hoje").addEventListener("click", ()=>{ calMonth = new Date(today.getFullYear(), today.getMonth(), 1); renderCalendario(); });
$$("#cal-filtros .chip").forEach(c => c.addEventListener("click", ()=>{
  $$("#cal-filtros .chip").forEach(x=>x.classList.remove("active"));
  c.classList.add("active"); calFiltro = c.dataset.filtro; renderCalendario();
}));

function matchFiltroCal(r, ym, dia) {
  const o = recRead(r.id);
  if (calFiltro==="pix") return r.forma==="PIX/Transferência";
  if (calFiltro==="cartao") return r.forma==="Cartão";
  const st = statusOf(r, ym);
  if (calFiltro==="atrasado") return st==="Atrasado";
  if (dia==null) return calFiltro==="todos";
  const isCur = ym===curYM;
  if (calFiltro==="hoje") return isCur && dia===today.getDate();
  if (calFiltro==="7dias"){ if(!isCur) return false; const diff=dia-today.getDate(); return diff>=0 && diff<=7; }
  if (calFiltro==="resto"){ if(!isCur) return false; return dia>=today.getDate(); }
  return true;
}

function renderCalendario() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth(), ym = ymOf(calMonth);
  $("#cal-title").textContent = MESES[m] + " " + y;
  $("#cal-prev").disabled = (ym <= START_YM);        // trava antes de dez/2026
  const ativos = activeRegs();

  // agrupar por dia
  const byDay = {}; const semDia = [];
  ativos.forEach(r => {
    if (!matchFiltroCal(r, ym, effDia(r))) return;
    const d = effDia(r);
    if (d==null) { semDia.push(r); return; }
    const dd = Math.min(d, daysInMonth(y,m));
    (byDay[dd] = byDay[dd] || []).push(r);
  });

  const first = new Date(y,m,1).getDay();
  const dim = daysInMonth(y,m);
  let html = DOW.map(d=>`<div class="cal-dow">${d}</div>`).join("");
  for (let i=0;i<first;i++) html += `<div class="cal-cell empty"></div>`;
  for (let d=1; d<=dim; d++) {
    const list = byDay[d] || [];
    const isHoje = ym===curYM && d===today.getDate();
    const total = list.reduce((s,r)=>s+(r.valor||0),0);
    const pills = list.slice(0,3).map(r=>{
      const st = statusOf(r, ym);
      let cls = st==="Atrasado"?"atrasado":st==="Recebido"?"recebido":"";
      if (!cls && ym===curYM){ const diff=d-today.getDate(); if(diff>=0&&diff<=3) cls="proximo"; }
      return `<div class="cal-pill ${cls}" title="${esc(r.padrinho)} · ${esc(r.animal)} · ${money(r.valor)}">${esc(firstName(r.padrinho))} · ${money(r.valor)}</div>`;
    }).join("");
    const more = list.length>3 ? `<div class="cal-more" data-more="${d}" title="Ver todas as ${list.length} pessoas deste dia">+${list.length-3} mais</div>` : "";
    html += `<div class="cal-cell ${isHoje?"hoje":""}" data-day="${d}">
      <div class="cal-daynum">${d}${list.length?`<span class="cnt">${list.length}</span>`:""}</div>
      <div class="cal-pills">${pills}${more}</div>
      ${total?`<div class="cal-total">${money(total)}</div>`:""}</div>`;
  }
  $("#cal-grid").innerHTML = html;
  $$("#cal-grid .cal-cell[data-day]").forEach(c => c.addEventListener("click", ()=>showDia(Number(c.dataset.day), ym)));
  $$("#cal-grid .cal-more").forEach(el => el.addEventListener("click", e=>{
    e.stopPropagation();
    showDiaModal(Number(el.dataset.more), ym);
  }));

  // detalhe padrão: hoje ou sem-dia aviso
  if (ym===curYM) showDia(today.getDate(), ym);
  else $("#cal-detalhe").innerHTML = emptyState("Clique em um dia para ver os pagamentos previstos.");

  if (semDia.length) {
    $("#cal-detalhe").insertAdjacentHTML("afterbegin",
      `<div class="alert" style="margin-bottom:12px"><span class="a-ic">📅</span><div><strong>${semDia.length}</strong> padrinho(s) sem dia definido não aparecem no calendário. Defina o dia habitual no Financeiro para gerar lembretes.</div></div>`);
  }
}
function firstName(n){ return String(n).split(" ")[0]; }

function diaList(d, ym) {
  const { y, m } = parseYM(ym);
  return activeRegs().filter(r => {
    const dd = effDia(r); if (dd==null) return false;
    return Math.min(dd, daysInMonth(y,m))===d && matchFiltroCal(r, ym, dd);
  });
}
function diaRowsHTML(list, ym) {
  return list.map(r=>{
    const st = statusOf(r, ym);
    return `<div class="padr-row">
      <div class="padr-info"><strong>${esc(r.padrinho)}</strong>
        <small>${esc(r.animal)} · ${esc(r.forma)} · padrinho desde ${fmtData(r.cadastro)} (${tempoLabel(r.cadastro)})</small></div>
      <div style="text-align:right">
        <div class="rank-val">${money(r.valor)}</div>
        <span class="badge ${st}">${st}</span></div></div>`;
  }).join("");
}

function showDia(d, ym) {
  const { m } = parseYM(ym);
  const list = diaList(d, ym);
  $("#cal-detalhe-titulo").textContent = `Dia ${d} de ${MESES[m]} — ${list.length} pagamento(s) · ${money(list.reduce((s,r)=>s+(r.valor||0),0))}`;
  if (!list.length){ $("#cal-detalhe").innerHTML = emptyState("Nenhum pagamento previsto neste dia."); return; }
  $("#cal-detalhe").innerHTML = diaRowsHTML(list, ym);
}

function showDiaModal(d, ym) {
  const { m } = parseYM(ym);
  const list = diaList(d, ym);
  const total = list.reduce((s,r)=>s+(r.valor||0),0);
  $("#modal-content").innerHTML = `
    <div class="modal-head"><h2>📅 Dia ${d} de ${MESES[m]}</h2><button class="icon-btn" id="modal-close">✕</button></div>
    <div class="modal-body">
      <p class="muted" style="margin:-4px 0 12px">${list.length} pagamento(s) previsto(s) · <strong>${money(total)}</strong></p>
      ${list.length ? diaRowsHTML(list, ym) : emptyState("Nenhum pagamento previsto neste dia.")}
    </div>`;
  $("#modal-backdrop").classList.remove("hidden");
  $("#modal-close").addEventListener("click", closeModal);
}

/* ============================================================
   ANIMAIS
   ============================================================ */
function aggAnimais(regs) {
  const nomeMap = animalNomeMap();
  const map = {};
  regs.forEach(r => {
    parcelasAtivasDe(r).forEach(p => {
      const k = p.animalKey;
      const definido = k !== "__sem_animal__";
      const a = map[k] || (map[k] = {
        key:k, nome: definido ? (nomeMap[k] || p.nome || k) : "⚠ s/ animal",
        definido, padrinhos:0, total:0, forma:{}, regs:[], _pads:new Set(),
      });
      a.total += (p.valor||0);
      a.forma[p.forma] = (a.forma[p.forma]||0) + (p.valor||0);
      a._pads.add(p.padrinhoKey);
      if (!a.regs.includes(p.reg)) a.regs.push(p.reg);
    });
  });
  const out = Object.values(map);
  out.forEach(a => { a.padrinhos = a._pads.size; delete a._pads; });
  return out;
}

$("#animal-search").addEventListener("input", renderAnimais);
$("#animal-sort").addEventListener("change", renderAnimais);
$("#btn-novo-animal").addEventListener("click", openNovoAnimalModal);

/* botão ✕ p/ tirar o animal do abrigo (só p/ animais reais) */
function removeBtnHTML(key){
  return `<button class="ac-remove" data-remove="${esc(key)}" title="Tirar do abrigo">✕</button>`;
}

function renderAnimais() {
  const ativos = activeRegs();
  const all = aggAnimais(ativos).concat(semPadrinhoAnimais()).filter(a=>!isOculto(a.key));
  const defs = all.filter(a=>a.definido);

  // rankings (só o abrigo atual — fora do abrigo não entra)
  const topPad = [...defs].sort((a,b)=>b.padrinhos-a.padrinhos).slice(0,5);
  const topArr = [...defs].sort((a,b)=>b.total-a.total).slice(0,5);
  const lowArr = [...defs].filter(a=>a.total>0).sort((a,b)=>a.total-b.total).slice(0,5);
  $("#rankings").innerHTML =
    rankCard("👑 Mais padrinhos", topPad, a=>a.padrinhos+" padr.") +
    rankCard("💎 Maior arrecadação", topArr, a=>money(a.total)) +
    rankCard("🔻 Menor arrecadação", lowArr, a=>money(a.total));

  // animais fora do abrigo (cinza, rótulo neutro) entram no fim do grid
  const fora = animaisRemovidos().map(a=>({ key:a.key, nome:a.nome, definido:true, foraDoAbrigo:true, padrinhos:0, total:0, forma:{}, regs:[] }));

  // grid
  const q = $("#animal-search").value.trim().toLowerCase();
  let list = all.concat(fora).filter(a => !q || a.nome.toLowerCase().includes(q));
  const sort = $("#animal-sort").value;
  const sorters = {
    "arrec-desc":(a,b)=>b.total-a.total, "arrec-asc":(a,b)=>a.total-b.total,
    "padr-desc":(a,b)=>b.padrinhos-a.padrinhos, "padr-asc":(a,b)=>a.padrinhos-b.padrinhos,
    "nome":(a,b)=>a.nome.localeCompare(b.nome),
  };
  list.sort(sorters[sort]);

  $("#animal-grid").innerHTML = list.length ? list.map(a=>{
    // fora do abrigo — cinza, rótulo neutro, com opção de trazer de volta
    if (a.foraDoAbrigo) return `<div class="animal-card fora">
      <div class="ac-name">🐾 ${esc(a.nome)}</div>
      <span class="badge-fora">Não está mais no abrigo</span>
      <div><button class="ac-restore" data-restore="${esc(a.key)}">↩ Trazer de volta</button>${
        isExtra(a.key) ? ` <button class="ac-restore ac-del" data-del="${esc(a.key)}">🗑 Excluir</button>` : ""
      }</div></div>`;
    const rm = a.definido ? removeBtnHTML(a.key) : "";
    if (a.semPadrinho) return `<div class="animal-card sem-padrinho" data-animal="${esc(a.key)}">
      ${rm}
      <div class="ac-name">🐾 ${esc(a.nome)}</div>
      <span class="badge-sp">🏠 Sem padrinho ainda</span>
      <div class="ac-stats" style="margin-top:10px"><span>0 padrinho(s)</span><span>—</span></div></div>`;
    const warn = a.total<30 || !a.definido;
    const segs = Object.entries(a.forma).map(([k,v])=>`<i style="flex:${v||1};background:${FORMA_COLOR[k]||'#999'}"></i>`).join("");
    return `<div class="animal-card ${warn?'warn':''}" data-animal="${esc(a.key)}">
      ${rm}
      <div class="ac-name">${a.definido?'🐾':'⚠'} ${esc(a.nome)}</div>
      <div class="ac-val">${money(a.total)}<span class="muted" style="font-size:.7rem"> /mês</span></div>
      <div class="ac-stats"><span>${a.padrinhos} padrinho(s)</span><span>${money(a.padrinhos?a.total/a.padrinhos:0)} méd.</span></div>
      <div class="ac-forma">${segs}</div></div>`;
  }).join("") : emptyState("Nenhum animal encontrado.");
  $$("#animal-grid .ac-remove").forEach(b => b.addEventListener("click", e=>{
    e.stopPropagation(); removerAnimal(b.dataset.remove);
  }));
  $$("#animal-grid [data-restore]").forEach(el => el.addEventListener("click", e=>{
    e.stopPropagation(); restaurarAnimal(el.dataset.restore);
  }));
  $$("#animal-grid [data-del]").forEach(el => el.addEventListener("click", e=>{
    e.stopPropagation(); excluirAnimalExtra(el.dataset.del);
  }));
  $$("#animal-grid .animal-card[data-animal]").forEach(c => c.addEventListener("click", ()=>showAnimalModal(c.dataset.animal)));
}

/* ---- adicionar / remover animais manualmente ---- */
function openNovoAnimalModal(){
  $("#modal-content").innerHTML = `
    <div class="modal-head"><h2>➕ Adicionar animal</h2><button class="icon-btn" id="modal-close">✕</button></div>
    <div class="modal-body">
      <form id="form-animal" class="form">
        <label>Nome do animal <span class="req">*</span>
          <input class="input" name="nome" required placeholder="Ex.: Thor" autocomplete="off"></label>
        <p class="muted" style="font-size:.82rem;margin:-4px 0 0">Entra no abrigo como <strong>sem padrinho</strong>. Quando alguém apadrinhá-lo, use o botão “Novo apadrinhamento”.</p>
        <div id="animal-erro" class="form-erro hidden"></div>
        <div class="form-actions">
          <button type="button" class="btn" id="animal-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary">Adicionar</button>
        </div>
      </form>
    </div>`;
  $("#modal-backdrop").classList.remove("hidden");
  $("#modal-close").addEventListener("click", closeModal);
  $("#animal-cancel").addEventListener("click", closeModal);
  $("#form-animal").addEventListener("submit", e=>{ e.preventDefault(); salvarNovoAnimal(e.target); });
}

function salvarNovoAnimal(form){
  const raw = (new FormData(form).get("nome")||"").trim();
  const erro = $("#animal-erro");
  if (!raw) return showErro(erro,"Informe o nome do animal.");
  const key = resolveAnimalKey(animalKeyOf(raw));
  if (!key) return showErro(erro,"Nome inválido.");
  const nome = titleCase(animalBase(raw)) || raw;
  const known = knownAnimals();
  const existe = known[key] || isExtra(key);
  if (existe) {
    if (isOculto(key)) {   // estava fora do abrigo -> traz de volta
      restaurarAnimal(key); closeModal(); return;
    }
    return showErro(erro, `“${known[key]||nome}” já está cadastrado.`);
  }
  store.animaisExtra = store.animaisExtra || [];
  store.animaisExtra.push({ key, nome, cadastro: todayISO() });
  saveStore(); closeModal();
  toast(nome+" adicionado ao abrigo ✓");
  renderAnimais();
}

function removerAnimal(key){
  const nome = nomeAnimal(key);
  const comPad = activeRegs().some(r=>r.animalDefinido && r.animalKey===key);
  let msg = `Tirar “${nome}” do abrigo?\n\nEle sai dos rankings e fica em cinza, marcado como “Não está mais no abrigo” (dá para trazer de volta quando quiser).`;
  if (comPad) msg += `\n\n⚠ Este animal tem apadrinhamento(s) ativo(s) — eles continuam no Financeiro. Se os padrinhos pararam de contribuir, inative-os na aba Padrinhos.`;
  if (!confirm(msg)) return;
  store.animaisOcultos = store.animaisOcultos || [];
  if (!store.animaisOcultos.includes(key)) store.animaisOcultos.push(key);
  saveStore();
  toast(nome+" saiu do abrigo");
  renderAnimais();
}

function restaurarAnimal(key){
  store.animaisOcultos = (store.animaisOcultos||[]).filter(k=>k!==key);
  saveStore();
  toast(nomeAnimal(key)+" de volta ao abrigo");
  renderAnimais();
}

function excluirAnimalExtra(key){
  const nome = nomeAnimal(key);
  if (!confirm(`Excluir definitivamente “${nome}”? Ele foi adicionado pelo painel e será removido de vez.`)) return;
  store.animaisExtra = (store.animaisExtra||[]).filter(a=>a.key!==key);
  store.animaisOcultos = (store.animaisOcultos||[]).filter(k=>k!==key);
  saveStore();
  toast(nome+" excluído");
  renderAnimais();
}

function rankCard(title, list, valfn) {
  const items = list.length ? list.map((a,i)=>
    `<div class="rank-item" data-animal="${esc(a.key)}">
       <span class="rank-pos">${i+1}</span>
       <span class="rank-name">${esc(a.nome)}</span>
       <span class="rank-val">${valfn(a)}</span></div>`).join("") : emptyState("—");
  return `<div class="rank-card"><h3>${title}</h3><div class="rank-list">${items}</div></div>`;
}
// delegação p/ rank-item (criados dinamicamente)
$("#rankings").addEventListener("click", e=>{
  const it = e.target.closest(".rank-item"); if (it) showAnimalModal(it.dataset.animal);
});

function showAnimalModal(key) {
  const ym = ymOf(viewMonth);
  key = resolveAnimalKey(key);
  // parcelas deste animal (um registro multi-animal entra só com a parte dele)
  const parcelas = [];
  activeRegs().forEach(r => parcelasAtivasDe(r).forEach(p => { if (p.animalKey === key) parcelas.push(p); }));
  if (!parcelas.length) {
    const sp = semPadrinhoAnimais().find(a=>a.key===key);
    if (sp) {
      $("#modal-content").innerHTML = `
        <div class="modal-head"><h2>🐾 ${esc(sp.nome)}</h2><button class="icon-btn" id="modal-close">✕</button></div>
        <div class="modal-body">
          <div class="alert" style="background:var(--surface-2)"><span class="a-ic">🏠</span>
            <div><strong>${esc(sp.nome)}</strong> ainda não tem padrinho. Quando alguém apadrinhá-lo,
            basta cadastrar o apadrinhamento que ele aparece normalmente nos indicadores.</div></div>
          <div class="form-actions" style="margin-top:16px">
            <button type="button" class="btn btn-ghost btn-sm" id="modal-remover">Tirar do abrigo</button>
          </div>
        </div>`;
      $("#modal-backdrop").classList.remove("hidden");
      $("#modal-close").addEventListener("click", closeModal);
      $("#modal-remover").addEventListener("click", ()=>{ closeModal(); removerAnimal(sp.key); });
    }
    return;
  }
  const total = parcelas.reduce((s,p)=>s+(p.valor||0),0);
  const nPad = new Set(parcelas.map(p=>p.padrinhoKey)).size;
  const forma = {}; parcelas.forEach(p=>{ forma[p.forma]=(forma[p.forma]||0)+(p.valor||0); });
  const a = { definido:true, nome:nomeAnimal(key), total, padrinhos:nPad, forma };
  const padrLines = parcelas.sort((x,y)=>(y.valor||0)-(x.valor||0)).map(p=>{
    const r = p.reg;
    const st = statusOf(r, ym);
    const rev = (r.valorRevisar?`<span class="tag-rev" title="Valor em texto livre: ${esc(r.valorRaw)}">rev</span>`:"");
    const multi = (recRead(r.id).rateio||[]).length>1
      ? `<span class="tag-rev" title="Padrinho divide R$ ${money(r.valor)} entre ${recRead(r.id).rateio.length} animais">parte</span>` : "";
    return `<div class="padr-row">
      <div class="padr-info"><strong>${esc(r.padrinho)}</strong>
        <small>dia ${effDia(r)??"—"} · ${esc(r.forma)} · desde ${fmtData(r.cadastro)} (${tempoLabel(r.cadastro)})</small></div>
      <div style="text-align:right"><div class="rank-val">${money(p.valor)} ${rev}${multi}</div>
        <span class="badge ${st}">${st}</span></div></div>`;
  }).join("");
  const segs = Object.entries(a.forma).map(([k,v])=>
    `<div class="legend-item"><span class="legend-dot" style="background:${FORMA_COLOR[k]||'#999'}"></span>${k}<span class="legend-val">${money(v)}</span></div>`).join("");

  $("#modal-content").innerHTML = `
    <div class="modal-head"><h2>${a.definido?'🐾':'⚠'} ${esc(a.nome)}</h2>
      <button class="icon-btn" id="modal-close">✕</button></div>
    <div class="modal-body">
      <div class="cards cards-sm" style="margin-bottom:16px">
        <div class="kpi k-recebido"><div class="kpi-label">Arrecadação mensal</div><div class="kpi-value">${money(a.total)}</div></div>
        <div class="kpi"><div class="kpi-label">Padrinhos ativos</div><div class="kpi-value">${a.padrinhos}</div></div>
      </div>
      <h3 style="margin-bottom:8px">Padrinhos</h3>
      ${padrLines}
      <h3 style="margin:16px 0 8px">Formas de pagamento</h3>
      <div class="legend">${segs}</div>
      <div class="form-actions" style="margin-top:16px">
        <button type="button" class="btn btn-ghost btn-sm" id="modal-remover">Tirar do abrigo</button>
      </div>
    </div>`;
  $("#modal-backdrop").classList.remove("hidden");
  $("#modal-close").addEventListener("click", closeModal);
  $("#modal-remover").addEventListener("click", ()=>{ closeModal(); removerAnimal(key); });
}
function closeModal(){ $("#modal-backdrop").classList.add("hidden"); }
$("#modal-backdrop").addEventListener("click", e=>{ if(e.target.id==="modal-backdrop") closeModal(); });
document.addEventListener("keydown", e=>{ if(e.key==="Escape") closeModal(); });

/* ============================================================
   AGENDA (contatos dos padrinhos · WhatsApp)
   ============================================================ */
let agendaFiltro = "todos";
let agendaLayout = (localStorage.getItem("agenda_layout") === "lista") ? "lista" : "cards";

/* Agrupa os registros por padrinho (pessoa), juntando contato e apadrinhamentos. */
function aggPadrinhos() {
  const map = {};
  REGS.forEach(r => {
    const k = r.padrinhoKey || normKey(r.padrinho);
    const p = map[k] || (map[k] = {
      key:k, nome:r.padrinho, tels:[], cpf:"", nasc:"", nascFmt:"",
      desde:null, regs:[]
    });
    // nome mais completo
    if (r.padrinho && r.padrinho.length > p.nome.length) p.nome = r.padrinho;
    // contato (primeiro não-vazio encontrado)
    if (r.tel && !p.tels.some(t=>t.fmt===r.tel)) p.tels.push({ fmt:r.tel, wa:r.telWa, incerto:r.telIncerto });
    if (!p.cpf && r.cpf) p.cpf = r.cpf;
    if (!p.nascFmt && r.nascFmt) { p.nascFmt = r.nascFmt; p.nasc = r.nasc; }
    // padrinho desde = cadastro mais antigo
    if (r.cadastro && (!p.desde || r.cadastro < p.desde)) p.desde = r.cadastro;
    p.regs.push(r);
  });
  Object.values(map).forEach(p => {
    p.semRetorno = padRead(p.key).semRetorno === true;
    p.ativos = p.regs.filter(isAtivo);
    // vínculos (parcela padrinho->animal) separados em ativos x histórico
    p.vinc = vinculosDe(p.regs);
    // "sem retorno" = contribuição incerta: não entra na conta (igual inativo)
    const contavel = p.semRetorno ? [] : p.ativos;
    // há apadrinhamento vigente? (parcelas ativas, não só registro ativo)
    p.temAtivo = !p.semRetorno && p.vinc.ativos.length > 0;
    // total mensal = soma só das parcelas ainda ativas (contado UMA vez)
    p.totalMes = contavel.reduce((s,r)=>s+valorAtivoDe(r),0);
    // animais vinculados (ativos) com a parcela de cada um — divide multi-animal
    const am = {};
    contavel.forEach(r => parcelasAtivasDe(r).forEach(pc => {
      if (!pc.definido) return;
      const a = am[pc.animalKey] || (am[pc.animalKey] = { key:pc.animalKey, nome:nomeAnimal(pc.animalKey), valor:0 });
      a.valor += pc.valor||0;
    }));
    p.animais = Object.values(am).sort((a,b)=>b.valor-a.valor);
  });
  return Object.values(map);
}

/* Link wa.me com mensagem pronta */
function waLink(wa, nome) {
  const saud = `Olá ${firstName(nome)}! Aqui é do Abrigo dos Animais Refugados 🐾`;
  return `https://wa.me/${wa}?text=${encodeURIComponent(saud)}`;
}

$("#agenda-search").addEventListener("input", renderAgenda);
$("#agenda-sort").addEventListener("change", renderAgenda);
$$("#agenda-filtros .chip").forEach(c => c.addEventListener("click", ()=>{
  $$("#agenda-filtros .chip").forEach(x=>x.classList.remove("active"));
  c.classList.add("active"); agendaFiltro = c.dataset.filtro; renderAgenda();
}));
$$("#agenda-layout .lt-btn").forEach(b => b.addEventListener("click", ()=>{
  agendaLayout = b.dataset.layout;
  localStorage.setItem("agenda_layout", agendaLayout);
  $$("#agenda-layout .lt-btn").forEach(x=>x.classList.toggle("active", x.dataset.layout===agendaLayout));
  renderAgenda();
}));

function renderAgenda() {
  $$("#agenda-layout .lt-btn").forEach(x=>x.classList.toggle("active", x.dataset.layout===agendaLayout));
  const q = $("#agenda-search").value.trim().toLowerCase();
  let list = aggPadrinhos();
  const total = list.length;        // total de padrinhos antes dos filtros (reaproveita a agregação)

  // filtros
  list = list.filter(p => {
    if (agendaFiltro==="ativos" && !p.temAtivo) return false;
    if (agendaFiltro==="whats" && !p.tels.some(t=>t.wa)) return false;
    if (agendaFiltro==="semtel" && p.tels.length) return false;
    if (!q) return true;
    const hay = (p.nome+" "+p.tels.map(t=>t.fmt).join(" ")+" "+p.cpf+" "+
      p.regs.map(r=>r.animal).join(" ")).toLowerCase();
    return hay.includes(q);
  });

  // ordenação
  const sort = $("#agenda-sort").value;
  const sorters = {
    nome:(a,b)=>a.nome.localeCompare(b.nome),
    antigos:(a,b)=>(a.desde||"9999")<(b.desde||"9999")?-1:1,
    recentes:(a,b)=>(a.desde||"")>(b.desde||"")?-1:1,
  };
  list.sort(sorters[sort] || sorters.nome);

  $("#agenda-count").textContent =
    `${list.length} de ${total} padrinho(s)` + (q||agendaFiltro!=="todos" ? " (filtrado)" : "");

  const grid = $("#agenda-grid");
  grid.className = agendaLayout === "lista" ? "agenda-list" : "agenda-grid";
  if (!list.length){ grid.innerHTML = emptyState("Nenhum padrinho encontrado com esse filtro."); return; }
  grid.innerHTML = agendaLayout === "lista" ? agendaListaHTML(list) : list.map(agendaCardHTML).join("");

  grid.querySelectorAll('[data-act="encerrar"]').forEach(el => el.addEventListener("click", e=>{
    const b = e.currentTarget;
    openEncerrarModal(Number(b.dataset.id), b.dataset.ak, b.dataset.nome, b.dataset.pad);
  }));
  grid.querySelectorAll('[data-act="reabrir"]').forEach(el => el.addEventListener("click", e=>{
    const b = e.currentTarget;
    reabrirVinculo(Number(b.dataset.id), b.dataset.ak);
    toast("Apadrinhamento reativado"); renderAgenda();
  }));
  grid.querySelectorAll('[data-act="add-animal"]').forEach(el => el.addEventListener("click", e=>{
    openAddAnimalModal(e.currentTarget.dataset.key);
  }));

  grid.querySelectorAll('[data-act="retorno"]').forEach(el => el.addEventListener("click", e=>{
    const key = e.currentTarget.dataset.key;
    const o = padRec(key); o.semRetorno = !o.semRetorno; saveStore();
    toast(o.semRetorno?"Marcado como sem retorno":"Marcação de sem retorno removida"); renderAgenda();
  }));
}

/* botão WhatsApp (ou telefone simples / "sem telefone") */
function telsHTML(p){
  if (!p.tels.length) return `<span class="muted">Sem telefone cadastrado</span>`;
  return p.tels.map(t => {
    if (t.wa) return `<a class="wa-btn" href="${waLink(t.wa, p.nome)}" target="_blank" rel="noopener">
      <span class="wa-ic">💬</span> WhatsApp <span class="wa-num">${esc(t.fmt)}</span>${t.incerto?' <span class="tag-rev" title="Número sem DDD no cadastro — presumimos (62). Confira.">DDD?</span>':''}</a>`;
    return `<span class="tel-plain">📞 ${esc(t.fmt)}</span>`;
  }).join("");
}

/* Uma linha do histórico de apadrinhamentos (vínculo encerrado ou inativado). */
function histRowHTML(v, padNome){
  const enc = v.encerrado;
  const motivo = enc ? (MOTIVO_LABEL[enc.motivo] || "Encerrado") : "Inativado";
  const icon = enc ? (MOTIVO_ICON[enc.motivo] || "✏️") : "⏸️";
  const cls = enc ? ("m-" + (enc.motivo || "outro")) : "m-inativo";
  const periodo = `${fmtData(v.desde)} — ${enc ? fmtData(enc.data) : "—"}`;
  const obs = (enc && enc.obs) ? `<div class="hist-obs">“${esc(enc.obs)}”</div>` : "";
  const nPag = pagRecebidos(v.id);
  const pag = nPag ? ` · <span title="Pagamentos preservados — nada foi apagado">💰 ${nPag} recebimento(s) registrado(s)</span>` : "";
  return `<div class="hist-row">
    <div class="hist-line">
      <span class="hist-nome">🐾 ${esc(v.nome)}</span>
      <span class="hist-badge ${cls}">${icon} ${motivo}</span>
      <button class="hist-reabrir" data-act="reabrir" data-id="${v.id}" data-ak="${esc(v.animalKey)}" title="Voltar este animal para os apadrinhamentos ativos">↩ Reativar</button>
    </div>
    <div class="hist-meta">${periodo}${v.valor?` · ${money(v.valor)}/mês`:""}${pag}</div>
    ${obs}
  </div>`;
}

/* Bloco "Animais apadrinhados" (ativos + histórico + adicionar) de um padrinho. */
function padAnimaisHTML(p){
  const { ativos, historico } = p.vinc;
  const ativosHTML = ativos.length ? ativos.map(v => `
    <div class="ag-apad">
      <span class="ag-apad-info">🐾 ${esc(v.nome)}${v.valor?` · ${money(v.valor)}`:""}</span>
      <button class="apad-enc" data-act="encerrar" data-id="${v.id}" data-ak="${esc(v.animalKey)}" data-nome="${esc(v.nome)}" data-pad="${esc(p.nome)}" title="Encerrar este apadrinhamento">Encerrar</button>
    </div>`).join("")
    : `<p class="ag-empty">Nenhum apadrinhamento ativo.</p>`;
  const addBtn = `<button class="apad-add" data-act="add-animal" data-key="${esc(p.key)}">➕ Adicionar animal</button>`;
  const hist = historico.length
    ? `<details class="ag-hist"><summary>🗂️ Histórico de apadrinhamentos (${historico.length})</summary>
         <div class="ag-hist-body">${historico.map(v=>histRowHTML(v,p.nome)).join("")}</div></details>`
    : "";
  return `<div class="ag-animais-head">🐾 Animais apadrinhados${ativos.length?` · <strong>${ativos.length} ativo(s)</strong>`:""}</div>
    <div class="ag-animais">${ativosHTML}</div>
    <div class="ag-add-wrap">${addBtn}</div>
    ${hist}`;
}

function agendaCardHTML(p){
  const meta = [];
  if (p.nascFmt) meta.push(`🎂 ${esc(p.nascFmt)}`);
  if (p.cpf) meta.push(`🪪 ${esc(p.cpf)}`);
  return `<div class="agenda-card${p.temAtivo?"":" inativo"}${p.semRetorno?" sem-retorno":""}">
    <div class="ag-top">
      <div class="ag-name">${esc(p.nome)}</div>
      ${p.semRetorno
        ? `<span class="ag-badge retorno">📵 sem retorno · não contabilizado</span>`
        : p.temAtivo
          ? `<span class="ag-badge ativo">ativo · ${money(p.totalMes)}/mês</span>`
          : `<span class="ag-badge">inativo</span>`}
    </div>
    <div class="ag-desde">Padrinho desde <strong>${fmtData(p.desde)}</strong>${p.desde?` · ${tempoLabel(p.desde)}`:""}</div>
    <div class="ag-contato">${telsHTML(p)}</div>
    ${meta.length?`<div class="ag-meta">${meta.join('<span class="dot">·</span>')}</div>`:""}
    ${padAnimaisHTML(p)}
    <div class="ag-actions">
      <button class="retorno-btn${p.semRetorno?" on":""}" data-act="retorno" data-key="${esc(p.key)}" title="Marcar quando você tentou contato e não teve retorno">
        ${p.semRetorno?"✓ Sem retorno (marcado)":"📵 Marcar sem retorno"}
      </button>
    </div>
  </div>`;
}

function agendaListaHTML(list){
  const rows = list.map(p => {
    const animais = padAnimaisHTML(p);
    const badge = p.semRetorno
      ? `<span class="ag-badge retorno">📵 sem retorno</span>`
      : p.temAtivo
        ? `<span class="ag-badge ativo">${money(p.totalMes)}/mês</span>`
        : `<span class="ag-badge">inativo</span>`;
    const retBtn = `<button class="retorno-btn retorno-btn-sm${p.semRetorno?" on":""}" data-act="retorno" data-key="${esc(p.key)}" title="Marcar quando você tentou contato e não teve retorno">${p.semRetorno?"✓ Sem retorno":"📵 Sem retorno"}</button>`;
    return `<tr class="${p.temAtivo?"":"inativo"}${p.semRetorno?" sem-retorno":""}">
      <td><div class="al-nome">${esc(p.nome)}</div>${badge} ${retBtn}</td>
      <td class="al-desde">${fmtData(p.desde)}<small>${p.desde?tempoLabel(p.desde):""}</small></td>
      <td>${telsHTML(p)}</td>
      <td class="muted al-nowrap">${p.nascFmt?esc(p.nascFmt):"—"}</td>
      <td class="muted al-nowrap">${p.cpf?esc(p.cpf):"—"}</td>
      <td class="al-animais">${animais||"—"}</td>
    </tr>`;
  }).join("");
  return `<div class="table-wrap"><table class="table agenda-table">
    <thead><tr><th>Padrinho</th><th>Desde</th><th>Contato</th><th>Nasc.</th><th>CPF</th><th>Apadrinha</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

/* ---- Modal: encerrar apadrinhamento (pede o motivo) ---- */
function openEncerrarModal(id, ak, nome, padNome){
  $("#modal-content").innerHTML = `
    <div class="modal-head"><h2>🔚 Encerrar apadrinhamento</h2><button class="icon-btn" id="modal-close">✕</button></div>
    <div class="modal-body">
      <p class="muted" style="margin:-4px 0 14px">Encerrar o apadrinhamento de <strong>${esc(nome)}</strong> por <strong>${esc(padNome)}</strong>. O vínculo vai para o <strong>histórico</strong> e os pagamentos já registrados são preservados.</p>
      <form id="form-enc" class="form">
        <div class="enc-motivos">
          <label class="enc-opt"><input type="radio" name="motivo" value="adotado" checked> <span>🏡 Animal adotado</span></label>
          <label class="enc-opt"><input type="radio" name="motivo" value="faleceu"> <span>🕊️ Animal faleceu</span></label>
          <label class="enc-opt"><input type="radio" name="motivo" value="saiu"> <span>🚪 Animal saiu do abrigo</span></label>
          <label class="enc-opt"><input type="radio" name="motivo" value="outro"> <span>✏️ Outro motivo</span></label>
        </div>
        <label id="enc-obs-wrap" class="hidden">Observação
          <textarea class="input" name="obs" rows="2" placeholder="Descreva o motivo do encerramento" autocomplete="off"></textarea></label>
        <p class="enc-aviso">ℹ️ Isso <strong>não</strong> altera a situação do animal no cadastro do abrigo — encerra apenas este vínculo. Para tirar o animal do abrigo, use a aba <strong>Animais</strong>.</p>
        <div id="enc-erro" class="form-erro hidden"></div>
        <div class="form-actions">
          <button type="button" class="btn" id="enc-cancel">Cancelar</button>
          <button type="submit" class="btn btn-danger">Encerrar apadrinhamento</button>
        </div>
      </form>
    </div>`;
  $("#modal-backdrop").classList.remove("hidden");
  $("#modal-close").addEventListener("click", closeModal);
  $("#enc-cancel").addEventListener("click", closeModal);
  const obsWrap = $("#enc-obs-wrap");
  $$('#form-enc input[name="motivo"]').forEach(r => r.addEventListener("change", ()=>{
    obsWrap.classList.toggle("hidden", r.value !== "outro" || !r.checked);
    if (!obsWrap.classList.contains("hidden")) obsWrap.querySelector("textarea").focus();
  }));
  $("#form-enc").addEventListener("submit", e=>{
    e.preventDefault();
    const fd = new FormData(e.target);
    const motivo = fd.get("motivo");
    const obs = (fd.get("obs")||"").trim();
    if (motivo === "outro" && !obs) return showErro($("#enc-erro"), "Descreva o motivo em “Observação”.");
    encerrarVinculo(id, ak, motivo, obs);
    closeModal();
    toast(`Apadrinhamento de ${nome} encerrado · ${MOTIVO_LABEL[motivo]}`);
    renderAgenda();
  });
}

/* ---- Modal: adicionar animal(is) a um padrinho ---- */
function openAddAnimalModal(padKey){
  const p = aggPadrinhos().find(x => x.key === padKey);
  if (!p) return;
  const ativosSet = new Set(p.vinc.ativos.map(v => v.animalKey));
  const histSet   = new Set(p.vinc.historico.map(v => v.animalKey));
  const known = Object.entries(knownAnimals())
    .map(([key,nome]) => ({ key: resolveAnimalKey(key), nome }))
    .filter(a => !ativosSet.has(a.key) && !isOculto(a.key))
    .reduce((acc,a)=>{ if(!acc.some(x=>x.key===a.key)) acc.push(a); return acc; }, [])
    .sort((a,b)=>a.nome.localeCompare(b.nome));
  const listHTML = known.length ? known.map(a=>`
    <label class="aa-item" data-nome="${esc(a.nome.toLowerCase())}">
      <input type="checkbox" value="${esc(a.key)}">
      <span>${esc(a.nome)}${histSet.has(a.key)?' <span class="aa-hist">já apadrinhou antes</span>':''}</span>
    </label>`).join("")
    : `<p class="muted" style="padding:6px 2px">Nenhum animal cadastrado disponível. Use o campo abaixo para adicionar um novo.</p>`;
  $("#modal-content").innerHTML = `
    <div class="modal-head"><h2>➕ Adicionar animal</h2><button class="icon-btn" id="modal-close">✕</button></div>
    <div class="modal-body">
      <p class="muted" style="margin:-4px 0 14px">Vincular novos animais a <strong>${esc(p.nome)}</strong>. Marque abaixo os animais já cadastrados e/ou informe um novo. O valor vale para cada animal adicionado (ajustável depois no Financeiro).</p>
      <form id="form-add" class="form">
        <label>Animais cadastrados
          <input class="input input-sm" id="aa-search" placeholder="🔍 filtrar lista..." autocomplete="off"></label>
        <div class="aa-list" id="aa-list">${listHTML}</div>
        <label>Adicionar um animal novo (ainda sem cadastro)
          <input class="input" name="novo" placeholder="Ex.: Boaventura" autocomplete="off"></label>
        <div class="form-row">
          <label>Valor por animal (R$) <span class="req">*</span>
            <input class="input" name="valor" type="number" min="1" step="0.01" required placeholder="50,00"></label>
          <label>Dia do pagamento
            <input class="input" name="dia" type="number" min="1" max="31" placeholder="1 a 31"></label>
        </div>
        <label>Forma de pagamento
          <select class="input" name="forma">
            <option value="PIX/Transferência">PIX / Transferência</option>
            <option value="Cartão">Cartão de crédito</option>
          </select></label>
        <div id="aa-erro" class="form-erro hidden"></div>
        <div class="form-actions">
          <button type="button" class="btn" id="aa-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary">Adicionar</button>
        </div>
      </form>
    </div>`;
  $("#modal-backdrop").classList.remove("hidden");
  $("#modal-close").addEventListener("click", closeModal);
  $("#aa-cancel").addEventListener("click", closeModal);
  $("#aa-search").addEventListener("input", e=>{
    const q = e.target.value.trim().toLowerCase();
    $$("#aa-list .aa-item").forEach(it => it.classList.toggle("hidden", q && !it.dataset.nome.includes(q)));
  });
  $("#form-add").addEventListener("submit", e=>{ e.preventDefault(); salvarAddAnimais(p, e.target); });
}

function salvarAddAnimais(p, form){
  const fd = new FormData(form);
  const erro = $("#aa-erro");
  const valor = parseFloat(String(fd.get("valor")).replace(",","."));
  if (!(valor>0)) return showErro(erro, "Informe um valor válido.");
  const diaRaw = (fd.get("dia")||"").trim();
  const dia = diaRaw ? Math.max(1, Math.min(31, parseInt(diaRaw,10))) : null;
  const forma = fd.get("forma") || "PIX/Transferência";

  const alvos = []; const seen = new Set();
  $$('#aa-list input:checked').forEach(i => {
    const k = resolveAnimalKey(i.value);
    if (k && !seen.has(k)) { seen.add(k); alvos.push({ key:k, nome: nomeAnimal(k) }); }
  });
  const novoRaw = (fd.get("novo")||"").trim();
  if (novoRaw) {
    const nk = resolveAnimalKey(animalKeyOf(novoRaw));
    if (nk && !seen.has(nk)) {
      const known = knownAnimals();
      seen.add(nk);
      alvos.push({ key:nk, nome: known[nk] || titleCase(animalBase(novoRaw)) || novoRaw });
    }
  }
  if (!alvos.length) return showErro(erro, "Selecione na lista ou informe ao menos um animal.");

  const ativosSet = new Set(p.vinc.ativos.map(v => v.animalKey));
  const tmpl = p.regs[0] || {};
  let add = 0, dup = 0;
  alvos.forEach(a => {
    if (ativosSet.has(a.key)) { dup++; return; }   // evita vínculo duplicado
    store.nextId = (store.nextId || 100000) + 1;
    const reg = {
      id: store.nextId, padrinho: p.nome, padrinhoKey: p.key,
      animal: a.nome, animalKey: a.key, animalDefinido: true, multiAnimal: false,
      valor: Math.round(valor*100)/100, valorRaw: String(valor), valorRevisar: false,
      dia, diaRaw, diaRevisar: false, forma, formaRaw: forma, banco: "",
      tel: tmpl.tel || "", telWa: tmpl.telWa || null, telIncerto: !!tmpl.telIncerto,
      cpf: tmpl.cpf || "", nasc: tmpl.nasc || "", nascFmt: tmpl.nascFmt || "",
      cadastro: todayISO(), cadastroAno: today.getFullYear(), _novo: true,
    };
    store.novos = store.novos || [];
    store.novos.push(reg);
    REGS.push(reg);
    rec(reg.id).ativo = true;
    add++;
  });
  saveStore();
  closeModal();
  toast(add
    ? `${add} animal(is) adicionado(s)${dup?` · ${dup} já era(m) ativo(s)`:""} ✓`
    : "Nenhum animal novo — já eram apadrinhamentos ativos.");
  renderAgenda();
}

/* ============================================================
   FINANCEIRO
   ============================================================ */
$("#fin-prev").addEventListener("click", ()=>{ viewMonth.setMonth(viewMonth.getMonth()-1); clampMonth(viewMonth); renderFinanceiro(); });
$("#fin-next").addEventListener("click", ()=>{ viewMonth.setMonth(viewMonth.getMonth()+1); renderFinanceiro(); });
$$("#fin-filtros .chip").forEach(c => c.addEventListener("click", ()=>{
  $$("#fin-filtros .chip").forEach(x=>x.classList.remove("active"));
  c.classList.add("active"); finFiltro = c.dataset.status; renderFinanceiro();
}));
$("#fin-search").addEventListener("input", renderFinanceiro);

function renderFinanceiro() {
  const ym = ymOf(viewMonth);
  $("#fin-title").textContent = MESES[viewMonth.getMonth()] + " " + viewMonth.getFullYear();
  $("#fin-prev").disabled = (ym <= START_YM);        // trava antes de dez/2026
  const q = $("#fin-search").value.trim().toLowerCase();

  // resumo
  // Regra única (igual ao Dashboard):
  //   Previsto = total com vencimento no mês · Recebido = efetivamente recebido
  //   Pendente = Previsto − Recebido (inclui atrasados)
  //   Atrasado = parte do Pendente já vencida (detalhe, não soma de novo)
  const ativos = activeRegs().filter(r=>r.valor!=null);
  let prev=0, recv=0, atr=0;
  ativos.forEach(r=>{ const v=valorAtivoDe(r); prev+=v; const st=statusOf(r,ym);
    if(st==="Recebido")recv+=v; else if(st==="Atrasado")atr+=v; });
  const pend = prev - recv;                       // pendente inclui os atrasados
  const pct = prev? Math.round(recv/prev*100):0;
  $("#fin-resumo").innerHTML = [
    ["Previsto",money(prev),"k-previsto"],["Recebido",money(recv),"k-recebido"],
    ["Pendente",money(pend),"k-pendente"],["Atrasado",money(atr),"k-atrasado"],
    ["% Recebido",pct+"%",""],
  ].map(c=>`<div class="kpi ${c[2]}"><div class="kpi-label">${c[0]}</div><div class="kpi-value" style="font-size:1.3rem">${c[1]}</div></div>`).join("") +
    `<p class="muted" style="grid-column:1/-1;margin:2px 2px 0;font-size:.8rem">Pendente = Previsto − Recebido (inclui os atrasados). Atrasado é a parte já vencida, não é somado de novo.</p>`;

  // linhas (inclui inativos no fim, acinzentados? mostramos só ativos + os que batem busca)
  let rows = REGS.filter(r => {
    if (q && !(r.padrinho.toLowerCase().includes(q) || String(r.animal).toLowerCase().includes(q))) return false;
    if (finFiltro!=="todos") return contaFin(r) && r.valor!=null && statusOf(r,ym)===finFiltro;
    return true;
  });
  rows.sort((a,b)=> (contaFin(b)-contaFin(a)) || ((effDia(a)??99)-(effDia(b)??99)) );

  const STATUSES = ["Previsto","Recebido","Pendente","Atrasado"];
  $("#fin-tbody").innerHTML = rows.map(r=>{
    const semRet = semRetornoDe(r);
    const conta = contaFin(r);                       // entra na conta: ativo E com retorno
    const st = (conta && r.valor!=null) ? statusOf(r, ym) : "—";
    const de = dataEfetiva(r, ym);
    const opts = STATUSES.map(s=>`<option ${s===st?"selected":""}>${s}</option>`).join("");
    const diaTxt = effDia(r)!=null ? "dia "+effDia(r) : `<span class="tag-rev" title="${esc(r.diaRaw)||'não informado'}">definir</span>`;
    return `<tr data-id="${r.id}" style="${conta?"":"opacity:.45"}">
      <td>${esc(r.padrinho)}${semRet?' <span class="tag-semret" title="Padrinho sem retorno — contribuição não contabilizada. Desmarque na aba Padrinhos para voltar a contar.">sem retorno</span>':''}${r._novo?' <span class="tag-novo">novo</span>':''}${r._novo?' <button class="del-novo" data-act="del" title="Excluir este cadastro">🗑️</button>':''}</td>
      <td>${r.animalDefinido?esc(r.animal):'<span class="muted">⚠ s/ animal</span>'+(r.animalRevisar?` <span class="tag-rev" title="${esc(r.animalRaw)||''}">revisar</span>`:'')}</td>
      <td class="num">${r.valor!=null?money(r.valor):'<span class="tag-rev">s/ valor</span>'}</td>
      <td>${diaTxt}</td>
      <td><input type="date" class="input input-sm" data-act="data" value="${de}" ${conta&&r.valor!=null?"":"disabled"}></td>
      <td>${esc(r.forma)}</td>
      <td><select class="status-select" data-act="status" ${conta&&r.valor!=null?"":"disabled"} style="color:${STATUS_COLOR[st]||'#999'}">${opts}</select></td>
    </tr>`;
  }).join("") || `<tr><td colspan="7">${emptyState("Nenhum registro.")}</td></tr>`;

  $$("#fin-tbody tr").forEach(tr=>{
    const id = Number(tr.dataset.id);
    tr.querySelector('[data-act="status"]')?.addEventListener("change", e=>{
      const o = rec(id); const ym2=ym; o.pay[ym2]=o.pay[ym2]||{}; o.pay[ym2].status=e.target.value;
      if (e.target.value==="Recebido" && !o.pay[ym2].data) o.pay[ym2].data = todayISO();
      saveStore(); toast("Status atualizado"); renderFinanceiro();
    });
    tr.querySelector('[data-act="data"]')?.addEventListener("change", e=>{
      const o = rec(id); o.pay[ym]=o.pay[ym]||{}; o.pay[ym].data=e.target.value;
      if (e.target.value && (!o.pay[ym].status || o.pay[ym].status!=="Recebido")) o.pay[ym].status="Recebido";
      saveStore(); toast("Data registrada"); renderFinanceiro();
    });
    tr.querySelector('[data-act="del"]')?.addEventListener("click", ()=>{
      if (confirm("Excluir este apadrinhamento cadastrado pelo painel? (não afeta a planilha original)")) excluirNovo(id);
    });
  });
}
function todayISO(){ return today.getFullYear()+"-"+String(today.getMonth()+1).padStart(2,"0")+"-"+String(today.getDate()).padStart(2,"0"); }

/* ============================================================
   RELATÓRIOS
   ============================================================ */
function initRelFiltros(){
  const defs = aggAnimais(REGS).filter(a=>a.definido).sort((a,b)=>a.nome.localeCompare(b.nome));
  $("#rel-animal").innerHTML = `<option value="">Todos os animais</option>` +
    defs.map(a=>`<option value="${esc(a.key)}">${esc(a.nome)}</option>`).join("");
  const anos = [...new Set(REGS.map(r=>r.cadastroAno).filter(Boolean))].sort();
  $("#rel-ano").innerHTML = `<option value="">Todos</option>` + anos.map(a=>`<option>${a}</option>`).join("");
  $("#rel-animal").addEventListener("change", renderRelatorios);
  $("#rel-ano").addEventListener("change", renderRelatorios);
}

function renderRelatorios() {
  const fa = $("#rel-animal").value, fy = $("#rel-ano").value;
  const faKey = fa ? resolveAnimalKey(fa) : null;
  let regs = activeRegs().filter(r=>r.valor!=null);
  if (faKey) regs = regs.filter(r=>regTemAnimal(r, faKey));
  if (fy) regs = regs.filter(r=>String(r.cadastroAno)===fy);
  // ao filtrar por um animal, considera só a PARCELA daquele animal (divide multi-animal)
  const valDe = r => faKey ? parcelasDe(r).filter(p=>p.animalKey===faKey).reduce((s,p)=>s+(p.valor||0),0) : (r.valor||0);

  const estimada = regs.reduce((s,r)=>s+valDe(r),0);
  // recebido acumulado (todas as marcações)
  let recTotal=0, recMes=0;
  const evol = {}; // ym -> recebido
  regs.forEach(r=>{ const o=recRead(r.id); const v=valDe(r);
    Object.entries(o.pay).forEach(([ym,p])=>{ if(ym>=START_YM && p.status==="Recebido"){ recTotal+=v; evol[ym]=(evol[ym]||0)+v; if(ym===curYM)recMes+=v; } });
  });
  const pctMes = estimada? Math.round(recMes/estimada*100):0;

  $("#rel-cards").innerHTML = [
    ["Estimada /mês", money(estimada),"k-previsto"],
    ["Recebido no mês", money(recMes),"k-recebido"],
    ["% recebido (mês)", pctMes+"%",""],
    ["Pendente (mês)", money(estimada-recMes),"k-pendente"],
    ["Recebido acumulado", money(recTotal),"k-recebido"],
  ].map(c=>`<div class="kpi ${c[2]}"><div class="kpi-label">${c[0]}</div><div class="kpi-value" style="font-size:1.3rem">${c[1]}</div></div>`).join("");

  // evolução últimos 12 meses (recebido) com referência estimada
  const months=[]; const base=new Date(today.getFullYear(), today.getMonth(),1);
  for(let i=11;i>=0;i--){ const d=new Date(base.getFullYear(),base.getMonth()-i,1); const ym=ymOf(d); if(ym>=START_YM) months.push(ym); }   // acompanhamento começa em dez/2026
  const maxV = Math.max(estimada, ...months.map(m=>evol[m]||0), 1);
  $("#rel-evolucao").innerHTML = colBarsHTML(months.map(m=>{
    const [yy,mm]=m.split("-"); return { label:MESES[+mm-1].slice(0,3)+"/"+yy.slice(2), val:evol[m]||0 };
  }), maxV, estimada) +
    `<p class="muted" style="margin-top:10px">Linha pontilhada = arrecadação estimada (${money(estimada)}). As barras sobem conforme você confirma recebimentos no Financeiro — não há pagamentos fictícios.</p>`;

  // formas donut
  const fmap={}; regs.forEach(r=>fmap[r.forma]=(fmap[r.forma]||0)+valDe(r));
  $("#rel-formas").innerHTML = donutHTML(Object.entries(fmap).map(([k,v])=>[k,v,FORMA_COLOR[k]||"#999"]), v=>money(v));

  // por animal
  const porA = aggAnimais(regs).filter(a=>a.definido && (!faKey || a.key===faKey)).sort((a,b)=>b.total-a.total).slice(0,15);
  $("#rel-por-animal").innerHTML = porA.length? barsHTML(porA.map(a=>[a.nome+" ("+a.padrinhos+")", a.total, "#2f8f83"]), v=>money(v)) : emptyState("Sem dados");
}

/* ============================================================
   GRÁFICOS (SVG/HTML puro, sem libs)
   ============================================================ */
function barsHTML(data, fmt) {
  const max = Math.max(...data.map(d=>d[1]), 1);
  return `<div class="bars">` + data.map(d=>`
    <div class="bar-row"><span class="bar-label" title="${esc(d[0])}">${esc(d[0])}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${(d[1]/max*100).toFixed(1)}%;background:${d[2]||'#2f8f83'}"></div></div>
      <span class="bar-val">${fmt?fmt(d[1]):d[1]}</span></div>`).join("") + `</div>`;
}

function colBarsHTML(data, max, refLine) {
  const W=100/data.length;
  const refY = refLine!=null ? (100 - refLine/max*100) : null;
  const cols = data.map(d=>{
    const h = d.val/max*100;
    return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px">
      <div style="flex:1;width:100%;display:flex;align-items:flex-end;justify-content:center">
        <div title="${d.label}: ${money(d.val)}" style="width:60%;height:${h.toFixed(1)}%;min-height:${d.val?3:0}px;background:linear-gradient(180deg,#39a99b,#2f8f83);border-radius:5px 5px 0 0"></div>
      </div>
      <span style="font-size:.64rem;color:var(--ink-soft)">${d.label}</span></div>`;
  }).join("");
  const ref = refY!=null ? `<div style="position:absolute;left:0;right:0;top:${refY.toFixed(1)}%;border-top:2px dashed var(--accent);pointer-events:none"></div>` : "";
  return `<div style="position:relative;height:200px;display:flex;align-items:stretch;gap:2px">${cols}${ref}</div>`;
}

function donutHTML(data, fmt) {
  const total = data.reduce((s,d)=>s+d[1],0);
  if (!total) return emptyState("Sem dados");
  const R=52, C=2*Math.PI*R; let off=0;
  const segs = data.map(d=>{
    const frac=d[1]/total, len=frac*C;
    const s=`<circle r="${R}" cx="70" cy="70" fill="none" stroke="${d[2]}" stroke-width="22"
      stroke-dasharray="${len.toFixed(2)} ${(C-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"
      transform="rotate(-90 70 70)"/>`;
    off+=len; return s;
  }).join("");
  const legend = data.map(d=>`<div class="legend-item">
    <span class="legend-dot" style="background:${d[2]}"></span>${esc(d[0])}
    <span class="legend-val">${fmt?fmt(d[1]):d[1]} · ${Math.round(d[1]/total*100)}%</span></div>`).join("");
  return `<div class="donut-wrap">
    <svg width="140" height="140" viewBox="0 0 140 140">${segs}
      <text x="70" y="66" text-anchor="middle" font-size="12" fill="#6b6761">Total</text>
      <text x="70" y="84" text-anchor="middle" font-size="15" font-weight="700" fill="#2b2a27">${fmt?fmt(total):total}</text>
    </svg><div class="legend">${legend}</div></div>`;
}

function emptyState(msg){ return `<div class="empty-state">${esc(msg)}</div>`; }

/* ---------- Toast ---------- */
let toastT;
function toast(msg){ const t=$("#toast"); t.textContent=msg; t.classList.remove("hidden");
  clearTimeout(toastT); toastT=setTimeout(()=>t.classList.add("hidden"),1800); }

/* ============================================================
   EXPORTAR / IMPORTAR
   ============================================================ */
$("#btn-export").addEventListener("click", ()=>{
  const blob = new Blob([JSON.stringify(store,null,2)], {type:"application/json"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "apadrinhamentos-backup-"+todayISO()+".json";
  a.click(); URL.revokeObjectURL(a.href);
  toast("Backup exportado");
});
$("#btn-import").addEventListener("click", ()=>$("#file-import").click());
$("#file-import").addEventListener("change", e=>{
  const f = e.target.files[0]; if(!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try { const s=JSON.parse(rd.result);
      if(!s.records) throw 0;
      store=s;
      localStorage.setItem(LS_KEY, JSON.stringify(store));
      snapshot = {};                 // tudo e considerado "mudado" -> sobe tudo
      toast("Backup importado — enviando…");
      syncNow().finally(()=> setTimeout(()=>location.reload(), 600)); // remescla cadastros
    } catch(err){ toast("Arquivo inválido"); }
  };
  rd.readAsText(f); e.target.value="";
});

/* ============================================================
   NOVO APADRINHAMENTO (cadastro pelo painel)
   ============================================================ */
function mergeNovos(){
  // garante estrutura e injeta os cadastros manuais no conjunto de trabalho.
  // idempotente: ao adotar um novo estado do servidor, remove os _novo antigos
  // e reinjeta a partir do store atual.
  if (!Array.isArray(store.novos)) store.novos = [];
  for (let i = REGS.length - 1; i >= 0; i--) { if (REGS[i]._novo) REGS.splice(i, 1); }
  const existentes = new Set(REGS.map(r=>r.id));
  store.novos.forEach(n => { if(!existentes.has(n.id)){ n._novo = true; REGS.push(n); } });
  invalidarNomeMap();   // REGS mudou -> o mapa de nomes precisa ser refeito
}

/* Normaliza telefone brasileiro p/ link wa.me (espelha parse_tel do etl.py). */
function parseTel(raw){
  const original = String(raw||"").trim();
  if (!original) return { raw:"", fmt:"", wa:null, incerto:false };
  let d = original.replace(/\D/g,"").replace(/^0+/,"");
  let nac, incerto=false;
  if (d.startsWith("55") && (d.length===12 || d.length===13)) nac = d.slice(2);
  else if (d.length===10 || d.length===11) nac = d;
  else if (d.length===8 || d.length===9) { nac = "62"+d; incerto=true; } // s/ DDD -> presume 62
  else return { raw:original, fmt:original, wa:null, incerto:true };
  const ddd = nac.slice(0,2), rest = nac.slice(2);
  let fmt;
  if (rest.length===9) fmt = `(${ddd}) ${rest.slice(0,5)}-${rest.slice(5)}`;
  else if (rest.length===8) fmt = `(${ddd}) ${rest.slice(0,4)}-${rest.slice(4)}`;
  else fmt = `(${ddd}) ${rest}`;
  return { raw:original, fmt, wa:"55"+nac, incerto };
}
/* CPF mascarado p/ exibição: ***.xxx.xxx.** (espelha parse_cpf do etl.py). */
function parseCpf(raw){
  const d = String(raw||"").replace(/\D/g,"");
  if (d.length !== 11) return "";
  return `***.${d.slice(3,6)}.${d.slice(6,9)}.**`;
}

function openNovoModal(){
  const known = knownAnimals();
  const opts = Object.values(known).sort((a,b)=>a.localeCompare(b))
    .map(n=>`<option value="${esc(n)}">`).join("");
  $("#modal-content").innerHTML = `
    <div class="modal-head"><h2>➕ Novo apadrinhamento</h2><button class="icon-btn" id="modal-close">✕</button></div>
    <div class="modal-body">
      <form id="form-novo" class="form">
        <label>Padrinho <span class="req">*</span>
          <input class="input" name="padrinho" required placeholder="Nome do padrinho" autocomplete="off"></label>
        <div class="form-row">
          <label>CPF <span class="req">*</span>
            <input class="input" name="cpf" inputmode="numeric" required placeholder="000.000.000-00" autocomplete="off"></label>
          <label>Telefone / WhatsApp <span class="req">*</span>
            <input class="input" name="tel" inputmode="tel" required placeholder="(62) 90000-0000" autocomplete="off"></label>
        </div>
        <label>Animal
          <input class="input" name="animal" list="dl-animais" placeholder="Nome do animal (escolha ou digite novo)" autocomplete="off">
          <datalist id="dl-animais">${opts}</datalist></label>
        <div class="form-row">
          <label>Valor (R$) <span class="req">*</span>
            <input class="input" name="valor" type="number" min="1" step="0.01" required placeholder="50,00"></label>
          <label>Dia do pagamento
            <input class="input" name="dia" type="number" min="1" max="31" placeholder="1 a 31"></label>
        </div>
        <label>Forma de pagamento
          <select class="input" name="forma">
            <option value="PIX/Transferência">PIX / Transferência</option>
            <option value="Cartão">Cartão de crédito</option>
          </select></label>
        <div id="novo-erro" class="form-erro hidden"></div>
        <div class="form-actions">
          <button type="button" class="btn" id="novo-cancel">Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar apadrinhamento</button>
        </div>
      </form>
    </div>`;
  $("#modal-backdrop").classList.remove("hidden");
  $("#modal-close").addEventListener("click", closeModal);
  $("#novo-cancel").addEventListener("click", closeModal);
  $("#form-novo").addEventListener("submit", e=>{ e.preventDefault(); salvarNovo(e.target); });
}

function salvarNovo(form){
  const fd = new FormData(form);
  const padrinho = titleCase((fd.get("padrinho")||"").trim());
  const valor = parseFloat(String(fd.get("valor")).replace(",","."));
  const diaRaw = (fd.get("dia")||"").trim();
  const dia = diaRaw ? Math.max(1, Math.min(31, parseInt(diaRaw,10))) : null;
  const animalRaw = (fd.get("animal")||"").trim();
  const forma = fd.get("forma") || "PIX/Transferência";
  const tel = parseTel(fd.get("tel"));
  const cpf = parseCpf(fd.get("cpf"));
  const erro = $("#novo-erro");
  if (!padrinho){ return showErro(erro,"Informe o nome do padrinho."); }
  if (!cpf){ return showErro(erro,"Informe um CPF válido (11 dígitos)."); }
  if (!tel.wa){ return showErro(erro,"Informe um telefone válido com DDD."); }
  if (!(valor>0)){ return showErro(erro,"Informe um valor válido."); }

  const known = knownAnimals();
  let animalKey="__sem_animal__", animal="⚠ s/ animal", definido=false;
  if (animalRaw){
    animalKey = resolveAnimalKey(animalKeyOf(animalRaw));
    animal = known[animalKey] || titleCase(animalRaw);  // reusa canônico se já existe
    definido = true;
  }
  store.nextId = (store.nextId || 100000) + 1;
  const reg = {
    id: store.nextId, padrinho, padrinhoKey: normKey(padrinho),
    animal, animalKey, animalDefinido: definido, multiAnimal:false,
    valor: Math.round(valor*100)/100, valorRaw:String(valor), valorRevisar:false,
    dia, diaRaw: diaRaw, diaRevisar:false,
    forma, formaRaw: forma, banco:"",
    tel: tel.fmt, telWa: tel.wa, telIncerto: tel.incerto, cpf,
    cadastro: todayISO(), cadastroAno: today.getFullYear(), _novo:true,
  };
  store.novos = store.novos || [];
  store.novos.push(reg);
  REGS.push(reg);
  rec(reg.id).ativo = true;
  saveStore();
  closeModal();
  toast("Apadrinhamento de "+padrinho+" cadastrado ✓");
  render($(".nav-item.active").dataset.view);
}
function showErro(el,msg){ el.textContent=msg; el.classList.remove("hidden"); }

function excluirNovo(id){
  store.novos = (store.novos||[]).filter(n=>n.id!==id);
  const i = REGS.findIndex(r=>r.id===id); if(i>=0) REGS.splice(i,1);
  if (store.records[id]) delete store.records[id];
  saveStore(); toast("Cadastro removido"); renderFinanceiro();
}

$("#btn-novo").addEventListener("click", openNovoModal);

/* ============================================================
   REVISÃO DE DADOS
   - Unificação de animais duplicados (admin confirma)
   - Divisão de registros multi-animal (valor dividido igualmente)
   Tudo não-destrutivo e reversível (store.aliases / records[id].rateio).
   ============================================================ */

/* --- unificação de animais --- */
function mesclarAnimais(dupKey, canonKey, nomeOficial){
  dupKey = resolveAnimalKey(dupKey); canonKey = resolveAnimalKey(canonKey);
  if (!dupKey || !canonKey || dupKey === canonKey) return;
  store.aliases = store.aliases || {};
  store.aliases[dupKey] = canonKey;
  // reaponta aliases que já apontavam para o que virou duplicado
  Object.keys(store.aliases).forEach(k => { if (store.aliases[k] === dupKey) store.aliases[k] = canonKey; });
  if (nomeOficial){ store.animalNomes = store.animalNomes || {}; store.animalNomes[canonKey] = nomeOficial; }
  saveStore();
  toast("Animais unificados ✓");
  renderRevisao();
}
function desfazerMerge(dupKey){
  if (store.aliases) delete store.aliases[dupKey];
  saveStore(); toast("Unificação desfeita"); renderRevisao();
}

/* sugestões por semelhança de nome (não funde nada sozinho) */
function simScore(a, b){
  const ta = a.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const tb = b.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!ta.length || !tb.length) return 0;
  const sa = new Set(ta), sb = new Set(tb);
  const inter = [...sa].filter(x => sb.has(x)).length;
  const uni = new Set([...ta, ...tb]).size;
  const jac = inter / uni;
  const subset = (inter === sa.size || inter === sb.size) ? 0.35 : 0;
  return Math.min(1, jac + subset);
}
const DUP_IGNORE_KEY = "rev_dup_ignore";
function dupIgnoreSet(){ try { return new Set(JSON.parse(localStorage.getItem(DUP_IGNORE_KEY)) || []); } catch(e){ return new Set(); } }
function dupIgnoreAdd(id){ const s = dupIgnoreSet(); s.add(id); localStorage.setItem(DUP_IGNORE_KEY, JSON.stringify([...s])); }
function pairId(a, b){ return [a, b].sort().join("|"); }

/* Nome que representa DOIS pets num registro só (ex.: "Tom e Zayra",
   "Tigrona - Nina", "Cristal Branca e Juju"). Esses NÃO são candidatos a
   unificação — o fluxo certo é a divisão (seção Multi-animal). Separadores:
   " e ", vírgula, "/", "+", "&" e hífen entre espaços. Só conta como dois
   pets se ao menos 2 partes "parecem nome" (evita "Lorena (idosa)"). */
function nomeDeDoisPets(nome){
  const partes = String(nome||"")
    .replace(/\(.*?\)/g, " ")
    .split(/\s+e\s+|\s*[,\/+&]\s*|\s+-\s+|\s+dois\s+/i)
    .map(s => animalBase(s).trim()).filter(Boolean);
  return partes.length >= 2 && partes.filter(pareceNome).length >= 2;
}

function sugestoesDuplicados(){
  const nm = animalNomeMap();
  const ign = dupIgnoreSet();
  // nomes combinados (registros multi-animal ou com cara de "2 pets") não
  // entram como duplicado — senão o detector pareia "Tom" com "Tom e Zayra".
  const multiKeys = new Set(REGS.filter(r => r.multiAnimal).map(r => resolveAnimalKey(r.animalKey)));
  const items = Object.entries(nm).map(([k,n]) => ({ key:k, nome:n, norm:normKey(n) }))
    .filter(it => !isOculto(it.key))
    .filter(it => !multiKeys.has(it.key) && !nomeDeDoisPets(it.nome));
  const pairs = [];
  for (let i=0;i<items.length;i++) for (let j=i+1;j<items.length;j++){
    const a = items[i], b = items[j];
    if (mesmoAnimal(a.key, b.key)) continue;
    if (ign.has(pairId(a.key, b.key))) continue;
    const s = simScore(a.norm, b.norm);
    if (s >= 0.5) pairs.push({ a, b, score:s });
  }
  return pairs.sort((x,y) => y.score - x.score).slice(0, 40);
}

/* --- multi-animal --- */
/* Registro que PARECE ser 2 pets (ex.: "Tigrona - Nina") mas o etl NÃO
   marcou como multiAnimal (o hífen não era separador). Entra na seção
   Multi-animal apenas como SUGESTÃO revisável — nunca dividido automático —
   e pode ser dispensado ("É um animal só" -> records[id].naoDividir). */
function sugeridoDoisPets(r){
  return !r.multiAnimal && r.animalDefinido
    && !recRead(r.id).naoDividir
    && nomeDeDoisPets(r.animal);
}
function multiAnimalRegs(){ return REGS.filter(r => r.multiAnimal || sugeridoDoisPets(r)); }
function splitAnimalTokens(raw){
  return String(raw||"")
    .replace(/\(.*?\)/g, " ")
    .split(/\s+e\s+|\s+-\s+|,|\/|\+|&|\s+dois\s+/i)   // hífen entre espaços também separa
    .map(s => s.trim()).filter(Boolean);
}
/* artigos que começam um token ("o russo" -> "russo") */
const _ART = new Set(["o","a","os","as","um","uma","ao","à"]);
/* palavras que denunciam texto livre (não é nome de animal) */
const _STOP = new Set(["pode","ser","por","com","que","minha","meu","vou","oi","ola","qualquer",
  "aquele","aquela","esse","este","essa","esta","sido","ainda","esteja","tenha","forma","ajudar",
  "escolhido","escolhidos","escolhida","conheco","gostaria","saber","local","sogra","filhote",
  "adulto","menor","docil","transporte","animais","animal","vcs","voces","nao","algum","alguma",
  "preciso","precisa","precisando","aleatoria","aleatorio","aleatoria","direcionada","necessita","cuidados","obrigada","obrigado"]);
function limpaToken(tok){
  let w = animalBase(tok).trim().split(/\s+/).filter(Boolean);
  while (w.length > 1 && _ART.has(normKey(w[0]))) w.shift();
  return w.join(" ");
}
function pareceNome(s){
  if (!s) return false;
  if (s.length < 2 || s.length > 22) return false;
  if (/\d/.test(s)) return false;
  const w = normKey(s).split(" ");
  if (w.length > 3) return false;
  if (w.some(x => _STOP.has(x))) return false;
  return true;
}
/* Reconhece um token como animal: 1º reusa animal já conhecido (canônico);
   senão, aceita se "parece nome" (cria animal novo, revisável depois). */
function matchAnimalToken(tok){
  const nm = animalNomeMap();
  const k = resolveAnimalKey(animalKeyOf(tok));
  if (k && nm[k]) return { key:k, nome:nm[k] };
  const limpo = limpaToken(tok);
  if (pareceNome(limpo)){
    const nk = resolveAnimalKey(animalKeyOf(limpo));
    if (nk) return { key:nk, nome: nm[nk] || titleCase(limpo) };
  }
  return null;
}
function montarRateio(reg, animais){
  const val = reg.valor || 0;
  const per = Math.round((val/animais.length)*100)/100;
  return animais.map((a,i) => ({
    animalKey: a.key, nome: a.nome,
    valor: i < animais.length-1 ? per : Math.round((val - per*(animais.length-1))*100)/100,
  }));
}
function detectarAnimais(reg){
  const matched = [];
  splitAnimalTokens(reg.animalRaw).forEach(t => {
    const m = matchAnimalToken(t);
    if (m && !matched.some(x => x.key === m.key)) matched.push(m);
  });
  return matched;
}
function aplicarRateioAuto(id){
  const r = REGS.find(x => x.id === id); if (!r) return;
  const matched = detectarAnimais(r);
  if (matched.length < 2) { toast("Não identifiquei 2 animais conhecidos neste registro."); return; }
  rec(id).rateio = montarRateio(r, matched);
  saveStore(); toast("Valor dividido entre "+matched.length+" animais ✓"); renderRevisao();
}
function aplicarRateioManual(id, texto){
  const r = REGS.find(x => x.id === id); if (!r) return;
  const nomes = String(texto||"").split(",").map(s=>s.trim()).filter(Boolean);
  if (nomes.length < 1) { toast("Informe ao menos um animal."); return; }
  const nm = animalNomeMap();
  const animais = []; const seen = new Set();
  nomes.forEach(n => {
    const k = resolveAnimalKey(animalKeyOf(n));
    if (!k || seen.has(k)) return; seen.add(k);
    animais.push({ key:k, nome: nm[k] || titleCase(animalBase(n)) || n });
  });
  if (!animais.length) { toast("Nomes inválidos."); return; }
  rec(id).rateio = animais.length === 1
    ? [{ animalKey:animais[0].key, nome:animais[0].nome, valor: r.valor||0 }]
    : montarRateio(r, animais);
  saveStore(); toast("Divisão aplicada ✓"); renderRevisao();
}
function desfazerRateio(id){
  const o = store.records && store.records[id];
  if (o) delete o.rateio;
  saveStore(); toast("Divisão desfeita"); renderRevisao();
}
/* Dispensa uma SUGESTÃO de dois pets (ex.: "Lorena - idosa" = 1 pet só). */
function ignorarDoisPets(id){
  rec(id).naoDividir = true;
  saveStore(); toast("Marcado como um animal só"); renderRevisao();
}
function autoSplitTodos(){
  let changed = 0;
  // só os marcados pelo etl (multiAnimal) entram no automático; os sugeridos
  // por hífen exigem confirmação manual (podem ser falso positivo).
  REGS.filter(r => r.multiAnimal).forEach(r => {
    if ((recRead(r.id).rateio||[]).length) return;
    const matched = detectarAnimais(r);
    if (matched.length >= 2) { rec(r.id).rateio = montarRateio(r, matched); changed++; }
  });
  if (changed){ saveStore(); toast(changed+" apadrinhamento(s) separados ✓"); }
  else toast("Nada novo para separar automaticamente.");
  renderRevisao();
}

function pendentesRevisao(){
  const dup = sugestoesDuplicados().length;
  const multi = multiAnimalRegs().filter(r => !(recRead(r.id).rateio||[]).length).length;
  return { dup, multi, total: dup + multi };
}
function updateRevisaoBadge(){
  const b = document.getElementById("revisao-badge"); if (!b) return;
  const n = pendentesRevisao().total;
  if (n){ b.textContent = n; b.classList.remove("hidden"); } else b.classList.add("hidden");
}

function renderRevisao(){
  updateRevisaoBadge();
  const agg = {};
  aggAnimais(activeRegs()).forEach(a => { agg[a.key] = a; });
  const statLabel = k => { const a = agg[k]; return a ? `${a.padrinhos} padr. · ${money(a.total)}` : "sem padrinho"; };

  // 1) duplicados sugeridos
  const pairs = sugestoesDuplicados();
  $("#rev-duplicados").innerHTML = pairs.length ? pairs.map((p,i) => `
    <div class="rev-card" data-pair="${i}">
      <div class="rev-pair">
        <div class="rev-opt"><strong>${esc(p.a.nome)}</strong><small>${statLabel(p.a.key)}</small></div>
        <span class="rev-vs">↔</span>
        <div class="rev-opt"><strong>${esc(p.b.nome)}</strong><small>${statLabel(p.b.key)}</small></div>
      </div>
      <div class="rev-actions">
        <span class="muted" style="font-size:.8rem">Unir como:</span>
        <button class="btn btn-sm btn-primary" data-merge="a" data-i="${i}">${esc(p.a.nome)}</button>
        <button class="btn btn-sm btn-primary" data-merge="b" data-i="${i}">${esc(p.b.nome)}</button>
        <button class="btn btn-sm btn-ghost" data-ign="${i}">São diferentes</button>
      </div>
    </div>`).join("") : emptyState("Nenhuma duplicidade provável encontrada. 👍");

  $$("#rev-duplicados [data-merge]").forEach(btn => btn.addEventListener("click", () => {
    const p = pairs[+btn.dataset.i];
    if (btn.dataset.merge === "a") mesclarAnimais(p.b.key, p.a.key, p.a.nome);
    else mesclarAnimais(p.a.key, p.b.key, p.b.nome);
  }));
  $$("#rev-duplicados [data-ign]").forEach(btn => btn.addEventListener("click", () => {
    const p = pairs[+btn.dataset.ign]; dupIgnoreAdd(pairId(p.a.key, p.b.key)); renderRevisao();
  }));

  // 2) multi-animal
  const multi = multiAnimalRegs().sort((a,b) => (recRead(a.id).rateio?1:0) - (recRead(b.id).rateio?1:0));
  $("#rev-multi").innerHTML = multi.length ? multi.map(r => {
    const rateio = recRead(r.id).rateio || [];
    if (rateio.length){
      const linhas = rateio.map(it => `<span class="rev-chip">${esc(it.nome||nomeAnimal(it.animalKey))} · ${money(it.valor)}</span>`).join("");
      return `<div class="rev-card done">
        <div class="rev-multi-top"><strong>${esc(r.padrinho)}</strong> · ${money(r.valor)} <span class="muted">(${esc(r.animalRaw)})</span></div>
        <div class="rev-split">${linhas}</div>
        <div class="rev-actions"><button class="btn btn-sm btn-ghost" data-undo="${r.id}">↩ Desfazer divisão</button></div>
      </div>`;
    }
    const detect = detectarAnimais(r);
    const sug = !r.multiAnimal;   // sugerido por hífen (não marcado pelo etl)
    const sugTag = sug ? ` <span class="tag-rev" title="Sugerido automaticamente pelo hífen — confirme a divisão ou marque como um animal só.">sugerido</span>` : "";
    const preview = detect.length>=2
      ? `<div class="rev-split">${montarRateio(r, detect).map(it=>`<span class="rev-chip">${esc(it.nome)} · ${money(it.valor)}</span>`).join("")}</div>`
      : `<p class="muted" style="font-size:.82rem;margin:4px 0">Não reconheci 2 animais conhecidos — informe abaixo (texto livre ou "a definir").</p>`;
    return `<div class="rev-card ${detect.length>=2?'':'warn'}">
      <div class="rev-multi-top"><strong>${esc(r.padrinho)}</strong> · ${money(r.valor)} <span class="muted">(${esc(r.animalRaw)})</span>${sugTag}</div>
      ${preview}
      <div class="rev-actions">
        ${detect.length>=2?`<button class="btn btn-sm btn-primary" data-auto="${r.id}">Aplicar divisão (${detect.length})</button>`:""}
        <input class="input input-sm rev-manual" data-manual="${r.id}" placeholder="animais, separados por vírgula" value="${esc(detect.map(d=>d.nome).join(", "))}" style="flex:1;min-width:160px">
        <button class="btn btn-sm" data-manapply="${r.id}">Aplicar</button>
        ${sug?`<button class="btn btn-sm btn-ghost" data-ign2="${r.id}" title="Não é dois pets — tratar como um animal só">É um animal só</button>`:""}
      </div>
    </div>`;
  }).join("") : emptyState("Nenhum registro multi-animal.");

  $$("#rev-multi [data-auto]").forEach(b => b.addEventListener("click", () => aplicarRateioAuto(+b.dataset.auto)));
  $$("#rev-multi [data-undo]").forEach(b => b.addEventListener("click", () => desfazerRateio(+b.dataset.undo)));
  $$("#rev-multi [data-ign2]").forEach(b => b.addEventListener("click", () => ignorarDoisPets(+b.dataset.ign2)));
  $$("#rev-multi [data-manapply]").forEach(b => b.addEventListener("click", () => {
    const id = +b.dataset.manapply;
    const inp = $(`#rev-multi [data-manual="${id}"]`);
    aplicarRateioManual(id, inp ? inp.value : "");
  }));

  // 3) unificações aplicadas
  const al = store.aliases || {};
  const keys = Object.keys(al);
  $("#rev-aplicadas").innerHTML = keys.length ? keys.map(dup => `
    <div class="rev-aplicada">
      <span><strong>${esc(nomeAnimal(dup))}</strong> <span class="muted">foi unido a</span> <strong>${esc(nomeAnimal(al[dup]))}</strong></span>
      <button class="btn btn-sm btn-ghost" data-undomerge="${esc(dup)}">↩ Desfazer</button>
    </div>`).join("") : emptyState("Nenhuma unificação aplicada ainda.");
  $$("#rev-aplicadas [data-undomerge]").forEach(b => b.addEventListener("click", () => desfazerMerge(b.dataset.undomerge)));
}
$("#rev-autosplit").addEventListener("click", autoSplitTodos);

/* ---------- Init ---------- */
const m = DATA.meta || {};
$("#data-meta").textContent = `${m.totalRegistros||REGS.length} registros`;
initRelFiltros();
// Carrega o estado compartilhado do servidor (D1) e depois renderiza.
// Em caso de offline, cai para os dados locais deste PC.
(async () => {
  await bootstrapSync();
  mergeNovos();
  renderDashboard();
  updateRevisaoBadge();
})();
})();
