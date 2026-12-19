"""Unit tests for exam_paper.py. Run from this folder:

    python3 -m unittest test_exam_paper -v

Fixtures are made up and only imitate the layout of real papers and keys
(numbered questions, (A)-(E) alternatives, a stamped footer, a key laid out
as a grid). Real papers are never committed to this public repository.
"""

import unittest

import exam_paper as ep

STAMP = "stampstamp QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9w=="


def question(n, stem, correct_hint=""):
    alts = "\n".join(f"({c})\nOption {c} of {n}{correct_hint}" for c in "ABCDE")
    return f"{n}.\n{stem}\n{alts}"


def paper_pages():
    cover = (
        f"{STAMP}\nSample Agency\nCaderno de Prova 'B12', Tipo 002\n"
        "- Verifique se este caderno contém 4 questões, numeradas de 1 a 4.\n"
        "Instructions only, never a question.\nexample.org\n"
    )
    p2 = (
        f"{STAMP}\nSAMPLE-Header\n"
        "Atenção: Para responder às questões de números 1 a 2, considere o texto abaixo.\n"
        "A shared passage that both first questions\nrefer to, with a typeset hyphen-\nated word.\n"
        + question(1, "What does the passage say?")
        + "\n"
        + question(2, "Which word fits? See item 5. of the list.")
        + "\nSAMPLE-Footer\n2\n"
    )
    p3 = (
        f"{STAMP}\nSAMPLE-Header\n"
        + question(3, "Compute the sum:\nX X Y\n2 0 1\n3 1 2")
        + "\n"
        + question(4, "Last objective question.")
        + "\nQUESTÃO DISCURSIVA\nWrite an essay about a sample topic in 30 lines.\nSAMPLE-Footer\n3\n"
    )
    p4 = f"{STAMP}\nSAMPLE-Header\nDraft space\nSAMPLE-Footer\n4\n"
    return [cover, p2, p3, p4]


def key_pages():
    def block(code, name, version_type, letters):
        lines = [f"Cargo ou opção {code} - {name}", f"Tipo gabarito {version_type}"]
        lines += [f"{i + 1:03d} - {letter}" for i, letter in enumerate(letters)]
        return "\n".join(lines)

    return [
        "Sample board answer keys\n"
        + block("B11", "ANALYST", 2, "AAAA")
        + "\n\n"
        + block("B12", "BIOLOGIST", 1, "EEEE")
        + "\n\n"
        + block("B12", "BIOLOGIST", 2, "BC*D"),
    ]


class SplitPaperTest(unittest.TestCase):
    def setUp(self):
        self.result = ep.split_paper(paper_pages())
        self.questions = self.result["questions"]

    def test_finds_every_question_in_order_with_its_page(self):
        self.assertEqual([q["number"] for q in self.questions], [1, 2, 3, 4])
        self.assertEqual([q["page"] for q in self.questions], [2, 2, 3, 3])
        self.assertEqual(self.result["warnings"], [])
        self.assertEqual(self.result["expected"], 4)

    def test_reads_booklet_and_type_from_the_cover(self):
        self.assertEqual((self.result["booklet"], self.result["type"]), ("B12", 2))

    def test_number_inside_a_stem_does_not_start_a_question(self):
        self.assertIn("item 5. of the list", self.questions[1]["text"])

    def test_removes_stamps_and_running_headers_but_keeps_alternatives(self):
        text = "\n".join(q["text"] for q in self.questions)
        self.assertNotIn("stampstamp", text)
        self.assertNotIn("SAMPLE-Header", text)
        self.assertNotIn("SAMPLE-Footer", text)
        self.assertEqual(sum(1 for ln in self.questions[0]["text"].splitlines() if ep.ALTERNATIVE_RE.match(ln)), 5)

    def test_shared_text_is_attached_to_its_range_and_dehyphenated(self):
        self.assertIn("hyphenated word", self.questions[0]["sharedText"])
        self.assertEqual(self.questions[0]["sharedText"], self.questions[1]["sharedText"])
        self.assertIsNone(self.questions[2]["sharedText"])
        self.assertNotIn("considere o texto", self.questions[0]["text"])

    def test_essay_after_the_last_question_is_dropped(self):
        self.assertNotIn("essay", self.questions[3]["text"])

    def test_flags_a_formula_broken_over_lines(self):
        self.assertIn("broken-layout", self.questions[2]["flags"])
        self.assertEqual(self.questions[0]["flags"], [])

    def test_count_mismatch_is_a_warning(self):
        pages = paper_pages()
        pages[2] = pages[2].replace("4.\nLast", "Last")
        result = ep.split_paper(pages)
        self.assertEqual(len(result["questions"]), 3)
        self.assertIn("count-mismatch:3/4", result["warnings"])


