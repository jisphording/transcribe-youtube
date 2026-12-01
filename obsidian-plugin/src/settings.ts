import {
    App,
    Notice,
    PluginSettingTab,
    Setting,
} from "obsidian";
import type YTObsidianPlugin from "./main";
import { OPENROUTER_MODELS, DEFAULT_OPENROUTER_MODEL, ANTIGRAVITY_MODELS, DEFAULT_ANTIGRAVITY_MODEL, CLAUDE_CLI_MODELS, DEFAULT_CLAUDE_CLI_MODEL } from "./llm-models";

export type LlmProvider = "anthropic" | "openrouter" | "antigravity" | "claude-cli";

export interface YTObsidianSettings {
    apiUrl: string;
    llmProvider: LlmProvider;
    openrouterModel: string;
    antigravityModel: string;
    claudeCliModel: string;
    useParentFolder: boolean;       // true: folders below mediaTranscriptsFolder; false: siblings in vault root
    mediaTranscriptsFolder: string; // Parent folder (only used when useParentFolder is on)
    youtubeFolder: string;
    podcastFolder: string;
    articleFolder: string;
    resourcesFolder: string;        // Mentioned_Resources, shared by all sources
    whisperLanguage: string;        // "auto" or ISO 639-1 ("en", "de", …)
    keepWhisperWarm: boolean;       // start whisper-server on plugin load (vs. lazy on first use)
    localModel: string;             // last Local dropdown choice ("local:<id>"), "" = use cloud provider
}

export type FolderKey = "youtubeFolder" | "podcastFolder" | "articleFolder" | "resourcesFolder";

export const DEFAULT_SETTINGS: YTObsidianSettings = {
    apiUrl: "http://127.0.0.1:8000",
    llmProvider: "anthropic",
    openrouterModel: DEFAULT_OPENROUTER_MODEL,
    antigravityModel: DEFAULT_ANTIGRAVITY_MODEL,
    claudeCliModel: DEFAULT_CLAUDE_CLI_MODEL,
    useParentFolder: true,
    mediaTranscriptsFolder: "MEDIA_Transcripts",
    youtubeFolder: "YouTube",
    podcastFolder: "Podcasts",
    articleFolder: "Articles",
    resourcesFolder: "Mentioned_Resources",
    whisperLanguage: "auto",
    keepWhisperWarm: false,
    localModel: "",
};

export class YTObsidianSettingTab extends PluginSettingTab {
    plugin: YTObsidianPlugin;

