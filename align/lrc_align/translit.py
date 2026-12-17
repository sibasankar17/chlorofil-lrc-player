"""Devanagari → readable Latin Hindi, the way lyrics are usually typed (tumse, kehna, pyaar, dil mein).

Letter map plus schwa deletion: the inherent `a` is dropped at the end of a word and in the middle when it sits
between a vowel-carrying consonant and a consonant + vowel (kar·na → karna, sam·jha → samjha). Word-final `ā`
is written `a` (na, tha, mera), as most Hinglish lyrics do. Anything that isn't Devanagari is left to `uroman`.
"""

import re

CONS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
    "ष": "sh", "स": "s", "ह": "h", "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "d", "ढ़": "dh", "फ़": "f",
    "य़": "y", "ऱ": "r", "ऩ": "n", "ळ": "l",
}
NUKTA = {"क": "क़", "ख": "ख़", "ग": "ग़", "ज": "ज़", "ड": "ड़", "ढ": "ढ़", "फ": "फ़", "य": "य़"}
VOWEL = {"अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri", "ए": "e", "ऐ": "ai",
         "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e"}
MATRA = {"ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o",
         "ौ": "au", "ॉ": "o", "ॅ": "e"}
VIRAMA, NUK, ANUS, CHANDRA, VISARGA = "्", "़", "ं", "ँ", "ः"
DEVA = re.compile(r"[ऀ-ॿ]")
LABIAL = ("p", "b", "m")


def _units(word: str) -> list:
    """Syllable units: [consonant or '', vowel, nasal]; vowel `None` = inherent schwa, '' = virama."""
    units, i = [], 0
    while i < len(word):
        ch = word[i]
        if i + 1 < len(word) and word[i + 1] == NUK and ch in NUKTA:
            ch, i = NUKTA[ch], i + 1
        if ch in CONS:
            u = [CONS[ch], None, ""]
            j = i + 1
            if j < len(word) and word[j] in MATRA:
                u[1], j = MATRA[word[j]], j + 1
            elif j < len(word) and word[j] == VIRAMA:
                u[1], j = "", j + 1
            while j < len(word) and word[j] in (ANUS, CHANDRA, VISARGA):
                u[2] += "h" if word[j] == VISARGA else "n"
                j += 1
            units.append(u)
            i = j
        elif ch in VOWEL:
            u = ["", VOWEL[ch], ""]
            j = i + 1
            while j < len(word) and word[j] in (ANUS, CHANDRA, VISARGA):
                u[2] += "h" if word[j] == VISARGA else "n"
                j += 1
            units.append(u)
            i = j
        elif ch in (ANUS, CHANDRA) and units:
            units[-1][2] += "n"
            i += 1
        else:
            i += 1
    return units


def deva_word(word: str) -> str:
    """One Devanagari word → Latin."""
    u = _units(word)
    if not u:
        return ""
    n = len(u)
    if u[-1][1] is None and n > 1:
        u[-1][1] = ""
    for k in range(n - 2, 0, -1):
        cur, prev, nxt = u[k], u[k - 1], u[k + 1]
        if cur[1] is None and cur[0] and not cur[2] and prev[1] not in ("",) and nxt[0] and nxt[1] not in ("",):
            cur[1] = ""
    out = []
    for k, (c, v, nas) in enumerate(u):
        v = "a" if v is None else v
        if k == n - 1 and v == "aa" and c:
            v = "a"
        if nas == "n" and k + 1 < n and u[k + 1][0].startswith(LABIAL):
            nas = "m"
        if nas == "n" and v in ("e", "ai") and k == n - 1:
            v, nas = "ein" if v == "e" else "ain", ""
        out.append(c + v + nas)
    s = "".join(out)
    return HINGLISH(s)


def HINGLISH(s: str) -> str:
    """Spelling habits of typed Hindi lyrics: kehna, kabhi, nahin, achha, khwaab."""
    s = re.sub(r"(?<=^[kr])ah$", "eh", s)
    s = re.sub(r"ah(?=[bcdfgjklmnpqrstvwxyz])", "eh", s)
    s = re.sub(r"een$", "in", s)
    s = re.sub(r"ee$", "i", s)
    s = s.replace("chchh", "chh").replace("chch", "ch")
    s = re.sub(r"(?<=[bcdfghjklmnpqrstxyz])v", "w", s)
    return s


def to_latin(word: str, uroman=None) -> str:
    """Devanagari through deva_word; any other script through uroman (lowercase)."""
    if DEVA.search(word):
        return deva_word(word)
    if uroman is not None and re.search(r"[^\x00-\x7F]", word):
        return uroman.romanize_string(word).lower()
    return word
