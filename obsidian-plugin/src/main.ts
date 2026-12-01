import { FileSystemAdapter, Plugin, TFile, addIcon, normalizePath, parseYaml } from "obsidian";
import { createHash } from "crypto";
import type { SSEResource, SSESource } from "./sse-handler";
import { YTObsidianSettings, DEFAULT_SETTINGS, YTObsidianSettingTab, FolderKey } from "./settings";
import { YouTubeImportModal } from "./import-modal";
import { QueueView, QUEUE_VIEW_TYPE } from "./queue-view";
import { extractAppleEpisodeId, extractVideoId, noteHasTranscript, parseUpgradeParams, splitFrontmatter } from "./url-utils";
import { ANTIGRAVITY_MODELS, DEFAULT_ANTIGRAVITY_MODEL } from "./llm-models";

export interface UpgradeTarget {
    path: string;
    url: string;
    source: "youtube" | "podcast";
    sha256: string;
    hasTranscript: boolean;
}

// Where the backend's batch queue writes notes (absolute paths) and which folders
// count for duplicate detection (vault-relative for metadataCache, absolute for the backend).
export interface BatchTargets {
    vaultRoot: string;
    folders: { youtube: string; podcast: string; resources: string };
    scanFolders: string[];
    scanRoots: string[];
}

// Bundled as SVG so the ribbon icon never depends on Obsidian's Lucide version
// (a renamed Lucide id renders as an invisible-but-clickable ribbon button).
const RIBBON_ICON_ID = "media-to-obsidian-import";
const RIBBON_ICON_SVG =
    '<g fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M58 10H26a8 8 0 0 0-8 8v64a8 8 0 0 0 8 8h48a8 8 0 0 0 8-8V34z"/>' +
    '<path d="M58 10v24h24"/><path d="M50 44v30"/><path d="M37 61l13 13 13-13"/></g>';

export default class YTObsidianPlugin extends Plugin {
    settings: YTObsidianSettings;
    readonly api = { version: 1, transcriptUpgrade: true } as const;

    async onload() {
        await this.loadSettings();

        this.addCommand({
            id: "import-media",
            name: "Import Media (YouTube, Podcast or Web Article) as Note",
            callback: () => new YouTubeImportModal(this.app, this).open(),
        });

        this.registerObsidianProtocolHandler("media-to-obsidian-import", async (params) => {
            const url = params.url?.trim() ?? "";
            let upgrade: UpgradeTarget | undefined;
            let reason: string | undefined;
            try {
                upgrade = await this.readUpgradeTarget(url, params.target, params.mode);
            } catch (error) {
                reason = error instanceof Error ? error.message : "Could not validate the upgrade note.";
            }
            new YouTubeImportModal(this.app, this, { url, upgrade, reason }).open();
        });

        addIcon(RIBBON_ICON_ID, RIBBON_ICON_SVG);
        this.addRibbonIcon(RIBBON_ICON_ID, "Import Media", () => {
            new YouTubeImportModal(this.app, this).open();
        });

        this.registerView(QUEUE_VIEW_TYPE, (leaf) => new QueueView(leaf, this));
        this.addCommand({
            id: "show-import-queue",
            name: "Show import queue",
            callback: () => this.activateQueueView(),
        });

        this.addSettingTab(new YTObsidianSettingTab(this.app, this));

        if (this.settings.keepWhisperWarm) {
            this.fireWhisperLifecycle("start");
        }
    }

    async onunload() {
        this.fireWhisperLifecycle("stop");
    }

    private fireWhisperLifecycle(action: "start" | "stop") {
        const apiUrl = this.settings.apiUrl.replace(/\/$/, "");
        // Best-effort, fire-and-forget — don't block Obsidian's lifecycle on a network call.
        fetch(`${apiUrl}/whisper/${action}`, { method: "POST" }).catch(() => {});
    }

    async activateQueueView() {
        const existing = this.app.workspace.getLeavesOfType(QUEUE_VIEW_TYPE)[0];
        const leaf = existing ?? this.app.workspace.getRightLeaf(false);
        if (!leaf) return;
        if (!existing) await leaf.setViewState({ type: QUEUE_VIEW_TYPE, active: true });
        this.app.workspace.revealLeaf(leaf);
        if (existing && leaf.view instanceof QueueView) await leaf.view.refresh();
    }

    /** Null on mobile: the backend can only write into a vault on this machine's disk. */
    batchTargets(): BatchTargets | null {
        const adapter = this.app.vault.adapter;
        if (!(adapter instanceof FileSystemAdapter)) return null;
        const base = adapter.getBasePath();
        const abs = (p: string) => `${base}/${p}`;
        const youtube = this.folderForSource("youtube");
        const podcast = this.folderForSource("podcast");
        const scanFolders = this.settings.useParentFolder
            ? [normalizePath(this.settings.mediaTranscriptsFolder.trim() || DEFAULT_SETTINGS.mediaTranscriptsFolder)]
            : [youtube, podcast];
        return {
            vaultRoot: base,
            folders: { youtube: abs(youtube), podcast: abs(podcast), resources: abs(this.resourceFolder()) },
            scanFolders,
            scanRoots: scanFolders.map(abs),
        };
    }