class AnswerKeyTest(unittest.TestCase):
    def setUp(self):
        self.blocks = ep.parse_answer_key(key_pages())

    def test_parses_each_block_with_code_name_and_type(self):
        self.assertEqual([(b["code"], b["name"], b["type"]) for b in self.blocks], [
            ("B11", "ANALYST", 2), ("B12", "BIOLOGIST", 1), ("B12", "BIOLOGIST", 2),
        ])
        self.assertEqual(self.blocks[2]["answers"], {1: "B", 2: "C", 3: "*", 4: "D"})

    def test_chooses_the_block_of_the_paper_version_only(self):
        self.assertIs(ep.choose_block(self.blocks, "B12", 2), self.blocks[2])
        self.assertIsNone(ep.choose_block(self.blocks, "B99", 2))
        self.assertIsNone(ep.choose_block(self.blocks, None, None))

    def test_single_anonymous_block_is_used_when_nothing_contradicts_it(self):
        blocks = ep.parse_answer_key(["001 - A   011 - B\n002 - C   012 - D"])
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["answers"], {1: "A", 11: "B", 2: "C", 12: "D"})
        self.assertIs(ep.choose_block(blocks, None, 1), blocks[0])

    def test_annulled_markers(self):
        blocks = ep.parse_answer_key(["001 - X   002 - ANULADA   003 - #   004 - E"])
        self.assertEqual(blocks[0]["answers"], {1: "*", 2: "*", 3: "*", 4: "E"})


