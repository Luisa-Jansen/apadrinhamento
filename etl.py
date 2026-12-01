# -*- coding: utf-8 -*-
"""
ETL - Apadrinhamentos Abrigo
Lê a planilha original (formulário Google Forms) e gera painel/data.json.
Dados de contato (telefone, CPF, nascimento) são importados para a Agenda:
o telefone é normalizado para link wa.me (WhatsApp). Tudo roda offline, local.

Regras:
- valor: texto livre -> número (R$). Combos multi-animal -> total. Faixas -> mínimo (conservador).
- dia:   texto livre -> dia do mês (1..31).
- forma: Cartão vs PIX/Transferência.
- animal: normalização de chave; placeholders sinalizados como "não definido".
Nada é descartado silenciosamente: campos ambíguos recebem flags de revisão.
"""
import openpyxl, json, re, unicodedata, datetime, sys

SRC = "Apadrinhamentos Abrigo.xlsx"
OUT = "painel/data.json"

NUM_WORDS = {
    "trezentos": 300, "duzentos": 200, "cem": 100, "cento": 100,
    "cinquenta": 50, "quarenta": 40, "trinta": 30, "vinte": 20,
    "dez": 10, "quinze": 15, "primeiro": 1,
}

PLACEHOLDERS = {
    "nao sei", "nao sei ainda", "qualquer um", "qualquer", "todos", "todas",
    "a escolher", "a definir", "cachorro", "qualquer animal", "nao definido",
    "indiferente", "tanto faz", "o que precisar", "nenhum",
    "vou escolher depois", "ainda nao sei",
    # genéricos/sem indivíduo (match exato — não usar como substring p/ não pegar nomes)
    "cachorra", "cachorra femea", "cachorro femea", "cadela", "gato", "gatos",
    "gatinho", "filhote", "abrigo", "gatil", "pix", "sem nome", "independe",
    "vou decidir",
}

# Pistas de texto livre que indicam "sem animal definido" (quem respondeu com uma
# frase em vez de um nome: "qualquer um que esteja precisando", "o que precisar
# mais", "quero visitá-los antes", "não conheço os animais ainda", etc.).
# Correspondência por SUBSTRING no texto normalizado (sem acento, minúsculo).
# Mantidas curtas e específicas o bastante para não colidir com nomes de animais.
PISTAS_SEM_ANIMAL = (
    "qualquer", "nao sei", "nao conhec", "nao tenho", "sem prefer", "sem nome",
    "a escolher", "vou escolher", "vou decidir", "vou ajudar", "escolher",
    "escolhid", "voces escolh", "vcs escolh", "o que precisar", "precisando",
    "precisa de carinho", "menor numero de apadrinh", "quem estiver",
    "quero visita", "quero conhecer", "queria conhecer", "queria ver", "ver eles",
    "quais sao", "quais tem", "manda as foto", "aleatori", "pode ser dois",
    "pode ser o que", "pode ser um porte", "nao esta pra adocao",
    "gostaria de saber qual", "gostaria de apadrinhar",
)
# Respostas em texto corrido (pedidos/observações longos) não nomeiam um indivíduo.
MAX_LEN_NOME = 55

# Dentre os "sem animal", estes NÃO são apadrinhamento de um animal do abrigo:
# pedidos de resgate/entrega, dúvidas sobre como ajudar, ou doação genérica.
# Ficam marcados como "revisar" para o abrigo decidir se contam como padrinho ativo.
# (Avaliadas só em registros já classificados como sem animal -> sem risco p/ nomes.)
PISTAS_REVISAR = (
    "animal de rua", "apareceu", "pegam ela", "voces pegam", "vcs pegam",
    "entrega", "entregar", "entrega-los", "abandon", "resgat", "minha sogra",
    "aleatori", "ajudar mensal", "somente ajudar", "so ajudar", "qual o local",
    "onde vcs", "onde voces", "devido a distancia",
)

def eh_revisar(key):
    return any(p in key for p in PISTAS_REVISAR)

# Mesclagem de variações de grafia do MESMO animal (chave normalizada -> canônica).
# Apenas casos de alta confiança; variações ambíguas foram mantidas separadas.
ANIMAL_ALIASES = {
    "sherek": "shrek", "hana": "hanna", "malboro": "marlboro",
    "bob dilan": "bob dylan", "bradok": "bradock", "judith": "judite",
    "radige": "radije", "radiji": "radije", "dayve": "dave",
}
# Grafia de exibição preferida quando a correta difere da mais frequente.
ANIMAL_CANON_DISPLAY = {"marlboro": "Marlboro"}

