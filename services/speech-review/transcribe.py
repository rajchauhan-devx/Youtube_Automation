"""Listen to the export without providing the expected script to the recognizer."""
import argparse
import difflib
import json
import os
import re
import unicodedata
from pathlib import Path

from faster_whisper import WhisperModel


def tokens(text):
    text = unicodedata.normalize("NFC", text).casefold()
    return "".join(c if c.isspace() or unicodedata.category(c)[0] in "LMN" else " " for c in text).split()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("file", type=Path)
    parser.add_argument("brief", type=Path)
    parser.add_argument("language", choices=["hi", "en"])
    args = parser.parse_args()
    brief = json.loads(args.brief.read_text(encoding="utf-8-sig"))
    model = WhisperModel(os.getenv("SHORTS_ASR_MODEL", "base"), device="cpu", compute_type="int8")
    segments, _ = model.transcribe(str(args.file), language=args.language, word_timestamps=True,
                                   condition_on_previous_text=False, beam_size=3,
                                   initial_prompt="यह हिन्दी की बातचीत है।" if args.language == "hi" else None)
    words = [{"word": word.word.strip(), "start": round(word.start, 3), "end": round(word.end, 3)}
             for segment in segments for word in segment.words or []]
    observed = [(token, word) for word in words for token in tokens(word["word"])]
    expected = tokens(re.sub(r"(?m)^\s*\[[^\]]+\]\s*[:—-]", "", brief["narration"]))
    letters = "".join(t for t, _ in observed)
    script_mismatch = args.language == "hi" and sum("\u0900" <= c <= "\u097f" for c in letters) < len(letters) / 2
    matches = difflib.SequenceMatcher(None, expected, [token for token, _ in observed], autojunk=False)
    # Match against the whole performance so repeated short phrases keep their order.
    anchors = {}
    for i, a, length in matches.get_matching_blocks():
        for offset in range(length):
            anchors[i + offset] = observed[a + offset][1]["start"]
    scene_anchors = {}
    cursor = 0
    for scene in brief["scenePlan"]["scenes"]:
        text = re.sub(r"^\s*\[[^\]]+\]\s*[:—-]", "", scene["narration"])
        length = len(tokens(text))
        scene_anchors[scene["id"]] = [anchors.get(cursor + i) for i in range(length)]
        cursor += length
    findings = []
    for op, i, j, a, b in matches.get_opcodes():
        if op != "equal":
            findings.append({"expected": " ".join(expected[i:j]), "heard": " ".join(t for t, _ in observed[a:b]),
                             "at": observed[min(a,len(observed)-1)][1]["start"] if observed else 0})
    if script_mismatch:
        scene_anchors = {}
    print(json.dumps({"scriptMismatch": script_mismatch, "model": os.getenv("SHORTS_ASR_MODEL", "base"), "words": words, "sceneWordStarts": scene_anchors,
                      "differencesForListening": findings, "review": "recognizer script mismatch" if script_mismatch else "needs listening" if findings else "transcript matched"},
                     ensure_ascii=True))

if __name__ == "__main__":
    main()

