-- Estado compartilhado do painel de apadrinhamentos.
-- Guardamos UMA linha (id = 1) com todo o "store" (o mesmo objeto que antes
-- ficava só no localStorage de cada computador) em JSON, mais um contador de
-- versao para controle de concorrencia entre voluntarios.
CREATE TABLE IF NOT EXISTS estado (
  id            INTEGER PRIMARY KEY,
  dados         TEXT    NOT NULL,   -- JSON do store
  versao        INTEGER NOT NULL,   -- incrementa a cada gravacao
  atualizado_em TEXT    NOT NULL
);

INSERT OR IGNORE INTO estado (id, dados, versao, atualizado_em)
VALUES (1, '{"version":1,"records":{},"padrinhos":{}}', 0, '1970-01-01T00:00:00Z');
