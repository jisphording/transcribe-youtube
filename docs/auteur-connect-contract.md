# Auteur Connect transcript upgrade contract

Media to Obsidian exposes `api = { version: 1, transcriptUpgrade: true }` on its enabled Obsidian plugin instance, `youtube-to-obsidian`. Auteur Connect checks that capability before offering a transcript upgrade in the same vault.

## Open the import dialog

```text
obsidian://media-to-obsidian-import?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&mode=transcript&target=MEDIA_Transcripts%2FYouTube%2FExample.md
```

Encode each query value once, for example with `URLSearchParams`.

| Parameter | Required value |
| --- | --- |
| `url` | An HTTP(S) URL for one YouTube video or Apple Podcasts episode. An Apple Podcasts episode link includes its numeric `i` parameter. A YouTube watch URL may include playlist context. |
| `mode` | `transcript` |
| `target` | The existing note's vault-relative `.md` path with `/` separators and no `.` or `..` segments. Use the path in the configured YouTube or Podcasts folder for that source. |

Media to Obsidian reads the target from the current vault and checks `youtube_id` or `apple_episode_id` against the URL. It also supports legacy `url` frontmatter. A valid link prefills the URL, selects Transcript mode, and shows **Upgrade note: &lt;path&gt;**. Invalid links show the reason with the target unset. These checks are local. The author clicks **Upgrade with transcript** to queue the upgrade. The same action appears in a regular import's duplicate warning when the matched note has no transcript. To use a local model from a link, first click **Load local models** in the dialog.

## Queue request and result

The plugin sends `POST /queue` with `upgrade_note` (the vault-relative path) and `upgrade_sha256` (the lowercase SHA-256 of the exact note bytes read for confirmation), along with the ordinary single-item queue fields. The backend resolves and validates the path and media identity again and runs the item in Transcript mode through the existing queue.

On success the backend inserts or replaces the `## Transcript` section at the same file path and sets `import_include_transcript: true` and `transcript_upgraded`. Existing summaries, resources, and other frontmatter are preserved. The finished queue entry opens the updated note.

| Failure | What the author sees |
| --- | --- |
| Invalid URL, mode, or target path | The modal explains the invalid parameter. |
| Target missing, outside the configured source folder, or linked to different media | The modal explains the target problem. The backend also rejects an invalid target at submission with HTTP 400. |
| Note edited between confirmation and queue acceptance | HTTP 409, “The note changed since it was opened; try again.” Reopen the dialog to confirm the current note. |
| Note edited after queue acceptance | The queue item fails with “The note was edited after the upgrade was queued; queue it again.” |
| Pipeline produces no transcript | The queue item fails with “No transcript was produced; the note was left unchanged.” |
