"""Build dict/ecdict-zh.json — the Chinese meanings Peekaboo shows on English cards.

Source: ECDICT (https://github.com/skywind3000/ECDICT, MIT license; see dict/ECDICT-LICENSE).
Download ecdict.csv from that repository, then:

    python3 tools/build_zh_dict.py path/to/ecdict.csv

Keeps school-level and common words (ECDICT's 中考/高考/CET-4 tags, the 20k most frequent
words, the Oxford 3000), takes the first everyday meaning of each (skipping domain-specific
lines such as "[医] …"), and adds plurals / verb forms pointing at the same meaning.
"""
import csv
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "dict" / "ecdict-zh.json"
POS = re.compile(r"^(?:[a-z]{1,5}\.\s*)+")  # "n. ", "vt. ", "a. ", "abbr. " …
HAN = re.compile(r"[\u3400-\u9fff]")


def first_meaning(translation: str) -> str:
    for line in translation.replace("\\n", "\n").split("\n"):
        line = line.strip()
        if not line or line.startswith("["):  # domain senses: [医] [计] [化] …
            continue
        line = POS.sub("", line)
        item = re.split(r"[,，;；]", line)[0].strip()
        if HAN.search(item):
            return item
    return ""


def keep(row: dict) -> bool:
    tags = row["tag"].split()
    num = lambda k: int(row[k]) if row[k].isdigit() else 0
    return (
        any(t in tags for t in ("zk", "gk", "cet4"))
        or 0 < num("frq") <= 20000
        or 0 < num("bnc") <= 20000
        or row["oxford"] == "1"
    )


def main(src: str) -> None:
    zh: dict[str, str] = {}
    forms: dict[str, str] = {}
    with open(src, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            word = row["word"].strip()
            if not word or word != word.lower() or not keep(row):
                continue  # lowercase only: "moon", not the proper noun "Moon"
            meaning = first_meaning(row["translation"])
            if not meaning:
                continue
            zh[word] = meaning
            for part in row["exchange"].split("/"):  # p:ran/d:run/i:running/3:runs/s:… r:/t: comparatives
                kind, _, form = part.partition(":")
                if kind in {"p", "d", "i", "3", "s", "r", "t"} and form and form == form.lower():
                    forms.setdefault(form, word)
    for form, lemma in forms.items():
        zh.setdefault(form, zh[lemma])
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(dict(sorted(zh.items())), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT} — {len(zh)} words, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main(sys.argv[1])
