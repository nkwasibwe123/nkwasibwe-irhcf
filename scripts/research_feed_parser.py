"""Small, dependency-free RSS/Atom parser for the IRHCF research watcher."""
from __future__ import annotations

import re
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree as ET


def _local_name(tag: str) -> str:
    return str(tag).rsplit("}", 1)[-1].split(":", 1)[-1].lower()


def _clean(value: str | None, limit: int) -> str:
    text = re.sub(r"<[^>]+>", " ", str(value or ""))
    return re.sub(r"\s+", " ", text).strip()[:limit]


def parse_feed(payload: bytes, feed_url: str, source_name: str, limit: int = 10) -> list[dict[str, str]]:
    """Parse RSS 2.0 or Atom entries without following links or executing content."""
    root = ET.fromstring(payload)
    max_items = max(1, min(50, int(limit)))
    records: list[dict[str, str]] = []
    seen: set[str] = set()

    for entry in root.iter():
        if _local_name(entry.tag) not in {"item", "entry"}:
            continue
        children = list(entry)
        values: dict[str, str] = {}
        link = ""

        for child in children:
            name = _local_name(child.tag)
            raw = "".join(child.itertext()).strip()
            if name == "link" and not link:
                candidate = child.attrib.get("href") or raw
                if candidate:
                    link = urljoin(feed_url, candidate)
            elif name == "guid" and not link and child.attrib.get("ispermalink", "true").lower() != "false":
                if raw.startswith(("https://", "http://")):
                    link = raw
            elif name in {"title", "description", "summary", "content", "encoded"} and raw and name not in values:
                values[name] = raw
            elif name in {"pubdate", "published", "updated", "date"} and raw and "published_at" not in values:
                values["published_at"] = raw

        title = _clean(values.get("title"), 500)
        summary = _clean(values.get("description") or values.get("summary") or values.get("content") or values.get("encoded"), 1500)
        parsed = urlsplit(link)
        if not title or parsed.scheme not in {"http", "https"} or not parsed.netloc or link in seen:
            continue

        seen.add(link)
        records.append({
            "source": source_name,
            "feed_url": feed_url,
            "title": title,
            "summary": summary,
            "url": link,
            "published_at": values.get("published_at", "")
        })
        if len(records) >= max_items:
            break

    return records
