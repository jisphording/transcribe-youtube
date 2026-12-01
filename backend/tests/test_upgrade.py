import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from fastapi import HTTPException

import batch_queue as queue
with patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test-key-no-network"}):
    import main
import note
import vault
from models import BatchFolders, BatchOptions, QueueItemRequest

VIDEO = "https://www.youtube.com/watch?v=abcdefghijk"
METADATA = {
    "source": "youtube", "title": "A Talk", "channel": "Chan", "channel_url": "https://youtube.com/@chan",
    "url": VIDEO, "video_id": "abcdefghijk", "published": "2026-01-01", "duration": "10:00",
}
RESOURCES = [{"name": "Obsidian", "type": "app", "mention": "uses Obsidian"}]


def existing_note(include_transcript: bool = False, resources: list[dict] | None = RESOURCES) -> str:
    return note.build_obsidian_note(
        METADATA, "The short summary.", "Old transcript.", extended_summary="## Part\n\nLong summary.",
        include_transcript=include_transcript, topics=["ideas"], resources=resources,
        import_settings={"mode": "extended_summary", "include_transcript": include_transcript,
                         "focus_topic": 'say "hi"'},
    )[1]


def frontmatter(text: str) -> dict[str, str]:
    fm = text.split("\n---\n", 1)[0].removeprefix("---\n")
    return dict(line.split(":", 1) for line in fm.splitlines() if ":" in line and not line.startswith(" "))


class MergeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "a.md"

    def merge(self, text: str, transcript: str = "New words.") -> str:
        self.path.write_text(text, encoding="utf-8")
        section = note.transcript_section(transcript, "YouTube captions")
        vault.merge_transcript(str(self.path), section, {"import_include_transcript": True,
                                                         "transcript_upgraded": "2026-11-26T10:00:00"},
                               vault.file_sha256(str(self.path)))
        return self.path.read_text(encoding="utf-8")

    def test_transcript_section_matches_full_layout(self):
        full = note.build_obsidian_note(METADATA, "S", "## Intro\n\nHello.", transcript_source_label="RSS")[1]
        self.assertIn(note.transcript_section("## Intro\n\nHello.", "RSS"), full)
        self.assertEqual(note.transcript_section("  ", "RSS"), "")

    def test_inserts_before_trailing_resources_and_keeps_everything_else(self):
        original = existing_note()
        merged = self.merge(original)
        self.assertEqual(merged.count("## Transcript"), 1)
        self.assertLess(merged.index("## Extended Summary"), merged.index("## Transcript *(via YouTube captions)*"))
        self.assertLess(merged.index("## Transcript"), merged.index("## Mentioned Resources"))
        before, after = frontmatter(original), frontmatter(merged)
        for key, value in before.items():
            if key != "import_include_transcript":
                self.assertEqual(after[key], value, key)
        self.assertEqual(after["import_include_transcript"].strip(), "true")
        self.assertEqual(after["transcript_upgraded"].strip(), '"2026-11-26T10:00:00"')
        # Every line of the old body survives in order
        body = original.split("\n---\n", 1)[1]
        merged_body = merged.split("\n---\n", 1)[1]
        stripped = merged_body.replace(note.transcript_section("New words.", "YouTube captions").rstrip(), "")
        self.assertEqual([l for l in body.splitlines() if l.strip()], [l for l in stripped.splitlines() if l.strip()])

    def test_appends_when_there_is_no_resources_section(self):
        merged = self.merge(existing_note(resources=[]))
        self.assertTrue(merged.rstrip().endswith("New words."))
        self.assertIn("---\n\n## Transcript", merged)

    def test_replaces_existing_transcript_and_reupgrade_is_idempotent(self):
        original = existing_note(include_transcript=True)
        once = self.merge(original)
        self.assertNotIn("Old transcript.", once)
        self.assertEqual(once.count("## Transcript"), 1)
        self.assertIn("New words.\n\n---\n\n## Mentioned Resources", once)
        self.assertEqual(self.merge(once), once)
        self.assertEqual(self.merge(existing_note(include_transcript=True, resources=[])).count("## Transcript"), 1)

    def assert_keeps_authored_text(self, original: str, authored: list[str]):
        merged = self.merge(original)
        for text in authored:
            self.assertIn(text, merged)
        self.assertIn("## Transcript *(via YouTube captions)*\n\nNew words.", merged)
        self.assertLess(merged.index("## Transcript *(via YouTube captions)*"), merged.index("## Mentioned Resources"))

    def test_similar_heading_is_not_the_transcript(self):
        original = existing_note().replace(
            "## Extended Summary", "## Transcript overview\n\nMy own notes on the talk.\n\n## Extended Summary", 1)
        self.assert_keeps_authored_text(original, ["## Transcript overview", "My own notes on the talk."])

    def test_heading_inside_fenced_code_is_not_the_transcript(self):
        for fence in ("```", "~~~~"):
            with self.subTest(fence=fence):
                block = f"{fence}markdown\n## Transcript\n\nAuthored example.\n## Other\n{fence}\n\nAfter the fence.\n\n"
                original = existing_note().replace("## Extended Summary", block + "## Extended Summary", 1)
                self.assert_keeps_authored_text(original, [block.rstrip(), "## Extended Summary"])

    def test_fenced_heading_inside_old_transcript_does_not_end_it(self):
        original = existing_note(include_transcript=True).replace(
            "Old transcript.", "Old transcript.\n\n```\n## Not a section\n```", 1)
        merged = self.merge(original)
        self.assertNotIn("Old transcript.", merged)
        self.assertNotIn("Not a section", merged)
        self.assertEqual(merged.count("## Transcript"), 1)

    def test_h1_after_existing_transcript_ends_it(self):
        original = existing_note(include_transcript=True, resources=[]).rstrip() + "\n\n# My reflections\n\nAuthored after.\n"
        merged = self.merge(original)
        self.assertNotIn("Old transcript.", merged)
        self.assertIn("New words.\n\n# My reflections\n\nAuthored after.\n", merged)
        self.assertEqual(self.merge(merged), merged)

    def test_h1_after_trailing_resources_keeps_insert_position(self):
        original = existing_note().rstrip() + "\n\n# My reflections\n\nAuthored after.\n"
        merged = self.merge(original)
        self.assertLess(merged.index("## Transcript"), merged.index("## Mentioned Resources"))
        self.assertTrue(merged.endswith("# My reflections\n\nAuthored after.\n"))

    def test_tab_after_hashes_is_the_transcript_heading(self):
        merged = self.merge(existing_note(resources=[]).rstrip() + "\n\n##\tTranscript\n\nOld transcript.\n")
        self.assertNotIn("Old transcript.", merged)
        self.assertEqual(merged.count("Transcript"), 1)

    def test_changed_hash_fails_without_writing(self):
        text = existing_note()
        self.path.write_text(text, encoding="utf-8")
        with self.assertRaises(vault.NoteChangedError):
            vault.merge_transcript(str(self.path), "## Transcript\n\nx\n", {}, "0" * 64)
        self.assertEqual(self.path.read_text(encoding="utf-8"), text)
        self.assertEqual(sorted(p.name for p in Path(self.tmp.name).iterdir()), ["a.md"])


class UpgradeQueueTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        db = patch.object(queue, "DB_PATH", self.root / "queue.db")
        db.start()
        self.addCleanup(db.stop)
        queue.init_db()
        self.folders = BatchFolders(youtube=str(self.root / "YouTube"), podcast=str(self.root / "Podcasts"),
                                    resources=str(self.root / "Resources"))
        (self.root / "YouTube").mkdir()
        (self.root / "Podcasts").mkdir()
        self.note = self.root / "YouTube" / "a-talk.md"
        self.note.write_text(existing_note(), encoding="utf-8")

    def request(self, upgrade_note: str | None, url: str = VIDEO, **kw) -> QueueItemRequest:
        return QueueItemRequest(url=url, vault_root=str(self.root), folders=self.folders, scan_roots=[str(self.root)],
                                options=BatchOptions(extended_summary=True, extract_resources=True, include_transcript=False,
                                                     focus_topic="x"),
                                upgrade_note=upgrade_note, **kw)

    async def assert_rejected(self, upgrade_note: str, url: str = VIDEO, status: int = 400):
        with self.assertRaises(HTTPException) as ctx:
            await main.queue_single(self.request(upgrade_note, url))
        self.assertEqual(ctx.exception.status_code, status)
        self.assertEqual(queue.list_batches(), [])

    async def test_rejects_traversal_outside_folders_missing_file_and_id_mismatch(self):
        outside = self.root / "Elsewhere" / "a-talk.md"
        outside.parent.mkdir()
        outside.write_text(existing_note(), encoding="utf-8")
        podcast_note = self.root / "Podcasts" / "a-talk.md"
        podcast_note.write_text(existing_note(), encoding="utf-8")
        await self.assert_rejected("YouTube/../../etc/passwd.md")
        await self.assert_rejected("../a-talk.md")
        await self.assert_rejected(str(outside))
        await self.assert_rejected(str(podcast_note))  # podcast folder is not the YouTube source's folder
        await self.assert_rejected("Elsewhere/a-talk.md")
        await self.assert_rejected("YouTube/missing.md")
        await self.assert_rejected("YouTube/a-talk.md", url="https://www.youtube.com/watch?v=zzzzzzzzzzz")

    async def test_accepts_legacy_url_only_frontmatter(self):
        legacy = self.root / "YouTube" / "legacy.md"
        legacy.write_text(f'---\ntitle: "Old"\nurl: "{VIDEO}"\n---\n\n# Old\n\n## Summary\n\nS\n', encoding="utf-8")
        batch = await main.queue_single(self.request("YouTube/legacy.md"))
        self.assertEqual(queue.get_batch(batch["id"], with_vault=True)["options"]["upgrade_note"], str(legacy.resolve()))

    async def test_stale_client_hash_is_refused(self):
        with self.assertRaises(HTTPException) as ctx:
            await main.queue_single(self.request("YouTube/a-talk.md", upgrade_sha256="0" * 64))
        self.assertEqual(ctx.exception.status_code, 409)

    async def run_item(self, batch: dict, transcript: str = "Fresh transcript."):
        item = queue.next_item(time.time())
        seen = []
        def pipeline(request, steps):
            seen.append(request)
            yield json.dumps({"stage": "done", "filename": "a-talk.md", "content": "FULL NEW NOTE",
                              "resources": RESOURCES, "transcript_md": transcript, "transcript_label": "YouTube captions"})
        with patch.object(main, "_run_youtube_pipeline", pipeline), \
             patch.object(vault, "create_resource_stubs") as stubs, patch.object(vault, "write_note") as write:
            result = main._process_batch_item(item, queue.get_batch(batch["id"], with_vault=True))
        stubs.assert_not_called()
        write.assert_not_called()
        return result, seen

    async def test_upgrade_merges_in_place_in_transcript_mode(self):
        original = self.note.read_text(encoding="utf-8")
        batch = await main.queue_single(self.request("YouTube/a-talk.md"))
        result, seen = await self.run_item(batch)
        self.assertEqual(result["state"], "done")
        self.assertEqual(result["note_path"], str(self.note.resolve()))
        request = seen[0]
        self.assertTrue(request.include_transcript)
        self.assertFalse(request.extended_summary or request.extract_resources or request.focus_include_extended)
        self.assertIsNone(request.focus_topic)
        merged = self.note.read_text(encoding="utf-8")
        self.assertEqual(sorted(p.name for p in (self.root / "YouTube").iterdir()), ["a-talk.md"])
        self.assertNotIn("FULL NEW NOTE", merged)
        for section in ("## Executive Summary", "The short summary.", "## Extended Summary", "Long summary.", "## Mentioned Resources"):
            self.assertIn(section, merged)
        self.assertIn("## Transcript *(via YouTube captions)*\n\nFresh transcript.", merged)
        before, after = frontmatter(original), frontmatter(merged)
        self.assertTrue(set(before) <= set(after))
        self.assertEqual({k for k in after if after[k] != before.get(k)}, {"import_include_transcript", "transcript_upgraded"})
        self.assertEqual(after["import_include_transcript"].strip(), "true")

    async def test_duplicate_check_still_applies_without_upgrade(self):
        await main.queue_single(QueueItemRequest(url=VIDEO, vault_root=str(self.root), folders=self.folders,
                                                 scan_roots=[str(self.root)]))
        item = queue.next_item(time.time())
        result = main._process_batch_item(item, queue.get_batch(item["batch_id"], with_vault=True))
        self.assertEqual(result["state"], "duplicate")

    async def test_note_changed_after_queueing_fails_without_writing(self):
        batch = await main.queue_single(self.request("YouTube/a-talk.md"))
        self.note.write_text(self.note.read_text(encoding="utf-8") + "\nmy own edit\n", encoding="utf-8")
        edited = self.note.read_text(encoding="utf-8")
        result, _ = await self.run_item(batch)
        self.assertEqual(result["state"], "failed")
        self.assertIn("edited", result["error"])
        self.assertEqual(self.note.read_text(encoding="utf-8"), edited)
        self.assertEqual(sorted(p.name for p in (self.root / "YouTube").iterdir()), ["a-talk.md"])

    async def test_empty_transcript_fails_without_writing(self):
        original = self.note.read_text(encoding="utf-8")
        batch = await main.queue_single(self.request("YouTube/a-talk.md"))
        result, _ = await self.run_item(batch, transcript="  ")
        self.assertEqual(result["state"], "failed")
        self.assertEqual(self.note.read_text(encoding="utf-8"), original)


class ScanIdsTests(unittest.TestCase):
    def test_skips_excluded_folder_and_refreshes_changed_notes(self):
        with tempfile.TemporaryDirectory() as root:
            yt = Path(root, "YouTube")
            res = Path(root, "Mentioned_Resources")
            yt.mkdir()
            res.mkdir()
            note_path = yt / "a.md"
            note_path.write_text('---\nyoutube_id: "abcdefghijk"\n---\n')
            (res / "stub.md").write_text('---\nyoutube_id: "zzzzzzzzzzz"\n---\n')
            self.assertEqual(vault.scan_ids([root], [str(res)]), {"abcdefghijk"})
            self.assertEqual(vault.scan_ids([root]), {"abcdefghijk", "zzzzzzzzzzz"})
            note_path.write_text('---\nyoutube_id: "bbbbbbbbbbb"\n---\n\nlonger')
            self.assertEqual(vault.scan_ids([root], [str(res)]), {"bbbbbbbbbbb"})


if __name__ == "__main__":
    unittest.main()