class ReconcileTest(unittest.TestCase):
    def setUp(self):
        blocks = ep.parse_answer_key(key_pages())
        self.vid = ep.version_id(blocks[2])
        final = [dict(b) for b in blocks]
        final[2] = {**final[2], "answers": {1: "B", 2: "A", 3: "*", 4: "D"}}
        self.keys = [
            {"kind": "final", "fileKey": "source/job/final.pdf", "blocks": final},
            {"kind": "preliminary", "fileKey": "source/job/pre.pdf", "blocks": blocks},
        ]
        self.draft = {"alternatives": [{"letter": c, "text": c, "isCorrect": c == "E"} for c in "ABCDE"]}

    def test_final_key_wins_over_preliminary_and_marks_changes(self):
        merged = ep.merge_answers(self.keys, self.vid)
        self.assertEqual(merged[2]["answer"], "A")
        self.assertTrue(merged[2]["changed"])
        self.assertFalse(merged[1]["changed"])
        self.assertEqual(merged[2]["fileKey"], "source/job/final.pdf")

    def test_apply_sets_only_the_official_letter(self):
        merged = ep.merge_answers(self.keys, self.vid)
        fields = ep.apply_answer(self.draft, merged[1])
        self.assertEqual([a["letter"] for a in fields["alternatives"] if a["isCorrect"]], ["B"])
        self.assertEqual((fields["answerSource"], fields["questionStatus"]), ("official-key", "valid"))
        self.assertEqual(self.draft["alternatives"][4]["isCorrect"], True, "the input draft is not mutated")

    def test_changed_annulled_and_missing_answers(self):
        merged = ep.merge_answers(self.keys, self.vid)
        self.assertEqual(ep.apply_answer(self.draft, merged[2])["questionStatus"], "answer-changed")
        annulled = ep.apply_answer(self.draft, merged[3])
        self.assertEqual(annulled["questionStatus"], "annulled")
        self.assertFalse(any(a["isCorrect"] for a in annulled["alternatives"]))
        missing = ep.apply_answer(self.draft, None)
        self.assertIn("answer-missing", missing["flags"])
        self.assertIsNone(missing["answerSource"])
        self.assertFalse(any(a["isCorrect"] for a in missing["alternatives"]))

    def test_answer_letter_absent_from_the_question_is_flagged(self):
        short = {"alternatives": [{"letter": "A", "text": "a"}, {"letter": "B", "text": "b"}]}
        fields = ep.apply_answer(short, {"answer": "D"})
        self.assertIn("answer-letter-not-found", fields["flags"])
        self.assertIsNone(fields["answerSource"])

    def test_reapplying_replaces_earlier_answer_flags(self):
        missing = ep.apply_answer(self.draft, None)
        again = ep.apply_answer({**self.draft, "flags": missing["flags"] + ["mentions-figure"]}, {"answer": "A"})
        self.assertEqual(again["flags"], ["mentions-figure"])

    def test_reconcile_flags(self):
        merged = ep.merge_answers(self.keys, self.vid)
        self.assertEqual(ep.reconcile_flags([1, 2, 3, 4], merged), [])
        self.assertEqual(ep.reconcile_flags([1, 2, 3, 4, 5], merged), ["key-missing-numbers:1"])
        self.assertEqual(ep.reconcile_flags([1, 2, 3], merged), ["key-extra-numbers:1"])
        self.assertEqual(ep.reconcile_flags([1], {}), ["version-not-found"])
        self.assertEqual(ep.merge_answers(self.keys, "nope|1"), {})


def geo_lines(rows):
    """(x0, x1, text) rows of one page, as PyMuPDF line geometry."""
    return [{"t": t, "x0": x0, "x1": x1} for x0, x1, t in rows]


class ReflowTest(unittest.TestCase):
    def setUp(self):
        page = geo_lines([
            (21, 63, "Atenção:"),
            (71, 282, "As questões de números 1 a 2 referem-se ao texto"),
            (71, 102, "abaixo."),
            (57, 282, "First paragraph of a passage that runs over"),
            (21, 282, "several printed lines of a narrow column, with a hy-"),
            (21, 200, "phenated word at the end."),
            (57, 282, "Second paragraph starts indented and also"),
            (21, 150, "continues here."),
            (21, 31, "1."),
            (44, 282, "What does the passage say about the"),
            (44, 120, "columns?"),
            (44, 58, "(A)"),
            (67, 282, "An alternative long enough to wrap onto a"),
            (67, 120, "second line."),
            (44, 58, "(B)"), (67, 120, "Short one."),
            (21, 31, "2."), (44, 200, "Second question?"),
            (44, 58, "(A)"), (67, 120, "Yes."), (44, 58, "(B)"), (67, 120, "No."),
            (21, 200, "ESTUDO DE CASO"),
            (21, 282, "Write about the passage in thirty lines."),
        ])
        self.result = ep.split_paper([page], expected=2)
        self.q = self.result["questions"]

    def test_instruction_split_over_two_lines_does_not_leak_into_the_passage(self):
        self.assertTrue(self.q[0]["sharedText"].startswith("First paragraph"))

    def test_paragraphs_are_rebuilt_and_separated(self):
        paragraphs = self.q[0]["sharedText"].split("\n\n")
        self.assertEqual(len(paragraphs), 2)
        self.assertIn("with a hyphenated word at the end.", paragraphs[0])
        self.assertEqual(paragraphs[1], "Second paragraph starts indented and also continues here.")

    def test_stem_and_alternatives_are_joined_but_kept_apart(self):
        lines = self.q[0]["text"].splitlines()
        self.assertEqual(lines[0], "What does the passage say about the columns?")
        self.assertEqual(lines[1:4], ["(A)", "An alternative long enough to wrap onto a second line.", "(B)"])

    def test_the_key_count_bounds_the_split(self):
        self.assertEqual([x["number"] for x in self.q], [1, 2])
        self.assertNotIn("thirty lines", self.q[1]["text"])


