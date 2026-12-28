#!/usr/bin/env python3
"""Safe, source-linked research signal collector. Never executes fetched code."""
import hashlib, json, os, re, sys, time, urllib.request, urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from research_feed_parser import parse_feed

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

# First-party release notes and independent technical reporting. RSS/Atom is
# parsed as untrusted metadata only; linked pages and downloaded code are never executed.
RSS_FEEDS = [
    ("OpenAI News", "https://openai.com/news/rss.xml"),
    ("Google DeepMind", "https://deepmind.google/blog/rss.xml"),
    ("Google Research", "https://research.google/blog/rss/"),
    ("Google AI", "https://blog.google/technology/ai/rss/"),
    ("Hugging Face Blog", "https://huggingface.co/blog/feed.xml"),
    ("Anthropic Claude Platform Release Notes", "https://platform.claude.com/docs/en/release-notes/feed.xml"),
    ("Mistral AI News", "https://mistral.ai/news/rss"),
    ("NVIDIA Blog", "https://blogs.nvidia.com/feed/"),
    ("AWS Machine Learning Blog", "https://aws.amazon.com/blogs/machine-learning/feed/"),
    ("GitHub Changelog", "https://github.blog/changelog/feed/"),
    ("TechCrunch AI", "https://techcrunch.com/category/artificial-intelligence/feed/"),
    ("The Verge AI", "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml"),
    ("MIT Technology Review", "https://www.technologyreview.com/topic/artificial-intelligence/feed")
]

def get(url, gh=False):
    headers = {"User-Agent": UA, "Accept": "application/vnd.github+json" if gh else "application/atom+xml,application/json"}
    if gh and TOKEN:
        headers["Authorization"] = "Bearer " + TOKEN
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=12) as res:
        data = res.read(3_000_001)
        if len(data) > 3_000_000:
            raise ValueError("Research source response exceeded the 3 MB limit")
        return data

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
        if link.startswith("http://arxiv.org/"):
            link = "https://arxiv.org/" + link[len("http://arxiv.org/"):]
        records.append({
            "source_type": "arxiv-paper", "source": "arXiv", "title": title,
            "summary": abstract, "url": link,
            "published_at": entry.findtext("a:published", "", ns),
            "topics": tags(title, abstract)
        })
except Exception as e:
    print("WARN arXiv", type(e).__name__, file=sys.stderr)

for source_name, feed_url in RSS_FEEDS:
    try:
        for item in parse_feed(get(feed_url), feed_url, source_name, limit=10):
            title, body = clean(item.get("title")), clean(item.get("summary"))
            records.append({
                "source_type": "rss-feed",
                "source": source_name,
                "feed_url": feed_url,
                "title": title,
                "summary": body,
                "url": item.get("url", ""),
                "published_at": item.get("published_at") or None,
                "topics": tags(title, body)
            })
        time.sleep(0.15)
    except Exception as e:
        print("WARN RSS source", source_name, type(e).__name__, file=sys.stderr)

unique = {r["url"]: r for r in records if r.get("url")}
records = sorted(unique.values(), key=lambda r: r.get("published_at") or "", reverse=True)
for r in records:
    r["fingerprint"] = hashlib.sha256(r["url"].encode()).hexdigest()
    r["triage_status"] = "RESEARCH_SIGNAL_ONLY"
    r["implementation_status"] = "NOT_AUTHORIZED"

# Deterministic routing creates review tasks, never executable commands.
ROLE_BY_TOPIC = {
    "agent-orchestration": "agent-architecture-review",
    "software-factory": "software-factory-research",
    "security": "independent-security-review",
    "research-reasoning": "research-methods-review",
    "media": "media-capabilities-review",
    "infrastructure": "platform-infrastructure-review",
    "general-ai": "general-research-triage"
}
tasks = []
for record in records:
    roles = sorted({ROLE_BY_TOPIC.get(topic, "general-research-triage") for topic in record["topics"]} | {"independent-security-review"})
    tasks.append({
        "task_id": hashlib.sha256((record["fingerprint"] + "|triage-v1").encode()).hexdigest(),
        "source_fingerprint": record["fingerprint"],
        "source_url": record["url"],
        "source_title": record["title"],
        "source_summary": record["summary"],
        "topics": record["topics"],
        "assigned_review_roles": roles,
        "priority": "normal",
        "state": "awaiting_review",
        "task_kind": "research_signal_review",
        "acceptance_checks": [
            "verify source credibility and publication context",
            "check license and reuse restrictions",
            "assess relevance to current IRHCF architecture",
            "estimate zero-cost compatibility and security impact",
            "write evidence-backed recommendation and tests"
        ],
        "execution_authorized": False,
        "production_change_allowed": False
    })

now = datetime.now(timezone.utc).isoformat()
report = {
    "schema_version": 1, "generated_at": now, "repository": REPO,
    "workflow_run": RUN, "source_count": len(PROJECTS) + 1 + len(RSS_FEEDS),
    "source_catalog": ([{"type": "github-releases", "source": repo} for repo in PROJECTS] +
                       [{"type": "arXiv", "source": "arXiv"}] +
                       [{"type": "rss-feed", "source": name, "feed_url": url} for name, url in RSS_FEEDS]),
    "record_count": len(records), "records": records,
    "review_queue_count": len(tasks), "review_queue": tasks,
    "safety": {
        "downloaded_code_executed": False, "production_changed": False,
        "secrets_sent_to_sources": False, "automatic_promotion": False,
        "candidate_build_requires_specialist_consensus": True,
        "independent_security_approval_required": True,
        "human_approval_required_before_candidate_build": False,
        "human_review_required_before_production_promotion": True,
        "review_and_tests_required": True
    }
}
(OUT / "latest.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
lines = [
    "# Nkwasibwe IRHCF — Continuous Research Report", "",
    "- Generated: " + now, "- Sources checked: " + str(len(PROJECTS) + 1 + len(RSS_FEEDS)),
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
queue = {
    "schema_version": 1, "generated_at": now, "repository": REPO,
    "workflow_run": RUN, "task_count": len(tasks), "tasks": tasks,
    "policy": {
        "tasks_are_review_requests_only": True,
        "agents_may_not_execute_source_code": True,
        "no_production_write_authority": True,
        "candidate_build_requires_specialist_consensus": True,
        "independent_security_approval_required": True,
        "human_approval_required_before_candidate_build": False,
        "human_review_required_before_production_promotion": True,
        "automatic_merge_or_deployment": False
    }
}
(OUT / "review-queue.json").write_text(json.dumps(queue, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
queue_lines = ["# IRHCF Research Review Queue", "", "- Generated: " + now, "- Review tasks: " + str(len(tasks)), "", "> No source code was executed during collection. Authenticated ingestion dispatches specialist reviews. Only high-confidence consensus with independent security approval may create a local-only candidate task; production promotion remains human-reviewed.", ""]
for task in tasks:
    queue_lines += ["## " + task["source_title"], "- Task: " + task["task_id"], "- Review roles: " + ", ".join(task["assigned_review_roles"]), "- State: awaiting_review", "- Source: " + task["source_url"], ""]
(OUT / "review-queue.md").write_text("\n".join(queue_lines), encoding="utf-8")
print("Collected", len(records), "research signals and created", len(tasks), "non-executable review tasks.")
