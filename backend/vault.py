"""Direct writes into the Obsidian vault for the batch queue.

The plugin sends the absolute vault path and the resolved folders with each batch;
Obsidian's file watcher picks the new files up. Independent: only `main.py` uses it.
"""

import hashlib
import json
import os
import re
import tempfile
import time
from pathlib import Path


ID_KEYS = ("youtube_id", "apple_episode_id", "episode_guid")
_HEAD_BYTES = 4096


class VaultPathError(ValueError):
    pass


class NoteChangedError(RuntimeError):
    pass


def validate_paths(vault_root: str, folders: list[str]) -> None:
    """Every folder must resolve inside the vault, and the vault must exist."""
    root = Path(vault_root).resolve()
    if not vault_root or not root.is_dir():
        raise VaultPathError(f"Vault folder not found: {vault_root}")
    for folder in folders:
        resolved = Path(folder).resolve()
        if resolved != root and root not in resolved.parents:
            raise VaultPathError(f"Folder is outside the vault: {folder}")


def _write_atomic(path: Path, content: str) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-", suffix=".md")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def write_note(folder: str, filename: str, content: str) -> str:
    """Atomic write (temp file + os.replace) so Obsidian never indexes a half-written note.
    On a name collision, append -<ms timestamp> like the plugin does. Returns the path."""
    target_dir = Path(folder)
    target_dir.mkdir(parents=True, exist_ok=True)
    name = Path(filename).name or "note.md"
    path = target_dir / name
    if path.exists():
        path = target_dir / f"{path.stem}-{int(time.time() * 1000)}.md"
    _write_atomic(path, content)
    return str(path)


def _safe_stub_name(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|#^\[\]]', " ", name).strip().lstrip(".")
    return re.sub(r"\s+", " ", name)[:120]


def create_resource_stubs(
    folder: str,
    names: list[str],
    mention_target: str | None = None,
    mention_title: str = "",
) -> None:
    """Create resource notes and add a deduplicated backlink to the mentioning note."""
    target_dir = Path(folder)
    target_dir.mkdir(parents=True, exist_ok=True)
    existing = {p.stem.lower(): p for p in target_dir.rglob("*.md")}
    link = f"[[{mention_target}|{mention_title}]]" if mention_target else ""
    for raw in names:
        name = _safe_stub_name(raw)
        if not name:
            continue
        path = existing.get(name.lower())
        if path is None:
            path = target_dir / f"{name}.md"
            path.touch()
            existing[name.lower()] = path
        if not link:
            continue
        content = path.read_text(encoding="utf-8", errors="ignore")
        if link in content:
            continue
        section = f"## Mentioned in\n\n- {link}"
        if "## Mentioned in" in content:
            content = content.rstrip() + f"\n- {link}\n"
        else:
            content = content.rstrip() + ("\n\n" if content.strip() else "") + section + "\n"
        path.write_text(content, encoding="utf-8")


def _frontmatter(path: Path) -> str:
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            head = f.read(_HEAD_BYTES)
    except OSError:
        return ""
    if not head.startswith("---"):
        return ""
    end = head.find("\n---", 3)
    return head[3:end] if end != -1 else ""


def ids_from_frontmatter(fm: str) -> set[str]:
    ids = set()
    for key in ID_KEYS:
        m = re.search(rf'^{key}:\s*"?([^"\n]+)"?\s*$', fm, re.M)
        if m:
            ids.add(m.group(1).strip())
    # Legacy notes without id keys: parse the ids out of `url:`
    url = re.search(r'^url:\s*"?([^"\n]+)"?', fm, re.M)
    if url:
        u = url.group(1)
        yt = re.search(r"(?:[?&]v=|youtu\.be/|/embed/)([0-9A-Za-z_-]{11})", u)
        if yt:
            ids.add(yt.group(1))
        ap = re.search(r"[?&]i=(\d+)", u)
        if ap:
            ids.add(ap.group(1))
    return ids


# path -> (mtime_ns, size, ids): repeated scans only stat unchanged notes (slow external drives)
_id_cache: dict[str, tuple[int, int, frozenset[str]]] = {}


def scan_ids(roots: list[str], exclude: list[str] | None = None) -> set[str]:
    """Known video / episode ids of all notes below the given folders (YAML head only).
    `exclude` folders (resource stubs, which carry no ids) are not walked."""
    skip = {os.path.realpath(p) for p in exclude or []}
    ids: set[str] = set()
    for root in roots:
        if not os.path.isdir(root) or os.path.realpath(root) in skip:
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if os.path.realpath(os.path.join(dirpath, d)) not in skip]
            for name in filenames:
                if name.lower().endswith(".md"):
                    ids |= _cached_ids(os.path.join(dirpath, name))
    return ids