def animal_base(display):
    """Remove qualificadores entre parênteses e emojis/símbolos para agrupar."""
    s = re.sub(r"\(.*?\)", "", display)                       # (idosa), (peluda)...
    s = "".join(ch for ch in s if ch.isalnum() or ch in " -'./")  # tira emoji/símbolos
    return re.sub(r"\s+", " ", s).strip(" -")

def strip_accents(s):
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))

# conectivos que ficam em minúsculo (exceto se forem a 1ª palavra)
PARTICULAS = {"de", "da", "do", "das", "dos", "e", "di", "du", "del", "van", "von", "y"}

def title_case(s):
    """Primeira letra maiúscula em cada palavra; conectivos em minúsculo.
    Preserva nomes compostos/sobrenomes (cada palavra capitalizada)."""
    if not s:
        return s
    low = str(s).strip().lower()
    # capitaliza a 1ª letra após início, espaço ou separador ( - ' / )
    res = re.sub(r"(^|[\s(\-'/])([a-zà-ÿ])",
                 lambda m: m.group(1) + m.group(2).upper(), low)
    # reconverte conectivos (que não sejam a 1ª palavra) para minúsculo
    def fix(m):
        w = m.group(0)
        return w if m.start() == 0 else (w.lower() if w.lower() in PARTICULAS else w)
    return re.sub(r"[A-Za-zÀ-ÿ]+", fix, res)

def norm_key(s):
    return re.sub(r"\s+", " ", strip_accents(str(s)).lower().strip())

# ---------- VALOR ----------
def parse_valor(raw):
    """Retorna (valor_float|None, flag_revisao_bool)."""
    if raw is None:
        return None, True
    if isinstance(raw, (int, float)):
        return float(raw), False
    s = str(raw).strip().lower()
    if not s:
        return None, True
    # palavras numéricas (ex.: "trezentos reais")
    for w, n in NUM_WORDS.items():
        if re.search(r"\b" + w + r"\b", s):
            # só usa a palavra se não houver dígitos relevantes
            if not re.search(r"\d", s):
                return float(n), True
    # capturar números com vírgula/ponto decimal
    nums = re.findall(r"\d+(?:[.,]\d{1,2})?", s)
    vals = []
    for n in nums:
        n = n.replace(".", "").replace(",", ".") if n.count(",") == 1 and len(n.split(",")[-1]) == 2 \
            else n.replace(",", ".")
        try:
            vals.append(float(n))
        except ValueError:
            pass
    if not vals:
        return None, True
    is_split = ("cada" in s) or ("total" in s)
    is_range = (" a " in s) or ("até" in s) or (" ou " in s) or ("ate" in s)
    flag = len(vals) > 1 or is_range or is_split or bool(re.search(r"[a-z]", re.sub(r"reais|r\$|rs|mensal|mes|mês|por|cada|total|dia|de|do|cad[ao]", "", s)))
    if is_split:
        return max(vals), True          # total do combo
    if is_range:
        return min(vals), True          # faixa -> conservador
    return vals[0], flag

# ---------- DIA ----------
def parse_dia(raw):
    """Retorna (dia_int 1..31 | None, flag_bool)."""
    if raw is None:
        return None, True
    if isinstance(raw, (datetime.datetime, datetime.date)):
        return int(raw.day), False
    if isinstance(raw, (int, float)):
        d = int(raw)
        return (d, False) if 1 <= d <= 31 else (None, True)
    s = strip_accents(str(raw)).lower()
    if "primeiro" in s:
        return 1, True
    nums = [int(x) for x in re.findall(r"\d{1,2}", s)]
    nums = [d for d in nums if 1 <= d <= 31]
    if not nums:
        return None, True
    flag = len(nums) > 1 or bool(re.search(r"[a-z]{3,}", s))  # texto livre
    return nums[0], flag

# ---------- TELEFONE / CONTATO ----------
def parse_tel(raw):
    """Normaliza telefone brasileiro para link wa.me.
    Retorna dict: raw (original), fmt (exibição), wa (dígitos 55DDDNUM | None),
    incerto (bool: DDD presumido ou formato não reconhecido)."""
    if raw is None:
        return {"raw": "", "fmt": "", "wa": None, "incerto": False}
    original = str(raw).strip()
    d = re.sub(r"\D", "", original).lstrip("0")
    incerto = False
    if d.startswith("55") and len(d) in (12, 13):
        nac = d[2:]
    elif len(d) in (10, 11):
        nac = d
    elif len(d) in (8, 9):
        nac = "62" + d          # sem DDD -> presume Goiás (62), o abrigo é de Goiânia
        incerto = True
    else:
        return {"raw": original, "fmt": original, "wa": None, "incerto": True}
    ddd, rest = nac[:2], nac[2:]
    if len(rest) == 9:
        fmt = f"({ddd}) {rest[:5]}-{rest[5:]}"
    elif len(rest) == 8:
        fmt = f"({ddd}) {rest[:4]}-{rest[4:]}"
    else:
        fmt = f"({ddd}) {rest}"
    return {"raw": original, "fmt": fmt, "wa": "55" + nac, "incerto": incerto}

