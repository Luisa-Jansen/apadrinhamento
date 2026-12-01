// Trava de acesso (HTTP Basic Auth) para o Painel de Apadrinhamentos.
// Intercepta TODA requisicao e exige usuario + senha antes de servir
// qualquer arquivo (incluindo data.js/data.json com dados pessoais).
//
// Para trocar a senha depois: altere USUARIO/SENHA abaixo e rode novamente
//   wrangler pages deploy painel --project-name=apadrinhamento --branch=main --commit-dirty=true

const USUARIO = "admin";
const SENHA = "vaJWcLYHbLswNvw9rXIA";

// Comparacao em tempo constante (evita timing attack).
function iguais(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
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

    // Autenticado: serve os arquivos estaticos do painel.
    return env.ASSETS.fetch(request);
  },
};
