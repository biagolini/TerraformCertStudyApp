"""Exam paper and answer key handling for public-exam imports (no AI).

Pure functions, standard library only, so the same file is copied into every
Lambda that needs it at build time (import_preprocess splits and parses,
data re-applies a different version at review time) and is unit-tested on
its own (test_exam_paper.py, next to this file). See
docs/question-import-pipeline.md, "Exam paper and answer key as separate
PDFs".

Why code and not the model: matching question numbers to an answer list,
choosing the paper version and deciding which key wins are exact problems
with one right answer. A model can get them wrong silently; code either
gets them right or says it could not, and a person resolves it on the
review screen. Anything this module cannot decide is reported as a flag,
never guessed.

Inputs are the text of each PDF page (PyMuPDF `page.get_text()`), so the
module never touches PDF bytes and works on any page-text source.
"""

import re
from collections import Counter

LETTERS = "ABCDE"
ANNULLED = "*"

# A question starts on a line that begins with its number and a dot
# ("16." alone on the line, or "16. Text..."). A bare number without the dot
# is a page number or part of the text, so it never starts a question.
QUESTION_START_RE = re.compile(r"^\s*(\d{1,3})\s*\.(?:\s+(.*))?$")
ALTERNATIVE_RE = re.compile(r"^\s*\(([A-Ea-e])\)\s*(.*)$")
# "Para responder às questões de números 1 a 12, considere o texto abaixo."
SHARED_TEXT_RE = re.compile(
    r"quest(?:ões|oes)\s+(?:de\s+)?(?:n[úu]meros?\s+)?(\d{1,3})\s+(?:a|e|até)\s+(\d{1,3})",
    re.IGNORECASE,
)
# Essay / written stages that follow the objective questions; their prompt
# is not a multiple-choice question and must not be glued to the last one.
ESSAY_HEADING_RE = re.compile(
    r"^\s*(quest(ão|ao)\s+discursiva|prova\s+discursiva|discursiva\b|reda(ç|c)(ão|ao)\b|estudo\s+de\s+caso\b|prova\s+pr(á|a)tica)",
    re.IGNORECASE,
)
EXPECTED_COUNT_RE = re.compile(r"cont[ée]m\s+(\d{1,3})\s+quest(?:ões|oes)", re.IGNORECASE)
# Download-site stamps and similar machine-added lines: a long run of
# base64-like characters, or a bare web address.
NOISE_LINE_RE = re.compile(r"[A-Za-z0-9+/=:]{40,}|^\s*(?:https?://|www\.)\S+\s*$|^\s*_{5,}\s*$")
# Separator rules some boards print between questions ("_______").
RULE_RE = re.compile(r"\s*_{5,}\s*")
# Cover: "Caderno de Prova 'A08', Tipo 001".
BOOKLET_RE = re.compile(r"Caderno\s+de\s+Prova\s*\W{0,2}([A-Za-z0-9]{1,6})\W{0,2}\s*,?\s*Tipo\s*0*(\d{1,3})", re.IGNORECASE)
TYPE_ONLY_RE = re.compile(r"\bTipo\s*0*(\d{1,3})\b", re.IGNORECASE)

# Answer key entries: "001 - B", "12 - *", "7 – ANULADA".
KEY_ENTRY_RE = re.compile(r"\b(\d{1,3})\s*[-–:.)]\s*([A-E]|\*|X|#|ANULADAS?|Anuladas?|NULA)(?![A-Za-z])")
KEY_TYPE_RE = re.compile(r"Tipo(?:\s+(?:de\s+)?gabarito)?\s*0*(\d{1,3})", re.IGNORECASE)
KEY_CODE_RE = re.compile(r"(?:Cargo(?:\s+ou\s+op[çc][ãa]o)?|Caderno|Op[çc][ãa]o)\s*[:\-]?\s*([A-Za-z]?\d{1,3}[A-Za-z]?)\s*(?:[-–]\s*(.+))?", re.IGNORECASE)

# Which key wins when several are uploaded for the same paper.
KEY_KIND_RANK = {"rectified": 3, "final": 2, "preliminary": 1}