def parse_cpf(raw):
    """CPF MASCARADO p/ exibição: ***.xxx.xxx.** (oculta os 3 primeiros e os 2
    últimos dígitos). O CPF completo NÃO é importado — fica só na planilha."""
    if raw is None:
        return ""
    d = re.sub(r"\D", "", str(raw)).zfill(11)
    if len(d) != 11:
        return ""
    return f"***.{d[3:6]}.{d[6:9]}.**"

def parse_nasc(raw):
    """Retorna (iso|None, display dd/mm/aaaa|'')."""
    if isinstance(raw, (datetime.datetime, datetime.date)):
        return raw.date().isoformat(), raw.strftime("%d/%m/%Y")
    if raw is None:
        return None, ""
    s = str(raw).strip()
    return None, s

# ---------- FORMA ----------
def parse_forma(raw):
    s = norm_key(raw or "")
    if "cartao" in s or "credito" in s:
        return "Cartão"
    if not s or s == "none":
        return "Não informado"
    return "PIX/Transferência"

# ---------- ANIMAL ----------
def eh_sem_animal(key):
    """True quando a resposta não nomeia um indivíduo (placeholder, frase livre
    ou texto corrido). `key` já vem normalizado (sem acento, minúsculo)."""
    if key in PLACEHOLDERS:
        return True
    if len(key) > MAX_LEN_NOME:                        # pedido/observação em texto corrido
        return True
    return any(p in key for p in PISTAS_SEM_ANIMAL)

def parse_animal(raw):
    if raw is None:
        return None, None, False, False
    base = title_case(animal_base(re.sub(r"\s+", " ", str(raw).strip())))
    key = norm_key(base)
    if not key or key == "none":
        return None, None, False, False
    key = ANIMAL_ALIASES.get(key, key)                 # mescla variações de grafia
    definido = not eh_sem_animal(key)
    low = str(raw).lower()
    multi = (" e " in low or " dois " in low or "animais" in low)
    return base, key, definido, multi

