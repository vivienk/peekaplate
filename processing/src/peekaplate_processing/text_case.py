"""Readable case for menu text that was printed in capital letters.

Menus often print headings and dish names in capitals ("MAIN DISHES"). Grounding keeps the
printed form, so the stored drafts would shout on every screen. Only text with no lowercase
letter changes; mixed-case text ("QA Lemon Pea Soup", "iPad SPECIAL") is kept as written.
If case mapping would change the length ("ẞ" -> "SS"), the printed text is kept, so a label
that fit its field limit still fits.
The backend mirrors this in backend/src/ingestion/text-case.ts; both share the vectors in
processing/tests/fixtures/all-caps-text.json.
"""

import re
from typing import TypeVar

from pydantic import BaseModel

# Printed abbreviations that stay in capitals.
KEEP_UPPER = frozenset({
    "BBQ", "BLT", "NY", "NYC", "USA", "UK", "XL", "XXL", "XO", "IPA", "GF", "DF", "VG", "VE", "V",
})
# Short joining words stay lowercase unless they start the text.
MINOR_WORDS = frozenset({
    "a", "an", "and", "or", "of", "the", "with", "in", "on", "to", "for", "de", "du", "la", "le",
    "al", "au", "aux", "en", "et", "y",
})

_TOKEN = re.compile(r"\S+")
LABEL_FIELDS = ("name", "category", "subcategory")
Draft = TypeVar("Draft", bound=BaseModel)


def _capitalize(part: str) -> str:
    for index, char in enumerate(part):
        if char.lower() != char.upper():
            return part[:index] + char.upper() + part[index + 1:]
    return part


def _word(token: str, first: bool) -> str:
    core = token.strip("()[]{}.,:;!?\"'")
    # isdecimal matches JavaScript \p{Nd}, so "٢XL" stays as printed in both helpers.
    if core in KEEP_UPPER or any(char.isdecimal() for char in token):
        return token
    lower = token.lower()
    if not first and core.lower() in MINOR_WORDS:
        return lower
    return "-".join(_capitalize(part) for part in lower.split("-"))


def tidy_all_caps(text: str | None) -> str | None:
    """Return title case for all-capital text; return any other text unchanged."""
    if text is None or any(char.islower() for char in text):
        return text
    if sum(1 for char in text if char.isupper()) < 2:
        return text
    tokens = list(_TOKEN.finditer(text))
    out, last = [], 0
    for index, match in enumerate(tokens):
        out.append(text[last:match.start()])
        out.append(_word(match.group(), index == 0))
        last = match.end()
    out.append(text[last:])
    tidy = "".join(out)
    return tidy if len(tidy) == len(text) else text


def tidy_draft_labels(draft: Draft) -> Draft:
    """Return a validated copy with readable labels. Callers hash the printed draft for its ID,
    so a retry of an extraction stored before this change keeps the same candidate IDs."""
    values = draft.model_dump()
    for field in LABEL_FIELDS:
        if isinstance(values.get(field), str):
            values[field] = tidy_all_caps(values[field])
    return type(draft).model_validate(values)