# --------------------------------------------------------------------------
# Paper
# --------------------------------------------------------------------------

def _as_lines(page):
    """A page is either its plain text or a list of line dicts
    {"t": text, "x0": left, "x1": right} (PyMuPDF `get_text("dict")`).
    Geometry is what lets paragraphs be rebuilt; plain text still works,
    one printed line per logical line."""
    if isinstance(page, str):
        return [{"t": ln.rstrip(), "x0": None, "x1": None} for ln in page.splitlines() if ln.strip()]
    return [dict(ln, t=ln["t"].rstrip()) for ln in page if (ln.get("t") or "").strip()]


def page_text(page):
    return page if isinstance(page, str) else "\n".join(ln["t"] for ln in page)


def clean_pages(pages):
    """Drops machine-added stamps and running headers/footers. A short line
    at the top or bottom of a page that repeats on at least half of the
    pages (and on more than two) is a header or footer of the paper,
    whatever the exam board prints there. Only the edges of a page count:
    "(A)" repeats on every page too, but in the middle of it."""
    split = [_as_lines(p) for p in pages]
    per_page = Counter()
    for lines in split:
        edges = lines[:4] + lines[-4:]
        for ln in {ln["t"].strip() for ln in edges}:
            if len(ln) <= 80 and not ALTERNATIVE_RE.match(ln) and not QUESTION_START_RE.match(ln):
                per_page[ln] += 1
    threshold = max(3, (len(pages) + 1) // 2)
    repeated = {ln for ln, n in per_page.items() if n >= threshold}
    cleaned = []
    for lines in split:
        n = len(lines)
        cleaned.append([
            ln for i, ln in enumerate(lines)
            if not ((i < 4 or i >= n - 4) and (ln["t"].strip() in repeated or PAGE_NUMBER_RE.match(ln["t"])))
            and not NOISE_LINE_RE.search(ln["t"])
        ])
    return cleaned


# A bare page number at the top or bottom of a page. It changes on every
# page, so the repeated-line rule above never catches it, and glued to the
# last alternative of a page it ended up in that alternative's text.
PAGE_NUMBER_RE = re.compile(r"^\s*\d{1,3}\s*$")


ATTENTION_ONLY_RE = re.compile(r"^\s*(aten[çc][ãa]o|attention|nota|note)\s*:?\s*$", re.IGNORECASE)
ROMAN_ITEM_RE = re.compile(r"^\s*(?:[IVX]{1,5}|[a-e])\s*[.)–-]\s+\S")
SENTENCE_END_RE = re.compile(r"[.:;?!…)\"”»]\s*$")


INSTRUCTION_START_RE = re.compile(r"^\s*(aten[çc][ãa]o|instru[çc][õo]es)\b", re.IGNORECASE)


def _starts_block(text):
    return bool(QUESTION_START_RE.match(text) or ALTERNATIVE_RE.match(text) or ROMAN_ITEM_RE.match(text) or INSTRUCTION_START_RE.match(text))


def reflow(lines):
    """Rebuilds paragraphs from printed lines.

    A PDF's text layer has one entry per printed line, so a paragraph of a
    two-column paper arrives as a dozen short lines; kept as they are, every
    line break shows on screen. A line is joined to the one before it
    unless: it starts a question, an alternative or a numbered item; it is
    indented (a new paragraph); or the line before it ends a sentence well
    short of the column's right edge. A lone "Atenção:" is joined to the
    instruction that follows it. Without geometry (plain text) only the
    block rules apply, so nothing is joined that was not before.

    Each input line is {"t", "x0", "x1", "page"}; each output line keeps the
    page of its first printed line and the raw lines it was built from.
    """
    out = []
    for i, ln in enumerate(lines):
        text = RULE_RE.sub(" ", ln["t"]).strip()
        if not text:
            continue
        prev = out[-1] if out else None
        if prev is None or _starts_block(text) or prev["end"]:
            out.append({"t": text, "page": ln["page"], "raw": [text], "end": False})
        else:
            joined = prev["t"][:-1] + text if re.search(r"\w-$", prev["t"]) else prev["t"] + " " + text
            prev.update(t=joined)
            prev["raw"].append(text)
        cur = out[-1]
        # Decide whether the NEXT line may continue this one.
        nxt = lines[i + 1] if i + 1 < len(lines) else None
        if QUESTION_START_RE.fullmatch(text) or re.fullmatch(r"\(\s*[A-Ea-e]\s*\)", text):
            cur["end"] = True  # "16." / "(A)" alone: what follows is its content
        elif ATTENTION_ONLY_RE.match(text):
            cur["end"] = False
        elif ln.get("x0") is None or nxt is None or nxt.get("x0") is None:
            cur["end"] = ln.get("x0") is None
        elif nxt["page"] != ln["page"]:
            # The next page tells nothing about this line's width: a
            # paragraph goes on only when the sentence does.
            cur["end"] = bool(SENTENCE_END_RE.search(text))
        else:
            right = max(ln["x1"], nxt["x1"], lines[i - 1]["x1"] if i > 0 and lines[i - 1].get("x1") is not None else 0)
            left = min(ln["x0"], nxt["x0"])
            short = ln["x1"] < right - 30
            indented = nxt["x0"] > left + 8 and nxt["x0"] - ln["x0"] < 80
            cur["end"] = (short and bool(SENTENCE_END_RE.search(text))) or indented
    return out


def dehyphenate(text):
    """Joins words split across lines by typesetting ("revo-\\nlução"). A
    real compound broken exactly at its hyphen ("guarda-\\nchuva") loses
    the hyphen; that is rarer than typeset hyphenation and the PDF link
    shows the original."""
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)
    return text


