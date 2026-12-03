# 🐾 Painel de Apadrinhamentos — Abrigo Animal

Ferramenta visual de gestão, acompanhamento financeiro e controle de pagamentos dos
apadrinhamentos, gerada a partir da planilha do formulário.

## ▶️ Como abrir
Abra o arquivo **`painel/index.html`** no navegador (duplo-clique). Funciona 100% offline,
sem instalar nada e sem servidor.

## 🗂️ Estrutura dos arquivos
| Arquivo | O que é |
|---|---|
| `painel/index.html` | O painel (abra este) |
| `painel/styles.css` · `painel/app.js` | Visual e lógica |
| `painel/data.js` · `painel/data.json` | Dados do painel (inclui contatos da Agenda — **não compartilhe**) |
| `etl.py` | Script que lê a planilha e gera os dados limpos |
| `Apadrinhamentos Abrigo.xlsx` | Planilha original (intacta) |
| `backup/…(original backup).xlsx` | Cópia de segurança do original |

## 🔒 Privacidade
O telefone e a data de nascimento são importados e ficam na tela **Padrinhos**. O **CPF é
mascarado** (`***.xxx.xxx.**` — só os dígitos do meio aparecem; o número completo **não** é
importado, fica só na planilha). Tudo roda **100% offline, neste computador** — nada vai
para a internet. Mesmo assim, os arquivos `data.js`/`data.json` contêm telefone e nascimento,
então **não os compartilhe** publicamente (use só no PC do abrigo).

## 📊 As 6 telas
1. **Dashboard** — arrecadação estimada, padrinhos/animais ativos, previsto × recebido × pendente, PIX × cartão.
2. **Calendário** — quem paga em cada dia, com filtros (hoje, 7 dias, atrasados, PIX, cartão) e destaque do dia atual.
3. **Animais** — ficha de cada animal, padrinhos, arrecadação e rankings (mais padrinhos, maior/menor arrecadação).
4. **Padrinhos** — contatos dos padrinhos: **telefone com botão de WhatsApp** (abre a conversa já no `wa.me`), desde quando é padrinho, nascimento, CPF mascarado e os animais que apadrinha. Busca, filtros (ativos, com WhatsApp, sem telefone) e alternância entre **Cards** e **Lista** (sua escolha fica salva).
   - **Animais apadrinhados** — cada padrinho mostra os **apadrinhamentos ativos** e um **histórico** (seção expansível). Use **➕ Adicionar animal** para vincular um ou mais animais (sem duplicar os que já são ativos) e **Encerrar** para encerrar um vínculo escolhendo o motivo (**adotado, faleceu, saiu do abrigo ou outro**). Ao encerrar, o animal vai para o histórico com a **data** e o **motivo**; os **pagamentos registrados são preservados** e o cadastro do animal/padrinho **não é apagado**. Encerrar o apadrinhamento **não** tira o animal do abrigo — isso continua sendo feito na aba **Animais**. Tudo é reversível (**↩ Reativar** no histórico).
   > Para encerrar os animais de um apadrinhamento de **vários animais num valor só** (ex.: *“Lorena e o Russo”*) separadamente, primeiro use a aba **Revisão** para dividi-lo — depois cada animal pode ser encerrado com seu próprio motivo.
5. **Financeiro** — tabela editável: marque **Recebido/Pendente/Atrasado**, registre a data efetiva e ative/inative apadrinhamentos.
6. **Relatórios** — estimado × recebido, evolução mensal, PIX × cartão e arrecadação por animal, com filtros.

> 📱 **Telefones sem DDD** no cadastro recebem o DDD **(62)** presumido (Goiânia) e ganham
> a etiqueta **DDD?** na Agenda — confira esses antes de enviar mensagem.

## ✍️ Suas edições ficam salvas
Status de pagamento, datas, dia confirmado e ativo/inativo ficam salvos **no navegador deste
computador**. Para backup ou levar para outro PC, use **⬇️ Exportar backup** / **⬆️ Importar backup**
(canto inferior do menu).

> A planilha é um registro acumulado de 2019 a 2026 e **não indica quem ainda paga**.
> Por isso todos entram como *ativos* e você vai inativando quem saiu — assim os números
> refletem a realidade sem inventar dados.

## 🔁 Atualizar com uma planilha nova
Substitua `Apadrinhamentos Abrigo.xlsx` e rode:
```
python etl.py
```
Isso regenera `painel/data.js` e `painel/data.json`. Suas marcações (backup) são preservadas.

## ⚠️ Pontos que precisam da sua confirmação
Detectados na importação e sinalizados no painel (etiquetas e "Pontos de atenção"):
- **~116 registros** com o dia de pagamento em texto livre e **12 sem dia definido** (ex.: "Final do mês") → confirme o dia no Financeiro.
- **13 valores** em texto livre (ex.: "Trezentos reais", combos "60 (30 pra cada)") → normalizados, revise se quiser.
- **64 registros** sem animal definido — padronizados como **⚠ s/ animal** (ex.: "Não sei ainda", "Qualquer um que esteja precisando", "O que precisar mais", "Quero visitá-los antes"). O texto original fica guardado em `animalRaw`.
- Desses, **4 marcados "revisar"** (etiqueta no Financeiro) — provavelmente **não são apadrinhamento** de um animal do abrigo: pedido de resgate, entrega, dúvida sobre como ajudar ou doação geral. Confira e **inative** se não contam como padrinho.
- **1 registro** sem valor informado.