class PageBreakTest(unittest.TestCase):
    def test_last_alternative_of_a_page_keeps_its_text_and_loses_the_page_number(self):
        p1 = geo_lines([
            (21, 31, "1."), (44, 282, "Which one?"),
            (44, 58, "(A)"), (67, 200, "First."),
            (44, 58, "(B)"), (67, 526, "Second, a long alternative printed at the bottom."),
        ])
        p2 = geo_lines([
            (21, 34, "10"),
            (21, 59, "Atenção:"), (71, 282, "Para responder às questões de números 2 a 2,"),
            (71, 200, "considere o texto abaixo."),
            (57, 282, "A passage."),
            (21, 31, "2."), (44, 200, "Next?"), (44, 58, "(A)"), (67, 120, "Yes."), (44, 58, "(B)"), (67, 120, "No."),
        ])
        q = ep.split_paper([p1, p2], expected=2)["questions"]
        self.assertTrue(q[0]["text"].endswith("(B)\nSecond, a long alternative printed at the bottom."))
        self.assertEqual(q[1]["sharedText"], "A passage.")


class CombinedFileTest(unittest.TestCase):
    def test_finds_the_key_pages(self):
        pages = paper_pages() + key_pages()
        self.assertEqual(ep.find_key_pages([ep.page_text(p) for p in pages], min_entries=8), [4])

    def test_position_hint_picks_the_block_by_name(self):
        blocks = ep.parse_answer_key(key_pages())
        self.assertIs(ep.choose_block(blocks, None, 2, "biologist"), blocks[2])
        self.assertIsNone(ep.choose_block(blocks, None, None, "biologist"))

    def test_answers_read_by_ai_are_flagged(self):
        merged = ep.merge_answers([{"kind": "final", "fileKey": "k", "readBy": "ai", "blocks": [{"code": None, "type": None, "page": 1, "answers": {1: "A"}}]}], "-|-")
        fields = ep.apply_answer({"alternatives": [{"letter": "A"}, {"letter": "B"}]}, merged[1])
        self.assertIn("answer-read-by-ai", fields["flags"])
        self.assertEqual((fields["answerSource"], fields["answerReadBy"]), ("official-key", "ai"))


class StemCleanupTest(unittest.TestCase):
    def test_cuts_alternatives_the_model_copied_into_the_stem(self):
        alts = [{"text": "cells can be linked"}, {"text": "a password protects"}]
        stem = "In the spreadsheet program, (A) cells can be linked only in one file. (B) a password protects"
        self.assertEqual(ep.strip_alternatives_from_stem(stem, alts), "In the spreadsheet program,")

    def test_keeps_a_stem_that_only_mentions_a_letter(self):
        alts = [{"text": "red"}, {"text": "blue"}]
        stem = "Item (A) of the previous list says the sky is blue. Which colour is it?"
        self.assertEqual(ep.strip_alternatives_from_stem(stem, alts), stem)


class DamageFlagsTest(unittest.TestCase):
    def test_flags(self):
        alts = [{"text": "4 1"}, {"text": "9"}, {"text": ""}, {"text": "(C) 2"}, {"text": "ok"}]
        flags = ep.damage_flags("See the figure.", alts)
        for f in ("broken-number", "empty-alternative", "stray-letter", "mentions-figure"):
            self.assertIn(f, flags)
        self.assertEqual(ep.damage_flags("Plain stem.", [{"text": t} for t in "abcde"]), [])
        self.assertEqual(ep.damage_flags("Consider the text below.", [{"text": t} for t in "abcde"]), [])
        self.assertIn("mentions-figure", ep.damage_flags("Considere a planilha a seguir.", [{"text": t} for t in "abcde"]))


if __name__ == "__main__":
    unittest.main()