def detect_version(pages):
    """(booklet, type) from the paper cover, either part None when absent."""
    head = "\n".join(page_text(p) for p in pages[:2])
    m = BOOKLET_RE.search(head)
    if m:
        return m.group(1).upper(), int(m.group(2))
    t = TYPE_ONLY_RE.search(head)
    return None, (int(t.group(1)) if t else None)


def expected_question_count(pages):
    m = EXPECTED_COUNT_RE.search("\n".join(page_text(p) for p in pages[:2]))
    return int(m.group(1)) if m else None


def find_key_pages(page_texts, min_entries=15):
    """Pages of a combined file that are an answer key rather than paper:
    pages dense with `NNN - L` entries. Used when the paper and its key
    come in one PDF."""
    return [i for i, t in enumerate(page_texts) if len(KEY_ENTRY_RE.findall(t or "")) >= min_entries]


def split_paper(pages, expected=None):
    """Splits a paper into questions.

    `pages` holds each page's text or its line dicts (see _as_lines).
    `expected` is the number of objective questions when known from the
    answer key or typed by the student; it wins over the count printed on
    the cover and bounds the split, so an essay or case study after the
    last question is never glued to it.

    Returns {"questions": [{number, page, text, sharedText, flags}],
    "expected", "booklet", "type", "warnings"}. `page` is 1-based. Numbers
    must run 1, 2, 3... in order: a number that does not continue the
    sequence is text, not a new question, which keeps "5." inside a
    sentence or a list from cutting a question in two.
    """
    booklet, version_type = detect_version(pages)
    expected = expected or expected_question_count(pages)
    cleaned = clean_pages(pages)
    flat = [dict(ln, page=i) for i, lines in enumerate(cleaned) for ln in lines]
    logical = reflow(flat)
    questions = []
    shared = []
    current = None
    pending_shared = None
    for ln in logical:
        line = ln["t"]
        if current is not None and expected and current["number"] == expected and _has_alternatives(current) and ESSAY_HEADING_RE.search(line):
            break
        m = QUESTION_START_RE.match(line)
        next_number = (questions[-1]["number"] + 1) if questions else 1
        if m and int(m.group(1)) == next_number and not (expected and next_number > expected):
            if pending_shared:
                shared.append(pending_shared)
                pending_shared = None
            current = {"number": next_number, "page": ln["page"] + 1, "lines": [], "raw": []}
            questions.append(current)
            if m.group(2):
                current["lines"].append(m.group(2))
            continue
        sm = SHARED_TEXT_RE.search(line)
        if sm and pending_shared is None and _after_alternatives(current):
            first, last = int(sm.group(1)), int(sm.group(2))
            if first <= last and first == next_number:
                # A bare "Atenção:" printed above the instruction belongs to it.
                if current and current["lines"] and ATTENTION_ONLY_RE.match(current["lines"][-1]):
                    current["lines"].pop()
                pending_shared = {"first": first, "last": last, "lines": []}
                continue
        if pending_shared is not None:
            pending_shared["lines"].append(line)
        elif current is not None:
            current["lines"].append(line)
            current["raw"].extend(ln["raw"])
    if pending_shared:
        shared.append(pending_shared)

    # With geometry each logical line is a paragraph; plain text keeps the
    # printed lines, which must not become one paragraph each.
    paragraph_sep = "\n\n" if any(ln.get("x0") is not None for ln in flat) else "\n"
    out = []
    for q in questions:
        base = next((s for s in shared if s["first"] <= q["number"] <= s["last"]), None)
        out.append({
            "number": q["number"],
            "page": q["page"],
            "text": dehyphenate("\n".join(q["lines"])).strip(),
            # Paragraphs separated by a blank line, which Markdown renders as paragraphs.
            "sharedText": dehyphenate(paragraph_sep.join(base["lines"])).strip() if base and base["lines"] else None,
            "flags": raw_damage_flags("\n".join(q["raw"] or q["lines"])),
        })

    warnings = []
    if not out:
        warnings.append("no-questions")
    if expected and len(out) != expected:
        warnings.append(f"count-mismatch:{len(out)}/{expected}")
    return {"questions": out, "expected": expected, "booklet": booklet, "type": version_type, "warnings": warnings}


