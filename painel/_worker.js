// Painel de Apadrinhamentos — Worker unico do Cloudflare Pages.
//
// Faz duas coisas:
//   1) Trava de acesso (HTTP Basic Auth) em TODAS as requisicoes.
//   2) API /api/estado ligada ao banco D1 (env.DB), que guarda o "estado
//      compartilhado" do painel (apadrinhamentos, pagamentos, animais, etc.)
//      para que todos os voluntarios vejam e salvem no mesmo lugar.
//
// Para trocar a senha depois: altere USUARIO/SENHA abaixo e rode novamente
//   wrangler pages deploy painel --project-name=apadrinhamento --commit-dirty=true

const USUARIO = "admin";
const SENHA = "vaJWcLYHbLswNvw9rXIA";

// Comparacao em tempo constante (evita timing attack).
function iguais(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const JSON_HEADERS = { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-store" };
const jsonResp = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: JSON_HEADERS });

const ESTADO_INICIAL = { version: 1, records: {}, padrinhos: {} };

// Garante que a linha unica (id=1) existe e devolve { dados, versao }.
async function lerEstado(db) {
  const row = await db.prepare("SELECT dados, versao FROM estado WHERE id = 1").first();
  if (!row) {
    const agora = new Date().toISOString();
    await db
      .prepare("INSERT OR IGNORE INTO estado (id, dados, versao, atualizado_em) VALUES (1, ?, 0, ?)")
      .bind(JSON.stringify(ESTADO_INICIAL), agora)
      .run();
    return { dados: ESTADO_INICIAL, versao: 0 };
  }
  let dados;
  try { dados = JSON.parse(row.dados); } catch (_) { dados = { ...ESTADO_INICIAL }; }
  return { dados, versao: row.versao };
}

// Aplica um "patch" (so o que mudou) sobre o estado atual. Mescla por
// registro/chave, de modo que dois voluntarios editando coisas diferentes
// nao se sobrescrevem.
function aplicarPatch(cur, patch) {
  cur = cur && typeof cur === "object" ? cur : { ...ESTADO_INICIAL };
  patch = patch || {};

  // records / padrinhos / aliases / animalNomes: mapas por id/chave.
  //   aliases     = { chaveDuplicada -> chaveOficial } (unificacao de animais)
  //   animalNomes = { chaveOficial -> "Nome oficial" } (nome escolhido pelo admin)
  // valor null => apagar a chave.
  for (const campo of ["records", "padrinhos", "aliases", "animalNomes"]) {
    const p = patch[campo];
    if (p && typeof p === "object") {
      cur[campo] = cur[campo] || {};
      for (const k of Object.keys(p)) {
        if (p[k] === null) delete cur[campo][k];
        else cur[campo][k] = p[k];
      }
    }
  }

  // novos apadrinhamentos: lista com id unico. upsert por id + remocoes.
  if (patch.novosUpsert || patch.novosRemovidos) {
    const map = new Map((cur.novos || []).map((n) => [n.id, n]));
    (patch.novosUpsert || []).forEach((n) => map.set(n.id, n));
    (patch.novosRemovidos || []).forEach((id) => map.delete(id));
    cur.novos = Array.from(map.values());
  }

  // animais adicionados manualmente: lista com "key" unica.
  if (patch.animaisExtraUpsert || patch.animaisExtraRemovidos) {
    const map = new Map((cur.animaisExtra || []).map((a) => [a.key, a]));
    (patch.animaisExtraUpsert || []).forEach((a) => map.set(a.key, a));
    (patch.animaisExtraRemovidos || []).forEach((key) => map.delete(key));
    cur.animaisExtra = Array.from(map.values());
  }

  // animais ocultos (fora do abrigo): conjunto de keys. add/remove.
  if (patch.animaisOcultosAdd || patch.animaisOcultosRem) {
    const set = new Set(cur.animaisOcultos || []);
    (patch.animaisOcultosAdd || []).forEach((k) => set.add(k));
    (patch.animaisOcultosRem || []).forEach((k) => set.delete(k));
    cur.animaisOcultos = Array.from(set);
  }

  if (typeof patch.nextId === "number") {
    cur.nextId = Math.max(cur.nextId || 0, patch.nextId);
  }
  if (!cur.version) cur.version = 1;
  return cur;
}

async function apiEstado(request, env) {
  const db = env.DB;
  if (!db) return jsonResp({ erro: "Banco D1 (DB) nao configurado." }, 500);

  if (request.method === "GET") {
    const { dados, versao } = await lerEstado(db);
    return jsonResp({ versao, dados });
  }

  if (request.method === "PUT") {
    let body;
    try { body = await request.json(); } catch (_) { return jsonResp({ erro: "JSON invalido." }, 400); }
    const patch = body && body.patch;
    if (!patch || typeof patch !== "object") return jsonResp({ erro: "patch ausente." }, 400);

    // Mescla sobre o estado mais recente (ignora a versao-base do cliente:
    // como enviamos apenas o que mudou, mesclar sobre o atual nunca perde
    // alteracoes de outros voluntarios).
    const atual = await lerEstado(db);
    const novo = aplicarPatch(atual.dados, patch);
    const novaVersao = atual.versao + 1;
    const agora = new Date().toISOString();
    await db
      .prepare("UPDATE estado SET dados = ?, versao = ?, atualizado_em = ? WHERE id = 1")
      .bind(JSON.stringify(novo), novaVersao, agora)
      .run();
    return jsonResp({ versao: novaVersao, dados: novo });
  }

  return jsonResp({ erro: "Metodo nao suportado." }, 405);
}

export default {
  async fetch(request, env) {
    const esperado = "Basic " + btoa(`${USUARIO}:${SENHA}`);
    const recebido = request.headers.get("Authorization") || "";

    if (!iguais(recebido, esperado)) {
      return new Response("Acesso restrito — login necessario.", {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="Apadrinhamento Abrigo", charset="UTF-8"',
          "Cache-Control": "no-store",
        },
      });
    }

    // Autenticado: API do estado compartilhado...
    const url = new URL(request.url);
    if (url.pathname === "/api/estado") {
      return apiEstado(request, env);
    }

    // ...ou os arquivos estaticos do painel.
    return env.ASSETS.fetch(request);
  },
};
