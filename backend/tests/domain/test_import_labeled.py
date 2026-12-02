"""Leitor de conteúdo programático em parágrafos rotulados ("MATÉRIA: frase. frase.").

O documento é inventado, no desenho de um anexo de edital com mais de um cargo: seções, matérias
em maiúsculas com dois pontos, parágrafos que quebram no meio de uma sigla com dois pontos, uma
seção só com itens numerados e, depois, outro anexo com um cronograma numerado.
"""

from __future__ import annotations

from app.services.import_labeled import _fit, labeled_proposal
from app.services.imports import (
    Line,
    build_proposal,
    edital_proposal,
    parse_text,
    syllabus_region,
)

LONG = (
    "Estrutura lógica de relações entre pessoas, lugares e eventos; dedução de novas informações "
    "a partir das relações fornecidas e avaliação das condições usadas para estabelecer a "
    "estrutura daquelas relações; compreensão e elaboração da lógica das situações por meio de "
    "raciocínio verbal, raciocínio matemático e raciocínio sequencial."
)
DOC = [
    "31",
    "ANEXO IV",
    "CONTEÚDO PROGRAMÁTICO",
    "Observação: Considerar-se-á a legislação vigente até a data da publicação do Edital. Todos",
    "os temas englobam também a legislação que lhes é pertinente.",
    "CONHECIMENTOS GERAIS – Para todos os cargos",
    "LÍNGUA PORTUGUESA: Ortografia e acentuação. Emprego do sinal indicativo de crase. Redação",
    "(confronto de frases corretas e incorretas; organização de períodos). Lei n. 9.394/1996.",
    "NOÇÕES DE INFORMÁTICA: Segurança digital. Noções da Lei Geral de Proteção de Dados Pessoais",
    "LGPD: fundamentos, princípios e bases legais. Planilhas eletrônicas.",
    "CONHECIMENTOS ESPECÍFICOS – Ensino Médio",
    "TB – TÉCNICO BANCÁRIO",
    f"RACIOCÍNIO LÓGICO: {LONG}",
    "MATEMÁTICA FINANCEIRA: 1 Juros simples. 2 Juros compostos. 3 Taxas de juros.",
    "TS – TÉCNICO EM SEGURANÇA",
    "1. Saúde e segurança do trabalho.",
    "2. Prevenção e combate a incêndios. Sistemas de alarme.",
    "3. Ergonomia.",
    "34",
    "ANEXO V",
    "CRONOGRAMA DAS PROVAS",
    "Itens Atividades Datas Previstas",
    *[f"{n} Etapa número {n} do concurso 0{n}/11/2026" for n in range(1, 9)],
]


def lines(doc: list[str]) -> list[Line]:
    return [Line(t, 1) for t in doc]


def test_each_subject_and_each_sentence_comes_through():
    p = labeled_proposal(lines(DOC))
    assert p is not None and p["stats"]["layout"] == "labeled"
    subjects = {s["title"]: s["topics"] for s in p["subjects"]}
    # com mais de uma seção, a seção acompanha a matéria: dá para saber o que é de cada cargo
    assert list(subjects) == [
        "LÍNGUA PORTUGUESA · CONHECIMENTOS GERAIS – Para todos os cargos",
        "NOÇÕES DE INFORMÁTICA · CONHECIMENTOS GERAIS – Para todos os cargos",
        "RACIOCÍNIO LÓGICO · TB – TÉCNICO BANCÁRIO",
        "MATEMÁTICA FINANCEIRA · TB – TÉCNICO BANCÁRIO",
        "TS – TÉCNICO EM SEGURANÇA",
    ]
    portugues, informatica, logica, financeira, seguranca = subjects.values()
    # uma frase, um tópico, com a redação do documento; "n." não encerra frase
    assert [t["title"] for t in portugues] == [
        "Ortografia e acentuação",
        "Emprego do sinal indicativo de crase",
        "Redação (confronto de frases corretas e incorretas; organização de períodos)",
        "Lei n. 9.394/1996",
    ]
    # "LGPD:" no começo de uma linha que continua o parágrafo não abre matéria
    assert [t["title"] for t in informatica] == [
        "Segurança digital",
        "Noções da Lei Geral de Proteção de Dados Pessoais LGPD: fundamentos, princípios e bases legais",
        "Planilhas eletrônicas",
    ]
    # frase longa demais para um título não é cortada: o resto vira subtópicos
    (longo,) = logica
    assert longo["title"] == "Estrutura lógica de relações entre pessoas, lugares e eventos"
    assert len(longo["children"]) == 2 and not any("…" in c["title"] for c in longo["children"])
    rebuilt = "; ".join([longo["title"], *(c["title"] for c in longo["children"])])
    assert rebuilt == LONG.rstrip(".")
    # numeração corrida dentro do parágrafo sai do título
    assert [t["title"] for t in financeira] == [
        "Juros simples",
        "Juros compostos",
        "Taxas de juros",
    ]
    # seção sem rótulos, só com itens numerados: uma matéria, lida pelo leitor de numeração
    assert [[t["title"], *(c["title"] for c in t["children"])] for t in seguranca] == [
        ["Saúde e segurança do trabalho"],
        ["Prevenção e combate a incêndios", "Sistemas de alarme"],
        ["Ergonomia"],
    ]
    # observações do começo e o cronograma do anexo seguinte ficam de fora
    everything = " ".join(t["title"] for topics in subjects.values() for t in topics)
    assert "legislação vigente" not in everything and "Etapa número" not in everything