    async loadSettings() {
        const saved = (await this.loadData()) ?? {};
        const legacyKeys = ["outputFolder", "podcastOutputFolder", "webOutputFolder"];
        const hasLegacy = legacyKeys.some((k) => k in saved);
        const isOldDefault = saved.mediaTranscriptsFolder === "Media Transcripts";
        for (const k of legacyKeys) delete saved[k];
        if (hasLegacy || isOldDefault) delete saved.mediaTranscriptsFolder;

        this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
        const staleAntigravity = !(this.settings.antigravityModel in ANTIGRAVITY_MODELS);
        if (staleAntigravity) this.settings.antigravityModel = DEFAULT_ANTIGRAVITY_MODEL;
        if (hasLegacy || isOldDefault || staleAntigravity) await this.saveSettings();
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    // With useParentFolder (default) every folder lives below one root folder;
    // otherwise the folders are siblings in the vault root.
    private resolveFolder(key: FolderKey): string {
        const name = this.settings[key].trim() || DEFAULT_SETTINGS[key];
        if (!this.settings.useParentFolder) return normalizePath(name);
        const root = this.settings.mediaTranscriptsFolder.trim() || DEFAULT_SETTINGS.mediaTranscriptsFolder;
        return normalizePath(`${root}/${name}`);
    }

    folderForSource(source: SSESource): string {
        return this.resolveFolder(source === "podcast" ? "podcastFolder" : source === "web" ? "articleFolder" : "youtubeFolder");
    }

    async readUpgradeTarget(url: string, path: string, mode: string): Promise<UpgradeTarget> {
        const params = parseUpgradeParams({ url, mode, target: path });
        if ("reason" in params) throw new Error(params.reason);

        const folder = this.folderForSource(params.source);
        if (!params.target.startsWith(`${folder}/`)) {
            throw new Error(`The upgrade note must be in the ${folder} folder.`);
        }
        const file = this.app.vault.getAbstractFileByPath(params.target);
        if (!(file instanceof TFile)) throw new Error(`Upgrade note not found: ${params.target}`);

        const bytes = await this.app.vault.readBinary(file);
        const content = new TextDecoder().decode(bytes);
        const frontmatter = splitFrontmatter(content);
        const metadata = frontmatter.frontmatter !== null ? parseYaml(frontmatter.frontmatter) : null;
        const podcast = params.source === "podcast";
        const id = metadata?.[podcast ? "apple_episode_id" : "youtube_id"];
        const legacyId = typeof metadata?.url === "string"
            ? (podcast ? extractAppleEpisodeId : extractVideoId)(metadata.url) : null;
        if (String(id ?? "") !== params.id && legacyId !== params.id) {
            throw new Error("The upgrade note belongs to a different video or episode.");
        }
        return {
            path: params.target, url: params.url, source: params.source,
            sha256: createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
            hasTranscript: noteHasTranscript(content.slice(frontmatter.contentStart)),
        };
    }

    // Shared by all sources so the same tool/product gets a single stub.
    resourceFolder(): string {
        return this.resolveFolder("resourcesFolder");
    }

    private async ensureFolder(folder: string): Promise<void> {
        if (!this.app.vault.getAbstractFileByPath(folder)) {
            await this.app.vault.createFolder(folder);
        }
    }

    async createNote(filename: string, content: string, source: SSESource): Promise<TFile> {
        const folder = this.folderForSource(source);
        await this.ensureFolder(folder);

        const fullPath = normalizePath(`${folder}/${filename}`);

        let finalPath = fullPath;
        if (this.app.vault.getAbstractFileByPath(finalPath)) {
            const base = fullPath.replace(/\.md$/, "");
            finalPath = `${base}-${Date.now()}.md`;
        }

        return await this.app.vault.create(finalPath, content);
    }

    async createResourceStubs(resources: SSEResource[], mentioningNote?: TFile): Promise<void> {
        const folder = this.resourceFolder();
        await this.ensureFolder(folder);

        const folderPrefix = folder + "/";
        const allFiles = this.app.vault.getFiles();
        const link = mentioningNote
            ? `[[${mentioningNote.path.replace(/\.md$/i, "")}|${mentioningNote.basename}]]`
            : "";

        for (const resource of resources) {
            const name = resource.name.trim();
            if (!name) continue;

            const existing = allFiles.find(
                (f) => f.basename.toLowerCase() === name.toLowerCase() && f.path.startsWith(folderPrefix)
            );
            const stubPath = normalizePath(`${folder}/${name}.md`);
            const stub = existing ?? (this.app.vault.getAbstractFileByPath(stubPath) as TFile | null)
                ?? await this.app.vault.create(stubPath, "");
            if (!existing) allFiles.push(stub);
            if (link) {
                const content = await this.app.vault.read(stub);
                if (content.includes(link)) continue;
                const section = `## Mentioned in\n\n- ${link}`;
                const updated = content.includes("## Mentioned in")
                    ? `${content.trimEnd()}\n- ${link}\n`
                    : `${content.trimEnd()}${content.trim() ? "\n\n" : ""}${section}\n`;
                await this.app.vault.modify(stub, updated);
            }
        }
    }
}
