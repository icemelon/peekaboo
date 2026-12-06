"""Build dict/ecdict-zh.json — the Chinese meanings Peekaboo shows on English cards.

Source: ECDICT (https://github.com/skywind3000/ECDICT, MIT license; see dict/ECDICT-LICENSE).
Download ecdict.csv from that repository, then:

    python3 tools/build_zh_dict.py path/to/ecdict.csv

Keeps school-level and common words (ECDICT's 中考/高考/CET-4 tags, the 20k most frequent
words, the Oxford 3000). For each word it keeps the Chinese meaning per part of speech,
in ECDICT's order (most common first), skipping domain-specific lines ("[医] …").

Format: {"light": "n:光；光亮|a:轻的|v:点燃", "lights": "=light", "ice cream": "x:冰淇淋"}
  part-of-speech codes: n noun, v verb, a adjective, r adverb, p preposition, o pronoun,
  c conjunction, i interjection, m number, x other / unlabelled; "=word" points to the base word.
Each meaning is ECDICT's first item for that part of speech, plus the second only when it
is clearly a synonym (shares a character, e.g. 光；光亮) — ECDICT's later items can be odd
senses (猫, 恶妇) that don't belong on a child's card.
"""
import csv
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "dict" / "ecdict-zh.json"
POS_LINE = re.compile(r"^((?:[a-z]{1,5}\.\s*)+)(.*)$")
POS_CODE = {
    "n": "n", "v": "v", "vt": "v", "vi": "v", "a": "a", "adj": "a", "s": "a",
    "adv": "r", "ad": "r", "prep": "p", "pron": "o", "conj": "c", "int": "i", "interj": "i", "num": "m",
}
HAN = re.compile(r"[\u3400-\u9fff]")
LATIN = re.compile(r"[A-Za-z]")
FILLER = set("的地得了")


def meaning(items: list[str]) -> str:
    items = [i.strip() for i in items if HAN.search(i) and not LATIN.search(i)]  # not "run的过去式…"
    if not items:
        return ""
    first = items[0]
    if len(items) > 1:
        shared = (set(HAN.findall(first)) & set(HAN.findall(items[1]))) - FILLER
        if shared and items[1] != first:
            return f"{first}；{items[1]}"
    return first


def senses(translation: str) -> dict[str, str]:
    """{pos code: meaning}, in ECDICT's order (dicts keep insertion order)."""
    out: dict[str, str] = {}
    for line in translation.replace("\\n", "\n").split("\n"):
        line = line.strip()
        if not line or line.startswith("["):  # domain senses: [医] [计] [化] …
            continue
        m = POS_LINE.match(line)
        if m:
            tags = [t.strip(".") for t in m.group(1).split()]
            code = next((POS_CODE[t] for t in tags if t in POS_CODE), "x")
            text = m.group(2)
        else:
            code, text = "x", line
        if code in out:
            continue  # vi then vt: keep the first verb line
        z = meaning(re.split(r"[,，;；]", text))
        if z:
            out[code] = z
    return out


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
    out: dict[str, str] = {}
    forms: dict[str, str] = {}
    with open(src, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            word = row["word"].strip()
            if not word or word != word.lower() or not keep(row):
                continue  # lowercase only: "moon", not the proper noun "Moon"
            s = senses(row["translation"])
            if not s:
                continue
            out[word] = "|".join(f"{k}:{v}" for k, v in s.items())
            for part in row["exchange"].split("/"):  # p:ran/d:run/i:running/3:runs/s:… r:/t: comparatives
                kind, _, form = part.partition(":")
                if kind in {"p", "d", "i", "3", "s", "r", "t"} and form and form == form.lower():
                    forms.setdefault(form, word)
    for form, lemma in forms.items():
        out.setdefault(form, f"={lemma}")
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(dict(sorted(out.items())), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT} — {len(out)} words, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main(sys.argv[1])