def test_edital_reader_keeps_the_one_that_uses_more_of_the_document():
    """O cronograma numerado do fim bastaria para o leitor de itens numerados; quem cobre o
    conteúdo programático é o leitor de parágrafos."""
    p = edital_proposal(lines(DOC), source="pdf")
    assert p is not None and p["stats"]["layout"] == "labeled" and p["stats"]["subjects"] == 5
    old = build_proposal(lines(DOC), source="pdf", strict=True)
    assert old["stats"]["topics"] < p["stats"]["topics"]  # o leitor genérico perdia quase tudo
    pasted = parse_text("\n".join(DOC))
    assert pasted["stats"]["layout"] == "labeled" and pasted["stats"]["source"] == "text"


def test_single_section_keeps_plain_subject_titles_and_other_documents_are_left_alone():
    doc = [
        "PORTUGUÊS: Ortografia. Crase.",
        "MATEMÁTICA: Frações. Porcentagem.",
        "HISTÓRIA: Brasil Colônia. Brasil Império.",
    ]
    p = labeled_proposal(lines(doc))
    assert [s["title"] for s in p["subjects"]] == ["PORTUGUÊS", "MATEMÁTICA", "HISTÓRIA"]
    assert labeled_proposal(lines(doc[:2])) is None  # duas matérias só: não é esse desenho
    notes = ["OBS: leia com atenção.", "ATENÇÃO: prova no domingo.", "NOTA: sem consulta."]
    assert labeled_proposal(lines(notes)) is None
    summary = ["GRAMATICA", "1.1 Present simple", "1.2 Past simple", "LISTENING", "2.1 Podcasts"]
    assert (
        labeled_proposal(lines(summary)) is None
        and edital_proposal(lines(summary), source="pdf") is None
    )


def test_long_sentence_is_split_not_cut():
    title, rest = _fit("Curto.")
    assert (title, rest) == ("Curto", [])
    title, rest = _fit(
        "Tema: " + ", ".join(f"assunto número {n} da lista" for n in range(1, 20)) + "."
    )
    assert title == "Tema" and all(len(x) <= 200 for x in rest)
    assert ", ".join(rest) == ", ".join(f"assunto número {n} da lista" for n in range(1, 20))


def test_full_notice_is_narrowed_to_the_syllabus_annex():
    """Edital inteiro: as cláusulas numeradas (inscrição, provas, recursos) não são matéria.
    Só vale o trecho entre o título "CONTEÚDO PROGRAMÁTICO" e o anexo seguinte."""
    rules = ["EDITAL DE ABERTURA", "INSTRUÇÕES ESPECIAIS"]
    for n in range(1, 13):
        rules += [
            f"{n}. DAS INSCRIÇÕES E DAS PROVAS, CLÁUSULA {n}",
            f"{n}.1. O candidato deverá ler o Anexo IV.",
        ]
    rules += ["O conteúdo programático consta do Anexo IV deste Edital."]  # menção, não título
    full = [*rules, *DOC]
    region = syllabus_region(lines(full))
    assert region[0].text.startswith("Observação") and region[-1].text == "34"
    p = edital_proposal(lines(full), source="pdf")
    assert p["stats"]["layout"] == "labeled" and p["stats"]["subjects"] == 5
    assert not any("CLÁUSULA" in t["title"] for s in p["subjects"] for t in s["topics"])
    # documento que já é só o conteúdo, ou sem esse título, volta inteiro
    plain = lines(["HISTÓRIA", "1. Antiguidade.", "2. Idade Média."])
    assert syllabus_region(plain) == plain


