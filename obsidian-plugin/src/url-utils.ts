import type { App, TFile } from "obsidian";

export type MediaSource = "youtube" | "podcast" | "web" | null;
export type CollectionSource = "youtube" | "podcast" | null;

const CHANNEL_RE = /youtube\.com\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)/i;

/** Mirror of backend youtube.is_youtube_collection_url() / podcast.is_apple_show_url(). */
export function detectCollection(url: string): CollectionSource {
    const u = url.trim();
    if (/podcasts\.apple\.com\//i.test(u)) {
        return /\/id\d+/.test(u) && !/[?&]i=\d+/.test(u) ? "podcast" : null;
    }
    if (/[?&]v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\//i.test(u)) return null;
    if (CHANNEL_RE.test(u) || /youtube\.com\/playlist\?(.*&)?list=/i.test(u)) return "youtube";
    return null;
}

export function detectSource(url: string): MediaSource {
    const u = url.trim();
    if (!u) return null;
    if (/podcasts\.apple\.com\//i.test(u)) return "podcast";
    if (/youtube\.com\/|youtu\.be\//i.test(u)) return "youtube";
    if (/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(u)) return "web";
    return null;
}

const TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|igshid|si)$/i;

/** Mirror of backend web.clean_url(): drop fragment + tracking params. */
export function cleanWebUrl(url: string): string {
    try {
        const u = new URL(url.trim());
        u.hash = "";
        const params = new URLSearchParams();
        u.searchParams.forEach((value, key) => {
            if (!TRACKING_PARAM.test(key)) params.append(key, value);
        });
        u.search = params.toString();
        return u.toString();
    } catch {
        return url.trim();
    }
}

export function extractVideoId(url: string): string | null {
    const patterns = [
        /[?&]v=([a-zA-Z0-9_-]{11})/,
        /youtu\.be\/([a-zA-Z0-9_-]{11})/,
        /(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/,
    ];
    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match) return match[1];
    }
    return null;
}

export function extractAppleEpisodeId(url: string): string | null {
    const match = url.match(/[?&]i=(\d+)/);
    return match ? match[1] : null;
}

export function extractAppleShowId(url: string): string | null {
    const match = url.match(/\/id(\d+)/);
    return match ? match[1] : null;
}

// Mirror of backend vault._section_heads + _TRANSCRIPT_HEADING: headings inside fenced code don't count.
export function noteHasTranscript(content: string): boolean {
    let fence = "";
    for (const line of content.split("\n")) {
        const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
        if (fence) {
            if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = "";
        } else if (m && !(m[1][0] === "`" && line.slice(m[0].length).includes("`"))) {
            fence = m[1];
        } else if (/^##[ \t]+Transcript(?:[ \t]+\*\(via [^\r\n]+\)\*)?[ \t]*\r?$/.test(line)) {
            return true;
        }
    }
    return false;
}

// Same shape as the backend's merge_transcript() frontmatter match; works on every Obsidian version.
export function splitFrontmatter(content: string): { frontmatter: string | null; contentStart: number } {
    const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    return m ? { frontmatter: m[1], contentStart: m[0].length } : { frontmatter: null, contentStart: 0 };
}

export function parseUpgradeParams(params: { url?: string; mode?: string; target?: string }):
    { url: string; source: "youtube" | "podcast"; id: string; target: string } | { reason: string } {
    const url = params.url?.trim() ?? "";
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return { reason: "Enter a valid HTTP or HTTPS media URL." };
    }
    if (!/^https?:\/\//i.test(url) || parsed.username || parsed.password) {
        return { reason: "Enter a valid HTTP or HTTPS media URL." };
    }

    const { hostname, pathname, searchParams } = parsed;
    const source = hostname === "podcasts.apple.com" ? "podcast" : "youtube";
    let id: string | null = null;
    if (source === "podcast" && /^(?:\/[^/]+)?\/podcast\/(?:[^/]+\/)?id\d+\/?$/.test(pathname)) {
        id = searchParams.get("i");
    } else if (hostname === "youtu.be") {
        id = pathname.match(/^\/([\w-]{11})\/?$/)?.[1] ?? null;
    } else if (hostname === "youtube.com" || hostname.endsWith(".youtube.com")) {
        id = pathname === "/watch" ? searchParams.get("v")
            : pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})\/?$/)?.[1] ?? null;
    }
    if (!id || !(source === "podcast" ? /^\d+$/ : /^[\w-]{11}$/).test(id)) {
        return { reason: "Enter a single YouTube video or Apple Podcasts episode URL." };
    }
    if (params.mode !== "transcript") return { reason: "Upgrade links require mode=transcript." };

    const target = params.target ?? "";
    if (!/\.md$/i.test(target) || /[\\\x00-\x1f\x7f]|^[a-z][a-z0-9+.-]*:/i.test(target)
        || target.split("/").some((part) => !part || part === "." || part === "..")) {
        return { reason: "The upgrade target must be a vault-relative .md path without traversal." };
    }
    const mediaPath = source === "podcast" ? pathname : "/watch";
    const mediaHost = source === "podcast" ? hostname : "www.youtube.com";
    const idParam = source === "podcast" ? "i" : "v";
    return { url: `${parsed.protocol}//${mediaHost}${mediaPath}?${idParam}=${id}`, source, id, target };
}

const ID_KEYS = ["youtube_id", "apple_episode_id", "episode_guid"];

/** Video / episode ids of a note, from the frontmatter id keys or (legacy notes) parsed from `url:`. */
function frontmatterIds(app: App, file: TFile): string[] {
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm) return [];
    const ids = ID_KEYS.map((k) => fm[k]).filter((v) => v != null && v !== "").map(String);
    if (typeof fm.url === "string") {
        const yt = extractVideoId(fm.url);
        if (yt) ids.push(yt);
        const ap = extractAppleEpisodeId(fm.url);
        if (ap) ids.push(ap);
    }
    return ids;
}

function filesBelow(app: App, folders: string[]): TFile[] {
    return app.vault.getMarkdownFiles().filter((f) =>
        folders.some((folder) => !folder || f.path.startsWith(folder + "/"))
    );
}

/** All known ids below the given folders — sent with a batch so the backend skips them. */
export function collectKnownIds(app: App, folders: string[]): Set<string> {
    const ids = new Set<string>();
    for (const file of filesBelow(app, folders)) {
        for (const id of frontmatterIds(app, file)) ids.add(id);
    }
    return ids;
}

/**
 * Find an existing note for a video id, Apple episode id or cleaned article URL marker.
 * Checks the frontmatter ids first (in-memory), then falls back to a content scan.
 */
export async function findExistingNote(app: App, folder: string, marker: string): Promise<TFile | null> {
    if (!marker) return null;
    const files = filesBelow(app, [folder]);
    const byId = files.find((f) => frontmatterIds(app, f).includes(marker));
    if (byId) return byId;
    for (const file of files) {
        const content = await app.vault.cachedRead(file);
        if (content.includes(marker)) return file;
    }
    return null;
}
