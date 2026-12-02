"""Conteúdo programático em parágrafos rotulados: "LÍNGUA PORTUGUESA: Ortografia. Crase. …".

É o desenho mais comum de anexo de edital (FCC, FGV, Cebraspe): a matéria em maiúsculas, dois
pontos, e o conteúdo em texto corrido, frase a frase. O leitor genérico ignorava quase tudo (as
linhas são frases longas, não itens de sumário) e a sugestão da IA resumia.

Aqui nada é resumido nem reescrito:

- cada rótulo em maiúsculas seguido de dois pontos abre uma **matéria**;
- cada **frase** do parágrafo vira um **tópico**, com a redação do documento;
- as linhas de seção ("CONHECIMENTOS GERAIS – Para todos os cargos", "TB – TÉCNICO BANCÁRIO")
  não viram matéria, mas acompanham o título dela quando o documento tem mais de uma seção, para
  a pessoa saber o que é do cargo dela;
- uma seção sem rótulos, só com itens numerados ("TT04 – TÉCNICO…" seguido de "1.", "1.1."),
  vira uma matéria com os itens lidos pelo leitor de numeração;
- quando o parágrafo numera os itens ("1. Leitura…; 2. Domínio…; 3. …"), cada número abre um
  tópico e cada subnúmero ("1.1.", "1.2."), um subtópico;
- o que vem antes do primeiro rótulo (observações) e depois do anexo seguinte (cronograma) fica
  de fora.

Determinístico, sem IA. `labeled_proposal` devolve None quando o documento não tem esse desenho.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.schemas.imports import MAX_SUBJECTS, MAX_TOPICS, clean_title
from app.services import import_numbered as numbered

MIN_SUBJECTS = 3
UNNAMED_SUBJECT = "Geral"  # o mesmo nome que o leitor geral dá à matéria sem título
MIN_INLINE_ITEMS = 5  # com menos matérias, vale se a numeração dos itens for clara
SUBJECT_TITLE_MAX = 160  # Subject.title
TITLE_MAX = 200  # Topic.title
MIN_NUMBERED_ITEMS = 3

# "RÓTULO EM MAIÚSCULAS: texto" (o rótulo vai até os primeiros dois pontos da linha)
RE_LABEL = re.compile(r"^([^:]{3,100}):\s*(.*)$")
# rótulo no meio da linha, depois do fim de uma frase: "…de linguagem. INFORMÁTICA: 1. Hardware"
RE_MIDLINE_LABEL = re.compile(
    r"(?<=[.;!?])\s+(?=[A-ZÀ-Ý][A-ZÀ-Ý0-9 ,/&()–-]{2,70}\s?:\s)"
    r"|(?<=[.;!?])\s+(?=[A-ZÀ-Ý][^:.;!?]{2,60}:\s+1[.)]\s)"
)
RE_STARTS_LIST = re.compile(r"^1[.)]?\s+\S")
# "1.", "2)", "1.1.", "2.3.1" dentro do parágrafo
RE_INLINE_NUMBER = re.compile(r"(?<![\w.,/])(\d{1,2}(?:\.\d{1,2}){0,2})([.)]?)\s+(?=\S)")
MIN_INLINE_RUN = 3
RE_NEXT_ANNEX = re.compile(r"^ANEXO\b", re.IGNORECASE)
RE_LEADING_NUMBER = re.compile(r"^\d{1,3}(?:\.\d{1,3}){0,2}[.)]?\s+(?=\S)")
# avisos em maiúsculas que não são matéria
NOT_SUBJECTS = frozenset(
    {"OBS", "OBS.", "OBSERVAÇÃO", "OBSERVAÇÕES", "NOTA", "NOTAS", "ATENÇÃO", "IMPORTANTE", "AVISO"}
)


@dataclass
class _Block:
    title: str
    section: str
    page: int | None
    labeled: bool
    lines: list[str] = field(default_factory=list)
    raw: list = field(default_factory=list)  # linhas originais, para o leitor de numeração
    inline_items: int = 0  # itens achados pela numeração dentro do parágrafo


def _upper_ratio(s: str) -> float:
    letters = [c for c in s if c.isalpha()]
    return sum(c.isupper() for c in letters) / len(letters) if letters else 0.0


def _label(text: str, next_text: str = "") -> tuple[str, str] | None:
    """(rótulo, resto da linha) quando a linha abre uma matéria.

    Vale o rótulo em maiúsculas ("LÍNGUA PORTUGUESA:", "INFORMÁTICA :") e, quando o que vem
    depois é uma lista numerada começando em 1, também o rótulo comum ("Auxiliar
    Administrativo: 1. Conceitos…", "Arquivista:" com a lista na linha de baixo).
    """
    m = RE_LABEL.match(text)
    if m is None:
        return None
    label = " ".join(m.group(1).split())
    rest = m.group(2).strip()
    if sum(c.isalpha() for c in label) < 3 or not label[0].isalpha():
        return None  # "(LGPD): fundamentos…" no meio de um parágrafo não é matéria
    if label.rstrip(".") in NOT_SUBJECTS or len(label.split()) > 14:
        return None
    if label == label.upper():
        return label, rest
    starts_list = RE_STARTS_LIST.match(rest or next_text)
    plain = label[0].isupper() and len(label.split()) <= 7 and not re.search(r"[.;,!?]", label)
    return (label, rest) if (plain and starts_list) else None


def _is_section(text: str) -> bool:
    """Linha de seção: curta, sem ponto final, quase toda em maiúsculas, ou em maiúsculas até o
    travessão ("CONHECIMENTOS GERAIS – Para todos os cargos")."""
    if len(text) > 120 or text.endswith((".", ",", ";", ":")) or text[:1].isdigit():
        return False
    if sum(c.isalpha() for c in text) < 3:
        return False
    if _upper_ratio(text) >= 0.6:
        return True
    head = re.split(r"\s[–—-]\s", text, maxsplit=1)[0]
    return head != text and sum(c.isalpha() for c in head) >= 3 and head == head.upper()


def _with_section(label: str, section: str) -> str:
    """ "MATEMÁTICA FINANCEIRA · TB – TÉCNICO BANCÁRIO", cabendo no título da matéria."""
    room = SUBJECT_TITLE_MAX - len(label) - 3
    sec = " ".join(section.split())
    if room < 12:
        return label
    if len(sec) > room:
        sec = sec[: room - 1].rstrip() + "…"
    return f"{label} · {sec}"


def _pack(parts: list[str], sep: str) -> list[str]:
    """Junta pedaços vizinhos enquanto couberem num título."""
    out: list[str] = []
    for part in parts:
        if out and len(out[-1]) + len(sep) + len(part) <= TITLE_MAX:
            out[-1] = out[-1] + sep + part
        else:
            out.append(part)
    return out


def _fit(sentence: str) -> tuple[str, list[str]]:
    """Frase que não cabe num título não é cortada: a primeira parte vira o tópico e o resto,
    subtópicos, quebrando em ponto e vírgula, depois nos dois pontos, depois nas vírgulas."""
    full = " ".join(sentence.split()).rstrip(".")
    if len(full) <= TITLE_MAX:
        return full, []
    parts = [x.strip() for x in full.split("; ") if x.strip()]
    if len(parts) > 1 and len(parts[0]) <= TITLE_MAX:
        rest: list[str] = []
        for x in parts[1:]:
            rest += _pack(x.split(", "), ", ") if len(x) > TITLE_MAX else [x]
        return parts[0], rest
    head, colon, tail = full.partition(": ")
    if colon and len(head) <= TITLE_MAX:
        return head, _pack(tail.split(", "), ", ")
    chunks = _pack(full.split(", "), ", ")
    return chunks[0], chunks[1:]


def _sentence_topics(text: str, page: int | None) -> list[dict]:
    sentences = numbered.split_sentences(text)
    # "1 Compreensão de textos. 2 Tipologia textual." — a numeração corrida sai do título
    if sentences and sum(bool(RE_LEADING_NUMBER.match(s)) for s in sentences) * 2 >= len(sentences):
        sentences = [RE_LEADING_NUMBER.sub("", s) for s in sentences]
    out = []
    for s in sentences:
        head, rest = _fit(s)
        title = numbered._title(head)
        if title and any(c.isalnum() for c in title):
            children = [{"title": c, "page": page} for c in map(numbered._title, rest) if c]
            out.append({"title": title, "page": page, "children": children})
    return out


def _strip_piece(text: str) -> str:
    return " ".join(text.split()).strip(" ;:").rstrip(".").strip()


def _piece_topic(text: str, page: int | None, subs: list[str]) -> dict | None:
    """Tópico a partir do texto de um item e dos subitens dele. O que não couber no título do
    tópico vira subtópico, antes dos subitens."""
    head, rest = _fit(_strip_piece(text))
    title = numbered._title(head)
    if not title or not any(c.isalnum() for c in title):
        return None
    children: list[str] = list(rest)
    for sub in subs:
        sub_head, sub_rest = _fit(_strip_piece(sub))
        children += [sub_head, *sub_rest]
    kids = [{"title": c, "page": page} for c in map(numbered._title, children) if c]
    return {"title": title, "page": page, "children": kids}


def inline_numbered_topics(text: str, page: int | None) -> list[dict] | None:
    """Itens numerados dentro do parágrafo: "1. Leitura…; 2. Domínio…; 3. …" e, dentro de um
    item, "1.1. Componentes…; 1.2. Conceitos…". Cada número da sequência abre um tópico e cada
    subnúmero, um subtópico. Devolve None quando o parágrafo não tem essa numeração."""
    tops: list[tuple[int, int, int]] = []  # (número, início do marcador, fim do marcador)
    subs: list[tuple[int, int, int]] = []  # (número do item, início, fim)
    expected = 1
    for m in RE_INLINE_NUMBER.finditer(text):
        parts = [int(x) for x in m.group(1).split(".")]
        before = text[: m.start()].rstrip()
        if len(parts) == 1:
            # sem ponto depois do número ("2 Tipologia"), só vale no começo de uma frase
            marked = bool(m.group(2)) or not before or before.endswith((".", ";", ":"))
            if marked and parts[0] == expected:
                tops.append((parts[0], m.start(), m.end()))
                expected += 1
        elif tops and parts[0] == tops[-1][0]:
            subs.append((parts[0], m.start(), m.end()))
    if len(tops) < MIN_INLINE_RUN:
        return None
    topics: list[dict] = []
    lead = _strip_piece(text[: tops[0][1]])
    if len(lead) >= 3 and (tp := _piece_topic(lead, page, [])):
        topics.append(tp)  # texto antes do item 1
    for k, (num, _start, end) in enumerate(tops):
        stop = tops[k + 1][1] if k + 1 < len(tops) else len(text)
        mine = [(a, b) for n, a, b in subs if n == num and end <= a < stop]
        head = text[end : mine[0][0]] if mine else text[end:stop]
        pieces = [
            text[b : (mine[j + 1][0] if j + 1 < len(mine) else stop)]
            for j, (_a, b) in enumerate(mine)
        ]
        if not _strip_piece(head) and pieces:
            head, pieces = pieces[0], pieces[1:]  # "1. 1.1. Texto": o item é só os subitens
        if tp := _piece_topic(head, page, pieces):
            topics.append(tp)
    return topics or None


def _block_topics(block: _Block) -> list[dict]:
    if block.labeled:
        topics = inline_numbered_topics(numbered.join_lines(block.lines), block.page)
        if topics:
            block.inline_items = len(topics)
            return topics
    if not block.labeled:
        # seção sem rótulos: se tem itens numerados, quem lê é o leitor de numeração
        toks = numbered._tokens(block.raw)
        marks = numbered._mark_numbers(toks)
        if len(marks) >= MIN_NUMBERED_ITEMS:
            items = [it for s in numbered._top_items(toks, marks) for it in s.items]
            topics = numbered._subject_topics(items)
            if topics:
                return topics
    return _sentence_topics(numbered.join_lines(block.lines), block.page)


def _proposal(subjects: list[dict], lines: list, source: str) -> dict:
    truncated = len(subjects) > MAX_SUBJECTS
    subjects = subjects[:MAX_SUBJECTS]
    room = MAX_TOPICS
    for s in subjects:
        if len(s["topics"]) > room:
            truncated = True
        s["topics"] = s["topics"][:room]
        room -= len(s["topics"]) + sum(len(t["children"]) for t in s["topics"])
        room = max(room, 0)
    subjects = [s for s in subjects if s["topics"]]
    n_topics = sum(len(s["topics"]) for s in subjects)
    return {
        "subjects": subjects,
        "stats": {
            "source": source,
            "layout": "labeled",
            "lines": len(lines),
            "skipped": 0,
            "subjects": len(subjects),
            "topics": n_topics,
            "subtopics": sum(len(t["children"]) for s in subjects for t in s["topics"]),
            "truncated": truncated,
        },
    }


def labeled_proposal(lines: list, *, source: str = "pdf") -> dict | None:
    """Proposta para um documento em parágrafos rotulados, ou None quando ele não tem esse
    desenho. `lines` são `imports.Line` (texto e página)."""
    toks = []
    for t in numbered._tokens(lines):
        # um rótulo no meio da linha (texto colado em parágrafos) passa a começar a própria linha
        for part in RE_MIDLINE_LABEL.split(t.text):
            if part and part.strip():
                toks.append(numbered._Tok(text=part.strip(), page=t.page))
    lengths = sorted(len(t.text) for t in toks)
    full_width = lengths[len(lengths) * 3 // 4] if lengths else 0  # linha cheia de parágrafo
    blocks: list[_Block] = []
    level = ""  # seção em maiúsculas ("NÍVEL MÉDIO COMPLETO")
    part_of = ""  # seção dentro dela ("Conteúdo específico do cargo")
    current: _Block | None = None
    started = False  # já passou pelo primeiro rótulo
    prev = ""  # linha anterior do mesmo parágrafo ("" no começo de um)
    for n, t in enumerate(toks):
        found = _label(t.text, toks[n + 1].text if n + 1 < len(toks) else "")
        # Rótulo no meio de um parágrafo ("LGPD: noções gerais…" depois de uma quebra de linha)
        # não abre matéria: a linha de cima teria terminado a frase ou ficado curta.
        mid_paragraph = (
            bool(prev) and not numbered._ends_sentence(prev) and (len(prev) >= 0.7 * full_width)
        )
        after_sentence = not prev or numbered._ends_sentence(prev)
        prev = t.text
        if found is not None and mid_paragraph:
            found = None
        if found is not None:
            label, rest = found
            section = " – ".join(x for x in (level, part_of) if x)
            current = _Block(title=label, section=section, page=t.page, labeled=True)
            if rest:
                current.lines.append(rest)
            blocks.append(current)
            started = True
            continue
        if _is_section(t.text):
            if started and RE_NEXT_ANNEX.match(t.text):
                break  # o conteúdo programático acabou: daqui em diante é outro anexo
            # duas linhas de seção seguidas: vale a mais específica, a de baixo
            level, part_of = t.text, ""
            current = None
            prev = ""
            if started:
                current = _Block(title=t.text, section="", page=t.page, labeled=False)
                blocks.append(current)
            continue
        # Título de seção em texto comum ("Conteúdo específico do cargo"): linha curta, sem ser
        # frase, depois de um parágrafo que terminou.
        if (
            after_sentence
            and numbered.looks_like_heading(t.text)
            and len(t.text.split()) <= 8
            and len(t.text) < 0.7 * max(full_width, 60)
        ):
            part_of = t.text
            current = None
            prev = ""
            continue
        if current is not None:
            current.lines.append(t.text)
            current.raw.append(t)

    labeled = [b for b in blocks if b.labeled]
    if not labeled:
        # Só a lista, sem o nome da matéria (a pessoa colou "1. Leitura…; 2. Domínio…"): os
        # itens entram numa matéria "Geral", que ela renomeia na revisão.
        topics = inline_numbered_topics(
            numbered.join_lines([t.text for t in toks]), toks[0].page if toks else None
        )
        # só em texto colado: num PDF sem matéria nenhuma reconhecida, uma numeração solta no
        # meio do texto não é sinal suficiente
        if source == "text" and topics and len(topics) >= MIN_INLINE_ITEMS:
            return _proposal([{"title": UNNAMED_SUBJECT, "topics": topics}], lines, source)
        return None
    sections = {b.section for b in labeled}
    subjects: list[dict] = []
    for b in blocks:
        if not b.lines:
            continue  # seção só com rótulos embaixo: é contexto, não matéria
        topics = _block_topics(b)
        if not topics:
            continue
        title = b.title
        if b.labeled and len(sections) > 1 and b.section:
            title = _with_section(title, b.section)
        subjects.append({"title": clean_title(title)[:SUBJECT_TITLE_MAX], "topics": topics})
    # três matérias rotuladas, ou menos que isso com uma numeração de itens que não deixa dúvida
    if len(labeled) < MIN_SUBJECTS and sum(b.inline_items for b in labeled) < MIN_INLINE_ITEMS:
        return None
    if not subjects:
        return None

    return _proposal(subjects, lines, source)
