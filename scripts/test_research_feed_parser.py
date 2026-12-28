import unittest

from research_feed_parser import parse_feed


class ResearchFeedParserTests(unittest.TestCase):
    def test_parses_rss_and_cleans_html(self):
        xml = b"""<?xml version="1.0"?>
        <rss version="2.0"><channel><item>
          <title>New AI agents</title>
          <link>https://example.org/posts/agents</link>
          <description><![CDATA[<p>New <b>agent</b> research.</p>]]></description>
          <pubDate>Mon, 28 Dec 2026 10:00:00 GMT</pubDate>
        </item></channel></rss>"""
        rows = parse_feed(xml, "https://example.org/feed.xml", "Example", 5)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["title"], "New AI agents")
        self.assertEqual(rows[0]["summary"], "New agent research.")
        self.assertEqual(rows[0]["published_at"], "Mon, 28 Dec 2026 10:00:00 GMT")

    def test_parses_atom_relative_links_and_updated_date(self):
        xml = b"""<?xml version="1.0"?>
        <feed xmlns="http://www.w3.org/2005/Atom"><entry>
          <title>Release notes</title><link href="/docs/release-notes"/>
          <summary>API and model updates</summary><updated>2026-12-28T11:00:00Z</updated>
        </entry></feed>"""
        rows = parse_feed(xml, "https://vendor.example/feed.xml", "Vendor", 5)
        self.assertEqual(rows[0]["url"], "https://vendor.example/docs/release-notes")
        self.assertEqual(rows[0]["published_at"], "2026-12-28T11:00:00Z")

    def test_rejects_non_http_links_and_deduplicates(self):
        xml = b"""<rss><channel>
        <item><title>Bad</title><link>javascript:alert(1)</link></item>
        <item><title>Good</title><link>https://example.org/a</link></item>
        <item><title>Duplicate</title><link>https://example.org/a</link></item>
        </channel></rss>"""
        rows = parse_feed(xml, "https://example.org/feed.xml", "Example", 10)
        self.assertEqual([row["title"] for row in rows], ["Good"])

    def test_caps_item_count(self):
        xml = b"<rss><channel>" + b"".join(
            f"<item><title>Item {i}</title><link>https://example.org/{i}</link></item>".encode()
            for i in range(20)
        ) + b"</channel></rss>"
        self.assertEqual(len(parse_feed(xml, "https://example.org/feed.xml", "Example", 3)), 3)


if __name__ == "__main__":
    unittest.main()