def _has_alternatives(current):
    return any(ALTERNATIVE_RE.match(ln) for ln in current["lines"])


def _after_alternatives(current):
    """A shared-text instruction only opens a new base text once the
    question before it is complete (it has reached its alternatives), or
    before the first question; inside a stem it is just text."""
    if current is None:
        return True
    return any(ALTERNATIVE_RE.match(ln) for ln in current["lines"])


# --------------------------------------------------------------------------
# Answer key
# --------------------------------------------------------------------------

def _normalize_answer(raw):
    raw = raw.strip()
    if raw.upper() in LETTERS and len(raw) == 1:
        return raw.upper()
    return ANNULLED


def parse_answer_key(pages):
    """Finds every answer block (one per position and version) in a key.

    Pass the page text in reading order sorted top to bottom
    (PyMuPDF `get_text(sort=True)`): keys are laid out as a grid, and the
    default order lists every header of a page before any answer.

    A block is a header (lines naming the position/booklet and the type)
    followed by `NNN - L` entries. Returns a list of
    {code, name, type, page, answers: {number: letter or '*'}}; `*` means
    annulled. Entries before any header form one anonymous block, which is
    what a single-position key looks like.
    """
    blocks = []
    header = []
    current = None
    for page_index, text in enumerate(pages):
        for line in (text or "").splitlines():
            entries = KEY_ENTRY_RE.findall(line)
            if entries and (len(entries) >= 2 or re.fullmatch(r"\s*\d{1,3}\s*[-–:.)]\s*\S+\s*", line)):
                if current is None:
                    current = _new_block(header, page_index + 1)
                    blocks.append(current)
                    header = []
                for number, answer in entries:
                    n = int(number)
                    if n not in current["answers"]:
                        current["answers"][n] = _normalize_answer(answer)
                continue
            if line.strip():
                if current is not None:
                    current = None
                    header = []
                header.append(line.strip())
                header = header[-6:]
    return [b for b in blocks if b["answers"]]


