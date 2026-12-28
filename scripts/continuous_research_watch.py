#!/usr/bin/env python3
"""Safe, source-linked research signal collector. Never executes fetched code."""
import hashlib, json, os, re, sys, time, urllib.request, urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

OUT = Path("research-output")
OUT.mkdir(exist_ok=True)
TOKEN = os.getenv("GITHUB_TOKEN", "")
REPO = os.getenv("GITHUB_REPOSITORY", "nkwasibwe123/nkwasibwe-irhcf")
RUN = os.getenv("GITHUB_RUN_URL", "")
UA = "Nkwasibwe-IRHCF-Research-Watch/1.0"
PROJECTS = [
    "ollama/ollama", "vllm-project/vllm", "huggingface/transformers",
    "langchain-ai/langchain", "run-llama/llama_index", "open-webui/open-webui",
    "n8n-io/n8n", "microsoft/autogen", "crewAIInc/crewAI",
    "OWASP/CheatSheetSeries"
]

def get(url, gh=False):
    headers = {"User-Agent": UA, "Accept": "application/vnd.github+json" if gh else "application/atom+xml,application/json"}
    if gh and TOKEN:
        headers["Authorization"] = "Bearer " + TOKEN
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=18) as res:
        return res.read()

def clean(v, n=1000):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", str(v or ""))).strip()[:n]

def tags(title, body):
    s = (title + " " + body).lower()
    rules = {
        "agent-orchestration": ["agent", "orchestrat", "multi-agent", "workflow"],
        "software-factory": ["code generation", "coding agent", "software engineering"],
        "security": ["security", "vulnerability", "sandbox", "prompt injection"],
        "research-reasoning": ["reasoning", "benchmark", "retrieval", "evaluation"],
        "media": ["video", "image generation", "speech", "audio", "multimodal"],
        "infrastructure": ["inference", "serving", "deployment", "observability", "database"]
    }
    found = [k for k, words in rules.items() if any(w in s for w in words)]
    return found or ["general-ai"]

records = []
for repo in PROJECTS:
    try:
        releases = json.loads(get("https://api.github.com/repos/" + repo + "/releases?per_page=3", True))
        for r in releases[:3]:
            title, body = clean(r.get("name") or r.get("tag_name")), clean(r.get("body"))
            records.append({
                "source_type": "github-release", "source": repo, "title": title,
                "summary": body, "url": r.get("html_url", ""),
                "published_at": r.get("published_at") or r.get("created_at"),
                "topics": tags(title, body)
            })
        time.sleep(0.2)
    except Exception as e:
        print("WARN GitHub source", repo, type(e).__name__, file=sys.stderr)

query = urllib.parse.urlencode({
    "search_query": "((cat:cs.AI OR cat:cs.SE OR cat:cs.CL OR cat:cs.CR) AND (all:agent OR all:software engineering OR all:code generation OR all:AI safety))",
    "start": "0", "max_results": "15", "sortBy": "submittedDate", "sortOrder": "descending"
})
try:
    root = ET.fromstring(get("https://export.arxiv.org/api/query?" + query))
    ns = {"a": "http://www.w3.org/2005/Atom"}
    for entry in root.findall("a:entry", ns):
        title = clean(entry.findtext("a:title", "", ns))
        abstract = clean(entry.findtext("a:summary", "", ns))
        link = next((x.attrib.get("href", "") for x in entry.findall("a:link", ns) if x.attrib.get("rel") == "alternate"), "")
        records.append({
            "source_type": "arxiv-paper", "source": "arXiv", "title": title,
            "summary": abstract, "url": link,
            "published_at": entry.findtext("a:published", "", ns),
            "topics": tags(title, abstract)
        })
except Exception as e:
    print("WARN arXiv", type(e).__name__, file=sys.stderr)

unique = {r["url"]: r for r in records if r.get("url")}
records = sorted(unique.values(), key=lambda r: r.get("published_at") or "", reverse=True)
for r in records:
    r["fingerprint"] = hashlib.sha256(r["url"].encode()).hexdigest()
    r["triage_status"] = "RESEARCH_SIGNAL_ONLY"
    r["implementation_status"] = "NOT_AUTHORIZED"

now = datetime.now(timezone.utc).isoformat()
report = {
    "schema_version": 1, "generated_at": now, "repository": REPO,
    "workflow_run": RUN, "source_count": len(PROJECTS) + 1,
    "record_count": len(records), "records": records,
    "safety": {
        "downloaded_code_executed": False, "production_changed": False,
        "secrets_sent_to_sources": False, "automatic_promotion": False,
        "review_and_tests_required": True
    }
}
(OUT / "latest.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
lines = [
    "# Nkwasibwe IRHCF — Continuous Research Report", "",
    "- Generated: " + now, "- Sources checked: " + str(len(PROJECTS) + 1),
    "- Research signals: " + str(len(records)), "- Workflow: " + RUN, "",
    "> These are research signals, not verified requirements or implementation commands. Check relevance, license, security, cost, compatibility and tests before implementation.", ""
]
for i, r in enumerate(records, 1):
    lines += [
        "## " + str(i) + ". " + (r["title"] or "(untitled)"),
        "- Source: " + r["source"] + " / " + r["source_type"],
        "- Published: " + str(r.get("published_at") or "unknown"),
        "- Topics: " + ", ".join(r["topics"]), "- Link: " + r["url"],
        "- Status: RESEARCH_SIGNAL_ONLY / NOT_AUTHORIZED", "",
        r["summary"] or "No abstract or release notes supplied.", ""
    ]
(OUT / "latest.md").write_text("\n".join(lines), encoding="utf-8")
print("Collected", len(records), "deduplicated source-linked research signals.")