def main():
    wb = openpyxl.load_workbook(SRC, data_only=True)
    ws = wb.active
    out = []
    counters = dict(valor_flag=0, dia_flag=0, sem_animal=0, multi_animal=0, forma_ni=0, revisar_sem_animal=0)
    rid = 0
    for r in range(2, ws.max_row + 1):
        row = [ws.cell(row=r, column=c).value for c in range(1, 12)]
        if all(v is None for v in row):
            continue
        ts, nome, cpf_raw, nasc_raw, tel_raw, animal_raw, valor_raw, dia_raw, forma_raw, banco, _termo = row
        # --- NOME do padrinho ---
        padrinho = title_case(re.sub(r"\s+", " ", str(nome).strip())) if nome else "—"
        padrinho_key = norm_key(padrinho)
        # --- Contato / dados pessoais (p/ Agenda) ---
        tel = parse_tel(tel_raw)
        cpf_fmt = parse_cpf(cpf_raw)
        nasc_iso, nasc_fmt = parse_nasc(nasc_raw)

        valor, vflag = parse_valor(valor_raw)
        dia, dflag = parse_dia(dia_raw)
        forma = parse_forma(forma_raw)
        animal, animal_key, definido, multi = parse_animal(animal_raw)
        # Grupo 3: entre os "sem animal", os que não são apadrinhamento (resgate,
        # dúvida, doação genérica) -> marcados para o abrigo revisar/inativar.
        revisar_animal = (not definido) and bool(animal_key) and eh_revisar(animal_key)

        cad_iso = ts.date().isoformat() if isinstance(ts, (datetime.datetime, datetime.date)) else None
        cad_ano = ts.year if isinstance(ts, (datetime.datetime, datetime.date)) else None

        if vflag: counters["valor_flag"] += 1
        if dflag: counters["dia_flag"] += 1
        if not definido: counters["sem_animal"] += 1
        if revisar_animal: counters["revisar_sem_animal"] += 1
        if multi: counters["multi_animal"] += 1
        if forma == "Não informado": counters["forma_ni"] += 1

        rid += 1
        out.append({
            "id": rid,
            "padrinho": padrinho,
            "padrinhoKey": padrinho_key,
            "tel": tel["fmt"],
            "telWa": tel["wa"],
            "telIncerto": tel["incerto"],
            "cpf": cpf_fmt,
            "nasc": nasc_iso,
            "nascFmt": nasc_fmt,
            "animal": animal if definido else "⚠ s/ animal",
            "animalKey": animal_key if definido else "__sem_animal__",
            "animalRaw": str(animal_raw).strip() if animal_raw is not None else "",
            "_animalBase": animal or "",
            "animalDefinido": definido,
            "animalRevisar": revisar_animal,
            "multiAnimal": multi,
            "valor": round(valor, 2) if valor is not None else None,
            "valorRaw": str(valor_raw) if valor_raw is not None else "",
            "valorRevisar": vflag,
            "dia": dia,
            "diaRaw": str(dia_raw) if dia_raw is not None else "",
            "diaRevisar": dflag,
            "forma": forma,
            "formaRaw": str(forma_raw) if forma_raw else "",
            "banco": str(banco).strip() if banco else "",
            "cadastro": cad_iso,
            "cadastroAno": cad_ano,
        })

    # --- Consolidação: nome de exibição canônico por grupo de animal ---
    from collections import Counter
    disp_por_grupo = {}
    for o in out:
        if o["animalDefinido"]:
            disp_por_grupo.setdefault(o["animalKey"], Counter())[o["_animalBase"]] += 1
    alias_targets = set(ANIMAL_ALIASES.values())
    n_acentos = lambda s: sum(1 for ch in s if strip_accents(ch) != ch)
    canon = {}
    for k, c in disp_por_grupo.items():
        if k in ANIMAL_CANON_DISPLAY:
            canon[k] = ANIMAL_CANON_DISPLAY[k]
        elif k in alias_targets:
            canon[k] = title_case(k)                      # grafia corrigida do typo
        else:
            # mais frequente; desempate: mais acentos, depois mais longa
            canon[k] = sorted(c.items(), key=lambda x: (-x[1], -n_acentos(x[0]), -len(x[0])))[0][0]
    for o in out:
        if o["animalDefinido"]:
            o["animal"] = canon[o["animalKey"]]
        del o["_animalBase"]

    # --- Animais sem padrinho (lista manual, arquivo editável) ---
    sem_padrinho = []
    import os
    if os.path.exists("animais_sem_padrinho.txt"):
        com_padrinho = {o["animalKey"] for o in out if o["animalDefinido"]}
        vistos = set()
        with open("animais_sem_padrinho.txt", encoding="utf-8") as f:
            for linha in f:
                nome_raw = linha.strip()
                if not nome_raw or nome_raw.startswith("#"):
                    continue
                base = title_case(animal_base(re.sub(r"\s+", " ", nome_raw)))
                key = norm_key(base)
                key = ANIMAL_ALIASES.get(key, key)
                if not key or key in com_padrinho or key in vistos:
                    continue  # já tem padrinho ou repetido -> ignora
                vistos.add(key)
                # mantém qualificador (ex.: raça) na exibição se o usuário escreveu
                display = title_case(re.sub(r"\s+", " ", nome_raw))
                sem_padrinho.append({"animal": display, "animalKey": key})

    meta = {
        "geradoEm": datetime.datetime.now().isoformat(timespec="seconds"),
        "origem": SRC,
        "totalRegistros": len(out),
        "animaisSemPadrinho": len(sem_padrinho),
        "revisao": counters,
        "observacao": "Base cumulativa 2019-2026 do formulário. Dados de contato (telefone, CPF, nascimento) ficam só na Agenda, neste computador.",
    }
    payload = {"meta": meta, "registros": out, "semPadrinho": sem_padrinho}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    # versão embutida p/ abrir via file:// (duplo-clique, sem servidor)
    with open("painel/data.js", "w", encoding="utf-8") as f:
        f.write("window.APP_DATA = ")
        json.dump(payload, f, ensure_ascii=False)
        f.write(";")

    print("OK ->", OUT, "+ painel/data.js")
    print("Registros:", len(out))
    print("Flags de revisão:", counters)
    valores = [o["valor"] for o in out if o["valor"] is not None]
    print("Valores: n=%d soma=R$%.2f media=R$%.2f" % (len(valores), sum(valores), sum(valores)/len(valores)))
    print("Sem valor:", sum(1 for o in out if o["valor"] is None))
    print("Sem dia:", sum(1 for o in out if o["dia"] is None))
    from collections import Counter
    print("Formas:", dict(Counter(o["forma"] for o in out)))
    print("Animais únicos (definidos):", len({o["animalKey"] for o in out if o["animalDefinido"]}))
    print("Padrinhos únicos:", len({o["padrinhoKey"] for o in out}))

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