# --- parágrafos com itens numerados e PDF que sai uma palavra por linha ----------------------

INLINE = [
    "CÂMARA MUNICIPAL DE EXEMPLO",
    "ANEXO II – CONTEÚDO PROGRAMÁTICO",
    "NÍVEL MÉDIO COMPLETO",
    "Conteúdo comum aos cargos",
    "LÍNGUA PORTUGUESA : 1. Leitura e compreensão de textos; 2. Coesão e coerência textual; 3. "
    "Emprego das classes de palavras: artigo, substantivo e verbo; 4. Acentuação gráfica.",
    "INFORMÁTICA: 1. Hardware e sistemas operacionais: 1.1. Componentes do computador; 1.2. "
    "Sistemas Windows 10/11 e Linux: arquivos e pastas. 2. Editores de textos: 2.1. Formatação; "
    "2.2. Impressão. 3. Segurança da informação.",
    "Conteúdo específico do cargo",
    "Auxiliar Administrativo: 1. Conceitos Básicos de Administração; 2. Noções de Administração "
    "Pública: Conceitos e Princípios; 3. Gestão de Documentos.",
    "NÍVEL SUPERIOR COMPLETO",
    "Conteúdo específico do cargo",
    "Arquivista:",
    "1. Fundamentos arquivísticos; 1.1. Conceitos e teorias; 1.2. Documento de Arquivo; 2. "
    "Legislação: 2.1. Lei nº 8.159, de 8 de janeiro de 1991; 3. Gestão de Documentos.",
]


def tree(subject: dict) -> list[list[str]]:
    return [[t["title"], *(c["title"] for c in t["children"])] for t in subject["topics"]]


def test_numbered_items_inside_the_paragraph_become_topics_and_subtopics():
    p = labeled_proposal(lines(INLINE))
    assert p is not None
    subjects = {s["title"]: s for s in p["subjects"]}
    # o nível (maiúsculas) e a parte dele (texto comum) acompanham a matéria
    assert list(subjects) == [
        "LÍNGUA PORTUGUESA · NÍVEL MÉDIO COMPLETO – Conteúdo comum aos cargos",
        "INFORMÁTICA · NÍVEL MÉDIO COMPLETO – Conteúdo comum aos cargos",
        "Auxiliar Administrativo · NÍVEL MÉDIO COMPLETO – Conteúdo específico do cargo",
        "Arquivista · NÍVEL SUPERIOR COMPLETO – Conteúdo específico do cargo",
    ]
    portugues, informatica, auxiliar, arquivista = (tree(s) for s in subjects.values())
    assert portugues == [
        ["Leitura e compreensão de textos"],
        ["Coesão e coerência textual"],
        ["Emprego das classes de palavras: artigo, substantivo e verbo"],
        ["Acentuação gráfica"],
    ]
    assert informatica == [
        [
            "Hardware e sistemas operacionais",
            "Componentes do computador",
            "Sistemas Windows 10/11 e Linux: arquivos e pastas",  # "10/11" não é número de item
        ],
        ["Editores de textos", "Formatação", "Impressão"],
        ["Segurança da informação"],
    ]
    # rótulo em texto comum vale quando abre uma lista numerada; "Pública: Conceitos" não abre
    assert auxiliar == [
        ["Conceitos Básicos de Administração"],
        ["Noções de Administração Pública: Conceitos e Princípios"],
        ["Gestão de Documentos"],
    ]
    # rótulo sozinho na linha, com a lista na de baixo; "8.159" é número de lei
    assert arquivista == [
        ["Fundamentos arquivísticos", "Conceitos e teorias", "Documento de Arquivo"],
        ["Legislação", "Lei nº 8.159, de 8 de janeiro de 1991"],
        ["Gestão de Documentos"],
    ]