def _new_block(header_lines, page):
    code, name, version_type = None, None, None
    for ln in header_lines:
        cm = KEY_CODE_RE.search(ln)
        if cm and code is None:
            code = cm.group(1).upper()
            name = (cm.group(2) or "").strip() or None
        tm = KEY_TYPE_RE.search(ln)
        if tm and version_type is None:
            version_type = int(tm.group(1))
    if code is None:
        # A header like "A01 - tipo 1" with no label in front of the code.
        for ln in header_lines:
            m = re.match(r"\s*([A-Za-z]?\d{1,3}[A-Za-z]?)\s*[-–]\s*(.*)", ln)
            if m:
                code = m.group(1).upper()
                rest = m.group(2).strip()
                name = None if KEY_TYPE_RE.fullmatch(rest) else (rest or None)
                break
    return {"code": code, "name": name, "type": version_type, "page": page, "answers": {}}


def version_id(block):
    """Stable id of a block, used by the review screen to pick one."""
    return f"{block.get('code') or '-'}|{block.get('type') if block.get('type') is not None else '-'}"


def _norm(text):
    import unicodedata
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def choose_block(blocks, booklet, version_type, position=None):
    """The block that matches the paper's booklet and type, or None.

    `booklet`/`version_type` come from what the student typed, else from
    the paper's cover. `position` (the cargo the student typed) picks the
    block whose name contains it when there is no booklet code. With a
    single block in the key and nothing to contradict it, that block is
    used; with several, only an unambiguous match counts."""
    if not blocks:
        return None
    if not booklet and position:
        wanted = _norm(position)
        named = [b for b in blocks if wanted and wanted in _norm(b.get("name"))]
        if version_type is not None:
            named = [b for b in named if b.get("type") in (None, version_type)]
        if len(named) == 1:
            return named[0]
        exact = [b for b in named if _norm(b.get("name")) == wanted]
        return exact[0] if len(exact) == 1 else None
    if booklet:
        exact = [b for b in blocks if (b.get("code") or "").upper() == booklet.upper()]
        if version_type is not None:
            typed = [b for b in exact if b.get("type") in (None, version_type)]
            exact = typed or []
        if len(exact) == 1:
            return exact[0]
        return None
    if len(blocks) == 1:
        b = blocks[0]
        if version_type is None or b.get("type") in (None, version_type):
            return b
    return None


def merge_answers(keys, vid):
    """Combines the chosen version across several keys of the same paper.

    `keys` is [{kind, fileKey, blocks}]. The most authoritative kind wins
    (rectified, then final, then preliminary; ties keep upload order).
    Returns {number: {answer, fileKey, page, kind, changed}} where
    `changed` says an earlier key gave a different answer.
    """
    ranked = sorted(
        (k for k in keys if k.get("blocks")),
        key=lambda k: KEY_KIND_RANK.get(k.get("kind"), 0),
    )
    merged = {}
    for key in ranked:
        block = next((b for b in key["blocks"] if version_id(b) == vid), None)
        if not block:
            continue
        for number, answer in block["answers"].items():
            n = int(number)
            previous = merged.get(n)
            merged[n] = {
                "answer": answer,
                "fileKey": key.get("fileKey"),
                "page": block.get("page"),
                "kind": key.get("kind"),
                "readBy": key.get("readBy") or "code",
                "changed": bool(previous and previous["answer"] != answer) or bool(previous and previous.get("changed")),
            }
    return merged


def apply_answer(draft, entry):
    """Returns the draft fields that the official answer sets, without
    mutating the draft. `entry` is a merge_answers value or None (the key
    has no answer for this question number)."""
    alternatives = [dict(a) for a in (draft.get("alternatives") or [])]
    letters = [a.get("letter") for a in alternatives]
    flags = [f for f in (draft.get("flags") or []) if not f.startswith("answer-")]
    status = "valid"
    answer_source = None
    if entry is None:
        flags.append("answer-missing")
        for a in alternatives:
            a["isCorrect"] = False
    elif entry["answer"] == ANNULLED:
        status = "annulled"
        answer_source = "official-key"
        for a in alternatives:
            a["isCorrect"] = False
    elif entry["answer"] not in letters:
        flags.append("answer-letter-not-found")
        for a in alternatives:
            a["isCorrect"] = False
    else:
        answer_source = "official-key"
        status = "answer-changed" if entry.get("changed") else "valid"
        for a in alternatives:
            a["isCorrect"] = a.get("letter") == entry["answer"]
    if entry is not None and entry.get("readBy") == "ai":
        # Still the official key, but read by a model: the reviewer checks it.
        flags.append("answer-read-by-ai")
    return {
        "alternatives": alternatives,
        "flags": flags,
        "questionStatus": status,
        "answerSource": answer_source,
        "answerKeyFile": entry.get("fileKey") if entry else None,
        "answerKeyPage": entry.get("page") if entry else None,
        "answerKeyKind": entry.get("kind") if entry else None,
        "answerReadBy": entry.get("readBy") if entry else None,
    }


