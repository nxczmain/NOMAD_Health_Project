"""Build reference catalog entries from the actual cells of the ISS kit tables."""

from hashlib import sha256
from pathlib import Path
import json
import re

import pdfplumber

ROOT = Path(__file__).resolve().parent.parent
SOURCE = "https://drive.google.com/file/d/11kh0HDE131SLoG6fAHP4yd8CXChX6KxM/view"
DOCUMENT = "First Aid/medical_kit_checklist_-_full_release.md"
PDF = ROOT / "investigation/First Aid/medical_kit_checklist_-_full_release.pdf"
ROUTES = {"Oral", "Topical", "Intranasal", "Eye", "Intramuscular", "Intravenous", "Inhalation", "Subcutaneous", "Rectal", "IM", "IV"}


def clean(value):
    return re.sub(r"\s+", " ", value or "").strip()


def main():
    items = {}
    sections = ["# ISS medical kit contents and reference (2015)", "", "Source: " + SOURCE, "",
                "Reference status: Historical ISS medical kit reference, 9 April 2015", "",
                "Original PDF: knowledge/originals/" + sha256(PDF.read_bytes()).hexdigest() + ".pdf", ""]
    pack = ""
    group = ""
    with pdfplumber.open(PDF) as pdf:
        for number, page in enumerate(pdf.pages, 1):
            text = page.extract_text() or ""
            heading = re.search(r"Table \d+\. ([^\n]+)", text)
            if heading:
                pack = heading.group(1).strip()
                group = ""
            sections.extend([f"## PDF page {number}", "", text, ""])
            for table in page.extract_tables():
                for row in table:
                    cells = [clean(cell) for cell in row if clean(cell)]
                    if not cells or cells[0] in ("Item", "Volume", "Strength,"):
                        continue
                    if len(cells) == 1:
                        group = cells[0]
                        continue
                    route_index = next((index for index, cell in enumerate(cells) if cell in ROUTES), None)
                    quantity_index = route_index + 1 if route_index is not None else 1
                    if quantity_index >= len(cells) or not re.fullmatch(r"\d+(?:\.\d+)?", cells[quantity_index]):
                        continue
                    name = cells[0]
                    if not re.search(r"[A-Za-z]", name) or len(name) < 3:
                        continue
                    strength = " ".join(cells[1:route_index]) if route_index is not None else ""
                    unit = cells[quantity_index+1] if route_index is not None and len(cells) > quantity_index+1 else "units"
                    location = cells[-1] if len(cells) > quantity_index+1 else ""
                    tail = cells[quantity_index+2:-1] if route_index is not None else []
                    identity = pack + "|" + name + "|" + strength
                    identifier = sha256(identity.encode()).hexdigest()[:20]
                    item = {"id": identifier, "name": name + (" · " + strength if strength else ""),
                            "generic": name.split("(", 1)[0].strip(), "pack": pack, "group": group,
                            "referenceQuantity": float(cells[quantity_index]), "unit": unit,
                            "referenceLocation": pack + (" · " + location if location else ""),
                            "route": cells[route_index] if route_index is not None else "",
                            "sideEffects": tail[0] if tail else "", "comments": " ".join(tail[1:]),
                            "document": DOCUMENT, "page": number, "source": SOURCE,
                            "image": f"knowledge/pages/medical-kit-{number:02}.png"}
                    items[identifier] = item
                    sections.extend(["### " + item["name"], "", "Pack and location — " + item["referenceLocation"],
                                     "Reference quantity — " + cells[quantity_index] + " " + unit])
                    if item["sideEffects"]:
                        sections.append("Possible side effects — " + item["sideEffects"])
                    if item["comments"]:
                        sections.append("Reference comments — " + item["comments"])
                    sections.append("")
            sections.extend([f"![Original medical kit PDF page {number}](knowledge/pages/medical-kit-{number:02}.png)", ""])
    target = ROOT / "Investigation (.md)" / DOCUMENT
    target.write_text("\n".join(sections), encoding="utf-8")
    catalog = {"source": SOURCE, "referenceDate": "2015-04-09", "items": list(items.values())}
    (ROOT / "interface/medical-catalog.json").write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    raw = target.read_bytes()
    digest = sha256(raw).hexdigest()
    (ROOT / "interface/knowledge/files" / (digest + ".md")).write_bytes(raw)
    index_path = ROOT / "interface/knowledge/index.json"
    index = json.loads(index_path.read_text(encoding="utf-8-sig"))
    index["files"] = [entry for entry in index["files"] if entry["path"] != DOCUMENT] + [{"path": DOCUMENT, "hash": digest}]
    index["revision"] = sha256(json.dumps(index["files"], sort_keys=True).encode()).hexdigest()
    index_path.write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"catalogItems": len(items), "ibuprofen": [item for item in items.values() if "Ibuprofen" in item["name"]]}))


if __name__ == "__main__":
    main()