    constructor(app: App, plugin: YTObsidianPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl("h2", { text: "Media to Obsidian" });

        new Setting(containerEl)
            .setName("Backend API URL")
            .setDesc("URL of the local Python backend. Usually the default.")
            .addText((text) =>
                text
                    .setPlaceholder("http://127.0.0.1:8000")
                    .setValue(this.plugin.settings.apiUrl)
                    .onChange(async (value) => {
                        this.plugin.settings.apiUrl = value.trim();
                        await this.plugin.saveSettings();
                    })
            );

        containerEl.createEl("h3", { text: "AI models" });
        new Setting(containerEl)
            .setName("AI provider")
            .setDesc("Used for single and bulk imports. Antigravity and Claude subscription use your signed-in plan quota instead of API dollars.")
            .addDropdown((dropdown) => dropdown
                .addOption("anthropic", "Anthropic Claude (default)")
                .addOption("openrouter", "OpenRouter")
                .addOption("antigravity", "Antigravity subscription")
                .addOption("claude-cli", "Claude subscription")
                .setValue(this.plugin.settings.llmProvider)
                .onChange(async (value: LlmProvider) => {
                    this.plugin.settings.llmProvider = value;
                    this.plugin.settings.localModel = "";
                    await this.plugin.saveSettings();
                    this.display();
                }));
        if (this.plugin.settings.llmProvider === "openrouter") {
            new Setting(containerEl)
                .setName("OpenRouter model")
                .setDesc("DeepSeek V4.1 Flash is the default for bulk imports. Uses OPENROUTER_API_KEY from backend/.env. Reasoning is disabled to reduce cost; preview prices are estimates.")
                .addDropdown((dropdown) => dropdown
                    .addOptions(OPENROUTER_MODELS)
                    .setValue(this.plugin.settings.openrouterModel)
                    .onChange(async (value) => {
                        this.plugin.settings.openrouterModel = value;
                        await this.plugin.saveSettings();
                    }));
        }
        if (this.plugin.settings.llmProvider === "antigravity") {
            new Setting(containerEl).setName("Antigravity model")
                .setDesc("Gemini 4 Neon and Hydrogen use quota from the signed-in Google account.")
                .addDropdown((dropdown) => dropdown
                    .addOptions(ANTIGRAVITY_MODELS)
                    .setValue(this.plugin.settings.antigravityModel)
                    .onChange(async (value) => {
                        this.plugin.settings.antigravityModel = value;
                        await this.plugin.saveSettings();
                    }));
        }
        if (this.plugin.settings.llmProvider === "claude-cli") {
            new Setting(containerEl).setName("Claude subscription model")
                .setDesc("Runs the Claude Code CLI (CLAUDE_CLI_PATH in backend/.env) with your claude.ai login; uses plan usage limits, not ANTHROPIC_API_KEY. Transcripts are sent to Anthropic.")
                .addDropdown((dropdown) => dropdown
                    .addOptions(CLAUDE_CLI_MODELS)
                    .setValue(this.plugin.settings.claudeCliModel)
                    .onChange(async (value) => {
                        this.plugin.settings.claudeCliModel = value;
                        await this.plugin.saveSettings();
                    }));
        }

        // ── Folders ──────────────────────────────────────────────────────────
        containerEl.createEl("h3", { text: "Folders" });

        const useParent = this.plugin.settings.useParentFolder;

        new Setting(containerEl)
            .setName("Use a parent folder")
            .setDesc("On: all folders below live inside one parent folder. Off: they are created as sibling folders in the vault root.")
            .addToggle((toggle) =>
                toggle.setValue(useParent).onChange(async (value) => {
                    this.plugin.settings.useParentFolder = value;
                    await this.plugin.saveSettings();
                    this.display();
                })
            );

        if (useParent) {
            new Setting(containerEl)
                .setName("Parent folder")
                .setDesc(`Parent folder for everything this plugin creates. Empty falls back to "${DEFAULT_SETTINGS.mediaTranscriptsFolder}".`)
                .addText((text) =>
                    text
                        .setPlaceholder(DEFAULT_SETTINGS.mediaTranscriptsFolder)
                        .setValue(this.plugin.settings.mediaTranscriptsFolder)
                        .onChange(async (value) => {
                            this.plugin.settings.mediaTranscriptsFolder = value.trim();
                            await this.plugin.saveSettings();
                        })
                );
        }

        const folderSettings: [FolderKey, string, string][] = [
            ["youtubeFolder", "YouTube folder", "YouTube video transcripts."],
            ["podcastFolder", "Podcasts folder", "Podcast episode transcripts."],
            ["articleFolder", "Articles folder", "Web article summaries."],
            ["resourcesFolder", "Mentioned resources folder", "Extracted tools/products/services, shared by all sources."],
        ];
        for (const [key, name, desc] of folderSettings) {
            new Setting(containerEl)
                .setName(name)
                .setDesc(`${desc} ${useParent ? "Inside the parent folder." : "In the vault root."} Empty falls back to "${DEFAULT_SETTINGS[key]}".`)
                .addText((text) =>
                    text
                        .setPlaceholder(DEFAULT_SETTINGS[key])
                        .setValue(this.plugin.settings[key])
                        .onChange(async (value) => {
                            this.plugin.settings[key] = value.trim();
                            await this.plugin.saveSettings();
                        })
                );
        }

        const cookieSetting = new Setting(containerEl)
            .setName("cookies.txt (fallback only)")
            .setDesc(
                "The backend uses Safari cookies automatically. Upload a Netscape cookies.txt only if you can't grant Full Disk Access to the backend (see README)."
            );

        const cookieStatusEl = containerEl.createDiv({ cls: "yt-obsidian-cookie-status" });
        cookieStatusEl.style.fontSize = "12px";
        cookieStatusEl.style.marginTop = "-8px";
        cookieStatusEl.style.marginBottom = "12px";
        cookieStatusEl.style.paddingLeft = "18px";

        const refreshCookieStatus = async () => {
            try {
                const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                const resp = await fetch(`${apiUrl}/cookies`);
                const data = await resp.json();
                if (data.has_cookies) {
                    cookieStatusEl.setText("Fallback cookies.txt is uploaded.");
                    cookieStatusEl.style.color = "var(--text-success)";
                } else {
                    cookieStatusEl.setText("No fallback uploaded (fine — Safari path is primary).");
                    cookieStatusEl.style.color = "var(--text-muted)";
                }
            } catch {
                cookieStatusEl.setText("Could not reach backend.");
                cookieStatusEl.style.color = "var(--text-error)";
            }
        };
        refreshCookieStatus();

        const fileInput = containerEl.createEl("input", { type: "file" });
        fileInput.accept = ".txt";
        fileInput.style.display = "none";
        fileInput.addEventListener("change", async () => {
            const file = fileInput.files?.[0];
            if (!file) return;
            const content = await file.text();
            try {
                const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                const resp = await fetch(`${apiUrl}/cookies`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ content }),
                });
                if (!resp.ok) throw new Error("Upload failed");
                new Notice("Cookie file uploaded.");
            } catch {
                new Notice("Failed to upload cookie file. Is the backend running?");
            }
            fileInput.value = "";
            refreshCookieStatus();
        });

        cookieSetting.addButton((btn) =>
            btn.setButtonText("Upload…").onClick(() => fileInput.click())
        );

        cookieSetting.addButton((btn) =>
            btn
                .setButtonText("Remove")
                .setWarning()
                .onClick(async () => {
                    try {
                        const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                        await fetch(`${apiUrl}/cookies`, { method: "DELETE" });
                        new Notice("Cookie file removed.");
                    } catch {
                        new Notice("Failed to remove cookie file.");
                    }
                    refreshCookieStatus();
                })
        );

        // ── Podcast Settings ─────────────────────────────────────────────────
        containerEl.createEl("h3", { text: "Podcast Settings" });

        new Setting(containerEl)
            .setName("Whisper language")
            .setDesc("Default language for the whisper transcriber. 'auto' lets whisper detect; ISO codes like 'en', 'de', 'fr' work too. Can be overridden per import.")
            .addText((text) =>
                text
                    .setPlaceholder("auto")
                    .setValue(this.plugin.settings.whisperLanguage)
                    .onChange(async (value) => {
                        this.plugin.settings.whisperLanguage = value.trim() || "auto";
                        await this.plugin.saveSettings();
                    })
            );

        const whisperStatusEl = containerEl.createDiv({ cls: "yt-obsidian-whisper-status" });
        whisperStatusEl.style.fontSize = "12px";
        whisperStatusEl.style.marginTop = "-4px";
        whisperStatusEl.style.marginBottom = "12px";
        whisperStatusEl.style.paddingLeft = "18px";

        const refreshWhisperStatus = async () => {
            try {
                const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                const resp = await fetch(`${apiUrl}/whisper/status`);
                const data = await resp.json();
                if (data.available) {
                    const idleMin = Math.round((data.idle_timeout_seconds ?? 1800) / 60);
                    whisperStatusEl.setText(
                        `whisper-server is running at ${data.server_url} (auto-stops after ${idleMin} min idle).`
                    );
                    whisperStatusEl.style.color = "var(--text-success)";
                } else {
                    whisperStatusEl.setText(
                        "whisper-server is stopped. It starts automatically on the first podcast that needs it."
                    );
                    whisperStatusEl.style.color = "var(--text-muted)";
                }
            } catch {
                whisperStatusEl.setText("Could not reach backend.");
                whisperStatusEl.style.color = "var(--text-error)";
            }
        };
        refreshWhisperStatus();

        new Setting(containerEl)
            .setName("Keep whisper-server warm")
            .setDesc(
                "Start whisper-server when Obsidian opens and stop it when Obsidian closes. " +
                "Off: lazy-start on the first podcast that needs whisper (~3s extra latency on first use). " +
                "Whichever mode you pick, the server auto-stops after 30 min of inactivity."
            )
            .addToggle((toggle) =>
                toggle
                    .setValue(this.plugin.settings.keepWhisperWarm)
                    .onChange(async (value) => {
                        this.plugin.settings.keepWhisperWarm = value;
                        await this.plugin.saveSettings();
                        const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                        try {
                            await fetch(`${apiUrl}/whisper/${value ? "start" : "stop"}`, { method: "POST" });
                        } catch {
                            // Best-effort — backend may be down; refresh will show it
                        }
                        setTimeout(refreshWhisperStatus, value ? 4000 : 500);
                    })
            );

        new Setting(containerEl)
            .setName("Start / stop whisper-server now")
            .setDesc("Manual control. The toggle above sets the auto-start behavior at plugin load.")
            .addButton((btn) =>
                btn.setButtonText("Start").onClick(async () => {
                    const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                    try {
                        await fetch(`${apiUrl}/whisper/start`, { method: "POST" });
                        new Notice("Starting whisper-server…");
                    } catch {
                        new Notice("Could not reach backend.");
                    }
                    setTimeout(refreshWhisperStatus, 4000);
                })
            )
            .addButton((btn) =>
                btn.setButtonText("Stop").onClick(async () => {
                    const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
                    try {
                        await fetch(`${apiUrl}/whisper/stop`, { method: "POST" });
                        new Notice("Stopped whisper-server.");
                    } catch {
                        new Notice("Could not reach backend.");
                    }
                    setTimeout(refreshWhisperStatus, 500);
                })
            );
    }
}