def reconcile_flags(question_numbers, merged):
    """Job-level warnings when the key and the paper do not line up."""
    warnings = []
    numbers = set(question_numbers)
    keyed = set(merged)
    if not merged:
        warnings.append("version-not-found")
        return warnings
    if numbers - keyed:
        warnings.append(f"key-missing-numbers:{len(numbers - keyed)}")
    if keyed - numbers:
        warnings.append(f"key-extra-numbers:{len(keyed - numbers)}")
    return warnings


# --------------------------------------------------------------------------
# Damage detection on extracted drafts
# --------------------------------------------------------------------------

def raw_damage_flags(text):
    """Flags read from the raw text layer, before the model sees it: a
    fraction or formula typeset on several lines comes out as a run of
    lines holding only a number or a short token."""
    flags = []
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    run = 0
    for ln in lines:
        if ALTERNATIVE_RE.match(ln):
            run = 0
            continue
        tokens = ln.split()
        if len(tokens) <= 8 and all(len(t) <= 3 for t in tokens) and not re.fullmatch(r"[A-Za-zÀ-ÿ]{2,3}", ln):
            run += 1
            if run >= 2:
                flags.append("broken-layout")
                break
        else:
            run = 0
    return flags


# "abaixo"/"below" was dropped after the first real run: "considere o texto
# abaixo" and "as afirmações abaixo" are everywhere in exam papers, and a
# flag on a quarter of the questions teaches the reviewer to ignore flags.
FIGURE_WORDS_RE = re.compile(r"\b(figuras?|gr[áa]ficos?|tabelas?|quadros?|planilhas?|imagens?|diagramas?|esquemas?|mapas?|figures?|graphs?|tables?|charts?|spreadsheets?)\b", re.IGNORECASE)
INLINE_ALTERNATIVE_RE = re.compile(r"\(\s*A\s*\)")


def strip_alternatives_from_stem(stem, alternatives):
    """Cuts the alternatives out of a stem the model copied them into.

    Seen in the first real run (2 of 370 questions): when the stem is a
    lead-in such as "No Excel 2002," that the alternatives complete, the
    model sometimes copied "(A) ... (B) ... (E)" into the stem as well. The
    stem is cut at "(A)" only when the text after it starts with the first
    alternative, so a stem that merely mentions "(A)" is left alone."""
    if not stem or not alternatives:
        return stem
    m = INLINE_ALTERNATIVE_RE.search(stem)
    if not m:
        return stem
    first = re.sub(r"\s+", " ", (alternatives[0].get("text") or "")).strip().lower()[:30]
    after = re.sub(r"\s+", " ", stem[m.end():]).strip().lower()
    if first and after.startswith(first):
        return stem[: m.start()].rstrip()
    return stem


def damage_flags(stem, alternatives):
    """Signals that the text layer probably lost something (a fraction, a
    formula, a figure). Each flag sends the reviewer to the PDF; nothing is
    repaired here."""
    flags = []
    texts = [(a.get("text") or "").strip() for a in alternatives]
    if any(not t for t in texts):
        flags.append("empty-alternative")
    if any(re.fullmatch(r"[\d\s.,/+\-−]+", t) and re.search(r"\d\s+\d", t) for t in texts):
        flags.append("broken-number")
    if any(re.search(r"\(\s*[A-E]\s*\)", t) for t in texts):
        flags.append("stray-letter")
    if stem and FIGURE_WORDS_RE.search(stem):
        flags.append("mentions-figure")
    if len(alternatives) not in (2, 4, 5):
        flags.append("unusual-alternative-count")
    return flags
