"""Print a portable JSON copy of the fieldwork tables. Run with Python 3."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parent
SET_ANCHOR = re.compile(r'^<a id="set-([a-z]+)"></a>$')
ROW = re.compile(r"^\| ([A-Z]+) ([\w.:-]+) \| ")
OUTGOING = {"AP", "DA", "EP", "IP", "LP", "RA", "RP", "SP", "VP"}
OBSERVED = {"AP", "OB"}
# These pairings are the eight editorial examples in the proposed first workbook.
STARTER_CARDS = {
    ("IT", "1"): "G03", ("IT", "8"): "B07", ("IT", "4"): "E03",
    ("IT", "14"): "TS01", ("IT", "20"): "G08", ("IT", "21"): "DL04",
    ("IT", "9"): "E05", ("IT", "18"): "E02",
}


def collect():
    source_sets = {}
    prompts = {}
    seen_keys = set()
    set_sizes = Counter()
    companions = 0
    for path in sorted(ROOT.glob("*.md")):
        group = None
        for line in path.read_text(encoding="utf-8").splitlines():
            anchor = SET_ANCHOR.fullmatch(line)
            if anchor:
                group = anchor[1].upper()
                if group in source_sets:
                    raise ValueError(f"Repeated source set {group}")
                source_sets[group] = {"location": f"{path.name}#set-{anchor[1]}"}
            elif group and line.startswith("## "):
                source_sets[group]["title"] = line.removeprefix("## ")
            elif group and "title" in source_sets[group] and "instructions" not in source_sets[group] and line.strip():
                if line.startswith(("#", "[", "|", "<")):
                    raise ValueError(f"Missing introductory instructions in set {group}")
                source_sets[group]["instructions"] = line.strip()
            elif match := ROW.match(line):
                source, key = match.groups()
                if source != group or (source, key) in seen_keys:
                    raise ValueError(f"Unexpected source key {source} {key} in {path.name}")
                seen_keys.add((source, key))
                cells = re.split(r"(?<!\\)\|", line[1:-1])
                if len(cells) not in (2, 3):
                    raise ValueError(f"Invalid table row for {source} {key}")
                fields = [cell.strip().replace(r"\|", "|") for cell in cells]
                prompt = fields[1]
                attached = fields[2].split(" <br> ") if len(fields) == 3 and fields[2] != "—" else []
                set_sizes[source] += 1
                occurrence = {
                    "sourceSet": source, "sourceKey": key,
                    "sourceOrdinal": set_sizes[source], "companions": attached,
                }
                if card := STARTER_CARDS.get((source, key)):
                    occurrence["proposedStarterCard"] = card
                prompts.setdefault(prompt, []).append(occurrence)
                companions += len(attached)

    if set_sizes.keys() != source_sets.keys() or not STARTER_CARDS.keys() <= seen_keys:
        raise ValueError("Source-set headers or starter-card references do not resolve")
    for source, group in source_sets.items():
        group["entries"] = set_sizes[source]
        group["direction"] = "candidate_to_panel" if source in OUTGOING else "to_candidate"
        group["origin"] = "recorded_round" if source in OBSERVED else (
            "candidate_recollection" if source == "RCQ" else "preparation"
        )
    return {
        "schemaVersion": 1,
        "collection": "Interview preparation fieldwork",
        "totals": {
            "sourceSets": len(source_sets), "sourceEntries": len(seen_keys),
            "distinctMainPrompts": len(prompts), "attachedProbesOrVariants": companions,
        },
        "sourceSets": source_sets,
        "questions": [{"prompt": prompt, "occurrences": entries} for prompt, entries in prompts.items()],
        "playbook": playbook(),
    }


EDITION = "2026-11-30.2"
ASSET = ROOT.parents[2] / "workers/automation/src/jobctrl/assets/interview/practice.v1.json"
METHODS_ASSET = ASSET.with_name("practice-methods.v1.json")


def playbook():
    """Package the six source sections. Tables become labeled items for small screens."""
    source = (ROOT / "answer-cues.md").read_text(encoding="utf-8")
    lead, *sections = source.split("\n## ")
    result = []
    for section in sections:
        title, body = section.split("\n", 1)
        lines = body.strip().splitlines()
        readable = []
        for index, line in enumerate(lines):
            if line.startswith("|"):
                if line.startswith("| ---") or (index + 1 < len(lines) and lines[index + 1].startswith("| ---")):
                    continue
                label, detail = (cell.strip() for cell in line.strip("|").split("|"))
                readable.append(f"- **{label}** · {detail}")
            else:
                # The installed app owns navigation. Source-tree Markdown links stay in the research guide.
                readable.append(re.sub(r"\s*\[[^\]]+\]\([\w.-]+\.md(?:#[\w-]+)?\)", "", line))
        result.append({"title": title, "body": "\n".join(readable).strip()})
    return {"edition": EDITION, "introduction": lead.split("\n\n")[1], "sections": result}


def installed(collection):
    cues = {}
    for line in (ROOT / "answer-cues.md").read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"\| ([0-9]+(?:, [0-9]+)*) \| (.+) \|", line)
        if match:
            for number in match[1].split(", "):
                if number in cues:
                    raise ValueError("Repeated IT cue")
                cues[number] = match[2]
    if set(cues) != {str(number) for number in range(1, 32)}:
        raise ValueError("Each revised IT question needs exactly one editorial cue")
    rows = {key: [] for key in collection["sourceSets"]}
    for question in collection["questions"]:
        for entry in question["occurrences"]:
            rows[entry["sourceSet"]].append((entry["sourceOrdinal"], {
                "sourceKey": entry["sourceKey"], "prompt": question["prompt"],
                **({"cue": cues[entry["sourceKey"]]} if entry["sourceSet"] == "IT" else {}),
                "probes": entry["companions"], "cardId": entry.get("proposedStarterCard"),
            }))
    return {"edition": EDITION, "sets": [
        {"id": key, "title": meta["title"], "count": meta["entries"], "direction": meta["direction"],
         "origin": meta["origin"], "questions": [row for _, row in sorted(rows[key])]}
        for key, meta in collection["sourceSets"].items()
    ]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--install", action="store_true", help="rebuild the packaged editorial practice sets")
    mode.add_argument("--check", action="store_true", help="verify that the installed edition matches the source")
    args = parser.parse_args()
    collection = collect()
    if args.install or args.check:
        assets = {
            ASSET: installed(collection),
            METHODS_ASSET: {"playbook": collection["playbook"], "instructions": {
                key: group["instructions"] for key, group in collection["sourceSets"].items()}},
        }
        for target, document in assets.items():
            contents = json.dumps(document, ensure_ascii=False, indent=2) + "\n"
            if args.check:
                if target.read_text(encoding="utf-8") != contents:
                    sys.exit(f"{target.name} differs from its editorial source.")
            else:
                target.write_text(contents, encoding="utf-8")
        if args.check:
            print(json.dumps(collection["totals"]))
    else:
        json.dump(collection, sys.stdout, ensure_ascii=False, indent=2)
        sys.stdout.write("\n")