def test_pasted_paragraphs_with_a_label_in_the_middle_of_a_line():
    """Texto copiado do PDF: as linhas quebram onde a coluna acaba, e a matéria seguinte começa
    no meio de uma linha, depois do ponto final da anterior."""
    pasted = [
        "LÍNGUA PORTUGUESA: 1. Leitura e compreensão de textos verbais; 2. Domínio de elementos da",
        "situação sociocomunicativa; 3. Figuras de linguagem e vícios de",
        "linguagem. INFORMÁTICA: 1. Hardware e software: 1.1. Componentes básicos do computador; 1.2.",
        "Conceitos de hardware. 2. Editores de textos. 3. Segurança da",
        "informação.",
        "Conteúdo específico do cargo",
        "Auxiliar Administrativo: 1. Conceitos Básicos de Administração; 2. Noções de Administração",
        "Pública: Conceitos e Princípios; 3. Gestão de Documentos.",
    ]
    p = parse_text("\n".join(pasted))
    assert p["stats"]["layout"] == "labeled"
    assert [s["title"] for s in p["subjects"]] == [
        "LÍNGUA PORTUGUESA",
        "INFORMÁTICA",
        "Auxiliar Administrativo · Conteúdo específico do cargo",
    ]
    assert tree(p["subjects"][0]) == [
        ["Leitura e compreensão de textos verbais"],
        ["Domínio de elementos da situação sociocomunicativa"],
        ["Figuras de linguagem e vícios de linguagem"],
    ]
    assert tree(p["subjects"][1])[0] == [
        "Hardware e software",
        "Componentes básicos do computador",
        "Conceitos de hardware",
    ]


def test_pasted_list_without_the_subject_name_goes_under_geral():
    pasted = (
        " 1. Leitura de textos; 2. Coesão textual; 3. Classes de palavras; 4. Crase; 5.\n"
        "Acentuação gráfica; 6. Ortografia oficial vigente."
    )
    p = parse_text(pasted)
    assert p["stats"]["layout"] == "labeled"
    assert [s["title"] for s in p["subjects"]] == ["Geral"]
    assert [t["title"] for t in p["subjects"][0]["topics"]] == [
        "Leitura de textos",
        "Coesão textual",
        "Classes de palavras",
        "Crase",
        "Acentuação gráfica",
        "Ortografia oficial vigente",
    ]
    # lista curta demais, ou frase com números soltos, continua no leitor geral
    assert labeled_proposal(lines(["1. Um; 2. Dois; 3. Três."])) is None
    assert labeled_proposal(lines(["Em 2026 houve 3 provas e 12 aprovados."])) is None


def test_pdf_extracted_one_word_per_line_gets_its_lines_back():
    """Há PDF em que cada palavra é gravada como um trecho separado: a extração devolve uma
    palavra por linha. Uma linha em branco entre palavras é o espaço; duas ou mais, a quebra."""
    from app.services.imports import pdf_lines, rejoin_words

    def scatter(rows: list[str]) -> str:
        return "\n \n \n".join("\n \n".join(row.split()) for row in rows)

    page = scatter(INLINE)
    assert page.count("\n") > 200 and "LÍNGUA PORTUGUESA" not in page
    fixed = rejoin_words(page)
    # a pontuação solta volta para junto da palavra ("PORTUGUESA :" → "PORTUGUESA:")
    assert fixed.split("\n") == [" ".join(row.split()).replace(" :", ":") for row in INLINE]
    p = edital_proposal(pdf_lines([(1, fixed)]), source="pdf")
    assert p["stats"]["layout"] == "labeled" and p["stats"]["subjects"] == 4
    # página normal não é tocada
    normal = "LÍNGUA PORTUGUESA: Ortografia.\n\nMATEMÁTICA: Frações e porcentagem.\n"
    assert rejoin_words(normal) == normal
    assert rejoin_words("uma\n \nlinha\n \ncurta") == "uma\n \nlinha\n \ncurta"