def _cached_ids(path: str) -> frozenset[str]:
    try:
        st = os.stat(path)
    except OSError:
        return frozenset()
    hit = _id_cache.get(path)
    if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
        return hit[2]
    found = frozenset(ids_from_frontmatter(_frontmatter(Path(path))))
    _id_cache[path] = (st.st_mtime_ns, st.st_size, found)
    return found


def note_ids(path: str) -> set[str]:
    return ids_from_frontmatter(_frontmatter(Path(path)))


def file_sha256(path: str) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def validate_upgrade_target(vault_root: str, folder: str, note: str, external_id: str) -> str:
    """Resolve an existing note (absolute or vault-relative) inside `folder` whose ids include
    `external_id`. Returns the resolved absolute path."""
    root = Path(vault_root).resolve()
    base = Path(folder).resolve()
    path = (root / note).resolve()
    if root not in path.parents or base not in path.parents:
        raise VaultPathError(f"Note is outside the {base.name} folder: {note}")
    if path.suffix.lower() != ".md" or not path.is_file():
        raise VaultPathError(f"Note not found: {note}")
    if external_id not in note_ids(str(path)):
        raise VaultPathError("The note belongs to a different video or episode.")
    return str(path)


# Exactly the heading `note.transcript_section()` writes — not "## Transcript overview"
_TRANSCRIPT_HEADING = re.compile(r"##[ \t]+Transcript(?:[ \t]+\*\(via [^\n]+\)\*)?[ \t]*\r?")
_RESOURCES_HEADING = re.compile(r"## Mentioned Resources\b.*")
_FENCE = re.compile(r" {0,3}(`{3,}|~{3,})")
_SECTION_HEADING = re.compile(r"#{1,2}[ \t]")


def _section_heads(body: str) -> list[tuple[int, str]]:
    """(offset, line) of every `#` / `##` heading outside fenced code blocks — the section boundaries."""
    heads, fence, pos = [], "", 0
    for line in body.split("\n"):
        m = _FENCE.match(line)
        if fence:
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line[m.end():].strip():
                fence = ""
        elif m and not (m.group(1)[0] == "`" and "`" in line[m.end():]):
            fence = m.group(1)
        elif _SECTION_HEADING.match(line):
            heads.append((pos, line))
        pos += len(line) + 1
    return heads


def _merge_body(body: str, section: str) -> str:
    section = section.rstrip()
    heads = _section_heads(body)
    idx = next((i for i, (_, line) in enumerate(heads) if _TRANSCRIPT_HEADING.fullmatch(line)), None)
    if idx is not None:
        start = heads[idx][0]
        if idx + 1 == len(heads):
            return body[:start] + section + "\n"
        nxt = heads[idx + 1][0]
        # Keep the separator that stood between the old transcript and the next section
        tail = "\n\n---\n\n" if re.search(r"\n---[ \t]*\s*$", body[start:nxt]) else "\n\n"
        return body[:start] + section + tail + body[nxt:]
    h2s = [h for h in heads if h[1].startswith("##")]
    if h2s and _RESOURCES_HEADING.fullmatch(h2s[-1][1]):
        res = h2s[-1][0]
        sep = re.search(r"^---[ \t]*\n\s*\Z", body[:res], re.M)
        if sep:
            return body[:sep.start()].rstrip("\n") + "\n\n" + section + "\n\n" + body[sep.start():]
        return body[:res] + section + "\n\n---\n\n" + body[res:]
    head = body.rstrip()
    if not head.endswith("\n---"):
        head += "\n\n---"
    return head + "\n\n" + section + "\n"


def _update_frontmatter(fm: str, updates: dict[str, str | bool]) -> str:
    lines = fm.split("\n")
    for key, value in updates.items():
        line = f"{key}: {json.dumps(value, ensure_ascii=False)}"
        for i, existing in enumerate(lines):
            if re.match(rf"{re.escape(key)}:(\s|$)", existing):
                lines[i] = line
                break
        else:
            lines.append(line)
    return "\n".join(lines)


def merge_transcript(path: str, section: str, fm_updates: dict[str, str | bool], expected_sha256: str) -> str:
    """Replace or insert the transcript section of an existing note in place. Only the given
    frontmatter keys change. Raises NoteChangedError if the note no longer has the expected hash."""
    target = Path(path)
    raw = target.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise NoteChangedError("The note was edited after the upgrade was queued; queue it again.")
    text = raw.decode("utf-8")
    m = re.match(r"---\n(.*?)\n---[ \t]*(\n|\Z)", text, re.S)
    if not m:
        raise NoteChangedError("The note has no frontmatter.")
    fm = _update_frontmatter(m.group(1), fm_updates)
    body = _merge_body(text[m.end():], section)
    _write_atomic(target, f"---\n{fm}\n---\n" + body)
    return str(target)
