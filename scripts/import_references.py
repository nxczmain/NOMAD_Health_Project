"""Import the local medical PDFs and the requested NIMH English publications."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import json
import logging
import re
import shutil
import subprocess
import sys
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'Temp/python-libs'))
from pypdf import PdfReader
COLLECTION = "https://www.nimh.nih.gov/health/publications/brochures-and-fact-sheets-in-english"
MD_ROOT = ROOT / "Investigation (.md)"
KNOWLEDGE = ROOT / "interface/knowledge"
VISUAL_PAGES = {
    'ISS-Medical-Checklist-2001': [117, 119, 121, 123, 125, 127, 145, 147, 367, 369],
    'RCP-Dragon-Polaris-Dawn-2025': [2, 3, 4, 5, 6],
    'ERC-2025-Special-Circumstances': [13, 43],
}


def add_visual_pages(path, markdown):
    folder = KNOWLEDGE / 'pages'
    folder.mkdir(parents=True, exist_ok=True)
    pages = VISUAL_PAGES.get(path.stem, [])
    for number in pages:
        stem = f'{path.stem}-{number}'
        image = folder / (stem + '.png')
        if not image.exists():
            subprocess.run(['pdftoppm', '-f', str(number), '-l', str(number), '-singlefile', '-scale-to', '1400',
                            '-png', str(path), str(folder / stem)], check=True, capture_output=True)
        pattern = rf'(?ms)(^## PDF page {number}[ \t]*\n.*?)(?=^## PDF page |\Z)'
        label = f'Original PDF page {number}'
        markdown = re.sub(pattern, lambda match: match[1].rstrip()+f'\n\n![{label}](knowledge/pages/{stem}.png)\n\n', markdown)
    return markdown, pages


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.lines = []
        self.links = []
        self.skip = 0
        self.anchor = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ("script", "style", "nav", "footer"):
            self.skip += 1
        if self.skip:
            return
        if tag == "a":
            self.anchor = [attrs.get("href", ""), ""]
        if tag in ("p", "div", "br", "section", "article", "li"):
            self.lines.append("\n")
        if tag in ("h1", "h2", "h3", "h4"):
            self.lines.append("\n\n" + "#" * int(tag[1]) + " ")
        if tag == "li":
            self.lines.append("- ")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "nav", "footer"):
            self.skip = max(0, self.skip - 1)
        if not self.skip and tag == "a" and self.anchor:
            self.links.append(tuple(self.anchor))
            self.anchor = None
        if not self.skip and tag in ("p", "li", "h1", "h2", "h3", "h4"):
            self.lines.append("\n\n")

    def handle_data(self, text):
        if self.skip:
            return
        self.lines.append(text)
        if self.anchor:
            self.anchor[1] += text

    def markdown(self):
        text = "".join(self.lines).replace("\r", "")
        text = re.sub(r"[ \t]+", " ", text)
        return re.sub(r"\n\s*\n(?:\s*\n)+", "\n\n", text).strip()


def read_page(url):
    if urlparse(url).hostname not in ("www.nimh.nih.gov", "nimh.nih.gov"):
        raise ValueError("Unexpected publication host")
    with urlopen(Request(url, headers={"User-Agent": "NOMAD-reference-import/1.0"}), timeout=45) as response:
        raw = response.read()
    html = raw.decode("utf-8", errors="replace")
    main = re.search(r"<main\b[^>]*>(.*?)</main>", html, re.S | re.I)
    page = Page()
    page.feed(main.group(1) if main else html)
    return page


def pdf_markdown(path, source="", title="", status="", layout=False):
    raw = path.read_bytes()
    digest = sha256(raw).hexdigest()
    original = KNOWLEDGE / "originals" / (digest + ".pdf")
    original.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, original)
    reader = PdfReader(path)
    sections = ["# " + (title or path.stem), ""]
    if source:
        sections.extend(["Source: " + source, ""])
    sections.extend(["Original PDF: knowledge/originals/" + digest + ".pdf", ""])
    if status:
        sections.extend(["Reference status: " + status, ""])
    sections.extend([f"Original PDF pages: {len(reader.pages)}", ""])
    empty_pages = []
    for number, page in enumerate(reader.pages, 1):
        text = page.extract_text(extraction_mode="layout" if layout else "plain") or ""
        if len(text.strip()) < 40:
            empty_pages.append(number)
            text += f"\n\nLow-text page. Visual content may require reading original PDF page {number}."
        sections.extend([f"## PDF page {number}", "", text.strip(), ""])
    return "\n".join(sections), {"pages": len(reader.pages), "low_text_pages": empty_pages,
        "extraction": "layout" if layout else "plain reading order"}


def local_pdfs():
    inventory = json.loads((MD_ROOT / "conversion_manifest.json").read_text(encoding="utf-8-sig"))
    sources = {item["path"]: item for item in inventory["pdfs"]}
    results = []
    for path in sorted((ROOT / "investigation").rglob("*.pdf")):
        relative = path.relative_to(ROOT / "investigation")
        if "NIMH" in relative.parts:
            continue
        metadata = sources.get(path.relative_to(ROOT).as_posix(), {})
        status = "Historical ISS checklist, 2001" if "2001" in path.name else (
            "Historical ISS medical kit reference, 9 April 2015" if "medical_kit_checklist" in path.name else "")
        target = MD_ROOT / relative.with_suffix(".md")
        if "medical_kit_checklist" in path.name and target.exists() and "Pack and location" in target.read_text(encoding="utf-8"):
            results.append({"pdf": path.relative_to(ROOT).as_posix(), "markdown": target.relative_to(ROOT).as_posix(),
                "pages": len(PdfReader(path).pages), "low_text_pages": [], "extraction": "structured verified catalog retained"})
            continue
        text, report = pdf_markdown(path, metadata.get("source_url", ""), status=status, layout="2001" in path.name)
        text, report['visual_pages'] = add_visual_pages(path, text)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        results.append({"pdf": path.relative_to(ROOT).as_posix(), "markdown": target.relative_to(ROOT).as_posix(), **report})
    return results


def refresh_nimh_pdfs():
    results = []
    for path in sorted((ROOT / 'investigation/specific situations/Behavioral Health and Sleep/NIMH').glob('*.pdf')):
        target = MD_ROOT / path.relative_to(ROOT / 'investigation').with_suffix('.md')
        content = target.read_text(encoding='utf-8')
        source = re.search(r'^Source: (\S+)',content,re.M).group(1)
        marker = content.index('Original PDF: ')
        boundary = content.rfind('\n# ',0,marker)
        if boundary < 0:
            raise ValueError('Publication HTML/PDF boundary missing: '+str(target))
        title = content[boundary:].splitlines()[1].removeprefix('# ')
        converted, report = pdf_markdown(path,source,title)
        target.write_text(content[:boundary]+'\n'+converted,encoding='utf-8')
        results.append({'pdf':path.relative_to(ROOT).as_posix(),**report})
    return results


def nimh_publication(url):
    page = read_page(url)
    title = next((line[2:].strip() for line in page.markdown().splitlines() if line.startswith("# ")), url.rsplit("/", 1)[-1])
    slug = url.rstrip("/").rsplit("/", 1)[-1]
    pdfs = [urljoin(url, href) for href, _ in page.links if ".pdf" in href.lower() and "/health/publications/" in href]
    target = MD_ROOT / "specific situations/Behavioral Health and Sleep/NIMH" / (slug + ".md")
    target.parent.mkdir(parents=True, exist_ok=True)
    content = "# " + title + "\n\nSource: " + url + "\n\n" + page.markdown() + "\n"
    reports = []
    for pdf_url in dict.fromkeys(pdfs):
        if urlparse(pdf_url).hostname not in ("www.nimh.nih.gov", "nimh.nih.gov"):
            continue
        destination = ROOT / "investigation/specific situations/Behavioral Health and Sleep/NIMH" / (slug + ".pdf")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with urlopen(Request(pdf_url, headers={"User-Agent": "NOMAD-reference-import/1.0"}), timeout=45) as response:
            destination.write_bytes(response.read())
        converted, report = pdf_markdown(destination, url, title)
        content += "\n" + converted
        reports.append(report)
        break
    target.write_text(content, encoding="utf-8")
    return {"url": url, "markdown": target.relative_to(ROOT).as_posix(), "pdf": reports}


def update_index():
    index_path = KNOWLEDGE / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8-sig"))
    files = {item["path"]: item for item in index["files"]}
    for path in sorted(MD_ROOT.rglob("*.md")):
        if path.name.lower() == "readme.md":
            continue
        raw = path.read_bytes()
        digest = sha256(raw).hexdigest()
        (KNOWLEDGE / "files" / (digest + ".md")).write_bytes(raw)
        relative = path.relative_to(MD_ROOT).as_posix()
        files[relative] = {"path": relative, "hash": digest}
    index["files"] = sorted(files.values(), key=lambda item: item["path"])
    index["revision"] = sha256(json.dumps(index["files"], sort_keys=True).encode()).hexdigest()
    index_path.write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return len(index["files"])


def main():
    logger = logging.getLogger('pypdf')
    logger.handlers = [logging.FileHandler(ROOT / 'Temp/reference-import-warnings.log',encoding='utf-8')]
    logger.propagate = False
    output = ROOT / "Temp/reference-import-audit.json"
    report = json.loads(output.read_text(encoding='utf-8')) if output.exists() else {"nimh": [], "errors": []}
    report['local_pdfs'] = local_pdfs()
    if '--refresh-local-nimh' in sys.argv:
        report['nimh_pdf_refresh'] = refresh_nimh_pdfs()
    if "--nimh" in sys.argv:
        report['nimh'] = []
        report['errors'] = []
        page = read_page(COLLECTION)
        urls = {urljoin(COLLECTION, href) for href, label in page.links if
                "/health/publications/" in href and "espanol" not in href and label.strip() not in ("En español", "Image")}
        urls.discard(COLLECTION)
        urls = {url for url in urls if urlparse(url).hostname in ("www.nimh.nih.gov", "nimh.nih.gov") and not url.endswith(".pdf")}
        with ThreadPoolExecutor(max_workers=4) as pool:
            futures = {url: pool.submit(nimh_publication, url) for url in sorted(urls)}
            for url, future in futures.items():
                try:
                    report["nimh"].append(future.result())
                except Exception as error:
                    report["errors"].append({"url": url, "error": str(error)})
    report["indexed_documents"] = update_index()
    output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"local_pdfs": len(report["local_pdfs"]), "nimh": len(report["nimh"]), "errors": report["errors"], "indexed_documents": report["indexed_documents"]}))


if __name__ == "__main__":
    main()