def test_page_footer_is_not_a_section():
    """ "Página 3 de 9" muda de número a cada página e ficava no meio do conteúdo, como se fosse
    o nome de uma seção."""
    pages = []
    for n in range(1, 5):
        pages.append(
            [
                f"MATÉRIA {'ABCD'[n - 1]}: Primeiro assunto da página. Segundo assunto da página.",
                f"Página {n} de 4",
            ]
        )
    doc = [Line(t, n) for n, page in enumerate(pages, start=1) for t in page]
    p = labeled_proposal(doc)
    assert [s["title"] for s in p["subjects"]] == [
        "MATÉRIA A",
        "MATÉRIA B",
        "MATÉRIA C",
        "MATÉRIA D",
    ]


def test_scattered_page_with_wide_gaps_marking_the_real_breaks():
    """Outra forma do mesmo defeito: a primeira linha de cada bloco vem inteira, com espaços
    duplos, o resto vem palavra por palavra, e a quebra de verdade são três espaços seguidos."""
    from app.services.imports import rejoin_words, word_per_line

    tail = "\n \n".join(f"palavra{n}" for n in range(40))
    page = (
        "ANEXO  IV  \nCONTEÚDO  PROGRAMÁTICO   Observação :  Considerar-se-á  a  legislação  \n"
        f"vigente\n \n(OJ)\n,\n \naté\n \no\n \nEdital.\n   LÍNGUA  PORTUGUESA :  Ortografia.  "
        f"Crase.  \n{tail}"
    )
    assert word_per_line(page)
    assert rejoin_words(page).split("\n")[:3] == [
        "ANEXO IV CONTEÚDO PROGRAMÁTICO",
        "Observação: Considerar-se-á a legislação vigente (OJ), até o Edital.",
        "LÍNGUA PORTUGUESA: Ortografia. Crase. " + " ".join(f"palavra{n}" for n in range(40)),
    ]


def test_scattered_pages_are_reread_by_pdfium_when_it_does_better(monkeypatch):
    from app.services import imports as imports_service

    scattered = "\n \n".join(f"palavra{n}" for n in range(60))
    good = (
        "LÍNGUA PORTUGUESA: "
        + " ".join(f"palavra{n}" for n in range(30))
        + "\n"
        + " ".join(f"palavra{n}" for n in range(30, 60))
    )
    normal = "MATEMÁTICA: Frações e porcentagem.\nJuros simples."
    asked: list[list[int]] = []

    def fake(data: bytes, numbers: list[int]) -> dict[int, str]:
        asked.append(numbers)
        return {2: good}

    monkeypatch.setattr(imports_service, "pdfium_page_texts", fake)
    pages = imports_service.repair_scattered_pages(b"%PDF", [(1, normal), (2, scattered)])
    assert asked == [[2]]  # só a página com defeito é relida
    assert pages == [(1, normal), (2, good)]

    # pdfium sem resposta, ou com bem menos texto: fica a remontagem pelos vãos
    monkeypatch.setattr(
        imports_service, "pdfium_page_texts", lambda data, numbers: {2: "quase nada"}
    )
    pages = imports_service.repair_scattered_pages(b"%PDF", [(2, scattered)])
    assert pages == [(2, " ".join(f"palavra{n}" for n in range(60)))]
    monkeypatch.setattr(imports_service, "pdfium_page_texts", lambda data, numbers: {})
    assert imports_service.repair_scattered_pages(b"%PDF", [(2, scattered)]) == pages
    # sem página com defeito, o pdfium nem é chamado
    monkeypatch.setattr(imports_service, "pdfium_page_texts", lambda *a: 1 / 0)
    assert imports_service.repair_scattered_pages(b"%PDF", [(1, normal)]) == [(1, normal)]


def test_pdfium_reads_a_real_pdf_and_survives_garbage():
    from app.services.imports import pdfium_page_texts
    from tests.fixtures.pdf import make_text_pdf

    pdf = make_text_pdf([["PORTUGUES: Ortografia."], ["MATEMATICA: Fracoes."]])
    texts = pdfium_page_texts(pdf, [2, 1, 9])  # página que não existe é só ignorada
    assert (
        texts[1].strip() == "PORTUGUES: Ortografia." and texts[2].strip() == "MATEMATICA: Fracoes."
    )
    assert 9 not in texts
    assert pdfium_page_texts(b"isto nao e um pdf", [1]) == {}
